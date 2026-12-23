using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace Example.AssetExplorer.Tests
{
    public sealed class ExplorerWindowTests
    {
        private const BindingFlags Fields = BindingFlags.Instance | BindingFlags.NonPublic;
        private const BindingFlags StaticFields = BindingFlags.Static | BindingFlags.NonPublic;

        private static CatalogAsset Asset(string provider, string id, string name, string type)
        {
            return new CatalogAsset
            {
                ProviderId = provider,
                AssetId = id,
                Name = name,
                AssetType = type,
                LicenseId = "unknown"
            };
        }

        private static List<CatalogAsset> Sort(IEnumerable<CatalogAsset> source, int mode)
        {
            var method = typeof(AssetExplorerWindow).GetMethod("SortAssets", BindingFlags.Static | BindingFlags.NonPublic);
            Assert.That(method, Is.Not.Null);
            return (List<CatalogAsset>)method.Invoke(null, new object[] { source, mode });
        }

        private static List<CatalogAsset> Filter(
            IEnumerable<CatalogAsset> source,
            string choice,
            Func<string, bool> isFavorite,
            Func<string, AssetCollection> findCollection)
        {
            var method = typeof(AssetExplorerWindow).GetMethod("FilterFetchedAssets", BindingFlags.Static | BindingFlags.NonPublic);
            Assert.That(method, Is.Not.Null);
            return (List<CatalogAsset>)method.Invoke(null, new object[] { source, choice, isFavorite, findCollection });
        }

        [Test]
        public void SortAssetsOrdersByNameTypeAndProviderAndKeepsDeterministicTies()
        {
            var alpha = Asset("zeta", "a", "alpha", "model");
            var bravo = Asset("beta", "b", "Bravo", "texture");
            var charlie = Asset("beta", "c", "Charlie", "model");

            Assert.That(Sort(new[] { charlie, bravo, alpha }, 0).Select(a => a.Name),
                Is.EqualTo(new[] { "alpha", "Bravo", "Charlie" }));
            Assert.That(Sort(new[] { charlie, bravo, alpha }, 1).Select(a => a.AssetType),
                Is.EqualTo(new[] { "model", "model", "texture" }));
            Assert.That(Sort(new[] { charlie, bravo, alpha }, 1).Select(a => a.Name),
                Is.EqualTo(new[] { "alpha", "Charlie", "Bravo" }), "Type ties must sort by name.");
            Assert.That(Sort(new[] { charlie, bravo, alpha }, 2).Select(a => a.ProviderId),
                Is.EqualTo(new[] { "beta", "beta", "zeta" }));
            Assert.That(Sort(new[] { charlie, bravo, alpha }, 2).Select(a => a.Name),
                Is.EqualTo(new[] { "Bravo", "Charlie", "alpha" }), "Provider ties must sort by name.");

            var duplicateB = Asset("same", "b", "Same Name", "model");
            var duplicateA = Asset("same", "a", "same name", "texture");
            Assert.That(Sort(new[] { duplicateB, duplicateA }, 0).Select(a => a.GlobalId),
                Is.EqualTo(new[] { "same:a", "same:b" }), "Case-insensitive name ties must fall back to GlobalId.");
        }

        [Test]
        public void FilterFetchedAssetsAppliesFavoritesAndCollectionsToFetchedResultsOnly()
        {
            var first = Asset("p", "one", "One", "model");
            var second = Asset("p", "two", "Two", "model");
            var fetched = new[] { first, second };

            Assert.That(Filter(fetched, "All assets", _ => true, _ => null).Select(a => a.GlobalId),
                Is.EqualTo(new[] { "p:one", "p:two" }));
            Assert.That(Filter(fetched, "Favorites", id => id == "p:two", _ => null).Select(a => a.GlobalId),
                Is.EqualTo(new[] { "p:two" }));
            var collection = new AssetCollection { Name = "Streaming" };
            collection.AssetIds.Add("p:one");
            Assert.That(Filter(fetched, "Collection: Streaming", _ => false, name => name == "Streaming" ? collection : null)
                    .Select(a => a.GlobalId),
                Is.EqualTo(new[] { "p:one" }));
            Assert.That(Filter(fetched, "Collection: Missing", _ => false, _ => null), Is.Empty);
            Assert.That(Filter(fetched, "", _ => false, _ => null).Select(a => a.GlobalId),
                Is.EqualTo(new[] { "p:one", "p:two" }), "Unknown or empty curation choices must not drop fetched results.");
        }

        [Test]
        public void ApplyCurationFilterSortsFetchedResultsAndPreservesStableSelection()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                var browser = new ListView { selectionType = SelectionType.Single };
                var details = new ScrollView();
                panel.rootVisualElement.Add(browser);
                panel.rootVisualElement.Add(details);
                var fetched = new List<CatalogAsset>
                {
                    Asset("provider-b", "c", "Charlie", "texture"),
                    Asset("provider-a", "a", "alpha", "model"),
                    Asset("provider-c", "b", "Bravo", "model")
                };
                var selected = fetched[2];
                var sortField = new DropdownField
                {
                    choices = new List<string> { "Name", "Type", "Provider" },
                    index = 0
                };
                var curationFilter = new DropdownField
                {
                    choices = new List<string> { "All assets", "Favorites" },
                    index = 0
                };
                Set(window, "service", new CatalogService());
                Set(window, "browser", browser);
                Set(window, "detailPane", details);
                Set(window, "curationFilter", curationFilter);
                Set(window, "sortField", sortField);
                Set(window, "fetchedAssets", fetched);
                Set(window, "selected", selected);

                typeof(AssetExplorerWindow).GetMethod("ApplyCurationFilter", Fields).Invoke(window, null);
                var assets = (List<CatalogAsset>)Get(window, "assets");
                Assert.That(assets.Select(a => a.Name), Is.EqualTo(new[] { "alpha", "Bravo", "Charlie" }));
                Assert.That(Get(window, "selected"), Is.SameAs(selected), "Sorting must keep the selected asset selected.");

                sortField.index = 2;
                typeof(AssetExplorerWindow).GetMethod("ApplyCurationFilter", Fields).Invoke(window, null);
                assets = (List<CatalogAsset>)Get(window, "assets");
                Assert.That(assets.Select(a => a.ProviderId), Is.EqualTo(new[] { "provider-a", "provider-b", "provider-c" }));
                Assert.That(Get(window, "selected"), Is.SameAs(selected));

                curationFilter.value = "Favorites";
                typeof(AssetExplorerWindow).GetMethod("ApplyCurationFilter", Fields).Invoke(window, null);
                assets = (List<CatalogAsset>)Get(window, "assets");
                Assert.That(assets, Is.Empty, "Unannotated fetched assets must not appear under Favorites.");
                Assert.That(Get(window, "selected"), Is.Null, "Filtering out the selected asset must clear selection.");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public void ViewModeToggleChangesDensityAndPreservesVirtualizedSelection()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                var browser = new ListView { selectionType = SelectionType.Multiple };
                panel.rootVisualElement.Add(browser);
                var selected = Asset("provider", "kept", "Kept", "model");
                var toggle = new Toggle("Compact cards") { value = false };
                Set(window, "browser", browser);
                Set(window, "compactViewToggle", toggle);
                Set(window, "assets", new List<CatalogAsset> { Asset("provider", "first", "First", "texture"), selected });
                Set(window, "selected", selected);
                browser.itemsSource = (List<CatalogAsset>)Get(window, "assets");

                typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { true });
                Assert.That(Get(window, "compactView"), Is.EqualTo(true));
                Assert.That(toggle.value, Is.True);
                Assert.That(browser.fixedItemHeight, Is.EqualTo(30f));
                Assert.That(browser.selectionType, Is.EqualTo(SelectionType.Multiple));
                Assert.That(Get(window, "selected"), Is.SameAs(selected));
                Assert.That(browser.selectedIndex, Is.EqualTo(1));

                var compactRow = browser.makeItem();
                browser.bindItem(compactRow, 1);
                Assert.That(compactRow.style.flexDirection.value, Is.EqualTo(FlexDirection.Row));
                Assert.That(compactRow.Q<Label>("name").text, Is.EqualTo("Kept"));
                Assert.That(compactRow.Q<Label>("provider").text, Does.Contain("provider").And.Contain("model"));

                typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { false });
                Assert.That(Get(window, "compactView"), Is.EqualTo(false));
                Assert.That(toggle.value, Is.False);
                Assert.That(browser.fixedItemHeight, Is.EqualTo(53f));
                Assert.That(Get(window, "selected"), Is.SameAs(selected));
                Assert.That(browser.selectedIndex, Is.EqualTo(1));

                var detailedRow = browser.makeItem();
                browser.bindItem(detailedRow, 0);
                Assert.That(detailedRow.style.flexDirection.value, Is.EqualTo(FlexDirection.Column));
                Assert.That(detailedRow.Q<Label>("name").text, Is.EqualTo("First"));
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public async Task ViewModeToggleRebuildsExistingRowsWithCompactHeightAndDirection()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                panel.position = new Rect(50, 50, 420, 320);
                var browser = new ListView { selectionType = SelectionType.Multiple };
                browser.style.height = 200;
                panel.rootVisualElement.Add(browser);
                var assets = new List<CatalogAsset>
                {
                    Asset("provider", "a", "Alpha", "model"),
                    Asset("provider", "b", "Beta", "texture")
                };
                Set(window, "browser", browser);
                Set(window, "compactViewToggle", new Toggle("Compact cards") { value = false });
                Set(window, "assets", assets);
                Set(window, "selected", assets[0]);
                typeof(AssetExplorerWindow).GetMethod("ConfigureBrowser", Fields).Invoke(window, null);
                browser.itemsSource = assets;
                browser.Rebuild();
                await Task.Delay(120);
                var rows = browser.Query<VisualElement>(className: "unity-list-view__item").ToList();
                Assert.That(rows, Is.Not.Empty);
                Assert.That(rows[0].resolvedStyle.flexDirection, Is.EqualTo(FlexDirection.Column));

                typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { true });
                await Task.Delay(120);

                rows = browser.Query<VisualElement>(className: "unity-list-view__item").ToList();
                Assert.That(rows, Is.Not.Empty);
                Assert.That(rows[0].resolvedStyle.flexDirection, Is.EqualTo(FlexDirection.Row), "Existing rows must be rebuilt for the compact card layout.");
                Assert.That(browser.fixedItemHeight, Is.EqualTo(30f), "Existing rows must use the compact item height.");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public async Task SelectedRowsStayVisuallyDistinctWhenListIsNotFocused()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                panel.position = new Rect(50, 50, 420, 340);
                var browser = new ListView { selectionType = SelectionType.Multiple };
                browser.style.height = 200;
                var query = new TextField { value = "" };
                panel.rootVisualElement.Add(browser);
                panel.rootVisualElement.Add(query);
                var assets = new List<CatalogAsset>
                {
                    Asset("provider", "a", "Alpha", "model"),
                    Asset("provider", "b", "Beta", "model")
                };
                Set(window, "browser", browser);
                Set(window, "detailPane", new ScrollView());
                Set(window, "statusLabel", new Label("Ready"));
                Set(window, "service", new CatalogService());
                Set(window, "queryField", query);
                Set(window, "assets", assets);
                Set(window, "fetchedAssets", assets);
                typeof(AssetExplorerWindow).GetMethod("ConfigureBrowser", Fields).Invoke(window, null);
                browser.itemsSource = assets;
                browser.Rebuild();
                await Task.Delay(120);

                typeof(AssetExplorerWindow).GetMethod("ApplyBrowserSelection", Fields)
                    .Invoke(window, new object[] { (IEnumerable<int>)new[] { 1 } });
                await Task.Delay(120);
                query.Focus();
                await Task.Delay(100);

                var rows = browser.Query<VisualElement>(className: "unity-list-view__item").ToList();
                var selectedRow = rows.Single(row => row.Q<Label>("name")?.text == "Beta");
                var unselectedRow = rows.Single(row => row.Q<Label>("name")?.text == "Alpha");
                Assert.That(selectedRow.resolvedStyle.borderLeftWidth, Is.EqualTo(4f), "Selected rows need a visible accent even when the list is unfocused.");
                Assert.That(unselectedRow.resolvedStyle.borderLeftWidth, Is.EqualTo(0f));
                Assert.That(selectedRow.resolvedStyle.backgroundColor, Is.Not.EqualTo(unselectedRow.resolvedStyle.backgroundColor), "Selected rows must have a distinct background in both themes.");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public async Task SelectedRowsKeepReadableContrastInAllThemeFocusAndViewCases()
        {
            foreach (bool dark in new[] { false, true })
                foreach (bool focused in new[] { false, true })
                    foreach (bool compact in new[] { false, true })
                    {
                        AssetExplorerWindow.GetSelectedRowColors(dark, out var background, out var name, out var secondary, out var accent);
                        Assert.That(ContrastRatio(name, background), Is.GreaterThanOrEqualTo(4.5), $"name contrast dark={dark} focused={focused} compact={compact}");
                        Assert.That(ContrastRatio(secondary, background), Is.GreaterThanOrEqualTo(4.5), $"secondary contrast dark={dark} focused={focused} compact={compact}");
                    }

            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                panel.position = new Rect(50, 50, 480, 340);
                var browser = new ListView { selectionType = SelectionType.Multiple };
                browser.style.height = 200;
                var query = new TextField { value = "" };
                panel.rootVisualElement.Add(browser);
                panel.rootVisualElement.Add(query);
                var assets = new List<CatalogAsset>
                {
                    Asset("provider", "a", "Alpha", "model"),
                    Asset("provider", "b", "Beta", "model")
                };
                Set(window, "browser", browser);
                Set(window, "compactViewToggle", new Toggle("Compact cards") { value = false });
                Set(window, "detailPane", new ScrollView());
                Set(window, "statusLabel", new Label("Ready"));
                Set(window, "service", new CatalogService());
                Set(window, "queryField", query);
                Set(window, "assets", assets);
                Set(window, "fetchedAssets", assets);
                typeof(AssetExplorerWindow).GetMethod("ConfigureBrowser", Fields).Invoke(window, null);
                browser.itemsSource = assets;
                browser.Rebuild();
                await Task.Delay(120);
                typeof(AssetExplorerWindow).GetMethod("ApplyBrowserSelection", Fields)
                    .Invoke(window, new object[] { (IEnumerable<int>)new[] { 1 } });
                await Task.Delay(120);

                browser.Focus();
                await Task.Delay(80);
                AssertSelectedRowContrast(browser, "Beta", "focused list");
                query.Focus();
                await Task.Delay(80);
                AssertSelectedRowContrast(browser, "Beta", "unfocused list");

                typeof(AssetExplorerWindow).GetMethod("ApplyViewMode", Fields).Invoke(window, new object[] { true });
                await Task.Delay(120);
                browser.Focus();
                await Task.Delay(80);
                AssertSelectedRowContrast(browser, "Beta", "focused compact");
                query.Focus();
                await Task.Delay(80);
                AssertSelectedRowContrast(browser, "Beta", "unfocused compact");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        private static void AssertSelectedRowContrast(ListView browser, string assetName, string state)
        {
            var rows = browser.Query<VisualElement>(className: "unity-list-view__item").ToList();
            var row = rows.Single(item => item.Q<Label>("name")?.text == assetName);
            var name = row.Q<Label>("name");
            var provider = row.Q<Label>("provider");
            Color background = row.resolvedStyle.backgroundColor;
            Color nameColor = name.resolvedStyle.color;
            Color providerColor = provider.resolvedStyle.color;
            Assert.That(ContrastRatio(nameColor, background), Is.GreaterThanOrEqualTo(4.5), assetName + " name contrast " + state);
            Assert.That(ContrastRatio(providerColor, background), Is.GreaterThanOrEqualTo(4.5), assetName + " secondary contrast " + state);
        }

        private static double ContrastRatio(Color first, Color second)
        {
            double a = RelativeLuminance(first);
            double b = RelativeLuminance(second);
            double lighter = Math.Max(a, b);
            double darker = Math.Min(a, b);
            return (lighter + 0.05) / (darker + 0.05);
        }

        private static double RelativeLuminance(Color color)
        {
            double Channel(float value)
            {
                return value <= 0.03928 ? value / 12.92 : Math.Pow((value + 0.055) / 1.055, 2.4);
            }
            return 0.2126 * Channel(color.r) + 0.7152 * Channel(color.g) + 0.0722 * Channel(color.b);
        }

        [Test]
        public async Task ToolbarWrapsAllControlsInsideMinimumWindowWidth()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                panel.position = new Rect(50, 50, 620, 300);
                var toolbar = (VisualElement)typeof(AssetExplorerWindow).GetMethod("CreateToolbar", Fields).Invoke(window, null);
                panel.rootVisualElement.Add(toolbar);
                await Task.Delay(150);
                var rootBounds = panel.rootVisualElement.worldBound;
                Assert.That(rootBounds.width, Is.LessThanOrEqualTo(622f));
                var controls = new VisualElement[]
                {
                    toolbar.Q<Label>("curationScopeLabel"),
                    (VisualElement)Get(window, "curationFilter"),
                    (VisualElement)Get(window, "sortField"),
                    (VisualElement)Get(window, "compactViewToggle")
                };
                foreach (var control in controls)
                {
                    Assert.That(control, Is.Not.Null);
                    var bounds = control.worldBound;
                    Assert.That(bounds.width, Is.GreaterThan(0f), control.name + " width");
                    Assert.That(bounds.xMin, Is.GreaterThanOrEqualTo(rootBounds.xMin - 1f), control.name + " left");
                    Assert.That(bounds.xMax, Is.LessThanOrEqualTo(rootBounds.xMax + 1f), control.name + " right (must not be clipped)");
                    Assert.That(control.enabledSelf, Is.True, control.name + " enabled");
                }
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public void CurationScopeTextExplicitlyLimitsFilteringToFetchedResults()
        {
            var type = typeof(AssetExplorerWindow);
            var label = (string)type.GetField("CurationScopeLabel", StaticFields).GetRawConstantValue();
            var tooltip = (string)type.GetField("CurationScopeTooltip", StaticFields).GetRawConstantValue();
            Assert.That(label, Does.Contain("fetched").IgnoreCase.And.Contain("250"));
            Assert.That(tooltip, Does.Contain("fetched results only").IgnoreCase.Or.Contain("fetched by the last search").IgnoreCase);
            Assert.That(tooltip, Does.Contain("250"));
            Assert.That(tooltip, Does.Contain("does not search").IgnoreCase);
        }

        private static object Get(AssetExplorerWindow window, string field)
            => typeof(AssetExplorerWindow).GetField(field, Fields).GetValue(window);

        private static void Set(AssetExplorerWindow window, string field, object value)
            => typeof(AssetExplorerWindow).GetField(field, Fields).SetValue(window, value);

        private sealed class PanelWindow : EditorWindow { }
    }
}
