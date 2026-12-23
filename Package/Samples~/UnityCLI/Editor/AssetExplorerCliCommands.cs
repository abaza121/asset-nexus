// Import this sample AFTER running: unity pipeline install
// Requires com.unity.pipeline 1.0.0+ for the [CliCommand] constructors and CommandEffect.
using System;
using System.Linq;
using System.Threading;
using Newtonsoft.Json;
using Unity.Pipeline.Commands;

namespace Example.AssetExplorer
{
    public static class AssetExplorerCliCommands
    {
        [CliCommand("asset_explorer", "search", "Search enabled local, Poly Haven and hosted asset catalogs", MainThreadRequired = true, Effect = CommandEffect.ReadOnly)]
        public static string Search(
            [CliArg("query", "Search terms", Required = true)] string query)
        {
            var response = CatalogService.CreateConfigured()
                .SearchWithDiagnosticsAsync(query, "", 30, CancellationToken.None).GetAwaiter().GetResult();
            return JsonConvert.SerializeObject(new
            {
                assets = response.Assets.Select(a => new
                {
                    id = a.GlobalId, name = a.Name, type = a.AssetType,
                    license = a.LicenseId, provider = a.ProviderId,
                    tags = a.Tags, annotations = AnnotationStore.Current.Get(a.GlobalId)
                }),
                providerErrors = response.ProviderErrors
            }, Formatting.Indented);
        }

        [CliCommand("asset_explorer", "inspect", "Inspect an asset by providerId:assetId", MainThreadRequired = true, Effect = CommandEffect.ReadOnly)]
        public static string Inspect(
            [CliArg("id", "Stable global asset ID", Required = true)] string id)
        {
            var asset = CatalogService.CreateConfigured().InspectAsync(id, CancellationToken.None)
                .GetAwaiter().GetResult();
            return JsonConvert.SerializeObject(new
            {
                asset, annotations = AnnotationStore.Current.Get(asset.GlobalId)
            }, Formatting.Indented);
        }

        [CliCommand("asset_explorer", "import_asset", "Import a resolved variant (including declared bundles) by asset ID and variant ID", MainThreadRequired = true, Effect = CommandEffect.Destructive)]
        public static string ImportAsset(
            [CliArg("id", "Stable global asset ID", Required = true)] string id,
            [CliArg("variant", "Variant ID", Required = true)] string variant)
        {
            var service = CatalogService.CreateConfigured();
            var asset = service.InspectAsync(id, CancellationToken.None).GetAwaiter().GetResult();
            var chosen = asset.Variants.FirstOrDefault(x => x.Id == variant)
                ?? throw new ArgumentException("Variant not found. Inspect the asset to list variants.");
            string unresolved = !string.IsNullOrEmpty(chosen.DependencyError)
                ? chosen.DependencyError
                : chosen.HasDependencies && (chosen.Dependencies == null || chosen.Dependencies.Count == 0)
                    ? AssetImportService.GetImportBlockReason(chosen)
                    : null;
            if (unresolved != null) throw new InvalidOperationException(unresolved);
            var prepared = AssetImportService.PrepareAsync(asset, chosen, CancellationToken.None).GetAwaiter().GetResult();
            string blocked = AssetImportService.GetPreparedImportBlockReason(prepared);
            if (blocked != null) throw new InvalidOperationException(blocked);
            // Staging snapshots verified bytes outside Assets; completion must run on this CLI main thread.
            var staged = AssetImportService.StagePreparedAsync(prepared, CancellationToken.None).GetAwaiter().GetResult();
            return JsonConvert.SerializeObject(new
            {
                importedPath = AssetImportService.CompleteImport(staged),
                assetId = asset.GlobalId,
                variantId = variant,
                sha256 = staged.Sha256
            }, Formatting.Indented);
        }
    }
}
