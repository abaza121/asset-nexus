using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class PolyHavenDependencyTests
    {
        [Test]
        public async Task DeclaredFbxIncludeUsesTheSharedImporterTwice()
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusPolyStyle_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string destination = "Assets/__NexusPolyStyle_" + Guid.NewGuid().ToString("N");
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = true;
                using (var server = new LoopbackCatalogFixture())
                {
                    string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
                    server.AddBytes("/model.fbx", File.ReadAllBytes(Path.Combine(package, "Tests/Editor/Fixtures/basic-textured.fbx")));
                    var texture = new Texture2D(2, 2); texture.SetPixels(new[] { Color.red, Color.red, Color.red, Color.red }); texture.Apply();
                    server.AddBytes("/diffuse.png", texture.EncodeToPNG()); UnityEngine.Object.DestroyImmediate(texture);
                    var variant = PolyHavenProvider.ParseVariants("{\"fbx\":{\"1k\":{\"url\":\"" + server.Url + "/model.fbx\",\"include\":{\"diffuse.png\":{\"url\":\"" + server.Url + "/diffuse.png\"}}}}}")[0];
                    var asset = new CatalogAsset { ProviderId = "polyhaven", AssetId = "controlled-fixture", Name = "ControlledFbx" };
                    var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
                    Assert.That(server.Requests.Count, Is.Zero);
                    string first = null;
                    for (int i = 0; i < 2; i++)
                        using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                        {
                            string path = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
                            var model = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                            Assert.That(AssetDatabase.GetAssetPath(model.GetComponentInChildren<Renderer>().sharedMaterial.mainTexture), Is.EqualTo(Path.GetDirectoryName(path).Replace('\\', '/') + "/diffuse.png"));
                            if (i == 0) first = path; else Assert.That(path, Is.Not.EqualTo(first));
                            Assert.That(File.Exists(first), Is.True);
                        }
                    Assert.That(server.Requests.Count, Is.EqualTo(4));
                    Assert.That(File.ReadAllText(Path.Combine(root, "imports.json")), Does.Contain("polyhaven:controlled-fixture").And.Contain("fbx/1k").And.Contain("Sha256"));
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
        public void IncludeObjectPreservesPathsSizesChecksumsAndIdentity()
        {
            var variants = PolyHavenProvider.ParseVariants("{\"obj\":{\"1k\":{\"url\":\"https://example.com/model.obj\",\"size\":12,\"md5\":\"0123456789abcdef0123456789abcdef\",\"include\":{\"materials/model.mtl\":{\"url\":\"https://example.com/model.mtl\",\"size\":3},\"textures/color.png\":{\"url\":\"https://example.com/color.png\",\"md5\":\"abcdef0123456789abcdef0123456789\"}}}}}");
            Assert.That(variants.Count, Is.EqualTo(1));
            var variant = variants[0];
            Assert.That(variant.Id, Is.EqualTo("obj/1k"));
            Assert.That(variant.PrimaryPath, Is.EqualTo("model.obj"));
            Assert.That(variant.SizeBytes, Is.EqualTo(12));
            Assert.That(variant.Dependencies.Count, Is.EqualTo(2));
            Assert.That(variant.Dependencies[0].RelativePath, Is.EqualTo("materials/model.mtl"));
            Assert.That(variant.Dependencies[1].SizeBytes, Is.Null);
            Assert.That(variant.Dependencies[1].Md5, Is.EqualTo("abcdef0123456789abcdef0123456789"));
            Assert.That(ImportPlan.Create(variant).Files.Count, Is.EqualTo(3));
        }

        [TestCase("null")][TestCase("[\"texture.png\"]")][TestCase("{\"texture.png\":null}")]
        [TestCase("{\"texture.png\":{\"size\":2}}")][TestCase("{\"../escape.png\":{\"url\":\"https://example.com/t.png\"}}")]
        [TestCase("{\"texture.exe\":{\"url\":\"https://example.com/t.exe\"}}")]
        [TestCase("{\"texture.png\":{\"url\":\"http://example.com/t.png\"}}")]
        [TestCase("{\"texture.png\":{\"url\":\"https://example.com/t.png\",\"size\":\"unknown\"}}")]
        [TestCase("{\"texture.png\":{\"url\":\"https://example.com/t.png\",\"md5\":\"wrong\"}}")]
        public void MalformedIncludesBlockOnlyTheirVariant(string include)
        {
            string json = "{\"bad\":{\"url\":\"https://example.com/model.fbx\",\"include\":" + include + "},\"good\":{\"url\":\"https://example.com/standalone.obj\"}}";
            var variants = PolyHavenProvider.ParseVariants(json);
            Assert.That(variants.Count, Is.EqualTo(2));
            Assert.That(variants[0].DependencyError, Is.Not.Empty);
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variants[0]));
            Assert.That(variants[1].DependencyError, Is.Empty);
            Assert.That(ImportPlan.Create(variants[1]).Files.Count, Is.EqualTo(1));
        }

        [Test]
        public void InvalidPrimaryUrlCannotExposeIncludeFilesAsStandaloneVariants()
        {
            var variants = PolyHavenProvider.ParseVariants("{\"bad\":{\"url\":1,\"include\":{\"texture.png\":{\"url\":\"https://example.com/t.png\"}}},\"good\":{\"url\":\"https://example.com/model.obj\"}}");
            Assert.That(variants.Count, Is.EqualTo(2));
            Assert.That(variants[0].DependencyError, Is.Not.Empty);
            Assert.That(variants[1].Id, Is.EqualTo("good"));
        }
    }
}
