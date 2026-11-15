using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;
using System.Reflection;

namespace Example.AssetExplorer.Tests
{
    public sealed class LocalBundleWorkflowTests
    {
        private string root;
        private string destination;
        private CatalogAsset asset;
        private AssetVariant variant;
        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusWorkflow_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusWorkflow_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            File.WriteAllText(Path.Combine(root, "model.obj"), "mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Basic\nf 1/1 2/2 3/3\n");
            File.WriteAllText(Path.Combine(root, "material.mtl"), "newmtl Basic\nmap_Kd texture.png\n");
            var texture = new Texture2D(2, 2);
            File.WriteAllBytes(Path.Combine(root, "texture.png"), texture.EncodeToPNG());
            UnityEngine.Object.DestroyImmediate(texture);
            asset = new CatalogAsset { ProviderId = "fixture", AssetId = "model", Name = "Model", LocalPath = Path.Combine(root, "model.obj") };
            variant = new AssetVariant { Id = "original", LocalPath = asset.LocalPath };
        }
        [TearDown] public void TearDown() { AssetDatabase.DeleteAsset(destination); if (Directory.Exists(root)) Directory.Delete(root, true); }

        [Test]
        public async Task ReviewIsFrozenAndSharedServiceCompletesTwoBoundImports()
        {
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            Assert.That(prepared.Plan.Files.Count, Is.EqualTo(3));
            asset.AssetId = "mutated";
            variant.Id = "mutated";
            string first;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                first = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
            string second;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                second = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
            Assert.That(first, Is.Not.EqualTo(second));
            var material = AssetDatabase.LoadAssetAtPath<GameObject>(first).GetComponentInChildren<Renderer>().sharedMaterial;
            Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(Path.GetDirectoryName(first).Replace('\\', '/') + "/texture.png"));
            string records = File.ReadAllText(Path.Combine(root, "imports.json"));
            Assert.That(records, Does.Contain("fixture:model").And.Contain("original").And.Not.Contain("mutated"));
        }

        [Test]
        public async Task GeometryOnlyPreparedImportKeepsStandaloneOutputShape()
        {
            File.WriteAllText(asset.LocalPath, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
            {
                string output = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(Path.Combine(root, "imports.json")));
                Assert.That(output, Is.EqualTo(destination + "/Model.obj"));
            }
        }

        [Test]
        public async Task ChangedReferencesCannotExpandPreparedAuthorization()
        {
            File.WriteAllText(asset.LocalPath, "v 0 0 0\n");
            var prepared = await AssetImportService.PrepareAsync(asset, variant, CancellationToken.None);
            File.WriteAllText(asset.LocalPath, "mtllib material.mtl\n");
            Assert.ThrowsAsync<FileNotFoundException>(async () => await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None).ConfigureAwait(false));
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
        }

        [Test]
        public async Task WindowReviewsResolvedFilesBeforeEnablingImport()
        {
            asset.Variants.Add(variant);
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            try
            {
                var details = new ScrollView();
                var flags = BindingFlags.Instance | BindingFlags.NonPublic;
                typeof(AssetExplorerWindow).GetField("detailPane", flags).SetValue(window, details);
                typeof(AssetExplorerWindow).GetField("statusLabel", flags).SetValue(window, new Label());
                typeof(AssetExplorerWindow).GetField("selected", flags).SetValue(window, asset);
                typeof(AssetExplorerWindow).GetMethod("BuildDetails", flags).Invoke(window, null);
                if (details.Q<Button>("importSelectedAsset").enabledSelf)
                    Assert.That(details.Q<Label>("importFileSet")?.text, Does.Contain("3 files"), "Import cannot be enabled without a displayed resolved set.");
                for (int i = 0; i < 200 && !details.Q<Button>("importSelectedAsset").enabledSelf; i++) await Task.Delay(10);
                Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.True);
                Assert.That(details.Q<Label>("importFileSet").text, Does.Contain("3 files").And.Contain("model.obj").And.Contain("material.mtl").And.Contain("texture.png"));
                Assert.That(variant.HasDependencies, Is.False, "Review must not mutate provider metadata.");
            }
            finally { UnityEngine.Object.DestroyImmediate(window); }
        }
    }
}
