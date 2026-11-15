namespace Example.AssetExplorer
{
    public sealed class PreparedImport
    {
        public ImportPlan Plan { get; }
        public string GlobalId => Asset.GlobalId;
        public string VariantId => Variant.Id;
        internal CatalogAsset Asset { get; }
        internal AssetVariant Variant { get; }
        internal PreparedImport(CatalogAsset asset, AssetVariant variant, ImportPlan plan)
        { Asset = asset; Variant = variant; Plan = plan; }
    }
}
