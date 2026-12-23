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
        internal StagedBundle Bundle;
        internal BlendConversionMetadata Conversion;

        public void Dispose()
        {
            if (Bundle != null) { Bundle.Dispose(); return; }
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
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public ImportConversionRecord Conversion;
    }

    public sealed class ImportConversionRecord
    {
        public string SourceFormat;
        public string SourceRelativePath;
        public string SourceSha256;
        public long SourceSizeBytes;
        public string SourceMd5;
        public string BlenderVersion;
        public string ExporterProfile;
        public string ExporterVersion;
        public string ExporterScript;
        public string ExporterScriptSha256;
        public ImportConversionOutputRecord[] Outputs;
        public ImportConversionMaterialRecord[] Materials;
    }

    public sealed class ImportConversionOutputRecord
    {
        public string RelativePath;
        public string AssetPath;
        public string Kind;
        public long SizeBytes;
        public string Sha256;
    }

    public sealed class ImportConversionMaterialRecord
    {
        public string Name;
        public Dictionary<string, string> Maps;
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
        public static async Task<PreparedImport> PrepareAsync(CatalogAsset asset, AssetVariant variant, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (asset == null || variant == null) throw new ArgumentNullException("Selected import");
            var frozenAsset = new CatalogAsset
            {
                ProviderId = asset.ProviderId, AssetId = asset.AssetId, Name = asset.Name,
                LicenseId = asset.LicenseId, SourceUrl = asset.SourceUrl, LocalPath = asset.LocalPath
            };
            var frozenVariant = JsonConvert.DeserializeObject<AssetVariant>(JsonConvert.SerializeObject(variant));
            ImportPlan plan;
            bool discover = !string.IsNullOrWhiteSpace(frozenVariant.LocalPath) &&
                string.Equals(Path.GetExtension(frozenVariant.LocalPath), ".obj", StringComparison.OrdinalIgnoreCase) &&
                !frozenVariant.HasDependencies && string.IsNullOrEmpty(frozenVariant.DependencyError) &&
                (frozenVariant.Dependencies == null || frozenVariant.Dependencies.Count == 0);
            bool discoverBlend = !string.IsNullOrWhiteSpace(frozenVariant.LocalPath) &&
                string.Equals(Path.GetExtension(frozenVariant.LocalPath), ".blend", StringComparison.OrdinalIgnoreCase) &&
                !frozenVariant.HasDependencies && string.IsNullOrEmpty(frozenVariant.DependencyError) &&
                (frozenVariant.Dependencies == null || frozenVariant.Dependencies.Count == 0);
            if (discover) plan = await ObjDependencyResolver.ResolveAsync(frozenVariant.LocalPath, ct).ConfigureAwait(false);
            else if (discoverBlend)
            {
                if (string.IsNullOrWhiteSpace(frozenVariant.PrimaryPath))
                    frozenVariant.PrimaryPath = Path.GetFileName(frozenVariant.LocalPath);
                var status = BlenderToolchain.GetStatus();
                if (!status.Available)
                {
                    plan = ImportPlan.Create(frozenVariant);
                    await ValidateLocalFilesAsync(plan, ct).ConfigureAwait(false);
                }
                else
                {
                    string scriptPath = BlenderToolchain.ResolveHelperScript(BlendDependencyResolver.InspectScriptName);
                    plan = await BlendDependencyResolver.ResolveAsync(frozenVariant.LocalPath, status, scriptPath, ct).ConfigureAwait(false);
                }
            }
            else
            {
                if (string.IsNullOrWhiteSpace(frozenVariant.PrimaryPath))
                    frozenVariant.PrimaryPath = !string.IsNullOrWhiteSpace(frozenVariant.LocalPath) ? Path.GetFileName(frozenVariant.LocalPath) :
                        Uri.TryCreate(frozenVariant.DownloadUrl, UriKind.Absolute, out var uri) ? Uri.UnescapeDataString(Path.GetFileName(uri.AbsolutePath)) : "";
                plan = ImportPlan.Create(frozenVariant);
                await ValidateLocalFilesAsync(plan, ct).ConfigureAwait(false);
            }
            ct.ThrowIfCancellationRequested();
            return new PreparedImport(frozenAsset, frozenVariant, plan);
        }

        private static Task ValidateLocalFilesAsync(ImportPlan plan, CancellationToken ct)
        {
            if (plan == null || !plan.Files.Any(file => !string.IsNullOrWhiteSpace(file.LocalPath)))
                return Task.CompletedTask;
            return Task.Run(() =>
            {
                string sourceRoot = !string.IsNullOrWhiteSpace(plan.Files[0].LocalPath) ? Path.GetDirectoryName(Path.GetFullPath(plan.Files[0].LocalPath)) : null;
                foreach (var file in plan.Files)
                {
                    ct.ThrowIfCancellationRequested();
                    if (string.IsNullOrWhiteSpace(file.LocalPath)) continue;
                    string full = Path.GetFullPath(file.LocalPath);
                    BundleStager.CheckRoute(full);
                    if (plan.Files.Count > 1 && (sourceRoot == null || !full.StartsWith(sourceRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
                        throw new ArgumentException("Local companion escapes the model directory: " + file.RelativePath);
                    if (!File.Exists(full)) throw new FileNotFoundException("Required local file is missing: " + file.RelativePath);
                }
            }, ct);
        }

        public static string GetPreparedImportBlockReason(PreparedImport prepared)
        {
            if (prepared == null) return "Prepare the selected file set first.";
            if (prepared.Plan.Files.Any(file => !string.IsNullOrWhiteSpace(file.DownloadUrl)) && !ExplorerSettings.instance.AllowRemoteImports)
                return "Remote imports disabled. Enable them in Provider settings and click Apply provider settings.";
            string primaryRelativePath = prepared.Plan.Files.Count > 0 ? prepared.Plan.Files[0].RelativePath : "";
            if (string.Equals(Path.GetExtension(primaryRelativePath), ".blend", StringComparison.OrdinalIgnoreCase))
            {
                var status = BlenderToolchain.GetStatus();
                if (!status.Available)
                    return string.IsNullOrWhiteSpace(status.BlockReason) ? "Blender is required to convert .blend files." : status.BlockReason;
            }
            return null;
        }

        public static async Task<StagedAsset> StagePreparedAsync(PreparedImport prepared, CancellationToken ct, IProgress<BundleStageProgress> progress = null)
        {
            ct.ThrowIfCancellationRequested();
            string reason = GetPreparedImportBlockReason(prepared);
            if (reason != null) throw new InvalidOperationException(reason);
            bool isBlend = prepared.Plan.Files.Count > 0 &&
                string.Equals(Path.GetExtension(prepared.Plan.Files[0].RelativePath), ".blend", StringComparison.OrdinalIgnoreCase);
            BlenderToolStatus blendStatus = null;
            string exportScript = null;
            string blenderJobRoot = null;
            if (isBlend)
            {
                blendStatus = BlenderToolchain.GetStatus();
                if (!blendStatus.Available)
                    throw new InvalidOperationException(string.IsNullOrWhiteSpace(blendStatus.BlockReason) ? "Blender is required to convert .blend files." : blendStatus.BlockReason);
                exportScript = BlenderToolchain.ResolveHelperScript(BlenderModelConverter.ExportScriptName);
                blenderJobRoot = Path.Combine(Path.GetDirectoryName(UnityEngine.Application.dataPath), "Library/AssetExplorer/Blender");
            }
            string staging = Path.Combine(Path.GetDirectoryName(UnityEngine.Application.dataPath), "Library/AssetExplorer/Staging");
            var bundle = await BundleStager.StageAsync(prepared.Plan, staging, ct, progress).ConfigureAwait(false);
            if (!isBlend)
            {
                try
                {
                    ct.ThrowIfCancellationRequested();
                    return new StagedAsset { Asset = prepared.Asset, Variant = prepared.Variant, Bundle = bundle, FilePath = bundle.Files[0].StagedPath, Sha256 = bundle.Files[0].Sha256 };
                }
                catch { bundle.Dispose(); throw; }
            }
            BlendConversionResult conversion = null;
            try
            {
                ct.ThrowIfCancellationRequested();
                progress?.Report(new BundleStageProgress(prepared.Plan.Files[0].RelativePath, 0, 0, 0, "Converting"));
                conversion = await BlenderModelConverter.ConvertAsync(bundle, blendStatus, exportScript, ct, blenderJobRoot).ConfigureAwait(false);
                ct.ThrowIfCancellationRequested();
                try { bundle.Dispose(); }
                catch (Exception cleanup)
                {
                    Exception derivedCleanup = null;
                    try { conversion.Dispose(); } catch (Exception error) { derivedCleanup = error; }
                    conversion = null;
                    if (derivedCleanup != null)
                        throw new IOException("Blend conversion succeeded but staging and derived cleanup left residuals.", new AggregateException(cleanup, derivedCleanup));
                    throw new IOException("Blend conversion succeeded but source staging cleanup left residuals.", cleanup);
                }
                var staged = new StagedAsset
                {
                    Asset = prepared.Asset,
                    Variant = prepared.Variant,
                    Bundle = conversion.Bundle,
                    FilePath = conversion.Bundle.Files[0].StagedPath,
                    Sha256 = conversion.Bundle.Files[0].Sha256,
                    Conversion = conversion.Conversion
                };
                conversion = null;
                return staged;
            }
            catch (Exception failure)
            {
                Exception cleanupFailure = null;
                if (conversion != null)
                {
                    try { conversion.Dispose(); }
                    catch (Exception cleanup) { cleanupFailure = cleanup; }
                }
                try { bundle.Dispose(); }
                catch (Exception cleanup) { cleanupFailure = cleanupFailure == null ? cleanup : new AggregateException(cleanupFailure, cleanup); }
                if (cleanupFailure != null)
                    throw new IOException("Blend conversion failed and cleanup left residuals.", new AggregateException(failure, cleanupFailure));
                throw;
            }
        }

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
            return CompleteImport(staged, destination, null);
        }

        internal static string CompleteImport(StagedAsset staged, string destination, ImportRecordStore store)
        {
            Exception failure = null;
            try
            {
                if (staged.Bundle != null)
                {
                    store = store ?? new ImportRecordStore(Path.Combine(Path.GetDirectoryName(UnityEngine.Application.dataPath), "ProjectSettings/AssetExplorer/imports.json"));
                    return BundleCommitter.Complete(staged.Bundle, staged.Asset, staged.Variant, store, destination,
                        standalone: staged.Bundle.Files.Count == 1 && staged.Conversion == null, conversion: staged.Conversion);
                }
                if (string.Equals(Path.GetExtension(staged.FilePath ?? ""), ".blend", StringComparison.OrdinalIgnoreCase))
                    throw new NotSupportedException("Raw .blend files are never published into Assets; use the prepared .blend conversion import.");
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
            catch (Exception error) { failure = error; throw; }
            finally
            {
                try { staged.Dispose(); }
                catch (Exception cleanup)
                {
                    if (failure != null) throw new IOException("Import failed and staging cleanup left residuals.", new AggregateException(failure, cleanup));
                    throw new IOException("Import was published, but staging cleanup left residuals.", cleanup);
                }
            }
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
