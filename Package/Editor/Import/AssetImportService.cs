using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using UnityEditor;

namespace Example.AssetExplorer
{
    public sealed class StagedAsset : IDisposable
    {
        public CatalogAsset Asset;
        public AssetVariant Variant;
        public string FilePath;
        public string Sha256;
        public bool IsTemporary;

        public void Dispose()
        {
            if (IsTemporary && File.Exists(FilePath)) File.Delete(FilePath);
        }
    }

    public sealed class ImportRecord
    {
        public string GlobalId;
        public string VariantId;
        public string AssetPath;
        public string SourceUrl;
        public string License;
        public string Sha256;
        public string ImportedUtc;
        public string JobId;
        public ImportFileRecord[] Files;
    }

    public sealed class ImportFileRecord
    {
        public string RelativePath;
        public string AssetPath;
        public string Source;
        public long SizeBytes;
        public string Sha256;
        public string Md5;
    }

    public static class AssetImportService
    {
        // No archives, scripts, executable content or Unity packages in MVP.
        private static readonly HashSet<string> Allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { ".fbx", ".obj", ".png", ".jpg", ".jpeg", ".tga", ".wav", ".mp3", ".ogg" };

        public static string GetImportBlockReason(AssetVariant variant)
        {
            if (variant == null) return "Choose a download variant.";
            if (variant.HasDependencies || !string.IsNullOrEmpty(variant.DependencyError) || (variant.Dependencies != null && variant.Dependencies.Count > 0))
                return "This variant requires companion files; dependency-aware imports are a later milestone.";
            var extension = GetVariantExtension(variant);
            if (extension == null) return "This variant has no valid download location.";
            if (!Allowed.Contains(extension))
                return "File type not supported by the safe MVP importer: " + extension;
            if (string.IsNullOrWhiteSpace(variant.LocalPath) && !ExplorerSettings.instance.AllowRemoteImports)
                return "Remote imports disabled. Enable them in Provider settings and click Apply provider settings.";
            return null;
        }

        private static string GetVariantExtension(AssetVariant variant)
        {
            if (!string.IsNullOrWhiteSpace(variant.LocalPath))
                return Path.GetExtension(variant.LocalPath).ToLowerInvariant();
            return Uri.TryCreate(variant.DownloadUrl, UriKind.Absolute, out var uri)
                ? Path.GetExtension(uri.AbsolutePath).ToLowerInvariant() : null;
        }

        public static async Task<StagedAsset> StageAsync(CatalogAsset asset, AssetVariant variant, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            var reason = GetImportBlockReason(variant);
            if (reason != null)
            {
                var blockedExtension = variant == null ? null : GetVariantExtension(variant);
                if (variant != null && (variant.HasDependencies || !string.IsNullOrEmpty(variant.DependencyError) || (variant.Dependencies != null && variant.Dependencies.Count > 0) ||
                    (blockedExtension != null && !Allowed.Contains(blockedExtension))))
                    throw new NotSupportedException(reason);
                throw new InvalidOperationException(reason);
            }
            var url = variant.DownloadUrl;
            var extension = GetVariantExtension(variant);
            string candidate;
            bool temporary;
            if (!string.IsNullOrWhiteSpace(variant.LocalPath))
            {
                candidate = Path.GetFullPath(variant.LocalPath);
                if (!File.Exists(candidate)) throw new FileNotFoundException("Local asset missing", candidate);
                temporary = false;
            }
            else
            {
                string staging = Path.Combine(Directory.GetCurrentDirectory(), "Library", "AssetExplorer", "Staging");
                Directory.CreateDirectory(staging);
                candidate = Path.Combine(staging, Guid.NewGuid().ToString("N") + extension);
                temporary = true;
            }
            try
            {
                if (temporary) await CatalogClient.DownloadAsync(url, candidate, ct).ConfigureAwait(false);
                var sha = await Task.Run(() =>
                {
                    using (var stream = File.OpenRead(candidate))
                    using (var hash = SHA256.Create())
                    {
                        var buffer = new byte[81920];
                        int count;
                        while ((count = stream.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            ct.ThrowIfCancellationRequested();
                            hash.TransformBlock(buffer, 0, count, buffer, 0);
                        }
                        ct.ThrowIfCancellationRequested();
                        hash.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                        return BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
                    }
                }, ct).ConfigureAwait(false);
                return new StagedAsset
                {
                    Asset = asset, Variant = variant, FilePath = candidate, Sha256 = sha, IsTemporary = temporary
                };
            }
            catch
            {
                if (temporary && File.Exists(candidate)) File.Delete(candidate);
                throw;
            }
        }

        // Must be called on the Unity Editor main thread (including when invoked via CLI).
        public static string CompleteImport(StagedAsset staged, string destination = "Assets/ImportedCatalog")
        {
            try
            {
                if (string.IsNullOrWhiteSpace(destination) ||
                    !destination.Replace('\\', '/').StartsWith("Assets/", StringComparison.Ordinal) ||
                    destination.Contains("..") || Path.IsPathRooted(destination))
                    throw new ArgumentException("Destination must be a subfolder of Assets/ with no traversal.");
                var fullAssets = Path.GetFullPath(UnityEngine.Application.dataPath);
                var relative = destination.Replace('\\', '/');
                var fullDestination = Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), relative));
                if (!fullDestination.StartsWith(fullAssets + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Destination escapes Assets folder.");
                Directory.CreateDirectory(fullDestination);
                string extension = Path.GetExtension(staged.FilePath);
                string safeName = new string((staged.Asset.Name ?? staged.Asset.AssetId)
                    .Select(ch => char.IsLetterOrDigit(ch) || ch == '-' || ch == '_' ? ch : '_').ToArray());
                if (safeName.Length > 80) safeName = safeName.Substring(0, 80);
                if (string.IsNullOrWhiteSpace(safeName)) safeName = "catalog_asset";
                string assetPath = AssetDatabase.GenerateUniqueAssetPath(relative + "/" + safeName + extension);
                File.Copy(staged.FilePath, Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), assetPath)));
                AssetDatabase.ImportAsset(assetPath, ImportAssetOptions.ForceUpdate);
                SaveImportRecord(new ImportRecord
                {
                    GlobalId = staged.Asset.GlobalId,
                    VariantId = staged.Variant.Id,
                    AssetPath = assetPath,
                    SourceUrl = string.IsNullOrWhiteSpace(staged.Variant.DownloadUrl) ? staged.Asset.LocalPath : staged.Variant.DownloadUrl,
                    License = staged.Asset.LicenseId,
                    Sha256 = staged.Sha256,
                    ImportedUtc = DateTime.UtcNow.ToString("o")
                });
                return assetPath;
            }
            finally { staged.Dispose(); }
        }

        private static void SaveImportRecord(ImportRecord record)
        {
            string path = Path.Combine(Directory.GetCurrentDirectory(),
                "ProjectSettings", "AssetExplorer", "imports.json");
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            List<ImportRecord> records = File.Exists(path)
                ? JsonConvert.DeserializeObject<List<ImportRecord>>(File.ReadAllText(path)) ?? new List<ImportRecord>()
                : new List<ImportRecord>();
            records.Add(record);
            File.WriteAllText(path, JsonConvert.SerializeObject(records, Formatting.Indented));
        }
    }
}
