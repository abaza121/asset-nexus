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
    public sealed class HostedFbxBundleTests
    {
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
            public ProvenanceFile[] Files;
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

        [Test]
        public async Task HostedStructuredFbxBundleImportsTwiceWithRealFixture()
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusHostedFbx_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string destination = "Assets/__NexusHostedFbx_" + Guid.NewGuid().ToString("N");
            string recordPath = Path.Combine(root, "imports.json");
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = false;
                AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
                string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
                byte[] fbx = File.ReadAllBytes(Path.Combine(package, "Tests/Editor/Fixtures/basic-textured.fbx"));
                byte[] texture;
                var image = new Texture2D(2, 2);
                try
                {
                    image.SetPixels(new[] { Color.red, Color.red, Color.red, Color.red });
                    image.Apply();
                    texture = image.EncodeToPNG();
                }
                finally
                {
                    UnityEngine.Object.DestroyImmediate(image);
                }
                string manifest = "{\"assets\":[{\"id\":\"fbx-model\",\"name\":\"TexturedFbx\",\"downloads\":[{\"id\":\"fbx-original\",\"format\":\"fbx\",\"path\":\"model.fbx\",\"url\":\"files/model.fbx\",\"sizeBytes\":" + fbx.Length + ",\"dependencies\":[{\"path\":\"diffuse.png\",\"url\":\"files/diffuse.png\",\"sizeBytes\":" + texture.Length + "}]}]}]}";
                using (var server = new LoopbackCatalogFixture())
                {
                    server.Add("/catalog.json", manifest);
                    server.AddBytes("/files/model.fbx", fbx);
                    server.AddBytes("/files/diffuse.png", texture);
                    var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                    var asset = await provider.GetAssetAsync("fbx-model", CancellationToken.None);
                    Assert.That(asset.Variants.Count, Is.EqualTo(1));
                    var variant = asset.Variants[0];
                    Assert.That(variant.Id, Is.EqualTo("fbx-original"));
                    Assert.That(variant.Format, Is.EqualTo("fbx"));
                    Assert.That(variant.HasDependencies, Is.True);
                    Assert.That(variant.DependencyError, Is.Empty);
                    Assert.That(variant.PrimaryPath, Is.EqualTo("model.fbx"));
                    Assert.That(Path.GetExtension(variant.PrimaryPath), Is.EqualTo(".fbx"));
                    Assert.That(variant.DownloadUrl, Is.EqualTo(server.Url + "/files/model.fbx"));
                    Assert.That(variant.SizeBytes, Is.EqualTo((long)fbx.Length));
                    Assert.That(variant.Dependencies.Count, Is.EqualTo(1));
                    Assert.That(variant.Dependencies[0].RelativePath, Is.EqualTo("diffuse.png"));
                    Assert.That(variant.Dependencies[0].DownloadUrl, Is.EqualTo(server.Url + "/files/diffuse.png"));
                    Assert.That(variant.Dependencies[0].SizeBytes, Is.EqualTo((long)texture.Length));
                    var plan = ImportPlan.Create(variant);
                    Assert.That(plan.Files.Count, Is.EqualTo(2));
                    Assert.That(plan.Files[0].RelativePath, Is.EqualTo("model.fbx"));
                    Assert.That(plan.Files[1].RelativePath, Is.EqualTo("diffuse.png"));

                    var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
                    Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Does.Contain("Remote imports disabled"));
                    var blocked = Assert.ThrowsAsync<InvalidOperationException>(async () =>
                    {
                        using (await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None)) { }
                    });
                    Assert.That(blocked.Message, Does.Contain("Remote imports disabled"));
                    Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json" }));

                    ExplorerSettings.instance.AllowRemoteImports = true;
                    string first;
                    using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                    {
                        Assert.That(server.Requests.ToArray(), Is.EquivalentTo(new[] { "/catalog.json", "/files/model.fbx", "/files/diffuse.png" }));
                        first = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(recordPath));
                        AssertImportedFbx(first, fbx);
                    }
                    string second;
                    using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                        second = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(recordPath));
                    AssertImportedFbx(second, fbx);
                    Assert.That(server.Requests.Count(path => path == "/catalog.json"), Is.EqualTo(1));
                    Assert.That(server.Requests.Count(path => path == "/files/model.fbx"), Is.EqualTo(2));
                    Assert.That(server.Requests.Count(path => path == "/files/diffuse.png"), Is.EqualTo(2));
                    Assert.That(server.Requests.Count, Is.EqualTo(5));
                    string firstFolder = Path.GetDirectoryName(first).Replace('\\', '/');
                    string secondFolder = Path.GetDirectoryName(second).Replace('\\', '/');
                    Assert.That(second, Is.Not.EqualTo(first));
                    Assert.That(secondFolder, Is.Not.EqualTo(firstFolder));
                    Assert.That(File.ReadAllBytes(first), Is.EqualTo(fbx));
                    Assert.That(File.ReadAllBytes(firstFolder + "/diffuse.png"), Is.EqualTo(texture));
                    Assert.That(File.ReadAllBytes(second), Is.EqualTo(fbx));
                    Assert.That(File.ReadAllBytes(secondFolder + "/diffuse.png"), Is.EqualTo(texture));

                    var records = JsonUtility.FromJson<ProvenanceList>("{\"items\":" + File.ReadAllText(recordPath) + "}").items;
                    Assert.That(records, Has.Length.EqualTo(2));
                    AssertProvenance(records[0], asset.GlobalId, first, firstFolder, variant, fbx, texture);
                    AssertProvenance(records[1], asset.GlobalId, second, secondFolder, variant, fbx, texture);
                }
            }
            finally
            {
                ExplorerSettings.instance.AllowRemoteImports = previous;
                AssetDatabase.DeleteAsset(destination);
                if (Directory.Exists(root)) Directory.Delete(root, true);
            }
        }

        private static void AssertImportedFbx(string imported, byte[] fbx)
        {
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(imported);
            Assert.That(model, Is.Not.Null);
            var renderer = model.GetComponentInChildren<Renderer>();
            Assert.That(renderer, Is.Not.Null);
            var material = renderer.sharedMaterial;
            Assert.That(material, Is.Not.Null);
            Assert.That(material.shader, Is.Not.Null);
            Assert.That(material.shader.isSupported, Is.True);
            if (GraphicsSettings.currentRenderPipeline != null)
                Assert.That(material.shader.name, Is.EqualTo("Universal Render Pipeline/Lit"));
            else
                Assert.That(material.shader.name, Is.EqualTo("Standard"));
            string importedFolder = Path.GetDirectoryName(imported).Replace('\\', '/');
            Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(importedFolder + "/diffuse.png"));
            Assert.That(File.ReadAllBytes(imported), Is.EqualTo(fbx));
            Assert.That(File.Exists(importedFolder + "/diffuse.png"), Is.True);
        }

        private static void AssertProvenance(ProvenanceRecord record, string globalId, string imported, string importedFolder, AssetVariant variant, byte[] fbx, byte[] texture)
        {
            Assert.That(record.GlobalId, Is.EqualTo(globalId));
            Assert.That(record.VariantId, Is.EqualTo("fbx-original"));
            Assert.That(record.AssetPath, Is.EqualTo(imported));
            Assert.That(record.SourceUrl, Is.EqualTo(variant.DownloadUrl));
            Assert.That(record.Sha256, Is.EqualTo(Sha256Hex(fbx)));
            Assert.That(record.Files, Has.Length.EqualTo(2));
            AssertFileRecord(record.Files[0], "model.fbx", imported, variant.DownloadUrl, fbx);
            AssertFileRecord(record.Files[1], "diffuse.png", importedFolder + "/diffuse.png", variant.Dependencies[0].DownloadUrl, texture);
        }

        private static void AssertFileRecord(ProvenanceFile record, string relativePath, string assetPath, string source, byte[] bytes)
        {
            Assert.That(record.RelativePath, Is.EqualTo(relativePath));
            Assert.That(record.AssetPath, Is.EqualTo(assetPath));
            Assert.That(record.Source, Is.EqualTo(source));
            Assert.That(record.SizeBytes, Is.EqualTo((long)bytes.Length));
            Assert.That(record.Sha256, Is.EqualTo(Sha256Hex(bytes)));
            Assert.That(record.Md5, Is.EqualTo(""));
        }

        private static string Sha256Hex(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }
    }
}
