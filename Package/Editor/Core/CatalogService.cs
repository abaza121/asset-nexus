using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    // Reuse exactly the same service from UI Toolkit and Unity CLI.
    public sealed class CatalogSearchResult
    {
        public List<CatalogAsset> Assets = new List<CatalogAsset>();
        public Dictionary<string, string> ProviderErrors = new Dictionary<string, string>();
    }

    // Providers with in-memory catalogs opt in so explicit refreshes can bypass cached data.
    internal interface ICacheInvalidatingProvider
    {
        void InvalidateCache();
    }

    public sealed class CatalogService
    {
        public readonly List<IAssetCatalogProvider> Providers = new List<IAssetCatalogProvider>();

        public static CatalogService CreateConfigured()
        {
            var settings = ExplorerSettings.instance;
            var service = new CatalogService();
            service.Providers.Add(new LocalFolderProvider(settings.EffectiveLocalFolder));
            service.Providers.Add(new PolyHavenProvider());
            foreach (var raw in (settings.HostedManifestUrl ?? "")
                .Split(new[] { '\n', ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                var url = raw.Trim();
                if (!string.IsNullOrWhiteSpace(url))
                    service.Providers.Add(new HostedJsonProvider(url));
            }
            return service;
        }

        public async Task<IReadOnlyList<CatalogAsset>> SearchAsync(
            string search, string providerId, int limit, CancellationToken ct, bool forceRefresh = false)
            => (await SearchWithDiagnosticsAsync(search, providerId, limit, ct, forceRefresh).ConfigureAwait(false)).Assets;

        public async Task<CatalogSearchResult> SearchWithDiagnosticsAsync(
            string search, string providerId, int limit, CancellationToken ct, bool forceRefresh = false)
        {
            var output = new CatalogSearchResult();
            var enabled = Providers.Where(p => string.IsNullOrEmpty(providerId) || p.Id == providerId).ToList();
            if (forceRefresh)
            {
                foreach (var provider in Providers)
                {
                    if (provider is ICacheInvalidatingProvider cacheInvalidating)
                        cacheInvalidating.InvalidateCache();
                }
            }
            int perProvider = Math.Max(1, (int)Math.Ceiling((double)Math.Max(1, limit) / Math.Max(1, enabled.Count)));
            foreach (var provider in enabled)
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    var found = await provider.SearchAsync(new AssetSearchQuery
                    {
                        Text = search ?? "",
                        Limit = perProvider
                    }, ct).ConfigureAwait(false);
                    output.Assets.AddRange(found);
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception ex) { output.ProviderErrors[provider.Id] = ex.Message; }
            }
            if (output.Assets.Count > limit) output.Assets = output.Assets.Take(limit).ToList();
            return output;
        }

        public async Task<CatalogAsset> InspectAsync(string globalId, CancellationToken ct)
        {
            var provider = FindProvider(globalId, out var id);
            return await provider.GetAssetAsync(id, ct).ConfigureAwait(false);
        }

        public IAssetCatalogProvider FindProvider(string globalId, out string assetId)
        {
            int i = globalId.IndexOf(':');
            if (i < 1 || i == globalId.Length - 1)
                throw new ArgumentException("Use providerId:assetId.", nameof(globalId));
            string providerId = globalId.Substring(0, i);
            assetId = globalId.Substring(i + 1);
            return Providers.FirstOrDefault(x => x.Id == providerId)
                ?? throw new KeyNotFoundException("Provider not configured: " + providerId);
        }
    }
}
