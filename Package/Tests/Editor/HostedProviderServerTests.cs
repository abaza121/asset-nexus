using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

namespace Example.AssetExplorer.Tests
{
    public sealed class HostedProviderServerTests
    {
        [Serializable] private sealed class Catalog { public Entry[] assets; }
        [Serializable] private sealed class Entry { public string id; public string type; public string name; }
        [Serializable] private sealed class RecordList { public Record[] items; }
        [Serializable] private sealed class Record
        {
            public string GlobalId;
            public string VariantId;
            public string AssetPath;
            public string SourceUrl;
            public string License;
            public string Sha256;
            public FileRecord[] Files;
        }
        [Serializable] private sealed class FileRecord
        {
            public string RelativePath;
            public string AssetPath;
            public string Source;
            public long SizeBytes;
            public string Sha256;
            public string Md5;
        }

        private static string Fixture()
        {
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(HostedJsonProvider).Assembly).resolvedPath;
            return File.ReadAllText(Path.Combine(package, "Tests/Editor/Fixtures/rust-catalog.json"));
        }

        private static string Sha256Hex(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        private static void AssertFileRecord(FileRecord record, string relativePath, string assetPath, string source, byte[] bytes, string md5)
        {
            Assert.That(record.RelativePath, Is.EqualTo(relativePath));
            Assert.That(record.AssetPath, Is.EqualTo(assetPath));
            Assert.That(record.Source, Is.EqualTo(source));
            Assert.That(record.SizeBytes, Is.EqualTo((long)bytes.Length));
            Assert.That(record.Sha256, Is.EqualTo(Sha256Hex(bytes)));
            Assert.That(record.Md5, Is.EqualTo(md5));
        }

        [Test]
        public async Task ActualRustProjectionPreservesRelativeUrlsUnknownsAndTwoCatalogIdentities()
        {
            string json = Fixture();
            string imageId = JsonUtility.FromJson<Catalog>(json).assets.First(entry => entry.type == "image").id;
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", json);
                server.Add("/other/catalog.json", json);
                var first = new HostedJsonProvider(server.Url + "/catalog.json");
                var second = new HostedJsonProvider(server.Url + "/other/catalog.json");
                var image = await first.GetAssetAsync(imageId, CancellationToken.None);
                var other = await second.GetAssetAsync(imageId, CancellationToken.None);
                Assert.That(image.AssetId, Is.EqualTo(other.AssetId));
                Assert.That(image.GlobalId, Is.Not.EqualTo(other.GlobalId));
                Assert.That(image.GlobalId, Is.EqualTo(first.Id + ":" + imageId));
                Assert.That(image.LicenseId, Is.EqualTo("unknown"));
                Assert.That(image.SourceUrl, Is.Empty);
                Assert.That(image.Tags, Is.EquivalentTo(new[] { "reviewed", "fixture" }));
                Assert.That(image.Variants.Single().Format, Is.EqualTo("png"));
                Assert.That(image.Variants.Single().DownloadUrl, Is.EqualTo(server.Url + "/files/" + imageId + ".png"));
                Assert.That(image.Variants.Single().SizeBytes, Is.EqualTo(2430));
                Assert.That(image.ThumbnailUrl, Is.EqualTo(image.Variants.Single().DownloadUrl));
                var matches = await first.SearchAsync(new AssetSearchQuery { Text = "reviewed", Limit = 50 }, CancellationToken.None);
                Assert.That(matches.Select(asset => asset.AssetId), Does.Contain(imageId));
                Assert.That(image.Metadata.ContainsKey("reviewer"), Is.False);
            }
        }

