using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    public sealed class PolyHavenProvider : IAssetCatalogProvider, ICacheInvalidatingProvider
    {
        private readonly string assetsUrl;
        private readonly object cacheLock = new object();
        private List<CatalogAsset> cached;
        private DateTime nextFetchUtc;
        private int cacheGeneration;
        public string Id => "polyhaven";
        public string DisplayName => "Poly Haven (CC0)";

        public PolyHavenProvider() : this("https://api.polyhaven.com/assets")
        {
        }

        internal PolyHavenProvider(string assetsUrl)
        {
            CatalogClient.ValidateUrl(assetsUrl);
            this.assetsUrl = assetsUrl;
        }

        private static CatalogAsset Parse(string id, JObject item)
        {
            int type = (int?)item["type"] ?? -1;
            var asset = new CatalogAsset
            {
                ProviderId = "polyhaven",
                AssetId = id,
                Name = (string)item["name"] ?? id,
                Description = (string)item["description"] ?? "",
                AssetType = type == 0 ? "hdri" : type == 1 ? "texture" : type == 2 ? "model" : "unknown",
                ThumbnailUrl = ((string)item["thumbnail_url"] ?? "").Replace("format=webp", "format=png"),
                SourceUrl = "https://polyhaven.com/a/" + Uri.EscapeDataString(id),
                LicenseId = "CC0-1.0",
                Tags = (item["tags"] as JArray)?.Values<string>().ToList() ?? new List<string>()
            };
            if (item["category"] != null) asset.Metadata["category"] = item["category"].ToString();
            if (item["max_resolution"] != null) asset.Metadata["max_resolution"] = item["max_resolution"].ToString(Newtonsoft.Json.Formatting.None);
            return asset;
        }

        public void InvalidateCache()
        {
            lock (cacheLock)
            {
                cached = null;
                nextFetchUtc = default(DateTime);
                cacheGeneration++;
            }
        }

        private async Task<List<CatalogAsset>> LoadAsync(CancellationToken ct)
        {
            int generation;
            lock (cacheLock)
            {
                if (cached != null && DateTime.UtcNow < nextFetchUtc) return cached;
                generation = cacheGeneration;
            }
            var json = await CatalogClient.GetJsonAsync(assetsUrl, ct).ConfigureAwait(false);
            ct.ThrowIfCancellationRequested();
            var data = JObject.Parse(json);
            var items = data.Properties().Where(p => p.Value is JObject)
                .Select(p => Parse(p.Name, (JObject)p.Value)).ToList();
            lock (cacheLock)
            {
                if (generation == cacheGeneration)
                {
                    cached = items;
                    nextFetchUtc = DateTime.UtcNow.AddMinutes(20);
                }
            }
            return items;
        }

        public async Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
        {
            var items = await LoadAsync(ct).ConfigureAwait(false);
            return items.Where(a => string.IsNullOrWhiteSpace(query.Text) ||
                (a.Name + " " + a.Description + " " + string.Join(" ", a.Tags))
                .IndexOf(query.Text, StringComparison.OrdinalIgnoreCase) >= 0)
                .Take(Math.Max(1, query.Limit)).ToList();
        }

        public async Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct)
        {
            // Direct lookup is much cheaper for AI agents inspecting a known ID.
            var info = JObject.Parse(await CatalogClient.GetJsonAsync(
                "https://api.polyhaven.com/info/" + Uri.EscapeDataString(id), ct).ConfigureAwait(false));
            var asset = Parse(id, info);
            asset.Variants = (await GetVariantsAsync(id, ct).ConfigureAwait(false)).ToList();
            return asset;
        }

        public async Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct)
        {
            return ParseVariants(await CatalogClient.GetJsonAsync(
                "https://api.polyhaven.com/files/" + Uri.EscapeDataString(id), ct).ConfigureAwait(false));
        }

        internal static List<AssetVariant> ParseVariants(string json)
        {
            var tree = JToken.Parse(json, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
            var result = new List<AssetVariant>();
            Traverse(tree, new List<string>(), result);
            return result;
        }

        private static void Traverse(JToken token, List<string> keys, List<AssetVariant> output)
        {
            if (!(token is JObject obj)) return;
            if (obj.Property("url") != null)
            {
                var variant = new AssetVariant
                {
                    Id = string.Join("/", keys),
                    HasDependencies = obj.Property("include") != null
                };
                try
                {
                    string url = obj["url"]?.Type == JTokenType.String ? (string)obj["url"] : "";
                    var primary = DependencyMetadata.ReadFile(obj, DependencyMetadata.DefaultPath(url), value => value, "size");
                    DependencyMetadata.SetPrimary(variant, primary);
                    variant.Format = System.IO.Path.GetExtension(primary.RelativePath).TrimStart('.').ToLowerInvariant();
                    if (obj.Property("include") != null)
                    {
                        if (!(obj["include"] is JObject include)) throw new FormatException("Poly Haven include must be a relative-path file object.");
                        variant.HasDependencies = include.Count > 0;
                        foreach (var companion in include.Properties())
                        {
                            if (!(companion.Value is JObject file)) throw new FormatException("Malformed include file: " + companion.Name);
                            variant.Dependencies.Add(DependencyMetadata.ReadFile(file, companion.Name, value => value, "size"));
                        }
                    }
                    ImportPlan.Create(variant);
                }
                catch (Exception error) when (error is ArgumentException || error is FormatException || error is InvalidOperationException || error is OverflowException)
                { variant.DependencyError = "Unresolved Poly Haven variant: " + error.Message; }
                output.Add(variant);
                return;
            }
            foreach (var property in obj.Properties())
            {
                keys.Add(property.Name);
                Traverse(property.Value, keys, output);
                keys.RemoveAt(keys.Count - 1);
            }
        }
    }
}
