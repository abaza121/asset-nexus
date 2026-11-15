using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    [Serializable]
    public sealed class CatalogAsset
    {
        public string ProviderId = "";
        public string AssetId = "";
        public string Name = "";
        public string Description = "";
        public string AssetType = "";
        public string ThumbnailUrl = "";
        public string SourceUrl = "";
        public string LicenseId = "";
        public string LocalPath = "";
        public List<string> Tags = new List<string>();
        public Dictionary<string, string> Metadata = new Dictionary<string, string>();
        public List<AssetVariant> Variants = new List<AssetVariant>();
        public string GlobalId => ProviderId + ":" + AssetId;
    }

    [Serializable]
    public sealed class AssetVariant
    {
        public string Id = "";
        public string Format = "";
        public string DownloadUrl = "";
        public string LocalPath = "";
        public long? SizeBytes;
        public bool HasDependencies;
        public string PrimaryPath = "";
        public string Md5 = "";
        public string DependencyError = "";
        public List<ImportFile> Dependencies = new List<ImportFile>();
    }

    [Serializable]
    public sealed class ImportFile
    {
        public string RelativePath = "";
        public string LocalPath = "";
        public string DownloadUrl = "";
        public long? SizeBytes;
        public string Md5 = "";
    }

    public sealed class AssetSearchQuery
    {
        public string Text = "";
        public int Limit = 100;
    }

    public interface IAssetCatalogProvider
    {
        string Id { get; }
        string DisplayName { get; }
        Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct);
        Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct);
        Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct);
    }

    [Serializable]
    public sealed class AssetComment
    {
        public string Text = "";
        public string CreatedUtc = "";
    }

    [Serializable]
    public sealed class AssetAnnotation
    {
        public string GlobalId = "";
        public bool Favorite;
        public string Status = "unreviewed";
        public List<string> Tags = new List<string>();
        public List<AssetComment> Comments = new List<AssetComment>();
        public Dictionary<string, string> CustomMetadata = new Dictionary<string, string>();
    }

    [Serializable]
    public sealed class AssetCollection
    {
        public string Name = "";
        public List<string> AssetIds = new List<string>();
    }
}
