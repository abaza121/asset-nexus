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
    public sealed class BatchImportWindowTests
    {
        private const BindingFlags Fields = BindingFlags.Instance | BindingFlags.NonPublic;
        private AssetExplorerWindow window;
        private PanelWindow panel;
        private ScrollView details;
        private ListView browser;
        private string root;
        private string destination;
        private string records;
        private bool previousRemote;
        private string staging;
        private HashSet<string> priorJobs;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBatchWindow_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            records = Path.Combine(root, "imports.json");
            destination = "Assets/__NexusBatchWindow_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            staging = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Staging");
            priorJobs = new HashSet<string>(Directory.Exists(staging) ? Directory.GetDirectories(staging) : Array.Empty<string>());
            previousRemote = ExplorerSettings.instance.AllowRemoteImports;
            window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            panel = ScriptableObject.CreateInstance<PanelWindow>();
            panel.Show();
            details = new ScrollView();
            browser = new ListView { selectionType = SelectionType.Multiple };
            panel.rootVisualElement.Add(browser);
            panel.rootVisualElement.Add(details);
            Set("detailPane", details);
            Set("browser", browser);
            Set("statusLabel", new Label("Ready"));
            Set("service", new CatalogService());
            Set("curationFilter", new DropdownField("Curation", new List<string> { "All assets", "Favorites" }, 0));
            Set("sortField", new DropdownField("Sort", new List<string> { "Name", "Type", "Provider" }, 0));
            Set("providerFilter", new DropdownField("Provider", new List<string> { "All providers" }, 0));
            Set("queryField", new TextField { value = "" });
            Set("searchButton", new Button());
            Set("refreshButton", new Button());
            Set("applySettingsButton", new Button());
            Set("compactViewToggle", new Toggle("Compact cards"));
            Set("importDestination", destination);
            Set("importRecordStore", new ImportRecordStore(records));
            browser.RegisterCallback<KeyDownEvent>(evt =>
                typeof(AssetExplorerWindow).GetMethod("OnBrowserKeyDown", Fields).Invoke(window, new object[] { evt }), TrickleDown.TrickleDown);
        }

        [TearDown]
        public void TearDown()
        {
            if (window != null) UnityEngine.Object.DestroyImmediate(window);
            if (panel != null) panel.Close();
            ExplorerSettings.instance.AllowRemoteImports = previousRemote;
            if (AssetDatabase.IsValidFolder(destination)) AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        private static object Get(AssetExplorerWindow target, string field)
            => typeof(AssetExplorerWindow).GetField(field, Fields).GetValue(target);

        private void Set(string field, object value)
            => typeof(AssetExplorerWindow).GetField(field, Fields).SetValue(window, value);

        private void SetAssets(List<CatalogAsset> assets)
        {
            Set("assets", assets);
            Set("fetchedAssets", assets);
            browser.itemsSource = assets;
            browser.Rebuild();
        }

        private void Select(params int[] indices)
        {
            Set("suppressSelectionNotifications", true);
            try
            {
                if (indices.Length > 0) browser.SetSelection((IEnumerable<int>)indices);
                else browser.ClearSelection();
            }
            finally
            {
                Set("suppressSelectionNotifications", false);
            }
            typeof(AssetExplorerWindow).GetMethod("ApplyBrowserSelection", Fields)
                .Invoke(window, new object[] { (IEnumerable<int>)indices });
        }

        private List<string> SelectedIds()
            => ((List<CatalogAsset>)Get(window, "selectedAssets")).Select(asset => asset.GlobalId).ToList();

        private async Task SendKey(KeyCode code, EventModifiers modifiers)
        {
            browser.Focus();
            using (var evt = KeyDownEvent.GetPooled('\0', code, modifiers)) browser.SendEvent(evt);
            await Task.Delay(30);
        }

        private void AssertListControlsEnabled(bool expected)
        {
            Assert.That(browser.enabledSelf, Is.EqualTo(expected), "browser");
            Assert.That(((TextField)Get(window, "queryField")).enabledSelf, Is.EqualTo(expected), "query");
            Assert.That(((DropdownField)Get(window, "providerFilter")).enabledSelf, Is.EqualTo(expected), "provider");
            Assert.That(((Button)Get(window, "searchButton")).enabledSelf, Is.EqualTo(expected), "search");
            Assert.That(((Button)Get(window, "refreshButton")).enabledSelf, Is.EqualTo(expected), "refresh");
            Assert.That(((DropdownField)Get(window, "curationFilter")).enabledSelf, Is.EqualTo(expected), "curation");
            Assert.That(((DropdownField)Get(window, "sortField")).enabledSelf, Is.EqualTo(expected), "sort");
            Assert.That(((Toggle)Get(window, "compactViewToggle")).enabledSelf, Is.EqualTo(expected), "compact");
            Assert.That(((Button)Get(window, "applySettingsButton")).enabledSelf, Is.EqualTo(expected), "apply");
        }

        private static void Submit(Button button)
        {
            button.Focus();
            using (var evt = NavigationSubmitEvent.GetPooled()) button.SendEvent(evt);
        }

        private static async Task WaitUntil(Func<bool> condition, int milliseconds = 15000)
        {
            for (int i = 0; i < milliseconds / 10 && !condition(); i++) await Task.Delay(10);
            Assert.That(condition(), Is.True);
        }

        private async Task WaitForNoNewJobs()
        {
            for (int i = 0; i < 300 && Directory.Exists(staging) && Directory.GetDirectories(staging).Any(p => !priorJobs.Contains(p)); i++)
                await Task.Delay(10);
            Assert.That(Directory.Exists(staging) ? Directory.GetDirectories(staging).Where(p => !priorJobs.Contains(p)).ToArray() : Array.Empty<string>(), Is.Empty);
        }

        private string Obj(string name)
        {
            string path = Path.Combine(root, name + ".obj");
            File.WriteAllText(path, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
            return path;
        }

        private CatalogAsset LocalAsset(string id, string name, string localPath)
        {
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = id, Name = name, LicenseId = "unknown" };
            asset.Variants.Add(new AssetVariant { Id = "original", Format = "obj", LocalPath = localPath });
            return asset;
        }

        private CatalogAsset BlockedExtensionAsset(string id, string name)
        {
            string path = Path.Combine(root, id + ".zip");
            File.WriteAllText(path, "not really a zip");
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = id, Name = name, LicenseId = "unknown" };
            asset.Variants.Add(new AssetVariant { Id = "zip", Format = "zip", LocalPath = path });
            return asset;
        }

        [Serializable]
        private sealed class Record
        {
            public string GlobalId;
            public string VariantId;
            public string AssetPath;
            public string SourceUrl;
            public string License;
            public string Sha256;
        }

        [Serializable]
        private sealed class RecordList
        {
            public Record[] items;
        }

        private static Record[] ReadRecords(string path)
        {
            return JsonUtility.FromJson<RecordList>("{\"items\":" + File.ReadAllText(path) + "}").items;
        }

        [Test]
        public async Task SingleSelectionKeepsExistingDetailsAndImportControls()
        {
            string obj = Obj("single");
            var asset = LocalAsset("single", "Single", obj);
            SetAssets(new List<CatalogAsset> { asset });
            Select(0);

            Assert.That(Get(window, "selected"), Is.SameAs(asset));
            Assert.That(details.Q<Button>("batchImportButton"), Is.Null);
            Assert.That(details.Q<Button>("batchCancelButton"), Is.Null);
            var import = details.Q<Button>("importSelectedAsset");
            Assert.That(import, Is.Not.Null);
            await WaitUntil(() => import.enabledSelf);
            Assert.That(details.Q<DropdownField>("importVariant").index, Is.EqualTo(0));
            Assert.That(details.Q<Label>("importFileSet").text, Does.Contain("1 file;"));
        }

        [Test]
        public async Task BatchViewShowsVariantFilesSizeAndReasonsAndAllowsChangeAndRemove()
        {
            string first = Obj("first");
            string second = Obj("second");
            var readyA = LocalAsset("a", "Ready A", first);
            string zipPath = Path.Combine(root, "bad.zip");
            File.WriteAllText(zipPath, "not really a zip");
            readyA.Variants.Add(new AssetVariant { Id = "zip", Format = "zip", LocalPath = zipPath });
            var blocked = BlockedExtensionAsset("zip", "Blocked");
            var readyB = LocalAsset("b", "Ready B", second);
            SetAssets(new List<CatalogAsset> { readyA, blocked, readyB });
            Select(0, 1, 2);

            var rows = details.Query<VisualElement>("batchRow").ToList();
            Assert.That(rows.Count, Is.EqualTo(3));
            Assert.That(details.Q<Button>("importSelectedAsset"), Is.Null);
            var import = details.Q<Button>("batchImportButton");
            Assert.That(import, Is.Not.Null);
            await WaitUntil(() => import.enabledSelf);

            Assert.That(import.text, Is.EqualTo("Import 2 assets"));
            Assert.That(rows[0].Q<DropdownField>("batchVariant").index, Is.EqualTo(0));
            Assert.That(rows[0].Q<Label>("batchFileSet").text, Does.Contain("1 file; ").And.Contain(new FileInfo(first).Length.ToString()));
            Assert.That(rows[1].Q<Label>("batchReason").text, Does.Contain("Cannot import"));
            Assert.That(rows[2].Q<Label>("batchFileSet").text, Does.Contain("1 file; "));
            Assert.That(details.Q<Label>("batchSummary").text, Does.Contain("2 ready to import").And.Contain("1 blocked"));

            rows[0].Q<DropdownField>("batchVariant").index = 1;
            await WaitUntil(() => details.Query<Label>("batchReason").ToList().Any(label => label.text.Contains("Unsupported")));
            await WaitUntil(() => details.Q<Button>("batchImportButton").text == "Import 1 asset");
            Assert.That(details.Q<Button>("batchImportButton").enabledSelf, Is.True);
            details.Query<VisualElement>("batchRow").ToList()[0].Q<DropdownField>("batchVariant").index = 0;
            await WaitUntil(() => details.Q<Button>("batchImportButton").text == "Import 2 assets");

            Submit(details.Query<VisualElement>("batchRow").ToList()[1].Q<Button>("batchRemove"));
            Assert.That(details.Query<VisualElement>("batchRow").ToList().Count, Is.EqualTo(2));
            await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
            Assert.That(details.Q<Button>("batchImportButton").text, Is.EqualTo("Import 2 assets"));

            Submit(details.Query<VisualElement>("batchRow").ToList()[1].Q<Button>("batchRemove"));
            Assert.That(details.Q<Button>("batchImportButton"), Is.Null);
            Assert.That(details.Q<Button>("importSelectedAsset"), Is.Not.Null);
            Assert.That(((CatalogAsset)Get(window, "selected")).AssetId, Is.EqualTo("a"));
        }

        [Test]
        public void BatchImportUsesDefaultProvenanceStoreWhenWindowHasNoOverride()
        {
            Set("importRecordStore", null);
            var store = (ImportRecordStore)typeof(AssetExplorerWindow)
                .GetMethod("ResolveImportRecordStore", Fields).Invoke(window, null);
            Assert.That(store, Is.Not.Null);
            var path = (string)typeof(ImportRecordStore).GetField("path", Fields).GetValue(store);
            Assert.That(path.Replace('\\', '/'), Does.EndWith("ProjectSettings/AssetExplorer/imports.json"));
        }

        [Test]
        public void MoreThanFiftyAssetsShowsLimitMessageAndDisablesImport()
        {
            var many = Enumerable.Range(0, 51)
                .Select(i => new CatalogAsset { ProviderId = "fixture", AssetId = "a" + i, Name = "Asset " + i })
                .ToList();
            SetAssets(many);
            Select(Enumerable.Range(0, 51).ToArray());

            Assert.That(details.Q<Label>("batchLimitMessage"), Is.Not.Null);
            Assert.That(details.Q<Label>("batchLimitMessage").text, Does.Contain("51").And.Contain("50"));
            Assert.That(details.Q<Button>("batchImportButton").enabledSelf, Is.False);
            Assert.That(details.Q<Button>("batchImportButton").text, Is.EqualTo("Import 51 assets"));
            Assert.That(details.Query<VisualElement>("batchRow").ToList().Count, Is.EqualTo(51));
        }

        [Test]
        public async Task SelectionSurvivesSortFilterViewAndSearchForListedAssets()
        {
            var charlie = new CatalogAsset { ProviderId = "p-b", AssetId = "c", Name = "Charlie", AssetType = "texture" };
            var alpha = new CatalogAsset { ProviderId = "p-a", AssetId = "a", Name = "alpha", AssetType = "model" };
            var bravo = new CatalogAsset { ProviderId = "p-c", AssetId = "b", Name = "Bravo", AssetType = "model" };
            var list = new List<CatalogAsset> { charlie, alpha, bravo };
            SetAssets(list);
            Select(0, 2);
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "p-b:c", "p-c:b" }));

            typeof(AssetExplorerWindow).GetMethod("ApplyCurationFilter", Fields).Invoke(window, null);
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "p-b:c", "p-c:b" }));
            Assert.That(browser.selectedIndices, Is.EquivalentTo(new[] { 1, 2 }));

            typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { true });
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "p-b:c", "p-c:b" }));
            Assert.That(browser.selectedIndices, Is.EquivalentTo(new[] { 1, 2 }));
            typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { false });
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "p-b:c", "p-c:b" }));

            var provider = new ListProvider(list);
            var service = new CatalogService();
            service.Providers.Add(provider);
            Set("service", service);
            var refresh = (Task)typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields).Invoke(window, new object[] { false });
            await refresh;
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "p-b:c", "p-c:b" }));
            Assert.That(details.Q<Button>("batchImportButton"), Is.Not.Null, "Restored multi-selection must still show the batch view.");
        }

        [Test]
        public async Task WindowBatchImportShowsPerAssetResultsAndCounts()
        {
            string first = Obj("first");
            string second = Obj("second");
            var readyA = LocalAsset("a", "Ready A", first);
            var blocked = BlockedExtensionAsset("zip", "Blocked");
            var readyB = LocalAsset("b", "Ready B", second);
            SetAssets(new List<CatalogAsset> { readyA, blocked, readyB });
            Select(0, 1, 2);
            await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
            var batchImportFocus = details.Q<Button>("batchImportButton");
            batchImportFocus.Focus();
            Submit(batchImportFocus);
            await WaitUntil(() => details.Q<Label>("batchStatus").text.StartsWith("Batch finished:"));
            await Task.Delay(60);
            Assert.That(panel.rootVisualElement.focusController.focusedElement, Is.Not.Null, "Focus must move somewhere sensible after a batch import finishes.");

            Assert.That(details.Q<Label>("batchStatus").text, Does.Contain("Imported 2").And.Contain("failed 0").And.Contain("skipped 1").And.Contain("cancelled 0"));
            Assert.That(details.Q<Label>("batchSummary").text, Does.Contain("Imported 2").And.Contain("skipped 1"));
            var rows = details.Query<VisualElement>("batchRow").ToList();
            Assert.That(rows[0].Q<Label>("batchReason").text, Does.StartWith("Imported 1 file:"));
            Assert.That(rows[1].Q<Label>("batchReason").text, Does.StartWith("Skipped:"));
            Assert.That(rows[2].Q<Label>("batchReason").text, Does.StartWith("Imported 1 file:"));
            Assert.That(details.Q<Button>("batchImportButton").enabledSelf, Is.False);
            string destinationFull = Path.Combine(Directory.GetCurrentDirectory(), destination);
            Assert.That(Directory.GetFiles(destinationFull, "*.obj").Length, Is.EqualTo(2));
            var saved = ReadRecords(records);
            Assert.That(saved, Has.Length.EqualTo(2));
            Assert.That(saved.Select(record => record.GlobalId), Is.EquivalentTo(new[] { "fixture:a", "fixture:b" }));
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task ClosingWindowDuringBatchCancelsStagingAndKeepsEarlierImports()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/slow.obj", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                string first = Obj("first");
                var ready = LocalAsset("a", "Ready", first);
                var slow = new CatalogAsset { ProviderId = "fixture", AssetId = "slow", Name = "Slow" };
                slow.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "slow.obj", DownloadUrl = server.Url + "/slow.obj" });
                SetAssets(new List<CatalogAsset> { ready, slow });
                Select(0, 1);
                await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
                var batch = (BatchImport)Get(window, "currentBatch");
                Submit(details.Q<Button>("batchImportButton"));
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));

                UnityEngine.Object.DestroyImmediate(window);
                window = null;

                await WaitUntil(() => !batch.IsImporting, 10000);
                Assert.That(batch.Summary.Imported, Is.EqualTo(1));
                Assert.That(batch.Summary.Cancelled, Is.EqualTo(1));
                Assert.That(batch.Items[0].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
                Assert.That(batch.Items[1].Outcome, Is.EqualTo(BatchImportOutcome.Cancelled));
                string destinationFull = Path.Combine(Directory.GetCurrentDirectory(), destination);
                Assert.That(Directory.GetFiles(destinationFull, "*.obj").Length, Is.EqualTo(1));
                var saved = ReadRecords(records);
                Assert.That(saved, Has.Length.EqualTo(1));
                Assert.That(saved[0].GlobalId, Is.EqualTo("fixture:a"));
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task RemovingRowKeepsOtherChoicesAndResolvedSets()
        {
            string a1 = Path.Combine(root, "a1.obj");
            string a2 = Path.Combine(root, "a2.obj");
            string b1 = Path.Combine(root, "b1.obj");
            string b2 = Path.Combine(root, "b2.obj");
            string c1 = Path.Combine(root, "c1.obj");
            string c2 = Path.Combine(root, "c2.obj");
            foreach (var path in new[] { a1, a2, b1, b2, c1, c2 })
                File.WriteAllText(path, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n" + new string('#', path.EndsWith("2.obj") ? 1024 : 0));
            string zip = Path.Combine(root, "bad.zip");
            File.WriteAllText(zip, "not really a zip");
            var provider = new VariantProvider();
            provider.Variants["a"] = new List<AssetVariant> { new AssetVariant { Id = "zip", Format = "zip", LocalPath = zip }, new AssetVariant { Id = "one", Format = "obj", LocalPath = a1 }, new AssetVariant { Id = "two", Format = "obj", LocalPath = a2 } };
            provider.Variants["b"] = new List<AssetVariant> { new AssetVariant { Id = "zip", Format = "zip", LocalPath = zip }, new AssetVariant { Id = "one", Format = "obj", LocalPath = b1 }, new AssetVariant { Id = "two", Format = "obj", LocalPath = b2 } };
            provider.Variants["c"] = new List<AssetVariant> { new AssetVariant { Id = "zip", Format = "zip", LocalPath = zip }, new AssetVariant { Id = "one", Format = "obj", LocalPath = c1 }, new AssetVariant { Id = "two", Format = "obj", LocalPath = c2 } };
            var service = new CatalogService();
            service.Providers.Add(provider);
            Set("service", service);
            var assets = new List<CatalogAsset>
            {
                new CatalogAsset { ProviderId = "fixture", AssetId = "a", Name = "A" },
                new CatalogAsset { ProviderId = "fixture", AssetId = "b", Name = "B" },
                new CatalogAsset { ProviderId = "fixture", AssetId = "c", Name = "C" }
            };
            SetAssets(assets);
            Select(0, 1, 2);
            await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
            Assert.That(provider.Calls.Values.Sum(), Is.EqualTo(3));
            var rows = details.Query<VisualElement>("batchRow").ToList();
            Assert.That(rows[0].Q<DropdownField>("batchVariant").index, Is.EqualTo(1));

            rows[0].Q<DropdownField>("batchVariant").index = 2;
            await WaitUntil(() => ((BatchImport)Get(window, "currentBatch")).Items[0].VariantIndex == 2 && ((BatchImport)Get(window, "currentBatch")).Items[0].Prepared != null);
            var batch = (BatchImport)Get(window, "currentBatch");
            var itemA = batch.Items[0];
            var itemB = batch.Items[1];
            var itemC = batch.Items[2];
            var preparedA = itemA.Prepared;
            var preparedB = itemB.Prepared;
            Assert.That(preparedB, Is.Not.Null);
            var filesTextA = details.Query<VisualElement>("batchRow").ToList()[0].Q<Label>("batchFileSet").text;
            Assert.That(filesTextA, Does.Contain("1 file; ").And.Contain("KB"));

            Submit(rows[2].Q<Button>("batchRemove"));

            var focusedAfterRemove = details.focusController.focusedElement as VisualElement;
            Assert.That(focusedAfterRemove, Is.Not.Null, "Focus must move to a sensible control after removing a batch row.");
            Assert.That(details.panel != null && focusedAfterRemove.panel == details.panel, Is.True, "Focus must remain in the window after removing a batch row.");
            Assert.That(details.Query<VisualElement>("batchRow").ToList().Count, Is.EqualTo(2));
            Assert.That(Get(window, "currentBatch"), Is.SameAs(batch), "Removing a row must not rebuild the batch.");
            Assert.That(batch.Items.Count, Is.EqualTo(2));
            Assert.That(itemA.VariantIndex, Is.EqualTo(2));
            Assert.That(itemA.Prepared, Is.SameAs(preparedA));
            Assert.That(itemB.Prepared, Is.SameAs(preparedB));
            Assert.That(itemB.VariantIndex, Is.EqualTo(1));
            Assert.That(provider.Calls.Values.Sum(), Is.EqualTo(3), "Removal must not re-run variant lookup or preparation for remaining rows.");
            var remainingRows = details.Query<VisualElement>("batchRow").ToList();
            Assert.That(remainingRows[0].Q<DropdownField>("batchVariant").index, Is.EqualTo(2));
            Assert.That(remainingRows[0].Q<Label>("batchFileSet").text, Is.EqualTo(filesTextA));
            Assert.That(remainingRows[1].Q<Label>("batchFileSet").text, Does.Contain("1 file; "));
            Assert.That(SelectedIds(), Is.EquivalentTo(new[] { "fixture:a", "fixture:b" }));
            Assert.That(browser.selectedIndices, Is.EquivalentTo(new[] { 0, 1 }));

            remainingRows[1].Q<DropdownField>("batchVariant").index = 2;
            await WaitUntil(() => itemB.VariantIndex == 2 && itemB.Prepared != null);
            Assert.That(provider.Calls.Values.Sum(), Is.EqualTo(3), "Changing a variant of a remaining row must use its loaded variants, not a stale row index.");

            Submit(details.Query<VisualElement>("batchRow").ToList()[1].Q<Button>("batchRemove"));
            Assert.That(details.Q<Button>("batchImportButton"), Is.Null);
            Assert.That(details.Q<Button>("importSelectedAsset"), Is.Not.Null);
            Assert.That(((CatalogAsset)Get(window, "selected")).AssetId, Is.EqualTo("a"));
            Assert.That(SelectedIds(), Is.EqualTo(new[] { "fixture:a" }));
        }

        [Test]
        public async Task RemovingFromOversizedBatchDownToFiftyStartsPreparation()
        {
            var many = Enumerable.Range(0, 51)
                .Select(i => new CatalogAsset { ProviderId = "fixture", AssetId = "a" + i, Name = "Asset " + i })
                .ToList();
            SetAssets(many);
            Select(Enumerable.Range(0, 51).ToArray());
            Assert.That(details.Q<Label>("batchLimitMessage"), Is.Not.Null);
            var batch = (BatchImport)Get(window, "currentBatch");
            Assert.That(batch.ExceedsLimit, Is.True);
            Assert.That(batch.Items.Any(item => item.IsResolved), Is.False);

            Submit(details.Query<VisualElement>("batchRow").ToList()[50].Q<Button>("batchRemove"));

            Assert.That(batch.Count, Is.EqualTo(50));
            Assert.That(batch.ExceedsLimit, Is.False);
            Assert.That(details.Q<Label>("batchLimitMessage"), Is.Null);
            await WaitUntil(() => batch.Items.All(item => item.IsResolved && !item.IsPreparing));
            Assert.That(batch.Items.All(item => item.Reason != null), Is.True);
            Assert.That(details.Query<VisualElement>("batchRow").ToList().All(row => row.Q<Label>("batchReason").text.StartsWith("Cannot import:")), Is.True);
            Assert.That(details.Q<Button>("batchImportButton").enabledSelf, Is.False);
        }

        [Test]
        public async Task ShiftArrowShrinksExtendsUpwardAndScrolls()
        {
            panel.position = new Rect(50, 50, 320, 220);
            browser.style.height = 120;
            var many = Enumerable.Range(0, 20)
                .Select(i => new CatalogAsset { ProviderId = "fixture", AssetId = "a" + i, Name = "Row " + i })
                .ToList();
            SetAssets(many);
            await Task.Delay(100);

            Select(1);
            Select(1, 2, 3);
            await SendKey(KeyCode.UpArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Is.EqualTo(new[] { 1, 2 }), "Shift+Up from anchor 1 must shrink rows 1-3 to 1-2.");
            await SendKey(KeyCode.UpArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Is.EqualTo(new[] { 1 }));

            Select(5);
            await SendKey(KeyCode.UpArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Is.EqualTo(new[] { 4, 5 }), "Shift+Up from a single anchor must extend upward.");
            await SendKey(KeyCode.UpArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Is.EqualTo(new[] { 3, 4, 5 }));
            await SendKey(KeyCode.DownArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Is.EqualTo(new[] { 4, 5 }), "Shift+Down moving back toward the anchor must shrink.");

            Select(0);
            await SendKey(KeyCode.DownArrow, EventModifiers.Shift);
            for (int i = 0; i < 15; i++) await SendKey(KeyCode.DownArrow, EventModifiers.Shift);
            Assert.That(browser.selectedIndices, Does.Contain(16));
            var scroll = browser.Q<ScrollView>();
            Assert.That(scroll, Is.Not.Null);
            Assert.That(scroll.scrollOffset.y, Is.GreaterThan(0f), "Shift+Arrow must scroll to keep the new row visible.");
        }

        [Test]
        public async Task DuringBatchImportListAndRebuildControlsAreDisabledAndCancelStaysAvailable()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/slow.obj", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                string first = Obj("first");
                var ready = LocalAsset("a", "Ready", first);
                var slow = new CatalogAsset { ProviderId = "fixture", AssetId = "slow", Name = "Slow" };
                slow.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "slow.obj", DownloadUrl = server.Url + "/slow.obj" });
                SetAssets(new List<CatalogAsset> { ready, slow });
                Select(0, 1);
                await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
                AssertListControlsEnabled(true);
                var batch = (BatchImport)Get(window, "currentBatch");
                Submit(details.Q<Button>("batchImportButton"));
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));

                Assert.That(batch.IsImporting, Is.True);
                AssertListControlsEnabled(false);
                Assert.That(details.Q<Button>("batchCancelButton").enabledSelf, Is.True);

                Submit(details.Q<Button>("batchCancelButton"));
                await WaitUntil(() => !batch.IsImporting, 10000);
                await Task.Delay(100);
                Assert.That(batch.Summary.Cancelled, Is.EqualTo(1));
                AssertListControlsEnabled(true);
                Assert.That(details.Q<Button>("batchImportButton"), Is.Not.Null);
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task RebuildingDetailsDuringBatchCancelsStagingAndLeavesSingleView()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/slow.obj", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                string first = Obj("first");
                var ready = LocalAsset("a", "Ready", first);
                var slow = new CatalogAsset { ProviderId = "fixture", AssetId = "slow", Name = "Slow" };
                slow.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "slow.obj", DownloadUrl = server.Url + "/slow.obj" });
                SetAssets(new List<CatalogAsset> { ready, slow });
                Select(0, 1);
                await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
                var batch = (BatchImport)Get(window, "currentBatch");
                Submit(details.Q<Button>("batchImportButton"));
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));

                Select(0);

                await WaitUntil(() => !batch.IsImporting, 10000);
                await Task.Delay(100);
                Assert.That(batch.Summary.Cancelled, Is.EqualTo(1));
                Assert.That(details.Q<Button>("batchImportButton"), Is.Null);
                Assert.That(details.Q<Button>("importSelectedAsset"), Is.Not.Null);
                AssertListControlsEnabled(true);
                string destinationFull = Path.Combine(Directory.GetCurrentDirectory(), destination);
                Assert.That(Directory.GetFiles(destinationFull, "*.obj").Length, Is.EqualTo(1));
                Assert.That(File.Exists(records), Is.True);
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task BatchImportFailureReEnablesListControls()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            using (var server = new LoopbackCatalogFixture())
            {
                var missing = new CatalogAsset { ProviderId = "fixture", AssetId = "missing", Name = "Missing" };
                missing.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "missing.obj", DownloadUrl = server.Url + "/missing.obj" });
                SetAssets(new List<CatalogAsset> { missing });
                Select(0);
                await WaitUntil(() => details.Q<Button>("importSelectedAsset").enabledSelf);
                Submit(details.Q<Button>("importSelectedAsset"));
                await WaitUntil(() => details.Q<Label>("importStatus").text.StartsWith("Import failed:"));
                AssertListControlsEnabled(true);

                var failing = new CatalogAsset { ProviderId = "fixture", AssetId = "failing", Name = "Failing" };
                failing.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "missing.obj", DownloadUrl = server.Url + "/missing.obj" });
                var ready = LocalAsset("ok", "OK", Obj("ok"));
                SetAssets(new List<CatalogAsset> { ready, failing });
                Select(0, 1);
                await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
                Submit(details.Q<Button>("batchImportButton"));
                await WaitUntil(() => details.Q<Label>("batchStatus").text.StartsWith("Batch finished:"));
                Assert.That(details.Q<Label>("batchStatus").text, Does.Contain("failed 1"));
                AssertListControlsEnabled(true);
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task PendingSearchIsCanceledWhenBatchImportStarts()
        {
            string first = Obj("first");
            string second = Obj("second");
            var provider = new PendingSearchProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            Set("service", service);
            SetAssets(new List<CatalogAsset> { LocalAsset("a", "A", first), LocalAsset("b", "B", second) });
            Set("queryField", new TextField { value = "anything" });
            var refresh = (Task)typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields)
                .Invoke(window, new object[] { false });
            Assert.That(provider.Token.CanBeCanceled, Is.True);

            Select(0, 1);
            await WaitUntil(() => details.Q<Button>("batchImportButton").enabledSelf);
            Submit(details.Q<Button>("batchImportButton"));

            Assert.That(provider.Token.IsCancellationRequested, Is.True, "Starting a batch import must cancel a pending search.");
            Assert.That(((Label)Get(window, "statusLabel")).text, Does.Contain("search canceled").IgnoreCase);
            await WaitUntil(() => details.Q<Label>("batchStatus").text.StartsWith("Batch finished:"));
            Assert.That(details.Q<Label>("batchStatus").text, Does.Contain("Imported 2"));
            await refresh;
            Assert.That(details.Q<Button>("batchImportButton"), Is.Not.Null, "The canceled search must not rebuild the batch details.");
            Assert.That(Directory.GetFiles(Path.Combine(Directory.GetCurrentDirectory(), destination), "*.obj").Length, Is.EqualTo(2));
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task PendingSearchIsCanceledWhenSingleAssetImportStarts()
        {
            string path = Obj("single");
            var provider = new PendingSearchProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            Set("service", service);
            SetAssets(new List<CatalogAsset> { LocalAsset("single", "Single", path) });
            Set("queryField", new TextField { value = "anything" });
            var refresh = (Task)typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields)
                .Invoke(window, new object[] { false });
            Assert.That(provider.Token.CanBeCanceled, Is.True);

            Select(0);
            var import = details.Q<Button>("importSelectedAsset");
            await WaitUntil(() => import.enabledSelf);
            Submit(import);

            Assert.That(provider.Token.IsCancellationRequested, Is.True, "Starting a single import must cancel a pending search.");
            Assert.That(((Label)Get(window, "statusLabel")).text, Does.Contain("search canceled").IgnoreCase);
            await WaitUntil(() => details.Q<Label>("importStatus").text.StartsWith("Imported 1 file:"));
            await refresh;
            Assert.That(details.Q<Button>("importSelectedAsset"), Is.Not.Null, "The canceled search must not rebuild the import details.");
            Assert.That(Directory.GetFiles(Path.Combine(Directory.GetCurrentDirectory(), destination), "*.obj").Length, Is.EqualTo(1));
            await WaitForNoNewJobs();
        }

        private sealed class PanelWindow : EditorWindow { }

        private sealed class PendingSearchProvider : IAssetCatalogProvider
        {
            public string Id => "pending";
            public string DisplayName => "Pending search fixture";
            public CancellationToken Token;
            private readonly TaskCompletionSource<IReadOnlyList<CatalogAsset>> completion =
                new TaskCompletionSource<IReadOnlyList<CatalogAsset>>(TaskCreationOptions.RunContinuationsAsynchronously);

            public async Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
            {
                Token = ct;
                using (ct.Register(() => completion.TrySetCanceled(ct)))
                    return await completion.Task.ConfigureAwait(false);
            }

            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct) => throw new NotSupportedException();
        }

        private sealed class VariantProvider : IAssetCatalogProvider
        {
            public string Id => "fixture";
            public string DisplayName => "Variant fixture";
            public readonly Dictionary<string, List<AssetVariant>> Variants = new Dictionary<string, List<AssetVariant>>();
            public readonly Dictionary<string, int> Calls = new Dictionary<string, int>();

            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct)
            {
                Calls[id] = Calls.TryGetValue(id, out int count) ? count + 1 : 1;
                return Task.FromResult<IReadOnlyList<AssetVariant>>(Variants.TryGetValue(id, out var list) ? list.ToList() : new List<AssetVariant>());
            }

            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct) => throw new NotSupportedException();
        }

        private sealed class ListProvider : IAssetCatalogProvider
        {
            private readonly List<CatalogAsset> assets;
            public string Id => "list";
            public string DisplayName => "List fixture";
            public ListProvider(List<CatalogAsset> assets) { this.assets = assets; }
            public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
                => Task.FromResult<IReadOnlyList<CatalogAsset>>(assets.ToList());
            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct) => throw new NotSupportedException();
        }
    }
}
