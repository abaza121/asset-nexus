using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    public sealed class PolyHavenProvider : IAssetCatalogProvider
    {
        private List<CatalogAsset> cached;
        private DateTime nextFetchUtc;
        public string Id => "polyhaven";
        public string DisplayName => "Poly Haven (CC0)";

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

        private async Task<List<CatalogAsset>> LoadAsync(CancellationToken ct)
        {
            if (cached != null && DateTime.UtcNow < nextFetchUtc) return cached;
            var data = JObject.Parse(await CatalogClient.GetJsonAsync("https://api.polyhaven.com/assets", ct).ConfigureAwait(false));
            cached = data.Properties().Where(p => p.Value is JObject)
                .Select(p => Parse(p.Name, (JObject)p.Value)).ToList();
            nextFetchUtc = DateTime.UtcNow.AddMinutes(20);
            return cached;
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
            var tree = JToken.Parse(await CatalogClient.GetJsonAsync(
                "https://api.polyhaven.com/files/" + Uri.EscapeDataString(id), ct).ConfigureAwait(false));
            var result = new List<AssetVariant>();
            Traverse(tree, new List<string>(), result);
            return result;
        }

        private static void Traverse(JToken token, List<string> keys, List<AssetVariant> output)
        {
            if (!(token is JObject obj)) return;
            if (obj["url"]?.Type == JTokenType.String)
            {
                var url = (string)obj["url"];
                var path = new Uri(url).AbsolutePath;
                string extension = System.IO.Path.GetExtension(path).TrimStart('.').ToLowerInvariant();
                output.Add(new AssetVariant
                {
                    Id = string.Join("/", keys),
                    Format = extension,
                    DownloadUrl = url,
                    SizeBytes = (long?)obj["size"],
                    HasDependencies = (obj["include"] is JArray inc && inc.Count > 0) ||
                                      (obj["include"] is JObject deps && deps.Count > 0)
                });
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
