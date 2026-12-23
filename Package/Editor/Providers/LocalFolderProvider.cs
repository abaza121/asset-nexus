using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    public sealed class LocalFolderProvider : IAssetCatalogProvider
    {
        private static readonly HashSet<string> Extensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { ".fbx", ".obj", ".blend", ".png", ".jpg", ".jpeg", ".tga", ".wav", ".mp3", ".ogg", ".prefab", ".mat" };
        private readonly string folder;
        public string Id => "local";
        public string DisplayName => "Local Folder";

        public LocalFolderProvider(string folder) { this.folder = Path.GetFullPath(folder); }

        public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
        {
            var list = new List<CatalogAsset>();
            if (!Directory.Exists(folder)) return Task.FromResult((IReadOnlyList<CatalogAsset>)list);
            foreach (var file in Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories))
            {
                ct.ThrowIfCancellationRequested();
                string extension = Path.GetExtension(file);
                if (!Extensions.Contains(extension)) continue;
                var name = Path.GetFileNameWithoutExtension(file);
                if (!string.IsNullOrWhiteSpace(query.Text) &&
                    file.IndexOf(query.Text, StringComparison.OrdinalIgnoreCase) < 0) continue;
                var asset = new CatalogAsset
                {
                    ProviderId = Id,
                    AssetId = FileId(file),
                    Name = name,
                    Description = file,
                    AssetType = extension.TrimStart('.').ToLowerInvariant(),
                    LocalPath = file,
                    LicenseId = "unknown"
                };
                asset.Variants.Add(new AssetVariant { Id = "original", Format = asset.AssetType, LocalPath = file });
                list.Add(asset);
                if (list.Count >= Math.Max(1, query.Limit)) break;
            }
            return Task.FromResult((IReadOnlyList<CatalogAsset>)list);
        }

        public async Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct)
        {
            var all = await SearchAsync(new AssetSearchQuery { Limit = 100000 }, ct).ConfigureAwait(false);
            return all.FirstOrDefault(asset => asset.AssetId == id)
                ?? throw new FileNotFoundException("Local asset not found (it may have moved): " + id);
        }

        public async Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct)
            => (await GetAssetAsync(id, ct).ConfigureAwait(false)).Variants;

        private static string FileId(string path)
        {
            using (var sha = SHA256.Create())
            {
                byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(path).Replace('\\', '/')));
                return BitConverter.ToString(digest).Replace("-", "").Substring(0, 20).ToLowerInvariant();
            }
        }
    }
}
