using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class HostedDependencyTests
    {
        private const string Download = "{\"id\":\"obj-original\",\"format\":\"obj\",\"url\":\"files/model.obj\",\"path\":\"model.obj\",\"dependencies\":[{\"path\":\"material.mtl\",\"url\":\"files/material.mtl\"},{\"path\":\"texture.png\",\"url\":\"files/texture.png\"}]}";
        private static string Manifest(string download) => "{\"assets\":[{\"id\":\"model\",\"downloads\":[" + download + "]}]}";

        [Test]
        public async Task DistributedSampleImportsTwiceWithItsOwnTexture()
        {
            string sample = Path.Combine(UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath, "Samples~/HostedCatalog/Dependencies");
            string root = Path.Combine(Path.GetTempPath(), "NexusSample_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string destination = "Assets/__NexusSample_" + Guid.NewGuid().ToString("N");
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = true;
                using (var server = new LoopbackCatalogFixture())
                {
                    foreach (string name in new[] { "catalog.json", "crate.obj", "materials/crate.mtl", "textures/base_color.png" })
                        server.AddBytes("/sample/" + name, File.ReadAllBytes(Path.Combine(sample, name)));
                    var asset = await new HostedJsonProvider(server.Url + "/sample/catalog.json").GetAssetAsync("textured-crate", CancellationToken.None);
                    var prepared = await AssetImportService.PrepareAsync(asset, asset.Variants[0], CancellationToken.None);
                    Assert.That(prepared.Plan.Files.Count, Is.EqualTo(3));
                    Assert.That(prepared.Plan.Files.All(f => f.SizeBytes.HasValue && f.Md5.Length == 32), Is.True);
                    string first = null;
                    for (int i = 0; i < 2; i++)
                        using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                        {
                            string path = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
                            var model = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                            Assert.That(AssetDatabase.GetAssetPath(model.GetComponentInChildren<Renderer>().sharedMaterial.mainTexture), Is.EqualTo(Path.GetDirectoryName(path).Replace('\\', '/') + "/textures/base_color.png"));
                            if (i == 0) first = path; else Assert.That(path, Is.Not.EqualTo(first));
                            Assert.That(File.Exists(first), Is.True);
                        }
                }
            }
            finally
            {
                ExplorerSettings.instance.AllowRemoteImports = previous;
                AssetDatabase.DeleteAsset(destination);
                Directory.Delete(root, true);
            }
        }

        [Test]
        public async Task StructuredPathsAndUrlsNormalizeWithoutModelDownloads()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog/catalog.json", Manifest(Download));
                var provider = new HostedJsonProvider(server.Url + "/catalog/catalog.json");
                var variant = (await provider.GetVariantsAsync("model", CancellationToken.None))[0];
                Assert.That(variant.PrimaryPath, Is.EqualTo("model.obj"));
                Assert.That(variant.DownloadUrl, Is.EqualTo(server.Url + "/catalog/files/model.obj"));
                Assert.That(variant.Dependencies.Count, Is.EqualTo(2));
                Assert.That(variant.Dependencies[0].DownloadUrl, Is.EqualTo(server.Url + "/catalog/files/material.mtl"));
                Assert.That(variant.Dependencies[1].SizeBytes, Is.Null);
                Assert.That(ImportPlan.Create(variant).Files.Count, Is.EqualTo(3));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog/catalog.json" }));
            }
        }

        [TestCase("null")][TestCase("[\"texture.png\"]")][TestCase("{}")]
        [TestCase("[{\"path\":\"texture.png\",\"url\":\"texture.png\"},null]")]
        [TestCase("[{\"path\":\"model.obj\",\"url\":\"other.obj\"}]")]
        [TestCase("[{\"path\":\"t.png\",\"url\":\"a.png\"},{\"path\":\"T.png\",\"url\":\"b.png\"}]")]
        public async Task MalformedDependenciesStayUnresolved(string dependencies)
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Manifest("{\"url\":\"model.obj\",\"dependencies\":" + dependencies + "}"));
                var variant = (await new HostedJsonProvider(server.Url + "/catalog.json").GetVariantsAsync("model", CancellationToken.None))[0];
                Assert.That(variant.DependencyError, Is.Not.Empty);
                Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
            }
        }

        [Test]
        public async Task HostedBundleUsesSharedAuthorizedImporterAndBindsTexture()
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusHosted_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string destination = "Assets/__NexusHosted_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                using (var server = new LoopbackCatalogFixture())
                {
                    server.Add("/catalog.json", Manifest(Download));
                    server.Add("/files/model.obj", "mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Basic\nf 1/1 2/2 3/3\n");
                    server.Add("/files/material.mtl", "newmtl Basic\nmap_Kd texture.png\n");
                    var texture = new Texture2D(2, 2);
                    server.AddBytes("/files/texture.png", texture.EncodeToPNG());
                    UnityEngine.Object.DestroyImmediate(texture);
                    var asset = await new HostedJsonProvider(server.Url + "/catalog.json").GetAssetAsync("model", CancellationToken.None);
                    var prepared = await AssetImportService.PrepareAsync(asset, asset.Variants[0], CancellationToken.None);
                    ExplorerSettings.instance.AllowRemoteImports = false;
                    Assert.That(AssetImportService.GetPreparedImportBlockReason(prepared), Does.Contain("Remote imports disabled"));
                    Assert.That(server.Requests.Count, Is.EqualTo(1));
                    ExplorerSettings.instance.AllowRemoteImports = true;
                    using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                    {
                        string imported = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
                        var material = AssetDatabase.LoadAssetAtPath<GameObject>(imported).GetComponentInChildren<Renderer>().sharedMaterial;
                        Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(Path.GetDirectoryName(imported).Replace('\\', '/') + "/texture.png"));
                        Assert.That(File.ReadAllText(Path.Combine(root, "imports.json")), Does.Contain("obj-original").And.Contain("Sha256"));
                    }
                }
            }
            finally
            {
                ExplorerSettings.instance.AllowRemoteImports = previous;
                AssetDatabase.DeleteAsset(destination);
                Directory.Delete(root, true);
            }
        }

        [Test]
        public async Task LegacyDependencyFreeEntriesRemainCompatible()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Manifest("{\"id\":\"legacy\",\"format\":\"obj\",\"url\":\"model.obj\"}"));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var asset = await provider.GetAssetAsync("model", CancellationToken.None);
                Assert.That(asset.GlobalId, Is.EqualTo(provider.Id + ":model"));
                Assert.That(asset.Variants[0].Id, Is.EqualTo("legacy"));
                Assert.That(asset.Variants[0].HasDependencies, Is.False);
                Assert.That(asset.Variants[0].DependencyError, Is.Empty);
                Assert.That(ImportPlan.Create(asset.Variants[0]).Files.Count, Is.EqualTo(1));
            }
        }

        [TestCase(false)][TestCase(true)]
        public async Task MissingMemberOrRedirectFailsBeforeAssetsMutation(bool redirect)
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusHostedFailure_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = true;
                using (var server = new LoopbackCatalogFixture())
                {
                    server.Add("/catalog.json", Manifest(Download));
                    server.Add("/files/model.obj", "mtllib material.mtl\n");
                    if (redirect) server.Redirect("/files/material.mtl", server.Url + "/never-fetch");
                    var asset = await new HostedJsonProvider(server.Url + "/catalog.json").GetAssetAsync("model", CancellationToken.None);
                    var prepared = await AssetImportService.PrepareAsync(asset, asset.Variants[0], CancellationToken.None);
                    bool failed = false;
                    try { using (await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None)) { } }
                    catch (System.Net.Http.HttpRequestException) { failed = true; }
                    Assert.That(failed, Is.True);
                    Assert.That(server.Requests.ToArray(), Does.Contain("/files/material.mtl").And.Not.Contain("/never-fetch"));
                    Assert.That(server.Requests.Count, Is.EqualTo(3));
                    Assert.That(Directory.GetFileSystemEntries(root), Is.Empty);
                }
            }
            finally { ExplorerSettings.instance.AllowRemoteImports = previous; Directory.Delete(root); }
        }
    }
}
