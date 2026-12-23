using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    // One manifest URL = one provider. Supports multiple independent hosted catalogs.
    public sealed class HostedJsonProvider : IAssetCatalogProvider, ICacheInvalidatingProvider
    {
        private readonly string manifestUrl;
        private readonly object cacheLock = new object();
        private List<CatalogAsset> cached;
        private DateTime nextFetchUtc;
        private int cacheGeneration;
        public string Id { get; }
        public string DisplayName { get; private set; }

        public HostedJsonProvider(string manifestUrl)
        {
            CatalogClient.ValidateUrl(manifestUrl);
            this.manifestUrl = manifestUrl;
            using (var sha = SHA256.Create())
                Id = "hosted-" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(manifestUrl)))
                    .Replace("-", "").Substring(0, 12).ToLowerInvariant();
            DisplayName = "Hosted: " + new Uri(manifestUrl).Host;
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

        private const int MaxPages = 16;

        private async Task<List<CatalogAsset>> LoadAsync(CancellationToken ct)
        {
            int generation;
            lock (cacheLock)
            {
                if (cached != null && DateTime.UtcNow < nextFetchUtc) return cached;
                generation = cacheGeneration;
            }
            var manifestUri = new Uri(manifestUrl);
            var items = new List<CatalogAsset>();
            var seenAssetIds = new HashSet<string>(StringComparer.Ordinal);
            var visitedPages = new HashSet<string>(StringComparer.Ordinal);
            string displayName = null;
            string pageUrl = manifestUrl;
            int pageCount = 0;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                var pageUri = new Uri(pageUrl);
                if (!visitedPages.Add(PageKey(pageUri)))
                    throw new InvalidOperationException("Hosted catalog pagination repeated a page link: " + pageUrl);
                pageCount++;
                if (pageCount > MaxPages)
                    throw new InvalidOperationException("Hosted catalog exceeds the " + MaxPages + " page limit.");
                string json = await CatalogClient.GetJsonAsync(pageUrl, ct).ConfigureAwait(false);
                ct.ThrowIfCancellationRequested();
                var root = JObject.Parse(json,
                    new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                var entries = root["assets"] as JArray
                    ?? throw new FormatException("Hosted catalog must have an assets array.");
                if (root["name"]?.Type == JTokenType.String) displayName = (string)root["name"];
                foreach (JObject entry in entries.OfType<JObject>())
                {
                    string assetId = (string)entry["id"];
                    if (string.IsNullOrWhiteSpace(assetId) || assetId.Contains(":")) continue;
                    if (!seenAssetIds.Add(assetId)) continue;
                    var asset = new CatalogAsset
                    {
                        ProviderId = Id,
                        AssetId = assetId,
                        Name = (string)entry["name"] ?? assetId,
                        Description = (string)entry["description"] ?? "",
                        AssetType = (string)entry["type"] ?? "unknown",
                        LicenseId = (string)entry["license"] ?? "unknown",
                        SourceUrl = Resolve((string)entry["sourceUrl"]),
                        ThumbnailUrl = Resolve((string)entry["thumbnail"]),
                        Tags = (entry["tags"] as JArray)?.Values<string>().ToList() ?? new List<string>()
                    };
                    if (entry["metadata"] is JObject metadata)
                        foreach (var prop in metadata.Properties())
                            asset.Metadata[prop.Name] = prop.Value.ToString();
                    if (entry["downloads"] is JArray downloads)
                        foreach (JObject download in downloads.OfType<JObject>())
                        {
                            asset.Variants.Add(ParseDownload(download));
                        }
                    items.Add(asset);
                }
                string next = ReadNextLink(root, pageUri, manifestUri);
                if (next == null) break;
                if (pageCount >= MaxPages)
                    throw new InvalidOperationException("Hosted catalog exceeds the " + MaxPages + " page limit.");
                if (visitedPages.Contains(PageKey(new Uri(next))))
                    throw new InvalidOperationException("Hosted catalog pagination repeated a page link: " + next);
                pageUrl = next;
            }
            if (displayName != null) DisplayName = displayName;
            lock (cacheLock)
            {
                if (generation == cacheGeneration)
                {
                    cached = items;
                    nextFetchUtc = DateTime.UtcNow.AddMinutes(5);
                }
            }
            return items;
        }

        private static string PageKey(Uri uri)
        {
            return uri.GetComponents(UriComponents.SchemeAndServer | UriComponents.PathAndQuery, UriFormat.UriEscaped);
        }

        private static string ReadNextLink(JObject root, Uri pageUri, Uri manifestUri)
        {
            var token = root["next"];
            if (token == null || token.Type == JTokenType.Null) return null;
            if (token.Type != JTokenType.String) throw new FormatException("Hosted catalog next link must be a string.");
            string raw = (string)token;
            if (string.IsNullOrWhiteSpace(raw)) throw new FormatException("Hosted catalog next link is empty.");
            if (!Uri.TryCreate(pageUri, raw, out var resolved)) throw new FormatException("Hosted catalog next link is not a valid URL.");
            CatalogClient.ValidateUrl(resolved.AbsoluteUri);
            if (!string.Equals(manifestUri.Scheme, resolved.Scheme, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(manifestUri.Host, resolved.Host, StringComparison.OrdinalIgnoreCase) ||
                manifestUri.Port != resolved.Port ||
                !string.Equals(manifestUri.AbsolutePath, resolved.AbsolutePath, StringComparison.Ordinal))
                throw new InvalidOperationException("Hosted catalog next link must use the manifest URL's scheme, host, port and path.");
            return resolved.AbsoluteUri;
        }

        private AssetVariant ParseDownload(JObject download)
        {
            var variant = new AssetVariant
            {
                Id = (string)download["id"] ?? (string)download["format"] ?? "original",
                Format = (string)download["format"] ?? "",
                HasDependencies = download.Property("dependencies") != null
            };
            try
            {
                string url = download["url"]?.Type == JTokenType.String ? Resolve((string)download["url"]) : "";
                string primaryPath = download.Property("path") == null ? DependencyMetadata.DefaultPath(url) :
                    download["path"]?.Type == JTokenType.String ? (string)download["path"] : throw new FormatException("Invalid primary path.");
                DependencyMetadata.SetPrimary(variant, DependencyMetadata.ReadFile(download, primaryPath, Resolve, "sizeBytes"));
                if (download.Property("dependencies") != null)
                {
                    if (!(download["dependencies"] is JArray dependencies)) throw new FormatException("Dependencies must be a structured file array.");
                    variant.HasDependencies = dependencies.Count > 0;
                    foreach (var token in dependencies)
                    {
                        if (!(token is JObject file) || file["path"]?.Type != JTokenType.String) throw new FormatException("Structured companion paths and URLs are required; legacy strings are unresolved.");
                        variant.Dependencies.Add(DependencyMetadata.ReadFile(file, (string)file["path"], Resolve, "sizeBytes"));
                    }
                }
                ImportPlan.Create(variant);
            }
            catch (Exception error) when (error is ArgumentException || error is FormatException || error is InvalidOperationException || error is OverflowException)
            { variant.DependencyError = "Unresolved hosted variant: " + error.Message; }
            return variant;
        }

        private string Resolve(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return "";
            var resolved = new Uri(new Uri(manifestUrl), url).AbsoluteUri;
            CatalogClient.ValidateUrl(resolved);
            return resolved;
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
            => (await LoadAsync(ct).ConfigureAwait(false)).FirstOrDefault(x => x.AssetId == id)
                ?? throw new KeyNotFoundException("Hosted asset not found: " + id);

        public async Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct)
            => (await GetAssetAsync(id, ct).ConfigureAwait(false)).Variants;
    }
}
