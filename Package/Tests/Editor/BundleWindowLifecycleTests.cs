using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace Example.AssetExplorer.Tests
{
    public sealed class BundleWindowLifecycleTests
    {
        private const BindingFlags Fields = BindingFlags.Instance | BindingFlags.NonPublic;
        private AssetExplorerWindow window;
        private PanelWindow panel;
        private ScrollView details;
        private string root;
        private string destination;
        private string records;
        private bool previousRemote;
        private string staging;
        private HashSet<string> priorJobs;
        private UnityEngine.Object previousSelection;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusLifetime_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            records = Path.Combine(root, "imports.json");
            destination = "Assets/__NexusLifetime_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            staging = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Staging");
            priorJobs = new HashSet<string>(Directory.Exists(staging) ? Directory.GetDirectories(staging) : Array.Empty<string>());
            previousRemote = ExplorerSettings.instance.AllowRemoteImports;
            previousSelection = Selection.activeObject;
            ExplorerSettings.instance.AllowRemoteImports = true;
            window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            panel = ScriptableObject.CreateInstance<PanelWindow>();
            panel.Show();
            details = new ScrollView(); panel.rootVisualElement.Add(details);
            Set("detailPane", details); Set("statusLabel", new Label("Original status"));
            Set("importDestination", destination); Set("importRecordStore", new ImportRecordStore(records));
        }

        [TearDown]
        public void TearDown()
        {
            if (window != null) UnityEngine.Object.DestroyImmediate(window);
            if (panel != null) panel.Close();
            ExplorerSettings.instance.AllowRemoteImports = previousRemote;
            Selection.activeObject = previousSelection;
            AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        private void Set(string field, object value) => typeof(AssetExplorerWindow).GetField(field, Fields).SetValue(window, value);
        private void Select(CatalogAsset asset)
        {
            Set("selected", asset);
            typeof(AssetExplorerWindow).GetMethod("BuildDetails", Fields).Invoke(window, null);
        }
        private static void Submit(Button button) { button.Focus(); using (var e = NavigationSubmitEvent.GetPooled()) button.SendEvent(e); }
        private async Task WaitForNoNewJobs()
        {
            for (int i = 0; i < 300 && Directory.Exists(staging) && Directory.GetDirectories(staging).Any(p => !priorJobs.Contains(p)); i++) await Task.Delay(10);
            Assert.That(Directory.Exists(staging) ? Directory.GetDirectories(staging).Where(p => !priorJobs.Contains(p)).ToArray() : Array.Empty<string>(), Is.Empty);
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
            Assert.That(File.Exists(records), Is.False);
        }

        [TestCase(false)][TestCase(true)]
        public async Task MissingCompanionFailureLeavesWindowReadyForAnExplicitRetry(bool remote)
        {
            using (var server = new LoopbackCatalogFixture())
            {
                const string obj = "mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
                const string mtl = "newmtl Basic\n";
                string model = Path.Combine(root, "model.obj"), material = Path.Combine(root, "material.mtl");
                File.WriteAllText(model, obj); File.WriteAllText(material, mtl);
                server.Add("/model.obj", obj);
                var variant = new AssetVariant { PrimaryPath = "model.obj", LocalPath = remote ? "" : model, DownloadUrl = remote ? server.Url + "/model.obj" : "", HasDependencies = remote };
                if (remote) variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", DownloadUrl = server.Url + "/material.mtl" });
                var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "retry", Name = "Retry" }; asset.Variants.Add(variant);
                Select(asset);
                var import = details.Q<Button>("importSelectedAsset");
                for (int i = 0; i < 200 && !import.enabledSelf; i++) await Task.Delay(10);
                Assert.That(import.enabledSelf, Is.True);
                File.Delete(material);
                Submit(import);
                for (int i = 0; i < 300 && !import.enabledSelf; i++) await Task.Delay(10);
                Assert.That(details.Q<Label>("importStatus").text, Does.StartWith("Import failed:"));
                await WaitForNoNewJobs();
                if (remote) server.Add("/material.mtl", mtl); else File.WriteAllText(material, mtl);
                Submit(import);
                for (int i = 0; i < 300 && !import.enabledSelf; i++) await Task.Delay(10);
                Assert.That(details.Q<Label>("importStatus").text, Does.StartWith("Imported 2 files:"));
                Assert.That(File.ReadAllText(records), Does.Contain("fixture:retry").And.Contain("Sha256"));
                Assert.That(Selection.activeObject, Is.Not.Null);
            }
        }

        [TestCase("cancel")][TestCase("selection")][TestCase("close")]
        public async Task DelayedDownloadCannotCompleteAfterItsLifetimeEnds(string action)
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/model.fbx", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                var variant = new AssetVariant { Id = "bundle", PrimaryPath = "model.fbx", DownloadUrl = server.Url + "/model.fbx", HasDependencies = true };
                variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", DownloadUrl = server.Url + "/texture.png" });
                var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "lifetime", Name = "Lifetime" };
                asset.Variants.Add(variant);
                Select(asset);
                var import = details.Q<Button>("importSelectedAsset");
                for (int i = 0; i < 200 && !import.enabledSelf; i++) await Task.Delay(10);
                Assert.That(import.enabledSelf, Is.True);
                Assert.That(server.Requests.Count, Is.Zero, "Selection must not download model bytes.");
                Submit(import);
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));
                for (int i = 0; i < 200 && !details.Q<Label>("importStatus").text.Contains(" KB") && !details.Q<Label>("importStatus").text.Contains(" MB"); i++) await Task.Delay(10);
                Assert.That(details.Q<Label>("importStatus").text, Does.StartWith("Staging 1/2:").And.Not.Contain(" bytes"));
                Assert.That(details.Q<DropdownField>("importVariant").enabledSelf, Is.False);
                Assert.That(details.Query<Button>().ToList().Single(b => b.text == "Refresh variants").enabledSelf, Is.False);
                await Task.Delay(50);
                if (action == "cancel") Submit(details.Query<Button>().ToList().Single(b => b.text == "Cancel import"));
                else if (action == "selection") Select(null);
                else UnityEngine.Object.DestroyImmediate(window);
                await WaitForNoNewJobs();
                await Task.Delay(100);
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/model.fbx" }));
                if (action == "selection") Assert.That(details.Q<Label>("importFileSet"), Is.Null);
                if (action == "cancel") Assert.That(details.Q<Label>("importStatus").text, Does.Contain("canceled"));
            }
        }

        [Test]
        public async Task StartingImportMovesFocusToCancelAndRestoresIt()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/model.obj", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                var variant = new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "model.obj", DownloadUrl = server.Url + "/model.obj" };
                var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "focus", Name = "Focus" };
                asset.Variants.Add(variant);
                Select(asset);
                var import = details.Q<Button>("importSelectedAsset");
                for (int i = 0; i < 200 && !import.enabledSelf; i++) await Task.Delay(10);
                Assert.That(import.enabledSelf, Is.True);
                import.Focus();
                await Task.Delay(50);
                Assert.That(details.focusController.focusedElement, Is.SameAs(import));

                Submit(import);
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));
                await Task.Delay(80);
                var cancel = details.Query<Button>().ToList().Single(button => button.text == "Cancel import");
                Assert.That(details.focusController.focusedElement, Is.SameAs(cancel), "Starting an import must move keyboard focus to Cancel import while the Import button is disabled.");

                Submit(cancel);
                for (int i = 0; i < 300 && !import.enabledSelf; i++) await Task.Delay(10);
                await Task.Delay(80);
                Assert.That(details.Q<Label>("importStatus").text, Does.Contain("canceled"));
                Assert.That(details.focusController.focusedElement, Is.SameAs(import), "Cancelling must return focus to the Import button.");
                await WaitForNoNewJobs();
            }
        }

        [Test]
        public async Task LocalParsingCannotRepopulateDetailsAfterReselection()
        {
            string source = Path.Combine(root, "large.obj");
            using (var writer = new StreamWriter(source)) for (int i = 0; i < 4096; i++) writer.WriteLine("#" + new string('x', 2047));
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "large", LocalPath = source };
            asset.Variants.Add(new AssetVariant { LocalPath = source });
            Select(asset); Select(null);
            await Task.Delay(100);
            Assert.That(details.Q<Label>("importFileSet"), Is.Null);
            Assert.That(details.Q<Button>("importSelectedAsset"), Is.Null);
            await WaitForNoNewJobs();
        }

        [TestCase(false)][TestCase(true)]
        public async Task LateBundleLookupCannotReviveClosedOrReselectedDetails(bool close)
        {
            var provider = new DelayedProvider();
            var service = new CatalogService(); service.Providers.Add(provider); Set("service", service);
            Select(new CatalogAsset { ProviderId = provider.Id, AssetId = "model" });
            Assert.That(provider.Token.CanBeCanceled, Is.True);
            if (close) UnityEngine.Object.DestroyImmediate(window); else Select(null);
            Assert.That(provider.Token.IsCancellationRequested, Is.True);
            var variant = new AssetVariant { PrimaryPath = "model.fbx", DownloadUrl = "https://example.com/model.fbx", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "t.png", DownloadUrl = "https://example.com/t.png" });
            provider.Completion.SetResult(new[] { variant });
            await Task.Delay(50);
            if (!close) Assert.That(details.Q<Label>("importFileSet"), Is.Null);
            await WaitForNoNewJobs();
        }

        private sealed class DelayedProvider : IAssetCatalogProvider
        {
            public string Id => "delayed";
            public string DisplayName => "Delayed fixture";
            internal CancellationToken Token;
            internal readonly TaskCompletionSource<IReadOnlyList<AssetVariant>> Completion = new TaskCompletionSource<IReadOnlyList<AssetVariant>>();
            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct) { Token = ct; return Completion.Task; }
            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct) => throw new NotSupportedException();
        }
        private sealed class PanelWindow : EditorWindow { }
    }
}
