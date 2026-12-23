using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;

namespace Example.AssetExplorer
{
    internal sealed class BlenderToolStatus
    {
        internal bool Available;
        internal string ExecutablePath = "";
        internal string Version = "";
        internal int Major;
        internal int Minor;
        internal int Patch;
        internal string BlockReason = "";
    }

    internal sealed class BlenderProcessRequest
    {
        internal string ExecutablePath = "";
        internal List<string> Arguments = new List<string>();
        internal Dictionary<string, string> Environment = new Dictionary<string, string>(StringComparer.Ordinal);
        internal string WorkingDirectory = "";
        internal int TimeoutMilliseconds = BlenderToolchain.VersionTimeoutMilliseconds;
        internal int MaxOutputBytes = BlenderToolchain.DefaultMaxOutputBytes;
    }

    internal sealed class BlenderProcessResult
    {
        internal int ExitCode;
        internal string StandardOutput = "";
        internal string StandardError = "";
    }

    internal interface IBlenderProcessRunner
    {
        BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct);
    }

    internal sealed class BlenderProcessException : Exception
    {
        internal BlenderProcessException(string message, Exception inner = null) : base(message, inner) { }
    }

    internal sealed class SystemBlenderProcessRunner : IBlenderProcessRunner
    {
        internal static readonly SystemBlenderProcessRunner Instance = new SystemBlenderProcessRunner();

        public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));
            ct.ThrowIfCancellationRequested();
            if (string.IsNullOrWhiteSpace(request.ExecutablePath)) throw new BlenderProcessException("Blender executable path is empty.");
            if (request.Arguments == null) throw new ArgumentNullException("request.Arguments");
            int limit = request.MaxOutputBytes > 0 ? request.MaxOutputBytes : BlenderToolchain.DefaultMaxOutputBytes;
            var startInfo = new ProcessStartInfo
            {
                FileName = request.ExecutablePath,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = false,
                CreateNoWindow = true,
                WorkingDirectory = string.IsNullOrWhiteSpace(request.WorkingDirectory) ? "" : request.WorkingDirectory
            };
            foreach (string argument in request.Arguments) startInfo.ArgumentList.Add(argument ?? "");
            if (request.Environment != null)
            {
                foreach (var pair in request.Environment) startInfo.Environment[pair.Key] = pair.Value ?? "";
            }
            Process process;
            try { process = Process.Start(startInfo); }
            catch (Exception error) { throw new BlenderProcessException("Unable to start Blender process: " + error.Message, error); }
            if (process == null) throw new BlenderProcessException("Unable to start Blender process.");
            using (process)
            {
                var stdout = new MemoryStream();
                var stderr = new MemoryStream();
                int exceeded = 0;
                Action onExceeded = () => Interlocked.Exchange(ref exceeded, 1);
                var outputThread = new Thread(() => Pump(process.StandardOutput.BaseStream, stdout, limit, onExceeded)) { IsBackground = true, Name = "BlenderStdoutPump" };
                var errorThread = new Thread(() => Pump(process.StandardError.BaseStream, stderr, limit, onExceeded)) { IsBackground = true, Name = "BlenderStderrPump" };
                outputThread.Start();
                errorThread.Start();
                var stopwatch = Stopwatch.StartNew();
                bool timedOut = false;
                bool canceled = false;
                bool oversized = false;
                while (true)
                {
                    if (Volatile.Read(ref exceeded) != 0) { oversized = true; KillProcessTree(process); break; }
                    if (ct.IsCancellationRequested) { canceled = true; KillProcessTree(process); break; }
                    if (request.TimeoutMilliseconds > 0 && stopwatch.ElapsedMilliseconds > request.TimeoutMilliseconds) { timedOut = true; KillProcessTree(process); break; }
                    if (HasExited(process)) break;
                    Thread.Sleep(20);
                }
                bool stopped = oversized || timedOut || canceled;
                if (!WaitForExit(process, stopped ? 1500 : 5000)) KillProcessTree(process);
                bool drained = outputThread.Join(stopped ? 1000 : 5000) & errorThread.Join(stopped ? 1000 : 5000);
                if (!drained)
                {
                    KillProcessTree(process);
                    outputThread.Join(1000);
                    errorThread.Join(1000);
                }
                if (oversized) throw new InvalidDataException("Blender process output exceeded the " + limit + " byte limit.");
                if (canceled) throw new OperationCanceledException(ct);
                if (timedOut) throw new TimeoutException("Blender process exceeded the " + request.TimeoutMilliseconds + " ms timeout.");
                string outText;
                string errText;
                lock (stdout) outText = Encoding.UTF8.GetString(stdout.ToArray());
                lock (stderr) errText = Encoding.UTF8.GetString(stderr.ToArray());
                int exitCode;
                try { exitCode = process.ExitCode; } catch (Exception) { exitCode = -1; }
                return new BlenderProcessResult { ExitCode = exitCode, StandardOutput = outText, StandardError = errText };
            }
        }

        internal static bool HasExited(Process process)
        {
            try { return process.HasExited; }
            catch (Exception) { return true; }
        }

        internal static bool WaitForExit(Process process, int timeoutMilliseconds)
        {
            var stopwatch = Stopwatch.StartNew();
            while (!HasExited(process))
            {
                if (stopwatch.ElapsedMilliseconds >= timeoutMilliseconds) return false;
                Thread.Sleep(20);
            }
            return true;
        }

        private static void Pump(Stream input, MemoryStream output, int limit, Action onExceeded)
        {
            var buffer = new byte[4096];
            try
            {
                while (true)
                {
                    int read = input.Read(buffer, 0, buffer.Length);
                    if (read <= 0) return;
                    lock (output)
                    {
                        if (output.Length + read > limit) { onExceeded(); return; }
                        output.Write(buffer, 0, read);
                    }
                }
            }
            catch (IOException) { }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
        }

        internal static void KillProcessTree(Process process)
        {
            if (process == null) return;
            if (RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
            {
                try
                {
                    var startInfo = new ProcessStartInfo("taskkill.exe")
                    {
                        UseShellExecute = false,
                        CreateNoWindow = true
                    };
                    startInfo.ArgumentList.Add("/PID");
                    startInfo.ArgumentList.Add(process.Id.ToString());
                    startInfo.ArgumentList.Add("/T");
                    startInfo.ArgumentList.Add("/F");
                    using (var killer = Process.Start(startInfo))
                    {
                        if (killer != null && !WaitForExit(killer, 3000))
                        {
                            try { killer.Kill(); } catch (Exception) { }
                        }
                    }
                }
                catch (Exception) { }
            }
            else
            {
                try
                {
                    var killTree = typeof(Process).GetMethod("Kill", new[] { typeof(bool) });
                    if (killTree != null) { killTree.Invoke(process, new object[] { true }); return; }
                }
                catch (Exception) { }
            }
            try { if (!HasExited(process)) process.Kill(); }
            catch (Exception) { }
        }
    }

    internal static class BlenderToolchain
    {
        internal const int DefaultMaxOutputBytes = 64 * 1024;
        internal const int VersionTimeoutMilliseconds = 15000;
        internal const int DefaultScriptTimeoutMilliseconds = 120000;
        internal const int MinSupportedMinor = 2;
        internal const int MinSupportedMajor = 4;
        internal const int MaxSupportedMajor = 5;
        internal const string SupportedRangeText = "Blender 4.2 through 5.x";
        private static readonly Regex VersionPattern = new Regex(@"Blender\s+(\d+)\.(\d+)(?:\.(\d+))?", RegexOptions.CultureInvariant);
        private static readonly string[] IsolationEnvironmentKeys = { "BLENDER_USER_CONFIG", "BLENDER_USER_SCRIPTS", "BLENDER_USER_DATA", "BLENDER_USER_EXTENSIONS", "BLENDER_USER_DATAFILES" };

        internal static IBlenderProcessRunner Runner = SystemBlenderProcessRunner.Instance;
        internal static Func<IReadOnlyList<string>> AutoDetectCandidates = DefaultAutoDetectCandidates;
        private static readonly object StatusCacheLock = new object();
        private static BlenderToolStatus cachedStatus;
        private static string cachedConfiguredPath;
        private static IBlenderProcessRunner cachedRunner;
        private static Func<IReadOnlyList<string>> cachedAutoDetect;

        internal static string DefaultJobRoot => Path.Combine(Path.GetDirectoryName(UnityEngine.Application.dataPath), "Library/AssetExplorer/Blender");

        internal static void InvalidateStatusCache()
        {
            lock (StatusCacheLock)
            {
                cachedStatus = null;
                cachedConfiguredPath = null;
                cachedRunner = null;
                cachedAutoDetect = null;
            }
        }

        internal static BlenderToolStatus GetStatus(CancellationToken ct = default(CancellationToken))
        {
            string configured = ExplorerSettings.instance.BlenderExecutablePath;
            lock (StatusCacheLock)
            {
                if (cachedStatus != null && cachedConfiguredPath == configured && ReferenceEquals(cachedRunner, Runner) && ReferenceEquals(cachedAutoDetect, AutoDetectCandidates))
                    return cachedStatus;
            }
            var status = Probe(configured, ct);
            lock (StatusCacheLock)
            {
                if (!ct.IsCancellationRequested)
                {
                    cachedStatus = status;
                    cachedConfiguredPath = configured;
                    cachedRunner = Runner;
                    cachedAutoDetect = AutoDetectCandidates;
                }
            }
            return status;
        }

        internal static BlenderToolStatus Probe(string configuredPath, CancellationToken ct = default(CancellationToken), string jobRoot = null)
        {
            ct.ThrowIfCancellationRequested();
            string configured = (configuredPath ?? "").Trim();
            if (configured.Length > 0)
            {
                string validationError = ValidateExecutablePath(configured, out string fullPath);
                if (validationError != null) return Blocked("", validationError);
                return ProbeExecutable(fullPath, jobRoot, ct);
            }
            var candidates = AutoDetectCandidates != null ? AutoDetectCandidates() : Array.Empty<string>();
            BlenderToolStatus last = null;
            foreach (string candidate in candidates)
            {
                ct.ThrowIfCancellationRequested();
                if (string.IsNullOrWhiteSpace(candidate)) continue;
                string validationError = ValidateExecutablePath(candidate, out string fullPath);
                if (validationError != null) { last = Blocked("", validationError); continue; }
                var status = ProbeExecutable(fullPath, jobRoot, ct);
                if (status.Available) return status;
                last = status;
            }
            if (last != null) return last;
            return Blocked("", "Blender was not found. Install " + SupportedRangeText + " or set the Blender executable path in Provider settings.");
        }

        internal static string Describe(BlenderToolStatus status)
        {
            if (status == null) return "Blender status unknown.";
            if (!status.Available) return "Blender unavailable: " + status.BlockReason;
            return "Blender " + status.Version + " detected at " + status.ExecutablePath;
        }

        private static BlenderToolStatus Blocked(string executable, string reason)
        {
            return new BlenderToolStatus { Available = false, ExecutablePath = executable, BlockReason = reason };
        }

        private static string ValidateExecutablePath(string path, out string fullPath)
        {
            fullPath = "";
            if (string.IsNullOrWhiteSpace(path)) return "Blender executable path is empty.";
            foreach (char c in path) if (c == '\0' || char.IsControl(c)) return "Blender executable path contains an invalid character.";
            try { fullPath = Path.GetFullPath(path); }
            catch (Exception error) { return "Blender executable path is invalid: " + error.Message; }
            if (Directory.Exists(fullPath)) return "Blender executable path points to a directory: " + fullPath;
            if (!File.Exists(fullPath)) return "Blender executable not found at '" + fullPath + "'. Set a valid Blender executable path in Provider settings.";
            return null;
        }

        private static BlenderToolStatus ProbeExecutable(string executablePath, string jobRoot, CancellationToken ct)
        {
            string job = null;
            try
            {
                job = CreateJobDirectory(jobRoot);
                PrepareJobDirectory(job);
                var request = new BlenderProcessRequest
                {
                    ExecutablePath = executablePath,
                    Arguments = new List<string> { "--version" },
                    TimeoutMilliseconds = VersionTimeoutMilliseconds,
                    MaxOutputBytes = DefaultMaxOutputBytes
                };
                ConfigureIsolation(request, job);
                BlenderProcessResult result;
                try { result = Runner.Run(request, ct); }
                catch (OperationCanceledException) { throw; }
                catch (TimeoutException) { return Blocked(executablePath, "Blender version check timed out after " + VersionTimeoutMilliseconds + " ms for '" + executablePath + "'."); }
                catch (InvalidDataException error) { return Blocked(executablePath, "Blender version check failed: " + error.Message); }
                catch (BlenderProcessException error) { return Blocked(executablePath, error.Message); }
                if (result.ExitCode != 0)
                {
                    string detail = string.IsNullOrWhiteSpace(result.StandardError) ? result.StandardOutput : result.StandardError;
                    detail = (detail ?? "").Trim();
                    if (detail.Length > 300) detail = detail.Substring(0, 300);
                    return Blocked(executablePath, "Blender version check exited with code " + result.ExitCode + (detail.Length > 0 ? ": " + detail : "."));
                }
                var match = VersionPattern.Match((result.StandardOutput ?? "") + "\n" + (result.StandardError ?? ""));
                if (!match.Success) return Blocked(executablePath, "Could not parse the Blender version from '" + executablePath + "' output: " + Truncate((result.StandardOutput ?? "").Trim(), 120));
                int major = int.Parse(match.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
                int minor = int.Parse(match.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture);
                int patch = match.Groups[3].Success ? int.Parse(match.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture) : 0;
                string version = major + "." + minor + "." + patch;
                if (!IsSupported(major, minor))
                    return Blocked(executablePath, "Blender " + version + " is unsupported; Asset Explorer requires " + SupportedRangeText + ". Install a supported version and configure it in Provider settings.");
                return new BlenderToolStatus { Available = true, ExecutablePath = executablePath, Version = version, Major = major, Minor = minor, Patch = patch };
            }
            finally
            {
                if (job != null)
                {
                    try { DeleteJobDirectory(job); } catch (Exception) { }
                }
            }
        }

        internal static bool IsSupported(int major, int minor)
        {
            if (major < MinSupportedMajor || major > MaxSupportedMajor) return false;
            return major > MinSupportedMajor || minor >= MinSupportedMinor;
        }

        internal static string CreateJobDirectory(string parentRoot = null)
        {
            string parent = string.IsNullOrWhiteSpace(parentRoot) ? DefaultJobRoot : Path.GetFullPath(parentRoot);
            BundleStager.CheckRoute(parent);
            Directory.CreateDirectory(parent);
            string job = Path.Combine(parent, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(job);
            return job;
        }

        internal static void PrepareJobDirectory(string jobDirectory)
        {
            Directory.CreateDirectory(jobDirectory);
            foreach (string name in new[] { "config", "scripts", "data", "work", "tmp" })
                Directory.CreateDirectory(Path.Combine(jobDirectory, name));
        }

        internal static void DeleteJobDirectory(string jobDirectory)
        {
            if (string.IsNullOrWhiteSpace(jobDirectory)) return;
            string full = Path.GetFullPath(jobDirectory);
            if (!Directory.Exists(full)) return;
            BundleStager.CheckRoute(full);
            DeleteDirectoryContents(full);
            Directory.Delete(full, false);
        }

        private static void DeleteDirectoryContents(string directory)
        {
            foreach (string entry in Directory.GetFileSystemEntries(directory))
            {
                var attributes = File.GetAttributes(entry);
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                {
                    if ((attributes & FileAttributes.Directory) != 0) Directory.Delete(entry, false);
                    else File.Delete(entry);
                }
                else if ((attributes & FileAttributes.Directory) != 0)
                {
                    DeleteDirectoryContents(entry);
                    Directory.Delete(entry, false);
                }
                else
                {
                    File.Delete(entry);
                }
            }
        }

        internal static string ResolveHelperScript(string fileName)
        {
            if (fileName != "blend_inspect.py" && fileName != "blend_export.py")
                throw new ArgumentException("Unknown Blender helper script: " + fileName, nameof(fileName));
            string packageRoot = null;
            try
            {
                var info = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(BlenderToolchain).Assembly);
                if (info != null) packageRoot = info.resolvedPath;
            }
            catch (Exception) { }
            if (string.IsNullOrWhiteSpace(packageRoot))
                throw new InvalidOperationException("Cannot resolve the Asset Explorer package path for Blender helper scripts.");
            string path = Path.GetFullPath(Path.Combine(packageRoot, "Editor", "Import", "Blender", fileName));
            if (!File.Exists(path)) throw new FileNotFoundException("Blender helper script is missing: " + fileName, path);
            return path;
        }

        internal static void ConfigureIsolation(BlenderProcessRequest request, string jobDirectory)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));
            PrepareJobDirectory(jobDirectory);
            string config = Path.Combine(jobDirectory, "config");
            string scripts = Path.Combine(jobDirectory, "scripts");
            string data = Path.Combine(jobDirectory, "data");
            string work = Path.Combine(jobDirectory, "work");
            string tmp = Path.Combine(jobDirectory, "tmp");
            request.Environment["BLENDER_USER_CONFIG"] = config;
            request.Environment["BLENDER_USER_SCRIPTS"] = scripts;
            request.Environment["BLENDER_USER_DATA"] = data;
            request.Environment["BLENDER_USER_EXTENSIONS"] = Path.Combine(jobDirectory, "extensions");
            request.Environment["BLENDER_USER_DATAFILES"] = Path.Combine(jobDirectory, "datafiles");
            request.Environment["TMP"] = tmp;
            request.Environment["TEMP"] = tmp;
            request.Environment["TMPDIR"] = tmp;
            request.WorkingDirectory = work;
        }

        internal static BlenderProcessRequest BuildScriptRequest(
            string executablePath,
            string scriptPath,
            IEnumerable<string> scriptArguments,
            string jobDirectory,
            int timeoutMilliseconds = DefaultScriptTimeoutMilliseconds,
            int maxOutputBytes = DefaultMaxOutputBytes)
        {
            if (string.IsNullOrWhiteSpace(executablePath)) throw new ArgumentException("Blender executable path is required.");
            if (string.IsNullOrWhiteSpace(scriptPath)) throw new ArgumentException("Blender script path is required.");
            string fullScript = Path.GetFullPath(scriptPath);
            if (!File.Exists(fullScript)) throw new FileNotFoundException("Blender helper script is missing.", fullScript);
            if (string.IsNullOrWhiteSpace(jobDirectory)) throw new ArgumentException("An owned Blender job directory is required.");
            var request = new BlenderProcessRequest
            {
                ExecutablePath = executablePath,
                Arguments = new List<string>
                {
                    "--background",
                    "--factory-startup",
                    "--disable-autoexec",
                    "--python-exit-code", "1",
                    "--python", fullScript,
                    "--"
                },
                TimeoutMilliseconds = timeoutMilliseconds,
                MaxOutputBytes = maxOutputBytes
            };
            if (scriptArguments != null)
            {
                foreach (string argument in scriptArguments) request.Arguments.Add(argument ?? "");
            }
            ConfigureIsolation(request, jobDirectory);
            return request;
        }

        internal static BlenderProcessResult RunScript(
            BlenderToolStatus status,
            string scriptPath,
            IEnumerable<string> scriptArguments,
            string jobDirectory,
            int timeoutMilliseconds = DefaultScriptTimeoutMilliseconds,
            CancellationToken ct = default(CancellationToken))
        {
            if (status == null) throw new ArgumentNullException(nameof(status));
            if (!status.Available) throw new BlenderProcessException(string.IsNullOrWhiteSpace(status.BlockReason) ? "Blender is unavailable." : status.BlockReason);
            var request = BuildScriptRequest(status.ExecutablePath, scriptPath, scriptArguments, jobDirectory, timeoutMilliseconds);
            var result = Runner.Run(request, ct);
            if (result.ExitCode != 0)
            {
                string detail = string.IsNullOrWhiteSpace(result.StandardError) ? result.StandardOutput : result.StandardError;
                detail = (detail ?? "").Trim();
                if (detail.Length > 2000) detail = detail.Substring(0, 2000);
                throw new BlenderProcessException("Blender script exited with code " + result.ExitCode + (detail.Length > 0 ? ": " + detail : "."));
            }
            return result;
        }

        internal static Task<BlenderProcessResult> RunScriptAsync(
            BlenderToolStatus status,
            string scriptPath,
            IEnumerable<string> scriptArguments,
            string jobDirectory,
            int timeoutMilliseconds = DefaultScriptTimeoutMilliseconds,
            CancellationToken ct = default(CancellationToken))
        {
            return Task.Run(() => RunScript(status, scriptPath, scriptArguments, jobDirectory, timeoutMilliseconds, ct), ct);
        }

        private static string Truncate(string text, int length)
        {
            if (string.IsNullOrEmpty(text)) return "";
            return text.Length <= length ? text : text.Substring(0, length);
        }

        private static IReadOnlyList<string> DefaultAutoDetectCandidates()
        {
            var candidates = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Action<string> add = path =>
            {
                if (string.IsNullOrWhiteSpace(path)) return;
                string full;
                try { full = Path.GetFullPath(path); } catch (Exception) { return; }
                if (seen.Add(full) && File.Exists(full)) candidates.Add(full);
            };
            if (RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
            {
                string executable = "blender.exe";
                foreach (string root in new[]
                {
                    Environment.GetEnvironmentVariable("ProgramFiles"),
                    Environment.GetEnvironmentVariable("ProgramW6432"),
                    Environment.GetEnvironmentVariable("ProgramFiles(x86)")
                })
                {
                    if (string.IsNullOrWhiteSpace(root)) continue;
                    string foundation = Path.Combine(root, "Blender Foundation");
                    try
                    {
                        if (!Directory.Exists(foundation)) continue;
                        foreach (string directory in Directory.GetDirectories(foundation, "Blender *").OrderByDescending(ParseDirectoryVersion).ThenByDescending(p => p, StringComparer.OrdinalIgnoreCase))
                            add(Path.Combine(directory, executable));
                    }
                    catch (Exception) { }
                }
                add(FindOnPath(executable));
            }
            else
            {
                string executable = "blender";
                add("/Applications/Blender.app/Contents/MacOS/Blender");
                add("/usr/bin/blender");
                add("/usr/local/bin/blender");
                add(FindOnPath(executable));
            }
            return candidates;
        }

        private static string ParseDirectoryVersion(string path)
        {
            string name = Path.GetFileName(path ?? "");
            var match = Regex.Match(name, @"(\d+)(?:\.(\d+))?(?:\.(\d+))?");
            if (!match.Success) return "0";
            return (match.Groups[1].Value.PadLeft(4, '0')) + "." + (match.Groups[2].Success ? match.Groups[2].Value.PadLeft(4, '0') : "0000") + "." +
                (match.Groups[3].Success ? match.Groups[3].Value.PadLeft(4, '0') : "0000");
        }

        private static string FindOnPath(string executable)
        {
            string path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string entry in path.Split(Path.PathSeparator))
            {
                if (string.IsNullOrWhiteSpace(entry)) continue;
                try
                {
                    string candidate = Path.Combine(entry.Trim().Trim('"'), executable);
                    if (File.Exists(candidate)) return candidate;
                }
                catch (Exception) { }
            }
            return null;
        }
    }
}
