using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class HostedPaginationTests
    {
        private static string Entry(string id, string name)
        {
            return "{\"id\":\"" + id + "\",\"name\":\"" + name + "\",\"type\":\"model\",\"license\":\"unknown\"," +
                "\"thumbnail\":\"thumbs/" + id + ".png\"," +
                "\"downloads\":[{\"id\":\"original\",\"format\":\"obj\",\"url\":\"files/" + id + ".obj\"}]}";
        }

        private static string Page(string next, params string[] entries)
        {
            string json = "{\"name\":\"Paged Catalog\",\"assets\":[" + string.Join(",", entries) + "]";
            if (next != null) json += ",\"next\":\"" + next + "\"";
            return json + "}";
        }

        private static string PagePath(int index)
        {
            return index <= 0 ? "/catalog.json" : "/catalog.json?page=" + index;
        }

        private static string NextLink(int index)
        {
            return index <= 0 ? "catalog.json?page=1" : "catalog.json?page=" + (index + 1);
        }

        [Test]
        public async Task FollowsMultiplePagesAndKeepsManifestIdentity()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog/catalog.json", Page("catalog.json?after=a", Entry("a", "Alpha")));
                server.Add("/catalog/catalog.json?after=a", Page("catalog.json?after=b", Entry("b", "Bravo")));
                server.Add("/catalog/catalog.json?after=b", Page(null, Entry("c", "Charlie")));
                string manifest = server.Url + "/catalog/catalog.json";
                var provider = new HostedJsonProvider(manifest);

                var assets = (await provider.SearchAsync(new AssetSearchQuery { Limit = 50 }, CancellationToken.None)).ToList();

                Assert.That(assets.Select(a => a.AssetId), Is.EqualTo(new[] { "a", "b", "c" }));
                Assert.That(provider.Id, Is.EqualTo(new HostedJsonProvider(manifest).Id));
                Assert.That(provider.DisplayName, Is.EqualTo("Paged Catalog"));
                foreach (var asset in assets)
                {
                    Assert.That(asset.ProviderId, Is.EqualTo(provider.Id));
                    Assert.That(asset.GlobalId, Is.EqualTo(provider.Id + ":" + asset.AssetId));
                    Assert.That(asset.Variants.Single().DownloadUrl, Is.EqualTo(server.Url + "/catalog/files/" + asset.AssetId + ".obj"));
                    Assert.That(asset.ThumbnailUrl, Is.EqualTo(server.Url + "/catalog/thumbs/" + asset.AssetId + ".png"));
                }
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[]
                {
                    "/catalog/catalog.json",
                    "/catalog/catalog.json?after=a",
                    "/catalog/catalog.json?after=b"
                }));
            }
        }

        [Test]
        public async Task CatalogWithoutNextBehavesAsSinglePage()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Page(null, Entry("only", "Only")));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var asset = await provider.GetAssetAsync("only", CancellationToken.None);
                Assert.That(asset.Name, Is.EqualTo("Only"));
                Assert.That(asset.GlobalId, Is.EqualTo(provider.Id + ":only"));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json" }));
            }
        }

        [Test]
        public async Task ForeignNextLinksAreRejectedBeforeFetchingThem()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                int port = new Uri(server.Url).Port;
                int otherPort = port == 65535 ? port - 1 : port + 1;
                string[] links =
                {
                    "https://example.com/catalog.json?after=a",
                    server.Url + "/other/catalog.json?after=a",
                    "https://127.0.0.1:" + port + "/catalog.json?after=a",
                    "http://127.0.0.1:" + otherPort + "/catalog.json?after=a"
                };
                foreach (string link in links)
                {
                    server.Add("/catalog.json", Page(link, Entry("a", "Alpha")));
                    var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                    var service = new CatalogService();
                    service.Providers.Add(provider);
                    int before = server.Requests.Count;

                    var result = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);

                    Assert.That(result.Assets, Is.Empty, link);
                    Assert.That(result.ProviderErrors.ContainsKey(provider.Id), Is.True, link);
                    Assert.That(result.ProviderErrors[provider.Id], Does.Contain("manifest").IgnoreCase.Or.Contain("next").IgnoreCase, link);
                    Assert.That(server.Requests.Count, Is.EqualTo(before + 1), "Foreign link must not be requested: " + link);
                }
            }
        }

        [TestCase(true)]
        [TestCase(false)]
        public void RepeatedNextLinksAreErrors(bool selfLoop)
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Page("catalog.json?after=a", Entry("a", "Alpha")));
                server.Add("/catalog.json?after=a", Page(selfLoop ? "catalog.json?after=a" : "catalog.json", Entry("b", "Bravo")));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                Assert.ThrowsAsync<InvalidOperationException>(() => provider.SearchAsync(new AssetSearchQuery { Limit = 50 }, CancellationToken.None));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json", "/catalog.json?after=a" }));
            }
        }

        [Test]
        public void MoreThanSixteenPagesIsAnErrorAndPageSeventeenIsNeverFetched()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                for (int i = 0; i <= 16; i++)
                    server.Add(PagePath(i), Page(i < 16 ? NextLink(i) : null, Entry("a" + i, "Asset " + i)));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");

                var error = Assert.ThrowsAsync<InvalidOperationException>(() =>
                    provider.SearchAsync(new AssetSearchQuery { Limit = 50 }, CancellationToken.None));
                Assert.That(error.Message, Does.Contain("16"));
                Assert.That(server.Requests.Count, Is.EqualTo(16));
                Assert.That(server.Requests.ToArray(), Does.Not.Contain("/catalog.json?page=16"));
            }
        }

        [Test]
        public async Task ExactlySixteenPagesIsAccepted()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                for (int i = 0; i < 16; i++)
                    server.Add(PagePath(i), Page(i < 15 ? NextLink(i) : null, Entry("a" + i, "Asset " + i)));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");

                var assets = await provider.SearchAsync(new AssetSearchQuery { Limit = 50 }, CancellationToken.None);

                Assert.That(assets.Select(a => a.AssetId), Is.EqualTo(Enumerable.Range(0, 16).Select(i => "a" + i)));
                Assert.That(server.Requests.Count, Is.EqualTo(16));
            }
        }

        [Test]
        public async Task FailingLaterPageCachesNothingAndReportsProviderError()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Page("catalog.json?page=2", Entry("a", "Alpha")));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var service = new CatalogService();
                service.Providers.Add(provider);

                var failed = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(failed.Assets, Is.Empty);
                Assert.That(failed.ProviderErrors.ContainsKey(provider.Id), Is.True);
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/catalog.json", "/catalog.json?page=2" }));

                server.Add("/catalog.json?page=2", Page(null, Entry("b", "Bravo")));
                var succeeded = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(succeeded.ProviderErrors, Is.Empty);
                Assert.That(succeeded.Assets.Select(a => a.AssetId), Is.EqualTo(new[] { "a", "b" }));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[]
                {
                    "/catalog.json", "/catalog.json?page=2", "/catalog.json", "/catalog.json?page=2"
                }));
            }
        }

        [Test]
        public async Task CancellationDuringLaterPageCachesNothing()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                string second = "/catalog.json?after=a";
                server.Add("/catalog.json", Page("catalog.json?after=a", Entry("a", "Alpha")));
                server.Stream(second, 2 * 1024 * 1024, chunked: true, delayMs: 100);
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var service = new CatalogService();
                service.Providers.Add(provider);
                using (var cts = new CancellationTokenSource())
                {
                    var task = service.SearchWithDiagnosticsAsync("", "", 50, cts.Token);
                    Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));
                    cts.Cancel();
                    bool cancelled = false;
                    try { await task; }
                    catch (OperationCanceledException) { cancelled = true; }
                    Assert.That(cancelled, Is.True);
                }

                server.Add(second, Page(null, Entry("b", "Bravo")));
                var result = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(result.ProviderErrors, Is.Empty);
                Assert.That(result.Assets.Select(a => a.AssetId), Is.EqualTo(new[] { "a", "b" }));
            }
        }

        [Test]
        public async Task MultiPageResultIsCachedAndForceRefreshRefetchesAllPages()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Page("catalog.json?page=2", Entry("a", "V1 Alpha")));
                server.Add("/catalog.json?page=2", Page(null, Entry("b", "V1 Bravo")));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");
                var service = new CatalogService();
                service.Providers.Add(provider);

                var first = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(first.Assets.Select(a => a.Name), Is.EqualTo(new[] { "V1 Alpha", "V1 Bravo" }));
                Assert.That(server.Requests.Count, Is.EqualTo(2));

                var cached = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(cached.Assets.Select(a => a.Name), Is.EqualTo(new[] { "V1 Alpha", "V1 Bravo" }));
                Assert.That(server.Requests.Count, Is.EqualTo(2));

                server.Add("/catalog.json", Page("catalog.json?page=2", Entry("a", "V2 Alpha")));
                server.Add("/catalog.json?page=2", Page(null, Entry("b", "V2 Bravo")));
                var stale = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(stale.Assets.Select(a => a.Name), Is.EqualTo(new[] { "V1 Alpha", "V1 Bravo" }));
                Assert.That(server.Requests.Count, Is.EqualTo(2));

                var refreshed = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None, forceRefresh: true);
                Assert.That(refreshed.ProviderErrors, Is.Empty);
                Assert.That(refreshed.Assets.Select(a => a.Name), Is.EqualTo(new[] { "V2 Alpha", "V2 Bravo" }));
                Assert.That(server.Requests.Count, Is.EqualTo(4));

                var after = await service.SearchWithDiagnosticsAsync("", "", 50, CancellationToken.None);
                Assert.That(after.Assets.Select(a => a.Name), Is.EqualTo(new[] { "V2 Alpha", "V2 Bravo" }));
                Assert.That(server.Requests.Count, Is.EqualTo(4), "The refreshed multi-page result must be cached.");
            }
        }

        [Test]
        public async Task DuplicateAssetIdsKeepTheFirstEntryAcrossPagesAndWithinAPage()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", Page("catalog.json?page=2",
                    Entry("dup", "First"), Entry("dup", "Same-page duplicate")));
                server.Add("/catalog.json?page=2", Page(null,
                    Entry("dup", "Later duplicate"), Entry("other", "Other")));
                var provider = new HostedJsonProvider(server.Url + "/catalog.json");

                var assets = await provider.SearchAsync(new AssetSearchQuery { Limit = 50 }, CancellationToken.None);

                Assert.That(assets.Select(a => a.AssetId), Is.EqualTo(new[] { "dup", "other" }));
                Assert.That(assets.Single(a => a.AssetId == "dup").Name, Is.EqualTo("First"));
            }
        }
    }
}
