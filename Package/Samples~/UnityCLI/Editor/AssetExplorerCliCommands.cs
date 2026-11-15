// Import this sample AFTER running: unity pipeline install
// Requires com.unity.pipeline 0.9.0-exp.1+ for grouped commands.
using System;
using System.Linq;
using System.Threading;
using Example.AssetExplorer;
using Newtonsoft.Json;
using Unity.Pipeline.Commands;

public static class AssetExplorerCliCommands
{
    [CliCommand(group: "asset_explorer", description: "Search enabled local, Poly Haven and hosted asset catalogs", MainThreadRequired = true)]
    public static string Search(
        [CliArg("query", "Search terms", Required = true)] string query)
    {
        var response = CatalogService.CreateConfigured()
            .SearchWithDiagnosticsAsync(query, "", 30, CancellationToken.None).GetAwaiter().GetResult();
        return JsonConvert.SerializeObject(new {
            assets = response.Assets.Select(a => new
            {
                id = a.GlobalId, name = a.Name, type = a.AssetType,
                license = a.LicenseId, provider = a.ProviderId,
                tags = a.Tags, annotations = AnnotationStore.Current.Get(a.GlobalId)
            }),
            providerErrors = response.ProviderErrors
        }, Formatting.Indented);
    }

    [CliCommand(group: "asset_explorer", description: "Inspect an asset by providerId:assetId", MainThreadRequired = true)]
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

    [CliCommand(group: "asset_explorer", description: "Import a dependency-free variant by asset ID and variant ID", MainThreadRequired = true, Tags = new[] { "destructive" })]
    public static string ImportAsset(
        [CliArg("id", "Stable global asset ID", Required = true)] string id,
        [CliArg("variant", "Variant ID", Required = true)] string variant)
    {
        var service = CatalogService.CreateConfigured();
        var asset = service.InspectAsync(id, CancellationToken.None).GetAwaiter().GetResult();
        var chosen = asset.Variants.FirstOrDefault(x => x.Id == variant)
            ?? throw new ArgumentException("Variant not found. Inspect the asset to list variants.");
        // StageAsync does network I/O without touching AssetDatabase. Finish on the CLI Editor main thread.
        var staged = AssetImportService.StageAsync(asset, chosen, CancellationToken.None).GetAwaiter().GetResult();
        return JsonConvert.SerializeObject(new
        {
            importedPath = AssetImportService.CompleteImport(staged),
            assetId = asset.GlobalId,
            variantId = variant,
            sha256 = staged.Sha256
        }, Formatting.Indented);
    }
}
