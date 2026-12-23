using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlendImportWorkflowTests
    {
        private string root;
        private string destination;
        private string records;
        private string previousBlenderPath;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;
        private bool previousRemote;

        [Serializable]
        private sealed class ProvenanceList
        {
            public ProvenanceRecord[] items;
        }

        [Serializable]
        private sealed class ProvenanceRecord
        {
            public string GlobalId;
            public string VariantId;
            public string AssetPath;
            public string SourceUrl;
            public string License;
            public string Sha256;
            public string ImportedUtc;
            public string JobId;
            public ProvenanceFile[] Files;
            public ProvenanceConversion Conversion;
        }

        [Serializable]
        private sealed class ProvenanceFile
        {
            public string RelativePath;
            public string AssetPath;
            public string Source;
            public long SizeBytes;
            public string Sha256;
            public string Md5;
        }

        [Serializable]
        private sealed class ProvenanceConversion
        {
            public string SourceFormat;
            public string SourceRelativePath;
            public string SourceSha256;
            public long SourceSizeBytes;
            public string SourceMd5;
            public string BlenderVersion;
            public string ExporterProfile;
            public string ExporterVersion;
            public string ExporterScript;
            public string ExporterScriptSha256;
            public ProvenanceConversionOutput[] Outputs;
            public ProvenanceConversionMaterial[] Materials;
        }

        [Serializable]
        private sealed class ProvenanceConversionOutput
        {
            public string RelativePath;
            public string AssetPath;
            public string Kind;
            public long SizeBytes;
            public string Sha256;
        }

        [Serializable]
        private sealed class ProvenanceConversionMaterial
        {
            public string Name;
            public ProvenanceMaps Maps;
        }

        [Serializable]
        private sealed class ProvenanceMaps
        {
            public string baseColor;
            public string normal;
            public string metallicSmoothness;
            public string occlusion;
        }

        [Serializable]
        private sealed class PackedWorkflowEvidence
        {
            public string blenderExecutable;
            public string blenderVersion;
            public string scriptSha256;
            public string sourceBlend;
            public string sourceSha256;
            public string fixtureSha256;
            public string[] importedPaths;
            public string[] importedFolders;
            public float[] bounds;
            public string provenance;
        }

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlendWorkflow_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusBlendWorkflow_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            records = Path.Combine(root, "imports.json");
            previousBlenderPath = ExplorerSettings.instance.BlenderExecutablePath;
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
            previousRemote = ExplorerSettings.instance.AllowRemoteImports;
            BlenderToolchain.InvalidateStatusCache();
        }

        [TearDown]
        public void TearDown()
        {
            ExplorerSettings.instance.BlenderExecutablePath = previousBlenderPath;
            ExplorerSettings.instance.AllowRemoteImports = previousRemote;
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            BlenderToolchain.InvalidateStatusCache();
            AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root)) ForceDelete(root);
        }

        private static string FixtureFile(params string[] parts)
        {
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
            return Path.Combine(new[] { package, "Tests/Editor/Fixtures/blender" }.Concat(parts).ToArray());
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

        private static void ForceDelete(string directory)
        {
            try
            {
                foreach (string entry in Directory.GetFileSystemEntries(directory, "*", SearchOption.AllDirectories).OrderByDescending(path => path.Length))
                {
                    if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0 && Directory.Exists(entry)) Directory.Delete(entry);
                }
                Directory.Delete(directory, true);
            }
            catch (Exception) { }
        }

        private static BlenderToolStatus RequireRealBlender()
        {
            BlenderToolchain.Runner = SystemBlenderProcessRunner.Instance;
            var status = BlenderToolchain.Probe("", CancellationToken.None);
            if (!status.Available) Assert.Ignore("Real Blender is not installed on this machine: " + status.BlockReason);
            return status;
        }

        private string CopyPackedSource(out string blendPath)
        {
            string sourceDir = Path.Combine(root, "source-packed");
            Directory.CreateDirectory(sourceDir);
            blendPath = Path.Combine(sourceDir, "basic-textured.blend");
            File.Copy(FixtureFile("basic-textured.blend"), blendPath);
            return blendPath;
        }

        private string CopyExternalSource(out string blendPath, out string texturePath)
        {
            string sourceDir = Path.Combine(root, "source-external");
            Directory.CreateDirectory(Path.Combine(sourceDir, "textures"));
            blendPath = Path.Combine(sourceDir, "external-textured.blend");
            texturePath = Path.Combine(sourceDir, "textures/base_color.png");
            File.Copy(FixtureFile("external-textured", "external-textured.blend"), blendPath);
            File.Copy(FixtureFile("external-textured", "textures", "base_color.png"), texturePath);
            return blendPath;
        }

        private sealed class RecordingProgress : IProgress<BundleStageProgress>
        {
            internal readonly List<BundleStageProgress> Events = new List<BundleStageProgress>();
            public void Report(BundleStageProgress value) { Events.Add(value); }
        }

        private static bool AnyBlendUnder(string assetFolder)
        {
            string full = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Application.dataPath), assetFolder));
            if (!Directory.Exists(full)) return false;
            return Directory.EnumerateFiles(full, "*.blend", SearchOption.AllDirectories).Any();
        }

        [Test]
        [Category("RealBlender")]
        public async Task RealBlenderPackedBlendImportsTwiceWithProvenanceAndNoRawBlendInAssets()
        {
            string fixture = FixtureFile("basic-textured.blend");
            string fixtureHash = Sha256File(fixture);
            string sourceBlend = CopyPackedSource(out _);
            string sourceHash = Sha256File(sourceBlend);
            string sourcePath = sourceBlend;
            var status = RequireRealBlender();
            ExplorerSettings.instance.BlenderExecutablePath = "";
            BlenderToolchain.InvalidateStatusCache();
            string script = BlenderToolchain.ResolveHelperScript("blend_export.py");
            string scriptSha = Sha256File(script);
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-workflow", Name = "BlendWorkflow", LicenseId = "unknown" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            asset.Variants.Add(variant);
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            Assert.That(prepared.Plan.Files.Count, Is.EqualTo(1), "Packed fixture must resolve as a single-file plan.");
            Assert.That(prepared.Plan.Files[0].RelativePath, Is.EqualTo("basic-textured.blend"));
            Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);

            var progress = new RecordingProgress();
            string first;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None, progress))
            {
                Assert.That(progress.Events.Any(evt => evt.Phase == "Converting"), Is.True, "Conversion progress must be reported.");
                Assert.That(staged.Conversion, Is.Not.Null);
                Assert.That(staged.Bundle.Files.Count, Is.EqualTo(4));
                Assert.That(staged.Bundle.Files.All(file => !file.Source.RelativePath.EndsWith(".blend", StringComparison.OrdinalIgnoreCase)), Is.True);
                Assert.That(staged.Sha256, Is.EqualTo(staged.Bundle.Files[0].Sha256));
                first = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(records));
            }
            Assert.That(File.Exists(sourcePath), Is.True, "Original source .blend must remain in place.");
            Assert.That(Sha256File(sourcePath), Is.EqualTo(sourceHash), "Original source .blend bytes must remain unchanged after import.");
            Assert.That(Sha256File(fixture), Is.EqualTo(fixtureHash));
            string firstFolder = Path.GetDirectoryName(first).Replace('\\', '/');
            Assert.That(first.EndsWith(".fbx"), Is.True);
            Assert.That(firstFolder.StartsWith(destination + "/"), Is.True);
            Assert.That(AnyBlendUnder(destination), Is.False, "No raw .blend may be published under Assets.");
            Assert.That(new DirectoryInfo(firstFolder).Name.Contains("_"), Is.True);
            Assert.That(File.Exists(firstFolder + "/textures/FixtureMaterial_baseColor.png"), Is.True);
            Assert.That(File.Exists(firstFolder + "/textures/FixtureMaterial_normal.png"), Is.True);
            Assert.That(File.Exists(firstFolder + "/textures/FixtureMaterial_metallicSmoothness.png"), Is.True);
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(first);
            Assert.That(model, Is.Not.Null);
            var bounds = model.GetComponentInChildren<Renderer>().bounds;
            Assert.That(bounds.size.x, Is.EqualTo(2f).Within(0.05f), "Converted X dimension must preserve Blender scale.");
            Assert.That(bounds.size.y, Is.EqualTo(0.5f).Within(0.05f), "Blender Z-up must convert to Unity Y-up.");
            Assert.That(bounds.size.z, Is.EqualTo(1f).Within(0.05f), "Converted Z dimension must preserve Blender Y scale.");

            var progress2 = new RecordingProgress();
            string second;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None, progress2))
                second = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(records));
            Assert.That(second, Is.Not.EqualTo(first));
            string secondFolder = Path.GetDirectoryName(second).Replace('\\', '/');
            Assert.That(secondFolder, Is.Not.EqualTo(firstFolder));
            Assert.That(File.Exists(first), Is.True);
            Assert.That(File.Exists(second), Is.True);
            Assert.That(AnyBlendUnder(destination), Is.False);
            Assert.That(Sha256File(sourceBlend), Is.EqualTo(sourceHash));
            Assert.That(Sha256File(fixture), Is.EqualTo(fixtureHash));

            var parsed = JsonUtility.FromJson<ProvenanceList>("{\"items\":" + File.ReadAllText(records) + "}");
            Assert.That(parsed.items, Has.Length.EqualTo(2));
            AssertProvenance(parsed.items[0], first, firstFolder, asset, variant, sourcePath, sourceHash, status, scriptSha);
            AssertProvenance(parsed.items[1], second, secondFolder, asset, variant, sourcePath, sourceHash, status, scriptSha);

            var evidence = new PackedWorkflowEvidence
            {
                blenderExecutable = status.ExecutablePath,
                blenderVersion = status.Version,
                scriptSha256 = scriptSha,
                sourceBlend = sourcePath,
                sourceSha256 = sourceHash,
                fixtureSha256 = fixtureHash,
                importedPaths = new[] { first, second },
                importedFolders = new[] { firstFolder, secondFolder },
                bounds = new[] { bounds.size.x, bounds.size.y, bounds.size.z },
                provenance = File.ReadAllText(records)
            };
            File.WriteAllText(WorkspaceEvidencePath("blender-b06-packed-workflow-evidence.json"), JsonUtility.ToJson(evidence, true), new UTF8Encoding(false));
        }

        private void AssertProvenance(ProvenanceRecord record, string imported, string importedFolder, CatalogAsset asset, AssetVariant variant, string sourcePath, string sourceHash, BlenderToolStatus status, string scriptSha)
        {
            Assert.That(record.GlobalId, Is.EqualTo(asset.GlobalId));
            Assert.That(record.VariantId, Is.EqualTo("original"));
            Assert.That(record.AssetPath, Is.EqualTo(imported));
            Assert.That(record.SourceUrl, Is.EqualTo(sourcePath));
            Assert.That(record.Sha256, Is.EqualTo(Sha256File(Path.Combine(Path.GetDirectoryName(Application.dataPath), imported))));
            Assert.That(record.Files, Has.Length.EqualTo(4));
            Assert.That(record.Files[0].RelativePath, Is.EqualTo("basic-textured.fbx"));
            Assert.That(record.Files[0].AssetPath, Is.EqualTo(imported));
            Assert.That(record.Files[0].Source, Is.EqualTo(sourcePath));
            Assert.That(record.Files[0].Md5, Is.Empty);
            Assert.That(record.Files.Select(file => file.RelativePath), Is.EquivalentTo(new[]
            {
                "basic-textured.fbx",
                "textures/FixtureMaterial_baseColor.png",
                "textures/FixtureMaterial_normal.png",
                "textures/FixtureMaterial_metallicSmoothness.png"
            }));
            foreach (var file in record.Files)
            {
                string full = Path.Combine(Path.GetDirectoryName(Application.dataPath), file.AssetPath);
                Assert.That(File.Exists(full), Is.True);
                Assert.That(file.AssetPath.StartsWith(importedFolder + "/"), Is.True);
                Assert.That(file.Source, Is.EqualTo(sourcePath));
                Assert.That(file.SizeBytes, Is.EqualTo(new FileInfo(full).Length));
                Assert.That(file.Sha256, Is.EqualTo(Sha256File(full)));
                Assert.That(file.Md5, Is.Empty);
            }
            Assert.That(record.Conversion, Is.Not.Null);
            Assert.That(record.Conversion.SourceFormat, Is.EqualTo("blend"));
            Assert.That(record.Conversion.SourceRelativePath, Is.EqualTo("basic-textured.blend"));
            Assert.That(record.Conversion.SourceSha256, Is.EqualTo(sourceHash));
            Assert.That(record.Conversion.SourceSizeBytes, Is.EqualTo(new FileInfo(sourcePath).Length));
            Assert.That(record.Conversion.SourceMd5, Is.Empty);
            Assert.That(record.Conversion.BlenderVersion, Does.StartWith(status.Version));
            Assert.That(record.Conversion.ExporterProfile, Is.EqualTo("unity-fbx-v1"));
            Assert.That(record.Conversion.ExporterScript, Is.EqualTo("blend_export.py"));
            Assert.That(record.Conversion.ExporterVersion, Is.EqualTo("1.0.0"));
            Assert.That(record.Conversion.ExporterScriptSha256, Is.EqualTo(scriptSha));
            Assert.That(record.Conversion.Outputs, Has.Length.EqualTo(4));
            foreach (var output in record.Conversion.Outputs)
            {
                string full = Path.Combine(Path.GetDirectoryName(Application.dataPath), output.AssetPath);
                Assert.That(File.Exists(full), Is.True);
                Assert.That(output.AssetPath, Is.EqualTo(importedFolder + "/" + output.RelativePath));
                Assert.That(output.SizeBytes, Is.EqualTo(new FileInfo(full).Length));
                Assert.That(output.Sha256, Is.EqualTo(Sha256File(full)));
            }
            Assert.That(record.Conversion.Materials, Has.Length.EqualTo(1));
            Assert.That(record.Conversion.Materials[0].Name, Is.EqualTo("FixtureMaterial"));
            Assert.That(record.Conversion.Materials[0].Maps.baseColor, Is.EqualTo("textures/FixtureMaterial_baseColor.png"));
            Assert.That(record.Conversion.Materials[0].Maps.normal, Is.EqualTo("textures/FixtureMaterial_normal.png"));
            Assert.That(record.Conversion.Materials[0].Maps.metallicSmoothness, Is.EqualTo("textures/FixtureMaterial_metallicSmoothness.png"));
        }

        [Test]
        [Category("RealBlender")]
        public async Task RealBlenderExternalBlendDiscoversAndConvertsDeclaredLayout()
        {
            string fixture = FixtureFile("external-textured", "external-textured.blend");
            string fixtureTexture = FixtureFile("external-textured", "textures", "base_color.png");
            string fixtureHash = Sha256File(fixture);
            string fixtureTextureHash = Sha256File(fixtureTexture);
            string sourceBlend = CopyExternalSource(out _, out string sourceTexture);
            string sourceHash = Sha256File(sourceBlend);
            string sourceTextureHash = Sha256File(sourceTexture);
            RequireRealBlender();
            ExplorerSettings.instance.BlenderExecutablePath = "";
            BlenderToolchain.InvalidateStatusCache();
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-external", Name = "BlendExternal", LicenseId = "unknown" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            asset.Variants.Add(variant);
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            Assert.That(prepared.Plan.Files.Select(file => file.RelativePath), Is.EquivalentTo(new[] { "external-textured.blend", "textures/base_color.png" }));
            Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);
            string imported;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
            {
                Assert.That(staged.Bundle.Files.Count, Is.EqualTo(2));
                Assert.That(staged.Bundle.Files[0].Source.RelativePath, Is.EqualTo("external-textured.fbx"));
                Assert.That(staged.Conversion.Materials[0].Maps["baseColor"], Is.EqualTo("textures/ExternalMaterial_baseColor.png"));
                imported = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(records));
            }
            Assert.That(Sha256File(sourceBlend), Is.EqualTo(sourceHash), "Original source .blend must remain unchanged.");
            Assert.That(Sha256File(sourceTexture), Is.EqualTo(sourceTextureHash), "Original external texture must remain unchanged.");
            Assert.That(Sha256File(fixture), Is.EqualTo(fixtureHash));
            Assert.That(Sha256File(fixtureTexture), Is.EqualTo(fixtureTextureHash));
            string folder = Path.GetDirectoryName(imported).Replace('\\', '/');
            Assert.That(File.Exists(folder + "/textures/ExternalMaterial_baseColor.png"), Is.True);
            Assert.That(AnyBlendUnder(destination), Is.False);
            var material = AssetDatabase.LoadAssetAtPath<GameObject>(imported).GetComponentInChildren<Renderer>().sharedMaterial;
            Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(folder + "/textures/ExternalMaterial_baseColor.png"));
            Assert.That(File.ReadAllBytes(Path.Combine(Path.GetDirectoryName(Application.dataPath), folder + "/textures/ExternalMaterial_baseColor.png")),
                Is.EqualTo(File.ReadAllBytes(sourceTexture)));
            var parsed = JsonUtility.FromJson<ProvenanceList>("{\"items\":" + File.ReadAllText(records) + "}");
            Assert.That(parsed.items, Has.Length.EqualTo(1));
            Assert.That(parsed.items[0].Conversion.SourceRelativePath, Is.EqualTo("external-textured.blend"));
            Assert.That(parsed.items[0].Conversion.SourceSha256, Is.EqualTo(sourceHash));
            Assert.That(parsed.items[0].Files, Has.Length.EqualTo(2));
        }

        [Test]
        [Category("RealBlender")]
        public async Task ConversionFailureAndCancellationCleanTempsWithoutTouchingAssetsOrSource()
        {
            string sourceBlend = CopyPackedSource(out _);
            string sourceHash = Sha256File(sourceBlend);
            RequireRealBlender();
            ExplorerSettings.instance.BlenderExecutablePath = "";
            BlenderToolchain.InvalidateStatusCache();
            string invalidBlend = Path.Combine(root, "source-invalid", "invalid.blend");
            Directory.CreateDirectory(Path.GetDirectoryName(invalidBlend));
            File.WriteAllBytes(invalidBlend, Encoding.UTF8.GetBytes("not a real blend file"));
            string companion = Path.Combine(root, "source-invalid", "texture.png");
            File.WriteAllBytes(companion, new byte[] { 1, 2, 3 });
            string invalidHash = Sha256File(invalidBlend);
            var variant = new AssetVariant { Id = "declared", Format = "blend", LocalPath = invalidBlend, PrimaryPath = "invalid.blend", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = companion });
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-invalid", Name = "Invalid Blend", LicenseId = "unknown" };
            asset.Variants.Add(variant);
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            string stagingParent = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Staging");
            var stagingBefore = new HashSet<string>(Directory.Exists(stagingParent) ? Directory.GetDirectories(stagingParent) : Array.Empty<string>());
            string blenderJobs = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Blender");
            var jobsBefore = new HashSet<string>(Directory.Exists(blenderJobs) ? Directory.GetDirectories(blenderJobs) : Array.Empty<string>());
            Assert.CatchAsync<Exception>(async () => await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None).ConfigureAwait(false));
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty, "Conversion failure must not publish any Assets outputs.");
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Sha256File(invalidBlend), Is.EqualTo(invalidHash));
            Assert.That(Directory.Exists(stagingParent) ? Directory.GetDirectories(stagingParent).Where(path => !stagingBefore.Contains(path)).ToArray() : Array.Empty<string>(), Is.Empty, "Conversion failure must clean staging.");
            Assert.That(Directory.Exists(blenderJobs) ? Directory.GetDirectories(blenderJobs).Where(path => !jobsBefore.Contains(path)).ToArray() : Array.Empty<string>(), Is.Empty, "Conversion failure must clean Blender job directories.");

            var packedAsset = new CatalogAsset { ProviderId = "local", AssetId = "blend-packed", Name = "Packed", LicenseId = "unknown" };
            var packedVariant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            packedAsset.Variants.Add(packedVariant);
            var packedPrepared = await AssetImportService.PrepareAsync(packedAsset, packedVariant, CancellationToken.None);
            using (var cancellation = new CancellationTokenSource())
            {
                var recorder = new RecordingProgress();
                BlenderToolchain.Runner = new CancelOnExportRunner(cancellation);
                ExplorerSettings.instance.BlenderExecutablePath = Path.Combine(root, "fake-blender.exe");
                File.WriteAllBytes(ExplorerSettings.instance.BlenderExecutablePath, new byte[] { 0 });
                BlenderToolchain.InvalidateStatusCache();
                // Note: PrepareAsync already resolved the single-file plan with the real toolchain; block reason uses the fake toolchain now.
                Assert.CatchAsync<OperationCanceledException>(async () => await AssetImportService.StagePreparedAsync(packedPrepared, cancellation.Token, recorder).ConfigureAwait(false));
            }
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Sha256File(sourceBlend), Is.EqualTo(sourceHash), "Cancellation must not modify the original source .blend.");
            Assert.That(File.Exists(sourceBlend), Is.True);
            Assert.That(Directory.Exists(stagingParent) ? Directory.GetDirectories(stagingParent).Where(path => !stagingBefore.Contains(path)).ToArray() : Array.Empty<string>(), Is.Empty, "Cancellation must clean staging.");
            Assert.That(Directory.Exists(blenderJobs) ? Directory.GetDirectories(blenderJobs).Where(path => !jobsBefore.Contains(path)).ToArray() : Array.Empty<string>(), Is.Empty, "Cancellation must clean Blender job directories.");
            var progressEvents = new List<string>();
        }

        [Test]
        [Category("RealBlender")]
        public async Task CommitFailureRollsBackConvertedOutputsAndPreservesSourceAndProvenance()
        {
            string sourceBlend = CopyPackedSource(out _);
            string sourceHash = Sha256File(sourceBlend);
            RequireRealBlender();
            ExplorerSettings.instance.BlenderExecutablePath = "";
            BlenderToolchain.InvalidateStatusCache();
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-rollback", Name = "Rollback", LicenseId = "unknown" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            asset.Variants.Add(variant);
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
            {
                var hooks = new BundleCommitHooks { AfterImport = path => { throw new IOException("injected post-import failure"); } };
                var error = Assert.Throws<IOException>(() => BundleCommitter.Complete(staged.Bundle, staged.Asset, staged.Variant,
                    new ImportRecordStore(records), destination, hooks, standalone: false, conversion: staged.Conversion));
                Assert.That(error.Message, Does.Contain("injected post-import failure"));
            }
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty, "Rollback must remove every owned output and metadata.");
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Sha256File(sourceBlend), Is.EqualTo(sourceHash));
        }

        [Test]
        public async Task StagePreparedBlendBlocksBeforeStagingWhenBlenderIsMissing()
        {
            string sourceBlend = CopyPackedSource(out _);
            string sourceHash = Sha256File(sourceBlend);
            ExplorerSettings.instance.BlenderExecutablePath = Path.Combine(root, "missing", "blender.exe");
            BlenderToolchain.InvalidateStatusCache();
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-missing-blender", Name = "Missing", LicenseId = "unknown" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            asset.Variants.Add(variant);
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            string reason = AssetImportService.GetPreparedImportBlockReason(prepared);
            Assert.That(reason, Does.Contain("not found"));
            string stagingParent = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Staging");
            var stagingBefore = new HashSet<string>(Directory.Exists(stagingParent) ? Directory.GetDirectories(stagingParent) : Array.Empty<string>());
            var error = Assert.ThrowsAsync<InvalidOperationException>(async () =>
            {
                using (await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None).ConfigureAwait(false)) { }
            });
            Assert.That(error.Message, Does.Contain("not found"));
            Assert.That(Directory.Exists(stagingParent) ? Directory.GetDirectories(stagingParent).Where(path => !stagingBefore.Contains(path)).ToArray() : Array.Empty<string>(), Is.Empty);
            Assert.That(Sha256File(sourceBlend), Is.EqualTo(sourceHash));
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
        }

        private sealed class CancelOnExportRunner : IBlenderProcessRunner
        {
            private readonly CancellationTokenSource cancellation;
            internal CancelOnExportRunner(CancellationTokenSource cancellation) { this.cancellation = cancellation; }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
            {
                if (request.Arguments.Contains("--version"))
                    return new BlenderProcessResult { ExitCode = 0, StandardOutput = "Blender 5.2.3 LTS\n" };
                cancellation.Cancel();
                throw new OperationCanceledException(ct.IsCancellationRequested ? ct : cancellation.Token);
            }
        }
    }
}
