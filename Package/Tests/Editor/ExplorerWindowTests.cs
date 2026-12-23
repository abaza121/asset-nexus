using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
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
        public void ViewModeToggleChangesDensityAndPreservesVirtualizedSingleSelection()
        {
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                panel.Show();
                var browser = new ListView { selectionType = SelectionType.Single };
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
                Assert.That(browser.selectionType, Is.EqualTo(SelectionType.Single));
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
