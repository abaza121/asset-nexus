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
    public sealed class CatalogRefreshTests
    {
        private const BindingFlags Fields = BindingFlags.Instance | BindingFlags.NonPublic;

        private static string HostedCatalog(string name)
        {
            return "{\"name\":\"Fixture Catalog\",\"assets\":[{\"id\":\"crate\",\"name\":\"" + name +
                "\",\"description\":\"fixture\",\"type\":\"model\",\"license\":\"unknown\",\"tags\":[\"fixture\"]," +
                "\"metadata\":{\"revision\":\"" + name + "\"}}]}";
        }

        private static string PolyHavenCatalog(string name)
        {
            return "{\"rock\":{\"name\":\"" + name + "\",\"type\":1,\"description\":\"fixture\",\"tags\":[\"fixture\"]," +
                "\"category\":\"rocks\",\"max_resolution\":1024}}";
        }

        private static byte[] TinyPng()
        {
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            texture.SetPixels32(new[]
            {
                new Color32(255, 0, 0, 255), new Color32(0, 255, 0, 255),
                new Color32(0, 0, 255, 255), new Color32(255, 255, 255, 255)
            });
            texture.Apply();
            byte[] bytes = texture.EncodeToPNG();
            UnityEngine.Object.DestroyImmediate(texture);
            return bytes;
        }

        [Test]
        public async Task HostedStandardSearchPreservesFiveMinuteCache()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", HostedCatalog("Crate v1"));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var service = new CatalogService();
                service.Providers.Add(provider);

                var first = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None);
                Assert.That(first.Assets.Select(asset => asset.Name), Is.EqualTo(new[] { "Crate v1" }));
                Assert.That(server.Requests.Count, Is.EqualTo(1));

                server.Add("/catalog.json", HostedCatalog("Crate v2"));
                var cached = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None);
                Assert.That(cached.Assets.Select(asset => asset.Name), Is.EqualTo(new[] { "Crate v1" }));
                Assert.That(server.Requests.Count, Is.EqualTo(1), "Standard searches must keep using the provider cache.");
            }
        }

        [Test]
        public async Task HostedForceRefreshBypassesCacheAndCachesFreshResult()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", HostedCatalog("Crate v1"));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var service = new CatalogService();
                service.Providers.Add(provider);
                await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None);
                Assert.That(server.Requests.Count, Is.EqualTo(1));

                server.Add("/catalog.json", HostedCatalog("Crate v2"));
                var refreshed = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None, forceRefresh: true);
                Assert.That(refreshed.ProviderErrors, Is.Empty);
                Assert.That(refreshed.Assets.Select(asset => asset.Name), Is.EqualTo(new[] { "Crate v2" }));
                Assert.That(refreshed.Assets.Single().Metadata["revision"], Is.EqualTo("Crate v2"));
                Assert.That(server.Requests.Count, Is.EqualTo(2));

                var cached = await service.SearchAsync("", "", 10, CancellationToken.None);
                Assert.That(cached.Select(asset => asset.Name), Is.EqualTo(new[] { "Crate v2" }));
                Assert.That(server.Requests.Count, Is.EqualTo(2), "A forced fetch must refresh the cache used by later searches.");
            }
        }

        [Test]
        public async Task HostedDirectInvalidationFetchesFreshDataOnNextStandardSearch()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", HostedCatalog("Crate v1"));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                await provider.SearchAsync(new AssetSearchQuery { Limit = 10 }, CancellationToken.None);
                server.Add("/catalog.json", HostedCatalog("Crate v2"));
                Assert.That((await provider.SearchAsync(new AssetSearchQuery { Limit = 10 }, CancellationToken.None)).Single().Name,
                    Is.EqualTo("Crate v1"));

                provider.InvalidateCache();
                var refreshed = await provider.SearchAsync(new AssetSearchQuery { Limit = 10 }, CancellationToken.None);
                Assert.That(refreshed.Single().Name, Is.EqualTo("Crate v2"));
                Assert.That(server.Requests.Count, Is.EqualTo(2));
            }
        }

        [Test]
        public async Task PolyHavenStandardSearchPreservesCacheAndForceRefreshBypassesIt()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/assets", PolyHavenCatalog("Rock v1"));
                var provider = new PolyHavenProvider(server.Url + "/assets");
                var service = new CatalogService();
                service.Providers.Add(provider);

                var first = await service.SearchWithDiagnosticsAsync("", "polyhaven", 10, CancellationToken.None);
                Assert.That(first.Assets.Single().Name, Is.EqualTo("Rock v1"));
                Assert.That(server.Requests.Count, Is.EqualTo(1));

                server.Add("/assets", PolyHavenCatalog("Rock v2"));
                var cached = await service.SearchWithDiagnosticsAsync("", "polyhaven", 10, CancellationToken.None);
                Assert.That(cached.Assets.Single().Name, Is.EqualTo("Rock v1"));
                Assert.That(server.Requests.Count, Is.EqualTo(1));

                var refreshed = await service.SearchWithDiagnosticsAsync("", "polyhaven", 10, CancellationToken.None, forceRefresh: true);
                Assert.That(refreshed.ProviderErrors, Is.Empty);
                Assert.That(refreshed.Assets.Single().Name, Is.EqualTo("Rock v2"));
                Assert.That(server.Requests.Count, Is.EqualTo(2));

                var after = await service.SearchWithDiagnosticsAsync("", "polyhaven", 10, CancellationToken.None);
                Assert.That(after.Assets.Single().Name, Is.EqualTo("Rock v2"));
                Assert.That(server.Requests.Count, Is.EqualTo(2));
            }
        }

        [Test]
        public async Task ForceRefreshInvalidatesRefreshableProvidersBeforeSearching()
        {
            var first = new CacheAwareProvider("first", "First v1");
            var second = new CacheAwareProvider("second", "Second v1");
            var service = new CatalogService();
            service.Providers.Add(first);
            service.Providers.Add(second);

            var initial = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None);
            Assert.That(initial.Assets.Select(asset => asset.Name), Is.EquivalentTo(new[] { "First v1", "Second v1" }));
            Assert.That(first.Invalidations, Is.Zero);
            Assert.That(second.Invalidations, Is.Zero);

            first.CurrentName = "First v2";
            second.CurrentName = "Second v2";
            var cached = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None);
            Assert.That(cached.Assets.Select(asset => asset.Name), Is.EquivalentTo(new[] { "First v1", "Second v1" }));

            var refreshed = await service.SearchWithDiagnosticsAsync("", "", 10, CancellationToken.None, forceRefresh: true);
            Assert.That(refreshed.Assets.Select(asset => asset.Name), Is.EquivalentTo(new[] { "First v2", "Second v2" }));
            Assert.That(first.Invalidations, Is.EqualTo(1));
            Assert.That(second.Invalidations, Is.EqualTo(1));
        }

        [Test]
        public async Task RefreshCancelsInFlightSearchUpdatesStatusAndDestroysPreviews()
        {
            var provider = new GatedProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            string png = Path.Combine(Path.GetTempPath(), "NexusCatalogRefresh_" + Guid.NewGuid().ToString("N") + ".png");
            try
            {
                panel.Show();
                var details = new ScrollView();
                var browser = new ListView();
                var status = new Label("Ready");
                panel.rootVisualElement.Add(browser);
                panel.rootVisualElement.Add(details);
                Set(window, "service", service);
                Set(window, "detailPane", details);
                Set(window, "browser", browser);
                Set(window, "statusLabel", status);
                Set(window, "queryField", new TextField { value = "crate" });
                Set(window, "providerFilter", new DropdownField("Provider", new List<string> { "All providers" }, 0));
                Set(window, "curationFilter", new DropdownField("Curation", new List<string> { "All assets", "Favorites" }, 0));

                var refreshMethod = typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields);
                var firstSearch = (Task)refreshMethod.Invoke(window, new object[] { false });
                Assert.That(provider.Calls.Count, Is.EqualTo(1));
                Assert.That(provider.Calls[0].Text, Is.EqualTo("crate"));
                var firstToken = provider.Calls[0].Token;
                Assert.That(provider.Invalidations, Is.Zero);
                Assert.That(status.text, Is.EqualTo("Searching catalogs..."));

                File.WriteAllBytes(png, TinyPng());
                var selected = new CatalogAsset { ProviderId = provider.Id, AssetId = "preview", Name = "Preview", LocalPath = png };
                Set(window, "selected", selected);
                typeof(AssetExplorerWindow).GetMethod("BuildDetails", Fields).Invoke(window, null);
                var previews = (List<Texture2D>)Get(window, "previewTextures");
                Assert.That(previews.Count, Is.EqualTo(1));
                var previousPreview = previews[0];
                Assert.That(previousPreview, Is.Not.Null);

                var refreshed = (Task)refreshMethod.Invoke(window, new object[] { true });
                Assert.That(firstToken.IsCancellationRequested, Is.True);
                Assert.That(provider.Invalidations, Is.EqualTo(1));
                Assert.That(provider.Calls.Count, Is.EqualTo(2));
                Assert.That(status.text, Is.EqualTo("Refreshing catalogs..."));
                Assert.That(Get(window, "selected"), Is.Null);
                Assert.That(previousPreview == null, Is.True, "Refresh must destroy the previous preview texture.");
                Assert.That(previews, Is.Empty);

                provider.Calls[1].Completion.SetResult(new[]
                {
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "fresh", Name = "Fresh v2" }
                });
                await refreshed;
                await firstSearch;
                Assert.That(status.text, Does.Contain("1 visible / 1 fetched"));
                Assert.That(((List<CatalogAsset>)Get(window, "assets")).Single().Name, Is.EqualTo("Fresh v2"));
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
                if (File.Exists(png)) File.Delete(png);
            }
        }

        [Test]
        public async Task RefreshCancelsInFlightPreviewWithoutLeakingLateTexture()
        {
            byte[] png = TinyPng();
            using (var server = new LoopbackCatalogFixture())
            {
                server.AddBytes("/thumb.png", png);
                server.ResponseGate = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                var provider = new CacheAwareProvider("instant", "Instant");
                var service = new CatalogService();
                service.Providers.Add(provider);
                var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
                var panel = ScriptableObject.CreateInstance<PanelWindow>();
                try
                {
                    panel.Show();
                    var details = new ScrollView();
                    panel.rootVisualElement.Add(details);
                    Set(window, "service", service);
                    Set(window, "detailPane", details);
                    Set(window, "browser", new ListView());
                    Set(window, "statusLabel", new Label("Ready"));
                    Set(window, "queryField", new TextField { value = "" });
                    Set(window, "providerFilter", new DropdownField("Provider", new List<string> { "All providers" }, 0));
                    Set(window, "curationFilter", new DropdownField("Curation", new List<string> { "All assets", "Favorites" }, 0));

                    var selected = new CatalogAsset
                    {
                        ProviderId = provider.Id,
                        AssetId = "remote-preview",
                        Name = "Remote preview",
                        ThumbnailUrl = server.Url + "/thumb.png"
                    };
                    selected.Variants.Add(new AssetVariant { Id = "original", Format = "png", LocalPath = "unused.png" });
                    Set(window, "selected", selected);
                    typeof(AssetExplorerWindow).GetMethod("BuildDetails", Fields).Invoke(window, null);
                    Assert.That(await Task.WhenAny(server.RequestReceived.Task, Task.Delay(10000)), Is.SameAs(server.RequestReceived.Task));
                    var detailsCts = (CancellationTokenSource)Get(window, "detailsCts");

                    var refresh = (Task)typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields)
                        .Invoke(window, new object[] { true });
                    Assert.That(detailsCts.IsCancellationRequested, Is.True);
                    server.ResponseGate.TrySetResult(true);
                    await refresh;
                    await Task.Delay(100);
                    Assert.That((List<Texture2D>)Get(window, "previewTextures"), Is.Empty);
                }
                finally
                {
                    UnityEngine.Object.DestroyImmediate(window);
                    panel.Close();
                }
            }
        }

        [Test]
        public async Task OverlappingSearchKeepsRememberedSelectionUntilSuccess()
        {
            var provider = new GatedProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                CreateSelectionWindow(window, panel, service);
                var selected = new CatalogAsset { ProviderId = provider.Id, AssetId = "kept", Name = "Kept" };
                var other = new CatalogAsset { ProviderId = provider.Id, AssetId = "other", Name = "Other" };
                SetSelectionAssets(window, selected, other);
                SelectIndex(window, 0);
                var refreshMethod = typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields);
                var first = (Task)refreshMethod.Invoke(window, new object[] { false });
                Assert.That(provider.Calls.Count, Is.EqualTo(1));
                var second = (Task)refreshMethod.Invoke(window, new object[] { false });
                Assert.That(provider.Calls.Count, Is.EqualTo(2));
                Assert.That(provider.Calls[0].Token.IsCancellationRequested, Is.True);

                provider.Calls[1].Completion.SetResult(new[]
                {
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "kept", Name = "Kept" },
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "fresh", Name = "Fresh" }
                });
                await second;
                Assert.That(SelectedAssetIds(window), Is.EqualTo(new[] { provider.Id + ":kept" }));

                provider.Calls[0].Completion.TrySetResult(new[] { new CatalogAsset { ProviderId = provider.Id, AssetId = "kept", Name = "Late" } });
                await first;
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public async Task FailedSearchKeepsRememberedSelectionForNextSuccess()
        {
            var provider = new GatedProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                CreateSelectionWindow(window, panel, service);
                SetSelectionAssets(window,
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "kept", Name = "Kept" },
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "other", Name = "Other" });
                SelectIndex(window, 0);
                var refreshMethod = typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields);
                var first = (Task)refreshMethod.Invoke(window, new object[] { false });
                provider.Calls[0].Completion.SetException(new IOException("provider down"));
                await first;
                Assert.That(Get(window, "selected"), Is.Null);

                var second = (Task)refreshMethod.Invoke(window, new object[] { false });
                Assert.That(provider.Calls.Count, Is.EqualTo(2));
                provider.Calls[1].Completion.SetResult(new[]
                {
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "kept", Name = "Kept" }
                });
                await second;
                Assert.That(SelectedAssetIds(window), Is.EqualTo(new[] { provider.Id + ":kept" }));
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        [Test]
        public async Task UserSelectionDuringSearchWinsOverRememberedSelection()
        {
            var provider = new GatedProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            var window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            var panel = ScriptableObject.CreateInstance<PanelWindow>();
            try
            {
                CreateSelectionWindow(window, panel, service);
                SetSelectionAssets(window,
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "a", Name = "A" },
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "b", Name = "B" });
                SelectIndex(window, 0);
                var refresh = (Task)typeof(AssetExplorerWindow).GetMethod("RefreshAsync", Fields)
                    .Invoke(window, new object[] { false });
                SelectIndex(window, 1);
                Assert.That(SelectedAssetIds(window), Is.EqualTo(new[] { provider.Id + ":b" }));

                provider.Calls[0].Completion.SetResult(new[]
                {
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "a", Name = "A" },
                    new CatalogAsset { ProviderId = provider.Id, AssetId = "b", Name = "B" }
                });
                await refresh;
                Assert.That(SelectedAssetIds(window), Is.EqualTo(new[] { provider.Id + ":b" }), "A new user selection during a search must win.");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(window);
                panel.Close();
            }
        }

        private static void CreateSelectionWindow(AssetExplorerWindow window, PanelWindow panel, CatalogService service)
        {
            panel.Show();
            var browser = new ListView { selectionType = SelectionType.Multiple };
            var details = new ScrollView();
            panel.rootVisualElement.Add(browser);
            panel.rootVisualElement.Add(details);
            Set(window, "service", service);
            Set(window, "detailPane", details);
            Set(window, "browser", browser);
            Set(window, "statusLabel", new Label("Ready"));
            Set(window, "queryField", new TextField { value = "" });
            Set(window, "providerFilter", new DropdownField("Provider", new List<string> { "All providers" }, 0));
            Set(window, "curationFilter", new DropdownField("Curation", new List<string> { "All assets", "Favorites" }, 0));
            Set(window, "sortField", new DropdownField("Sort", new List<string> { "Name", "Type", "Provider" }, 0));
        }

        private static void SetSelectionAssets(AssetExplorerWindow window, params CatalogAsset[] assets)
        {
            var list = new List<CatalogAsset>(assets);
            Set(window, "assets", list);
            Set(window, "fetchedAssets", list);
            var browser = (ListView)Get(window, "browser");
            browser.itemsSource = list;
            browser.Rebuild();
        }

        private static void SelectIndex(AssetExplorerWindow window, params int[] indices)
        {
            Set(window, "suppressSelectionNotifications", true);
            try
            {
                var browser = (ListView)Get(window, "browser");
                if (indices.Length > 0) browser.SetSelection((IEnumerable<int>)indices);
                else browser.ClearSelection();
            }
            finally
            {
                Set(window, "suppressSelectionNotifications", false);
            }
            typeof(AssetExplorerWindow).GetMethod("ApplyBrowserSelection", Fields)
                .Invoke(window, new object[] { (IEnumerable<int>)indices });
        }

        private static List<string> SelectedAssetIds(AssetExplorerWindow window)
        {
            var selectedAssets = (List<CatalogAsset>)Get(window, "selectedAssets");
            if (selectedAssets.Count > 0) return selectedAssets.Select(asset => asset.GlobalId).ToList();
            var selected = (CatalogAsset)Get(window, "selected");
            return selected == null ? new List<string>() : new List<string> { selected.GlobalId };
        }

        private static object Get(AssetExplorerWindow window, string field)
            => typeof(AssetExplorerWindow).GetField(field, Fields).GetValue(window);

        private static void Set(AssetExplorerWindow window, string field, object value)
            => typeof(AssetExplorerWindow).GetField(field, Fields).SetValue(window, value);

        private sealed class PanelWindow : EditorWindow { }

        private sealed class GatedProvider : IAssetCatalogProvider, ICacheInvalidatingProvider
        {
            public string Id => "gated";
            public string DisplayName => "Gated fixture";
            public readonly List<Call> Calls = new List<Call>();
            public int Invalidations;

            public async Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
            {
                var call = new Call(query.Text, ct);
                Calls.Add(call);
                using (ct.Register(() => call.Completion.TrySetCanceled(ct)))
                    return await call.Completion.Task.ConfigureAwait(false);
            }

            public void InvalidateCache() { Invalidations++; }
            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct) => throw new NotSupportedException();

            public sealed class Call
            {
                public readonly string Text;
                public readonly CancellationToken Token;
                public readonly TaskCompletionSource<IReadOnlyList<CatalogAsset>> Completion =
                    new TaskCompletionSource<IReadOnlyList<CatalogAsset>>(TaskCreationOptions.RunContinuationsAsynchronously);

                public Call(string text, CancellationToken token)
                {
                    Text = text;
                    Token = token;
                }
            }
        }

        private sealed class CacheAwareProvider : IAssetCatalogProvider, ICacheInvalidatingProvider
        {
            public string Id { get; }
            public string DisplayName => "Cache-aware " + Id;
            public string CurrentName;
            private string cachedName;
            public int Invalidations;

            public CacheAwareProvider(string id, string currentName)
            {
                Id = id;
                CurrentName = currentName;
            }

            public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
            {
                if (cachedName == null) cachedName = CurrentName;
                IReadOnlyList<CatalogAsset> results = new[]
                {
                    new CatalogAsset { ProviderId = Id, AssetId = "asset", Name = cachedName }
                };
                return Task.FromResult(results);
            }

            public void InvalidateCache()
            {
                Invalidations++;
                cachedName = null;
            }

            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct) => throw new NotSupportedException();
            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct) => throw new NotSupportedException();
        }
    }
}
