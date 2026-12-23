using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlendDependencyResolverTests
    {
        private string root;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;

        [Serializable]
        private sealed class InspectReport
        {
            public int schemaVersion;
            public string blenderVersion;
            public LibraryEntry[] libraries;
            public TextEntry[] texts;
            public MediaEntry[] externalMedia;
            public ImageEntry[] images;
        }

        [Serializable]
        private sealed class LibraryEntry
        {
            public string filepathRaw;
            public string filepathResolved;
        }

        [Serializable]
        private sealed class TextEntry
        {
            public string name;
            public bool useModule;
            public bool inMemory;
        }

        [Serializable]
        private sealed class MediaEntry
        {
            public string kind;
            public string name;
            public string filepathRaw;
            public string filepathResolved;
        }

        [Serializable]
        private sealed class ImageEntry
        {
            public string name;
            public string kind;
            public string source;
            public string filepathRaw;
            public string filepathResolved;
            public bool exists;
            public string fileFormat;
            public int width;
            public int height;
        }

        [Serializable]
        private sealed class RealEvidence
        {
            public string blenderExecutable;
            public string blenderVersion;
            public string scriptPath;
            public string scriptSha256;
            public string packedFixturePath;
            public string packedFixtureSha256;
            public string externalFixturePath;
            public string externalFixtureSha256;
            public string externalTexturePath;
            public string externalTextureSha256;
            public InspectReport packedInspection;
            public InspectReport externalInspection;
        }

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlendResolver_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
        }

        [TearDown]
        public void TearDown()
        {
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            if (Directory.Exists(root)) ForceDelete(root);
        }

        private static string FixtureDirectory()
        {
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
            return Path.Combine(package, "Tests/Editor/Fixtures/blender");
        }

        private string DummyScript()
        {
            string script = Path.Combine(root, "blend_inspect.py");
            File.WriteAllText(script, "# unit-test helper stand-in");
            return script;
        }

        private static BlenderToolStatus FakeStatus()
        {
            return new BlenderToolStatus { Available = true, ExecutablePath = "C:/fake/blender.exe", Version = "5.2.3", Major = 5, Minor = 2, Patch = 3 };
        }

        private string WriteBlend(string relative)
        {
            string path = Path.Combine(root, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllBytes(path, new byte[] { 0x42, 0x4c, 0x45, 0x4e, 0x44, 0x52 });
            return path;
        }

        private string WriteFile(string relative, byte[] bytes)
        {
            string path = Path.Combine(root, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllBytes(path, bytes);
            return path;
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static string WorkspaceEvidencePath(string name)
        {
            string workspace = Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
            string directory = Path.Combine(workspace, "TestResults");
            Directory.CreateDirectory(directory);
            return Path.Combine(directory, name);
        }

        [Test]
        public void RealBlenderInspectionReportsPackedAndExternalReferencesWithoutMutatingBlend()
        {
            string fixtureDir = FixtureDirectory();
            string packedBlend = Path.Combine(fixtureDir, "basic-textured.blend");
            string externalBlend = Path.Combine(fixtureDir, "external-textured/external-textured.blend");
            string externalTexture = Path.Combine(fixtureDir, "external-textured/textures/base_color.png");
            Assert.That(File.Exists(packedBlend), Is.True, "Packed .blend fixture is missing.");
            Assert.That(File.Exists(externalBlend), Is.True, "External .blend fixture is missing.");
            BlenderToolchain.Runner = SystemBlenderProcessRunner.Instance;
            var status = BlenderToolchain.Probe("", CancellationToken.None);
            if (!status.Available) Assert.Ignore("Real Blender is not installed on this machine: " + status.BlockReason);
            string script = BlenderToolchain.ResolveHelperScript(BlendDependencyResolver.InspectScriptName);
            string packedHashBefore = Sha256File(packedBlend);
            string externalHashBefore = Sha256File(externalBlend);
            string job = BlenderToolchain.CreateJobDirectory(root);
            try
            {
                string packedOut = Path.Combine(job, "packed.json");
                string externalOut = Path.Combine(job, "external.json");
                BlenderToolchain.RunScript(status, script, new[] { "--blend", packedBlend, "--out", packedOut }, job, 60000, CancellationToken.None);
                BlenderToolchain.RunScript(status, script, new[] { "--blend", externalBlend, "--out", externalOut }, job, 60000, CancellationToken.None);
                var packed = JsonUtility.FromJson<InspectReport>(File.ReadAllText(packedOut));
                var external = JsonUtility.FromJson<InspectReport>(File.ReadAllText(externalOut));
                Assert.That(packed.blenderVersion, Does.StartWith(status.Version));
                Assert.That(packed.libraries, Is.Not.Null.And.Empty);
                Assert.That(packed.texts, Is.Not.Null.And.Empty);
                Assert.That(packed.images, Has.Length.EqualTo(3));
                Assert.That(packed.images.All(image => image.kind == "packed"), Is.True);
                Assert.That(packed.images.Select(image => image.name), Is.EquivalentTo(new[] { "base_color.png", "normal_map.png", "metallic_smoothness.png" }));
                Assert.That(external.images, Has.Length.EqualTo(1));
                Assert.That(external.images[0].kind, Is.EqualTo("external"));
                Assert.That(external.images[0].exists, Is.True);
                Assert.That(external.images[0].filepathResolved, Is.EqualTo(Path.GetFullPath(externalTexture)));
                Assert.That(Sha256File(packedBlend), Is.EqualTo(packedHashBefore), "Inspection must not modify the source .blend.");
                Assert.That(Sha256File(externalBlend), Is.EqualTo(externalHashBefore), "Inspection must not modify the source .blend.");
                var evidence = new RealEvidence
                {
                    blenderExecutable = status.ExecutablePath,
                    blenderVersion = status.Version,
                    scriptPath = script,
                    scriptSha256 = Sha256File(script),
                    packedFixturePath = packedBlend,
                    packedFixtureSha256 = packedHashBefore,
                    externalFixturePath = externalBlend,
                    externalFixtureSha256 = externalHashBefore,
                    externalTexturePath = externalTexture,
                    externalTextureSha256 = Sha256File(externalTexture),
                    packedInspection = packed,
                    externalInspection = external
                };
                File.WriteAllText(WorkspaceEvidencePath("blender-b03-real-evidence.json"), JsonUtility.ToJson(evidence, true), new UTF8Encoding(false));
            }
            finally
            {
                BlenderToolchain.DeleteJobDirectory(job);
            }
        }

        [Test]
        public async Task PackedInspectionYieldsSingleFilePlan()
        {
            string blend = WriteBlend("packed/model.blend");
            string script = DummyScript();
            var runner = new InspectRunner(blendPath => Report(blendPath, new ImageEntry[0]));
            BlenderToolchain.Runner = runner;
            var plan = await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, Path.Combine(root, "jobs"));
            Assert.That(plan.Files.Count, Is.EqualTo(1));
            Assert.That(plan.Files[0].RelativePath, Is.EqualTo("model.blend"));
            Assert.That(plan.Files[0].LocalPath, Is.EqualTo(Path.GetFullPath(blend)));
            Assert.That(runner.RequestCount, Is.EqualTo(1));
            Assert.That(Directory.Exists(Path.Combine(root, "jobs")) ? Directory.GetDirectories(Path.Combine(root, "jobs")).Length : 0, Is.EqualTo(0));
        }

        [Test]
        public async Task ExternalReferencesWithinBlendDirectoryPreserveRelativeLayoutForStaging()
        {
            string blend = WriteBlend("local/model.blend");
            string baseColor = WriteFile("local/textures/base_color.png", new byte[] { 1, 2, 3, 4 });
            string normal = WriteFile("local/nested/normal.jpg", new byte[] { 5, 6, 7 });
            string script = DummyScript();
            string beforeBlend = Sha256File(blend);
            string beforeBase = Sha256File(baseColor);
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[]
            {
                External("base_color.png", "//textures\\base_color.png", baseColor),
                External("normal.jpg", "//nested/normal.jpg", normal)
            }));
            var plan = await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, Path.Combine(root, "jobs"));
            Assert.That(plan.Files.Count, Is.EqualTo(3));
            Assert.That(plan.Files[0].RelativePath, Is.EqualTo("model.blend"));
            Assert.That(plan.Files.Select(f => f.RelativePath), Is.EquivalentTo(new[] { "model.blend", "textures/base_color.png", "nested/normal.jpg" }));
            Assert.That(plan.Files.First(f => f.RelativePath == "textures/base_color.png").SizeBytes, Is.EqualTo(4));
            using (var staged = await BundleStager.StageAsync(plan, Path.Combine(root, "stage"), CancellationToken.None))
            {
                Assert.That(File.ReadAllBytes(Path.Combine(staged.DirectoryPath, "textures/base_color.png")), Is.EqualTo(new byte[] { 1, 2, 3, 4 }));
                Assert.That(File.ReadAllBytes(Path.Combine(staged.DirectoryPath, "nested/normal.jpg")), Is.EqualTo(new byte[] { 5, 6, 7 }));
            }
            Assert.That(Sha256File(blend), Is.EqualTo(beforeBlend));
            Assert.That(Sha256File(baseColor), Is.EqualTo(beforeBase));
        }

        [Test]
        public void MissingEscapingUnsupportedAndLinkedReferencesFailWithActionableMessages()
        {
            string blend = WriteBlend("policy/model.blend");
            string script = DummyScript();
            string jobs = Path.Combine(root, "jobs");
            string missingPath = Path.Combine(root, "policy/missing.png");
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("missing.png", "//missing.png", missingPath) }));
            var missing = Assert.ThrowsAsync<FileNotFoundException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(missing.Message, Does.Contain("missing").And.Contain("missing.png"));

            string outside = WriteFile("outside.png", new byte[] { 1 });
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("outside.png", "../outside.png", outside) }));
            var escaping = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(escaping.Message, Does.Contain("escapes"));

            string bmp = WriteFile("policy/texture.bmp", new byte[] { 1 });
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("texture.bmp", "//texture.bmp", bmp) }));
            var unsupported = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(unsupported.Message, Does.Contain("Unsupported image reference"));

            string link = Path.Combine(root, "policy/linked");
            string real = Path.Combine(root, "policy/real");
            Directory.CreateDirectory(real);
            string linkedTexture = WriteFile("policy/real/texture.png", new byte[] { 2 });
            CreateJunction(link, real);
            try
            {
                string throughLink = Path.Combine(link, "texture.png");
                BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("texture.png", "//linked/texture.png", throughLink) }));
                Assert.ThrowsAsync<IOException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
                Assert.That(File.Exists(linkedTexture), Is.True);
            }
            finally
            {
                if (Directory.Exists(link) && (File.GetAttributes(link) & FileAttributes.ReparsePoint) != 0) Directory.Delete(link);
            }

            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new ImageEntry[0], libraries: new[] { new LibraryEntry { filepathRaw = "//linked.blend" } }));
            var library = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(library.Message, Does.Contain("External linked .blend libraries"));

            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new ImageEntry[0], texts: new[] { new TextEntry { name = "EmbeddedScript" } }));
            var text = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(text.Message, Does.Contain("Embedded text/script"));

            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new ImageEntry[0], externalMedia: new[] { new MediaEntry { kind = "sound", filepathRaw = "//voice.wav" } }));
            var media = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(media.Message, Does.Contain("Unsupported external sound"));

            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { new ImageEntry { name = "weird", kind = "unsupported", source = "TILED" } }));
            var kind = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(kind.Message, Does.Contain("Unsupported image reference"));

            Assert.That(Directory.Exists(jobs) ? Directory.GetDirectories(jobs).Length : 0, Is.EqualTo(0), "Failed inspections must clean their job directory.");
        }

        [Test]
        public void MalformedReportAndOversizedReportFail()
        {
            string blend = WriteBlend("malformed/model.blend");
            string script = DummyScript();
            string jobs = Path.Combine(root, "jobs");
            BlenderToolchain.Runner = new InspectRunner(blendPath => "{not-json");
            Assert.ThrowsAsync<InvalidDataException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            BlenderToolchain.Runner = new InspectRunner(blendPath => "{\"schemaVersion\":1,\"blenderVersion\":\"5.2.3\"}");
            Assert.ThrowsAsync<InvalidDataException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            BlenderToolchain.Runner = new InspectRunner(blendPath => new string(' ', BlendDependencyResolver.MaxInspectBytes + 1));
            Assert.ThrowsAsync<InvalidDataException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
        }

        [Test]
        public void FileCountAndAggregateSizeBoundsAreEnforced()
        {
            string blend = WriteBlend("bounds/model.blend");
            string script = DummyScript();
            string jobs = Path.Combine(root, "jobs");
            var images = new List<ImageEntry>();
            for (int i = 0; i < 64; i++)
            {
                string file = WriteFile("bounds/textures/t" + i + ".png", new byte[] { 1 });
                images.Add(External("t" + i + ".png", "//textures/t" + i + ".png", file));
            }
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, images.ToArray()));
            var countError = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(countError.Message, Does.Contain("Too many dependency files"));

            string big = Path.Combine(root, "bounds/textures/big.png");
            using (var file = File.Create(big)) file.SetLength(ImportPlan.MaxBundleBytes + 1);
            BlenderToolchain.Runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("big.png", "//textures/big.png", big) }));
            var sizeError = Assert.ThrowsAsync<ArgumentException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, CancellationToken.None, jobs).ConfigureAwait(false));
            Assert.That(sizeError.Message, Does.Contain("exceeds limit"));
        }

        [Test]
        public void CancellationCleansOwnedInspectionJob()
        {
            string blend = WriteBlend("cancel/model.blend");
            string script = DummyScript();
            string jobs = Path.Combine(root, "jobs");
            using (var cts = new CancellationTokenSource())
            {
                cts.Cancel();
                Assert.CatchAsync<OperationCanceledException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, cts.Token, jobs).ConfigureAwait(false));
            }
            Assert.That(Directory.Exists(jobs) ? Directory.GetDirectories(jobs).Length : 0, Is.EqualTo(0));

            using (var cts = new CancellationTokenSource())
            {
                BlenderToolchain.Runner = new DelegatingRunner(request =>
                {
                    cts.Cancel();
                    throw new OperationCanceledException(cts.Token);
                });
                Assert.CatchAsync<OperationCanceledException>(async () => await BlendDependencyResolver.ResolveAsync(blend, FakeStatus(), script, cts.Token, jobs).ConfigureAwait(false));
            }
            Assert.That(Directory.Exists(jobs) ? Directory.GetDirectories(jobs).Length : 0, Is.EqualTo(0));
        }

        [Test]
        public async Task PrepareDiscoversOnlyUndeclaredLocalBlendAndNeverScansForDeclaredBlend()
        {
            string previousPath = ExplorerSettings.instance.BlenderExecutablePath;
            string fakeExe = Path.Combine(root, "fake-blender.exe");
            File.WriteAllBytes(fakeExe, new byte[] { 0 });
            string blend = WriteBlend("discover/model.blend");
            string texture = WriteFile("discover/textures/base_color.png", new byte[] { 9, 8, 7 });
            try
            {
                ExplorerSettings.instance.BlenderExecutablePath = fakeExe;
                BlenderToolchain.InvalidateStatusCache();
                var runner = new InspectRunner(blendPath => Report(blendPath, new[] { External("base_color.png", "//textures/base_color.png", texture) }), "Blender 5.2.3 LTS\n");
                BlenderToolchain.Runner = runner;
                var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend", Name = "Discovered" };
                var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = blend };
                asset.Variants.Add(variant);
                var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
                Assert.That(runner.RequestCount, Is.EqualTo(1));
                Assert.That(prepared.Plan.Files.Count, Is.EqualTo(2));
                Assert.That(prepared.Plan.Files.Select(f => f.RelativePath), Is.EquivalentTo(new[] { "model.blend", "textures/base_color.png" }));
                Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);
                string textureHash = Sha256File(texture);

                var declared = new AssetVariant { Id = "declared", Format = "blend", LocalPath = blend, PrimaryPath = "model.blend", HasDependencies = true };
                declared.Dependencies.Add(new ImportFile { RelativePath = "textures/declared.png", LocalPath = texture });
                var declaredAsset = new CatalogAsset { ProviderId = "local", AssetId = "declared", Name = "Declared" };
                declaredAsset.Variants.Add(declared);
                var declaredPrepared = await AssetImportService.PrepareAsync(declaredAsset, declared, CancellationToken.None);
                Assert.That(runner.RequestCount, Is.EqualTo(1), "Declared/hosted .blend preparation must not run local discovery.");
                Assert.That(declaredPrepared.Plan.Files.Select(f => f.RelativePath), Is.EquivalentTo(new[] { "model.blend", "textures/declared.png" }));
                Assert.That(Sha256File(texture), Is.EqualTo(textureHash));
            }
            finally
            {
                ExplorerSettings.instance.BlenderExecutablePath = previousPath;
                BlenderToolchain.InvalidateStatusCache();
            }
        }

        private static void CreateJunction(string link, string target)
        {
            var start = new ProcessStartInfo("powershell.exe")
            {
                Arguments = "-NoProfile -NonInteractive -Command \"New-Item -ItemType Junction -Path '" + link.Replace("'", "''") + "' -Target '" + target.Replace("'", "''") + "' | Out-Null\"",
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var process = Process.Start(start))
            {
                Assert.That(process.WaitForExit(10000), Is.True, "Junction creation timed out.");
                Assert.That(process.ExitCode, Is.Zero, "A capable Windows reparse-point run is required.");
            }
        }

        private static void ForceDelete(string directory)
        {
            try
            {
                foreach (string entry in Directory.GetFileSystemEntries(directory, "*", SearchOption.AllDirectories))
                {
                    if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0 && Directory.Exists(entry)) Directory.Delete(entry);
                }
                Directory.Delete(directory, true);
            }
            catch (Exception) { }
        }

        private static string Report(string blendPath, ImageEntry[] images, LibraryEntry[] libraries = null, TextEntry[] texts = null, MediaEntry[] externalMedia = null)
        {
            var report = new InspectReport
            {
                schemaVersion = 1,
                blenderVersion = "5.2.3 LTS",
                libraries = libraries ?? new LibraryEntry[0],
                texts = texts ?? new TextEntry[0],
                externalMedia = externalMedia ?? new MediaEntry[0],
                images = images
            };
            return JsonUtility.ToJson(report);
        }

        private static ImageEntry External(string name, string raw, string resolved)
        {
            return new ImageEntry
            {
                name = name,
                kind = "external",
                source = "FILE",
                filepathRaw = raw,
                filepathResolved = resolved,
                exists = File.Exists(resolved),
                fileFormat = "PNG"
            };
        }

        private sealed class InspectRunner : IBlenderProcessRunner
        {
            private readonly Func<string, string> reportFactory;
            private readonly string versionOutput;
            internal int RequestCount;
            internal InspectRunner(Func<string, string> reportFactory, string versionOutput = "Blender 5.2.3 LTS\n")
            {
                this.reportFactory = reportFactory;
                this.versionOutput = versionOutput;
            }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
            {
                if (request.Arguments.Contains("--version"))
                    return new BlenderProcessResult { ExitCode = 0, StandardOutput = versionOutput };
                RequestCount++;
                string blend = ArgumentAfter(request.Arguments, "--blend");
                string output = ArgumentAfter(request.Arguments, "--out");
                File.WriteAllText(output, reportFactory(blend), new UTF8Encoding(false));
                return new BlenderProcessResult { ExitCode = 0, StandardOutput = "" };
            }
            private static string ArgumentAfter(List<string> arguments, string name)
            {
                int index = arguments.IndexOf(name);
                if (index < 0 || index + 1 >= arguments.Count) throw new InvalidOperationException("Missing argument: " + name);
                return arguments[index + 1];
            }
        }

        private sealed class DelegatingRunner : IBlenderProcessRunner
        {
            private readonly Func<BlenderProcessRequest, BlenderProcessResult> handler;
            internal DelegatingRunner(Func<BlenderProcessRequest, BlenderProcessResult> handler) { this.handler = handler; }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct) => handler(request);
        }
    }
}
