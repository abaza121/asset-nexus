using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlendImportPlanTests
    {
        private string root;
        private string previousBlenderPath;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;
        private bool previousRemote;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlendPlan_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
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
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        [Test]
        public async Task LocalFolderProviderIndexesBlendAsModelWithOriginalVariant()
        {
            string folder = Path.Combine(root, "library");
            Directory.CreateDirectory(folder);
            string blend = Path.Combine(folder, "sample.blend");
            File.WriteAllBytes(blend, new byte[] { 1, 2, 3 });
            var provider = new LocalFolderProvider(folder);
            var results = await provider.SearchAsync(new AssetSearchQuery { Text = "", Limit = 10 }, CancellationToken.None);
            Assert.That(results.Count, Is.EqualTo(1));
            var asset = results[0];
            Assert.That(asset.ProviderId, Is.EqualTo("local"));
            Assert.That(asset.AssetType, Is.EqualTo("blend"));
            Assert.That(asset.Variants.Count, Is.EqualTo(1));
            Assert.That(asset.Variants[0].Id, Is.EqualTo("original"));
            Assert.That(asset.Variants[0].Format, Is.EqualTo("blend"));
            Assert.That(asset.Variants[0].LocalPath, Is.EqualTo(blend));
            var variants = await provider.GetVariantsAsync(asset.AssetId, CancellationToken.None);
            Assert.That(variants.Count, Is.EqualTo(1));
        }

        [Test]
        public void PlanAcceptsBlendPrimaryWithZeroOrImageCompanions()
        {
            var standalone = ImportPlan.Create(new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend" });
            Assert.That(standalone.Files.Count, Is.EqualTo(1));
            Assert.That(standalone.Files[0].RelativePath, Is.EqualTo("model.blend"));

            var variant = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true };
            foreach (string name in new[] { "textures/base_color.png", "textures/normal.jpg", "textures/metal.jpeg", "textures/rough.tga" })
                variant.Dependencies.Add(new ImportFile { RelativePath = name, LocalPath = "C:/source/" + name, SizeBytes = 10 });
            var plan = ImportPlan.Create(variant);
            Assert.That(plan.Files.Count, Is.EqualTo(5));
            Assert.That(plan.Files[0].RelativePath, Is.EqualTo("model.blend"));
            Assert.That(plan.Files.Select(f => f.RelativePath), Is.EquivalentTo(new[]
            {
                "model.blend", "textures/base_color.png", "textures/normal.jpg", "textures/metal.jpeg", "textures/rough.tga"
            }));
        }

        [Test]
        public void BlendRejectsMtlCompanionAndRetainsExistingLimits()
        {
            var withMtl = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true };
            withMtl.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = "C:/source/material.mtl" });
            var error = Assert.Throws<ArgumentException>(() => ImportPlan.Create(withMtl));
            Assert.That(error.Message, Does.Contain("Unsupported companion"));

            var exact = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true, SizeBytes = ImportPlan.MaxBundleBytes };
            for (int i = 0; i < 63; i++) exact.Dependencies.Add(new ImportFile { RelativePath = "t" + i + ".png", LocalPath = "C:/t" + i + ".png", SizeBytes = 0 });
            Assert.That(ImportPlan.Create(exact).Files.Count, Is.EqualTo(64));
            exact.Dependencies.Add(new ImportFile { RelativePath = "extra.png", LocalPath = "C:/extra.png", SizeBytes = 0 });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(exact));

            var oversized = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true, SizeBytes = ImportPlan.MaxBundleBytes };
            oversized.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = "C:/texture.png", SizeBytes = 1 });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(oversized));

            var unsafePath = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true };
            unsafePath.Dependencies.Add(new ImportFile { RelativePath = "../escape.png", LocalPath = "C:/escape.png" });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(unsafePath));

            var duplicate = new AssetVariant { LocalPath = "C:/source/model.blend", PrimaryPath = "model.blend", HasDependencies = true };
            duplicate.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = "C:/texture.png" });
            duplicate.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = "C:/texture.png" });
            Assert.That(ImportPlan.Create(duplicate).Files.Count, Is.EqualTo(2));
        }

        [Test]
        public async Task HostedManifestDeclaringBlendParsesStructuredImageCompanions()
        {
            string manifest = "{\"assets\":[{\"id\":\"blend-model\",\"name\":\"BlendModel\",\"downloads\":[{\"id\":\"blend-original\",\"format\":\"blend\",\"path\":\"model.blend\",\"url\":\"files/model.blend\",\"sizeBytes\":123,\"dependencies\":[{\"path\":\"textures/base_color.png\",\"url\":\"files/base_color.png\",\"sizeBytes\":45,\"md5\":\"0123456789abcdef0123456789abcdef\"}]}]}]}";
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", manifest);
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var asset = await provider.GetAssetAsync("blend-model", CancellationToken.None);
                Assert.That(asset.AssetId, Is.EqualTo("blend-model"));
                var variant = asset.Variants[0];
                Assert.That(variant.Id, Is.EqualTo("blend-original"));
                Assert.That(variant.Format, Is.EqualTo("blend"));
                Assert.That(variant.HasDependencies, Is.True);
                Assert.That(variant.DependencyError, Is.Empty);
                Assert.That(variant.PrimaryPath, Is.EqualTo("model.blend"));
                Assert.That(variant.SizeBytes, Is.EqualTo(123));
                Assert.That(variant.Dependencies.Count, Is.EqualTo(1));
                Assert.That(variant.Dependencies[0].RelativePath, Is.EqualTo("textures/base_color.png"));
                Assert.That(variant.Dependencies[0].DownloadUrl, Is.EqualTo(server.Url + "/files/base_color.png"));
                Assert.That(variant.Dependencies[0].SizeBytes, Is.EqualTo(45));
                var plan = ImportPlan.Create(variant);
                Assert.That(plan.Files.Count, Is.EqualTo(2));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json" }));
            }
        }

        [Test]
        public async Task PreparedBlendReportsBlenderPrerequisiteBeforeStagingOrDownload()
        {
            string blendPath = Path.Combine(root, "local.blend");
            File.WriteAllBytes(blendPath, new byte[] { 7, 8, 9 });
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend", Name = "Local Blend" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = blendPath };
            asset.Variants.Add(variant);
            ExplorerSettings.instance.BlenderExecutablePath = Path.Combine(root, "missing", "blender.exe");
            BlenderToolchain.InvalidateStatusCache();
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            string missing = AssetImportService.GetPreparedImportBlockReason(prepared);
            Assert.That(missing, Does.Contain("not found"));

            string fakeExe = Path.Combine(root, "fake-blender.exe");
            File.WriteAllBytes(fakeExe, new byte[] { 0 });
            ExplorerSettings.instance.BlenderExecutablePath = fakeExe;
            BlenderToolchain.Runner = new FakeBlenderRunner("Blender 4.1.0\n");
            BlenderToolchain.InvalidateStatusCache();
            string unsupported = AssetImportService.GetPreparedImportBlockReason(prepared);
            Assert.That(unsupported, Does.Contain("unsupported").And.Contain("4.1.0"));

            BlenderToolchain.Runner = new FakeBlenderRunner("Blender 5.2.3 LTS\n");
            BlenderToolchain.InvalidateStatusCache();
            Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);

            ExplorerSettings.instance.BlenderExecutablePath = Path.Combine(root, "missing", "blender.exe");
            BlenderToolchain.InvalidateStatusCache();
            var denied = Assert.ThrowsAsync<InvalidOperationException>(async () =>
            {
                using (await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None)) { }
            });
            Assert.That(denied.Message, Does.Contain("not found"));
        }

        [Test]
        public async Task PreparedHostedBlendHonorsRemoteGateThenBlenderPrerequisite()
        {
            string manifest = "{\"assets\":[{\"id\":\"hosted-blend\",\"downloads\":[{\"id\":\"original\",\"format\":\"blend\",\"path\":\"model.blend\",\"url\":\"files/model.blend\",\"dependencies\":[{\"path\":\"texture.png\",\"url\":\"files/texture.png\"}]}]}]}";
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", manifest);
                var asset = await new HostedJsonProvider(server.Url + "/catalog.json").GetAssetAsync("hosted-blend", CancellationToken.None);
                var prepared = await AssetImportService.PrepareAsync(asset, asset.Variants[0], CancellationToken.None);
                ExplorerSettings.instance.AllowRemoteImports = false;
                Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Does.Contain("Remote imports disabled"));
                ExplorerSettings.instance.AllowRemoteImports = true;
                ExplorerSettings.instance.BlenderExecutablePath = Path.Combine(root, "missing", "blender.exe");
                BlenderToolchain.InvalidateStatusCache();
                Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Does.Contain("not found"));
                string fakeExe = Path.Combine(root, "fake-blender.exe");
                File.WriteAllBytes(fakeExe, new byte[] { 0 });
                ExplorerSettings.instance.BlenderExecutablePath = fakeExe;
                BlenderToolchain.Runner = new FakeBlenderRunner("Blender 5.0.0\n");
                BlenderToolchain.InvalidateStatusCache();
                Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json" }));
            }
        }

        [Test]
        public async Task LegacyImportRejectsBlendAndNeverPublishesRawBytes()
        {
            string blendPath = Path.Combine(root, "raw.blend");
            byte[] bytes = { 0x42, 0x4c, 0x45, 0x4e, 0x44 };
            File.WriteAllBytes(blendPath, bytes);
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "raw", Name = "Raw Blend" };
            var variant = new AssetVariant { Id = "original", LocalPath = blendPath };
            Assert.That(AssetImportService.GetImportBlockReason(variant), Does.Contain("not supported"));
            Assert.ThrowsAsync<NotSupportedException>(async () => await AssetImportService.StageAsync(asset, variant, CancellationToken.None));

            string destination = "Assets/__NexusBlendLegacy_" + Guid.NewGuid().ToString("N");
            var staged = new StagedAsset { Asset = asset, Variant = variant, FilePath = blendPath, IsTemporary = false };
            Assert.Throws<NotSupportedException>(() => AssetImportService.CompleteImport(staged, destination));
            Assert.That(AssetDatabase.IsValidFolder(destination), Is.False);
            Assert.That(File.Exists(blendPath), Is.True);
            Assert.That(File.ReadAllBytes(blendPath), Is.EqualTo(bytes));
        }

        private sealed class FakeBlenderRunner : IBlenderProcessRunner
        {
            private readonly string versionOutput;
            internal FakeBlenderRunner(string versionOutput) { this.versionOutput = versionOutput; }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
                => new BlenderProcessResult { ExitCode = 0, StandardOutput = versionOutput };
        }
    }
}