        [Test]
        public async Task ModelsRemainUnresolvedAndImagesStillRequireRemoteOptIn()
        {
            string json = Fixture();
            var entries = JsonUtility.FromJson<Catalog>(json).assets;
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = false;
                using (var server = new LoopbackCatalogFixture())
                {
                    server.Add("/catalog.json", json);
                    var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                    foreach (var entry in entries.Where(entry => entry.name == "triangle.fbx" || entry.name == "broken.obj"))
                    {
                        var model = await provider.GetAssetAsync(entry.id, CancellationToken.None);
                        var variant = model.Variants.Single();
                        Assert.That(variant.HasDependencies, Is.True);
                        Assert.That(variant.DependencyError, Is.Not.Empty);
                        Assert.That(AssetImportService.GetImportBlockReason(variant), Does.Contain("companion"));
                        Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
                    }
                    var standaloneEntry = entries.Single(entry => entry.name == "crate.obj");
                    var standalone = await provider.GetAssetAsync(standaloneEntry.id, CancellationToken.None);
                    var standaloneVariant = standalone.Variants.Single();
                    Assert.That(standaloneVariant.HasDependencies, Is.False);
                    Assert.That(standaloneVariant.Dependencies, Is.Empty);
                    Assert.That(standaloneVariant.DependencyError, Is.Empty);
                    Assert.That(standaloneVariant.SizeBytes, Is.EqualTo(245));
                    Assert.That(ImportPlan.Create(standaloneVariant).Files.Count, Is.EqualTo(1));
                    var image = await provider.GetAssetAsync(entries.First(entry => entry.type == "image").id, CancellationToken.None);
                    var prepared = await AssetImportService.PrepareAsync(image, image.Variants.Single(), CancellationToken.None);
                    Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Does.Contain("Remote imports disabled"));
                    Assert.That(server.Requests.All(path => path == "/catalog.json"), Is.True);
                }
            }
            finally { ExplorerSettings.instance.AllowRemoteImports = previous; }
        }

        [Test]
        public async Task RustTexturedObjBundleImportsWithUrpLitMaterialAndPerFileProvenance()
        {
            string json = Fixture();
            var entries = JsonUtility.FromJson<Catalog>(json).assets;
            var bundleEntry = entries.Single(entry => entry.name == "textured_crate.obj");
            string root = Path.Combine(Path.GetTempPath(), "NexusRustHosted_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string destination = "Assets/__NexusRustHosted_" + Guid.NewGuid().ToString("N");
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = true;
                AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
                string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(HostedJsonProvider).Assembly).resolvedPath;
                string sample = Path.Combine(package, "Samples~/HostedCatalog/Dependencies");
                byte[] primary = File.ReadAllBytes(Path.Combine(sample, "crate.obj"));
                byte[] material = File.ReadAllBytes(Path.Combine(sample, "materials/crate.mtl"));
                byte[] texture = File.ReadAllBytes(Path.Combine(sample, "textures/base_color.png"));
                using (var server = new LoopbackCatalogFixture())
                {
                    server.Add("/catalog.json", json);
                    server.AddBytes("/files/" + bundleEntry.id + ".obj", primary);
                    server.AddBytes("/files/" + bundleEntry.id + "/companions/materials/crate.mtl", material);
                    server.AddBytes("/files/" + bundleEntry.id + "/companions/textures/base_color.png", texture);
                    var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                    var asset = await provider.GetAssetAsync(bundleEntry.id, CancellationToken.None);
                    Assert.That(asset.Variants.Count, Is.EqualTo(1));
                    var variant = asset.Variants.Single();
                    Assert.That(variant.HasDependencies, Is.True);
                    Assert.That(variant.DependencyError, Is.Empty);
                    Assert.That(variant.PrimaryPath, Is.EqualTo(bundleEntry.id + ".obj"));
                    Assert.That(variant.DownloadUrl, Is.EqualTo(server.Url + "/files/" + bundleEntry.id + ".obj"));
                    Assert.That(variant.SizeBytes, Is.EqualTo(primary.Length));
                    Assert.That(variant.Md5, Is.Empty);
                    Assert.That(variant.Dependencies.Count, Is.EqualTo(2));
                    Assert.That(variant.Dependencies[0].RelativePath, Is.EqualTo("materials/crate.mtl"));
                    Assert.That(variant.Dependencies[0].DownloadUrl, Is.EqualTo(server.Url + "/files/" + bundleEntry.id + "/companions/materials/crate.mtl"));
                    Assert.That(variant.Dependencies[0].SizeBytes, Is.EqualTo(material.Length));
                    Assert.That(variant.Dependencies[0].Md5, Is.Empty);
                    Assert.That(variant.Dependencies[1].RelativePath, Is.EqualTo("textures/base_color.png"));
                    Assert.That(variant.Dependencies[1].DownloadUrl, Is.EqualTo(server.Url + "/files/" + bundleEntry.id + "/companions/textures/base_color.png"));
                    Assert.That(variant.Dependencies[1].SizeBytes, Is.EqualTo(texture.Length));
                    Assert.That(variant.Dependencies[1].Md5, Is.Empty);

                    var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
                    Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Is.Null);
                    Assert.That(prepared.Plan.Files.Count, Is.EqualTo(3));
                    Assert.That(prepared.Plan.Files[0].RelativePath, Is.EqualTo(bundleEntry.id + ".obj"));
                    Assert.That(prepared.Plan.Files[0].SizeBytes, Is.EqualTo((long)primary.Length));
                    Assert.That(prepared.Plan.Files[1].RelativePath, Is.EqualTo("materials/crate.mtl"));
                    Assert.That(prepared.Plan.Files[1].SizeBytes, Is.EqualTo((long)material.Length));
                    Assert.That(prepared.Plan.Files[2].RelativePath, Is.EqualTo("textures/base_color.png"));
                    Assert.That(prepared.Plan.Files[2].SizeBytes, Is.EqualTo((long)texture.Length));
                    Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json" }),
                        "Preparation must not download remote files before staging.");

                    string recordsPath = Path.Combine(root, "imports.json");
                    string imported;
                    using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                        imported = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(recordsPath));
                    Assert.That(imported, Does.StartWith(destination + "/"));
                    Assert.That(Path.GetFileName(imported), Is.EqualTo(bundleEntry.id + ".obj"));
                    Assert.That(server.Requests.ToArray(), Is.EquivalentTo(new[]
                    {
                        "/catalog.json",
                        "/files/" + bundleEntry.id + ".obj",
                        "/files/" + bundleEntry.id + "/companions/materials/crate.mtl",
                        "/files/" + bundleEntry.id + "/companions/textures/base_color.png"
                    }));

                    var model = AssetDatabase.LoadAssetAtPath<GameObject>(imported);
                    Assert.That(model, Is.Not.Null);
                    var renderer = model.GetComponentInChildren<Renderer>();
                    Assert.That(renderer, Is.Not.Null);
                    var boundMaterial = renderer.sharedMaterial;
                    Assert.That(boundMaterial, Is.Not.Null);
                    Assert.That(boundMaterial.shader, Is.Not.Null);
                    Assert.That(boundMaterial.shader.isSupported, Is.True);
                    if (GraphicsSettings.currentRenderPipeline != null)
                        Assert.That(boundMaterial.shader.name, Is.EqualTo("Universal Render Pipeline/Lit"));
                    else
                        Assert.That(boundMaterial.shader.name, Is.EqualTo("Standard"));
                    string importedFolder = Path.GetDirectoryName(imported).Replace('\\', '/');
                    Assert.That(AssetDatabase.GetAssetPath(boundMaterial.mainTexture), Is.EqualTo(importedFolder + "/textures/base_color.png"));

                    var records = JsonUtility.FromJson<RecordList>("{\"items\":" + File.ReadAllText(recordsPath) + "}").items;
                    Assert.That(records, Has.Length.EqualTo(1));
                    var record = records[0];
                    Assert.That(record.GlobalId, Is.EqualTo(asset.GlobalId));
                    Assert.That(record.VariantId, Is.EqualTo("original"));
                    Assert.That(record.AssetPath, Is.EqualTo(imported));
                    Assert.That(record.SourceUrl, Is.EqualTo(variant.DownloadUrl));
                    Assert.That(record.License, Is.EqualTo("unknown"));
                    Assert.That(record.Sha256, Is.EqualTo(Sha256Hex(primary)));
                    Assert.That(record.Files, Has.Length.EqualTo(3));
                    AssertFileRecord(record.Files[0], bundleEntry.id + ".obj", imported, variant.DownloadUrl, primary, "");
                    AssertFileRecord(record.Files[1], "materials/crate.mtl", importedFolder + "/materials/crate.mtl", variant.Dependencies[0].DownloadUrl, material, "");
                    AssertFileRecord(record.Files[2], "textures/base_color.png", importedFolder + "/textures/base_color.png", variant.Dependencies[1].DownloadUrl, texture, "");
                }
            }
            finally
            {
                ExplorerSettings.instance.AllowRemoteImports = previous;
                if (AssetDatabase.IsValidFolder(destination)) AssetDatabase.DeleteAsset(destination);
                if (Directory.Exists(root)) Directory.Delete(root, true);
            }
        }
    }
}
