using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlenderToolchainTests
    {
        private string root;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlenderToolchain_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
        }

        [TearDown]
        public void TearDown()
        {
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        private string FakeExecutable()
        {
            string path = Path.Combine(root, "Blender 5.2", "blender.exe");
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllBytes(path, new byte[] { 0 });
            return path;
        }

        [TestCase("Blender 4.2.0\n", true, "4.2.0")]
        [TestCase("Blender 5.0.0\n\tbuild date: 2025-11-18\n", true, "5.0.0")]
        [TestCase("Blender 5.2.3 LTS\n", true, "5.2.3")]
        [TestCase("Blender 4.1.0\n", false, "4.1.0")]
        [TestCase("Blender 3.6.23\n", false, "3.6.23")]
        [TestCase("Blender 6.0.0\n", false, "6.0.0")]
        public void ParsesAndValidatesSupportedVersionRange(string output, bool supported, string expectedVersion)
        {
            string executable = FakeExecutable();
            var fake = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0, StandardOutput = output });
            BlenderToolchain.Runner = fake;
            var status = BlenderToolchain.Probe(executable, CancellationToken.None, root);
            if (supported)
            {
                Assert.That(status.Available, Is.True, status.BlockReason);
                Assert.That(status.Version, Is.EqualTo(expectedVersion));
                Assert.That(status.ExecutablePath, Is.EqualTo(Path.GetFullPath(executable)));
                Assert.That(BlenderToolchain.Describe(status), Does.Contain(expectedVersion));
            }
            else
            {
                Assert.That(status.Available, Is.False);
                Assert.That(status.BlockReason, Does.Contain(expectedVersion).And.Contain("unsupported"));
                Assert.That(BlenderToolchain.Describe(status), Does.Contain("unavailable"));
            }
            Assert.That(fake.Requests.Count, Is.EqualTo(1));
            Assert.That(fake.Requests[0].Arguments, Is.EqualTo(new[] { "--version" }));
        }

        [Test]
        public void ConfiguredPathMustExistAndBeSafe()
        {
            var fake = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0, StandardOutput = "Blender 5.2.3\n" });
            BlenderToolchain.Runner = fake;
            var missing = BlenderToolchain.Probe(Path.Combine(root, "missing", "blender.exe"), CancellationToken.None, root);
            Assert.That(missing.Available, Is.False);
            Assert.That(missing.BlockReason, Does.Contain("not found"));
            var directory = BlenderToolchain.Probe(root, CancellationToken.None, root);
            Assert.That(directory.Available, Is.False);
            Assert.That(directory.BlockReason, Does.Contain("directory"));
            var control = BlenderToolchain.Probe("bad\u0001path", CancellationToken.None, root);
            Assert.That(control.Available, Is.False);
            Assert.That(control.BlockReason, Does.Contain("invalid character"));
            Assert.That(fake.Requests.Count, Is.EqualTo(0));
        }

        [Test]
        public void AutoDetectUsesCandidateAndReportsBlockWhenNoneExist()
        {
            string executable = FakeExecutable();
            var fake = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0, StandardOutput = "Blender 5.2.3 LTS\n" });
            BlenderToolchain.Runner = fake;
            BlenderToolchain.AutoDetectCandidates = () => new[] { executable };
            var found = BlenderToolchain.Probe("", CancellationToken.None, root);
            Assert.That(found.Available, Is.True);
            Assert.That(found.Version, Is.EqualTo("5.2.3"));
            Assert.That(found.ExecutablePath, Is.EqualTo(Path.GetFullPath(executable)));
            BlenderToolchain.AutoDetectCandidates = () => Array.Empty<string>();
            var missing = BlenderToolchain.Probe("   ", CancellationToken.None, root);
            Assert.That(missing.Available, Is.False);
            Assert.That(missing.BlockReason, Does.Contain("not found").And.Contain("Provider settings"));
        }

        [Test]
        public void NonzeroExitAndUnparseableOutputBlockWithActionableReason()
        {
            string executable = FakeExecutable();
            var nonzero = new FakeRunner(request => new BlenderProcessResult { ExitCode = 7, StandardError = "license failure" });
            BlenderToolchain.Runner = nonzero;
            var failed = BlenderToolchain.Probe(executable, CancellationToken.None, root);
            Assert.That(failed.Available, Is.False);
            Assert.That(failed.BlockReason, Does.Contain("code 7").And.Contain("license failure"));
            BlenderToolchain.Runner = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0, StandardOutput = "no version here\n" });
            var unknown = BlenderToolchain.Probe(executable, CancellationToken.None, root);
            Assert.That(unknown.Available, Is.False);
            Assert.That(unknown.BlockReason, Does.Contain("Could not parse"));
        }

        [Test]
        public void ProbeIsolatesUserDirectoriesPerRunAndCleansThem()
        {
            string executable = FakeExecutable();
            string config = null;
            string scripts = null;
            string data = null;
            string working = null;
            string job = null;
            bool existedDuringRun = false;
            var fake = new FakeRunner(request =>
            {
                config = request.Environment["BLENDER_USER_CONFIG"];
                scripts = request.Environment["BLENDER_USER_SCRIPTS"];
                data = request.Environment["BLENDER_USER_DATA"];
                working = request.WorkingDirectory;
                job = Path.GetDirectoryName(config);
                existedDuringRun = Directory.Exists(config) && Directory.Exists(scripts) && Directory.Exists(data) && Directory.Exists(working);
                return new BlenderProcessResult { ExitCode = 0, StandardOutput = "Blender 5.2.3\n" };
            });
            BlenderToolchain.Runner = fake;
            var first = BlenderToolchain.Probe(executable, CancellationToken.None, root);
            Assert.That(first.Available, Is.True);
            Assert.That(existedDuringRun, Is.True);
            Assert.That(config.StartsWith(Path.GetFullPath(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase), Is.True);
            Assert.That(Directory.Exists(job), Is.False, "Version probe must clean its owned job directory.");
            BlenderToolchain.Probe(executable, CancellationToken.None, root);
            Assert.That(fake.Requests.Count, Is.EqualTo(2));
            Assert.That(Directory.GetDirectories(root).Length, Is.EqualTo(1), "Only the fixture directory should remain under the job root.");
        }

        [Test]
        public void ScriptRequestUsesSafeFlagsArgumentListAndIsolatedEnvironment()
        {
            string executable = Path.Combine(root, "dir with spaces", "blender tool.exe");
            Directory.CreateDirectory(Path.GetDirectoryName(executable));
            File.WriteAllBytes(executable, new byte[] { 0 });
            string script = Path.Combine(root, "helpers", "blend_export.py");
            Directory.CreateDirectory(Path.GetDirectoryName(script));
            File.WriteAllText(script, "# helper");
            string job = BlenderToolchain.CreateJobDirectory(root);
            var fake = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0, StandardOutput = "ok" });
            BlenderToolchain.Runner = fake;
            var status = new BlenderToolStatus { Available = true, ExecutablePath = executable, Version = "5.2.3" };
            var arguments = new[] { "--blend", Path.Combine(root, "a b.blend"), "--manifest", Path.Combine(root, "out.json"), "--inject", "x; rm -rf / && echo $(bad) \"quoted\"" };
            var result = BlenderToolchain.RunScript(status, script, arguments, job, 12345, CancellationToken.None);
            Assert.That(result.StandardOutput, Is.EqualTo("ok"));
            Assert.That(fake.Requests.Count, Is.EqualTo(1));
            var request = fake.Requests[0];
            Assert.That(request.ExecutablePath, Is.EqualTo(executable));
            Assert.That(request.TimeoutMilliseconds, Is.EqualTo(12345));
            var prefix = new[] { "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", Path.GetFullPath(script), "--" };
            Assert.That(request.Arguments.Take(prefix.Length), Is.EqualTo(prefix).AsCollection);
            Assert.That(request.Arguments.Skip(prefix.Length), Is.EqualTo(arguments).AsCollection);
            Assert.That(request.Arguments.Contains("x; rm -rf / && echo $(bad) \"quoted\""), Is.True, "Arguments must be passed as separate list entries, never a shell string.");
            Assert.That(request.Environment["BLENDER_USER_CONFIG"], Is.EqualTo(Path.Combine(Path.GetFullPath(job), "config")));
            Assert.That(request.Environment["BLENDER_USER_SCRIPTS"], Is.EqualTo(Path.Combine(Path.GetFullPath(job), "scripts")));
            Assert.That(request.Environment["BLENDER_USER_DATA"], Is.EqualTo(Path.Combine(Path.GetFullPath(job), "data")));
            Assert.That(request.WorkingDirectory, Is.EqualTo(Path.Combine(Path.GetFullPath(job), "work")));
            Assert.That(Directory.Exists(request.WorkingDirectory), Is.True);
            Assert.That(request.WorkingDirectory.StartsWith(Path.GetFullPath(job) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase), Is.True);
            BlenderToolchain.DeleteJobDirectory(job);
            Assert.That(Directory.Exists(job), Is.False);
        }

        [Test]
        public void ScriptNonzeroExitIncludesBoundedDiagnostics()
        {
            string executable = FakeExecutable();
            string script = Path.Combine(root, "helper.py");
            File.WriteAllText(script, "# helper");
            string job = BlenderToolchain.CreateJobDirectory(root);
            BlenderToolchain.Runner = new FakeRunner(request => new BlenderProcessResult { ExitCode = 3, StandardError = new string('e', 5000) });
            var status = new BlenderToolStatus { Available = true, ExecutablePath = executable, Version = "5.2.3" };
            var error = Assert.Throws<BlenderProcessException>(() => BlenderToolchain.RunScript(status, script, Array.Empty<string>(), job, 1000, CancellationToken.None));
            Assert.That(error.Message, Does.Contain("code 3"));
            Assert.That(error.Message.Length, Is.LessThan(2100));
            BlenderToolchain.DeleteJobDirectory(job);
        }

        [Test]
        public void UnsupportedScriptStatusFailsBeforeStartingProcess()
        {
            var fake = new FakeRunner(request => new BlenderProcessResult { ExitCode = 0 });
            BlenderToolchain.Runner = fake;
            var error = Assert.Throws<BlenderProcessException>(() =>
                BlenderToolchain.RunScript(new BlenderToolStatus { Available = false, BlockReason = "Blender unavailable" }, "helper.py", Array.Empty<string>(), root, 1000, CancellationToken.None));
            Assert.That(error.Message, Is.EqualTo("Blender unavailable"));
            Assert.That(fake.Requests.Count, Is.EqualTo(0));
        }

        [Test]
        public void RealProcessRunnerTimesOutAndKillsTheProcess()
        {
            string pidFile = Path.Combine(root, "timeout.pid");
            var request = new BlenderProcessRequest
            {
                ExecutablePath = "python",
                Arguments = new List<string> { "-c", "import os,sys,time; open(sys.argv[1],'w').write(str(os.getpid())); time.sleep(30)", pidFile },
                TimeoutMilliseconds = 1200,
                MaxOutputBytes = 4096
            };
            var result = RunOnBackgroundThread(() => SystemBlenderProcessRunner.Instance.Run(request, CancellationToken.None));
            Assert.That(WaitForFile(pidFile, 8000), Is.True, "The test child process did not start.");
            int pid = int.Parse(File.ReadAllText(pidFile));
            Assert.That(result.Wait(10000), Is.True, "Timed-out process runner did not return.");
            Assert.That(result.Exception, Is.InstanceOf<TimeoutException>(), result.Exception == null ? "Expected timeout." : result.Exception.ToString());
            Assert.That(IsProcessDead(pid), Is.True, "Timed-out process must be terminated.");
        }

        [Test]
        public void RealProcessRunnerCancellationKillsTheProcessTree()
        {
            string pidFile = Path.Combine(root, "tree.pids");
            string code = "import subprocess,sys,time\n" +
                "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])\n" +
                "open(sys.argv[1],'w').write(str(__import__('os').getpid())+' '+str(child.pid))\n" +
                "time.sleep(30)\n";
            var request = new BlenderProcessRequest
            {
                ExecutablePath = "python",
                Arguments = new List<string> { "-c", code, pidFile },
                TimeoutMilliseconds = 30000,
                MaxOutputBytes = 4096
            };
            using (var cancellation = new CancellationTokenSource())
            {
                var result = RunOnBackgroundThread(() => SystemBlenderProcessRunner.Instance.Run(request, cancellation.Token));
                Assert.That(WaitForFile(pidFile, 8000), Is.True, "The test child process did not start.");
                string[] fields = File.ReadAllText(pidFile).Trim().Split(' ');
                Assert.That(fields.Length, Is.EqualTo(2));
                int parent = int.Parse(fields[0]);
                int child = int.Parse(fields[1]);
                cancellation.Cancel();
                Assert.That(result.Wait(10000), Is.True, "Canceled process runner did not return.");
                Assert.That(result.Exception, Is.InstanceOf<OperationCanceledException>(), result.Exception == null ? "Expected cancellation." : result.Exception.ToString());
                Assert.That(IsProcessDead(parent), Is.True, "Canceled process must be terminated.");
                Assert.That(IsProcessDead(child), Is.True, "Canceled process tree must be terminated.");
            }
        }

        [Test]
        public void RealProcessRunnerRejectsOutputOverCapAndKillsTheProcess()
        {
            var request = new BlenderProcessRequest
            {
                ExecutablePath = "python",
                Arguments = new List<string> { "-c", "import sys; sys.stdout.write('x'*100000); sys.stdout.flush()" },
                TimeoutMilliseconds = 10000,
                MaxOutputBytes = 4096
            };
            var error = Assert.Throws<InvalidDataException>(() => SystemBlenderProcessRunner.Instance.Run(request, CancellationToken.None));
            Assert.That(error.Message, Does.Contain("4096 byte limit"));
        }

        [Test]
        public void RealProcessRunnerAcceptsBoundedOutputWithinCap()
        {
            var request = new BlenderProcessRequest
            {
                ExecutablePath = "python",
                Arguments = new List<string> { "-c", "import sys; sys.stdout.write('ok-output'); sys.stderr.write('err-output')" },
                TimeoutMilliseconds = 10000,
                MaxOutputBytes = 4096
            };
            var result = SystemBlenderProcessRunner.Instance.Run(request, CancellationToken.None);
            Assert.That(result.ExitCode, Is.EqualTo(0));
            Assert.That(result.StandardOutput, Is.EqualTo("ok-output"));
            Assert.That(result.StandardError, Is.EqualTo("err-output"));
        }

        [Test]
        public void RealProcessRunnerCancelsBeforeLaunch()
        {
            using (var cancellation = new CancellationTokenSource())
            {
                cancellation.Cancel();
                var request = new BlenderProcessRequest { ExecutablePath = "python", Arguments = new List<string> { "-c", "print('never')" } };
                Assert.Catch<OperationCanceledException>(() => SystemBlenderProcessRunner.Instance.Run(request, cancellation.Token));
            }
        }

        private sealed class ThreadOutcome
        {
            internal bool Completed;
            internal Exception Exception;
            internal bool Wait(int timeoutMilliseconds)
            {
                var stopwatch = Stopwatch.StartNew();
                while (!Completed && stopwatch.ElapsedMilliseconds < timeoutMilliseconds) Thread.Sleep(20);
                return Completed;
            }
        }

        private static ThreadOutcome RunOnBackgroundThread(Action action)
        {
            var outcome = new ThreadOutcome();
            var thread = new Thread(() =>
            {
                try { action(); }
                catch (Exception error) { outcome.Exception = error; }
                finally { outcome.Completed = true; }
            }) { IsBackground = true };
            thread.Start();
            return outcome;
        }

        private static bool WaitForFile(string path, int timeoutMilliseconds)
        {
            var stopwatch = Stopwatch.StartNew();
            while (stopwatch.ElapsedMilliseconds < timeoutMilliseconds)
            {
                if (File.Exists(path) && new FileInfo(path).Length > 0) return true;
                Thread.Sleep(25);
            }
            return false;
        }

        private static bool IsProcessDead(int pid)
        {
            try
            {
                using (var process = Process.GetProcessById(pid))
                {
                    if (process.HasExited) return true;
                    return !process.WaitForExit(1000) ? false : true;
                }
            }
            catch (ArgumentException) { return true; }
            catch (InvalidOperationException) { return true; }
        }

        private sealed class FakeRunner : IBlenderProcessRunner
        {
            private readonly Func<BlenderProcessRequest, BlenderProcessResult> handler;
            internal readonly List<BlenderProcessRequest> Requests = new List<BlenderProcessRequest>();
            internal FakeRunner(Func<BlenderProcessRequest, BlenderProcessResult> handler) { this.handler = handler; }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
            {
                Requests.Add(request);
                return handler(request);
            }
        }
    }
}
