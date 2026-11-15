using System;
using System.IO;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    internal static class DependencyMetadata
    {
        internal static string DefaultPath(string url) => Uri.UnescapeDataString(Path.GetFileName(new Uri(url, UriKind.Absolute).AbsolutePath));

        internal static ImportFile ReadFile(JObject obj, string path, Func<string, string> resolve, string sizeKey)
        {
            ImportPathPolicy.Validate(path);
            if (obj["url"]?.Type != JTokenType.String || string.IsNullOrWhiteSpace((string)obj["url"])) throw new FormatException("File URL is missing: " + path);
            string url = resolve((string)obj["url"]);
            CatalogClient.ValidateUrl(url);
            long? size = null;
            var sizeToken = obj[sizeKey];
            if (sizeToken != null && sizeToken.Type != JTokenType.Null)
            {
                if (sizeToken.Type != JTokenType.Integer) throw new FormatException("Invalid file size: " + path);
                size = (long)sizeToken;
                if (size < 0) throw new FormatException("Negative file size: " + path);
            }
            string md5 = "";
            var checksum = obj["md5"];
            if (checksum != null && checksum.Type != JTokenType.Null)
            {
                if (checksum.Type != JTokenType.String || !Regex.IsMatch((string)checksum, "\\A[0-9a-fA-F]{32}\\z")) throw new FormatException("Invalid MD5 declaration: " + path);
                md5 = (string)checksum;
            }
            return new ImportFile { RelativePath = path, DownloadUrl = url, SizeBytes = size, Md5 = md5 };
        }

        internal static void SetPrimary(AssetVariant variant, ImportFile primary)
        {
            variant.PrimaryPath = primary.RelativePath;
            variant.DownloadUrl = primary.DownloadUrl;
            variant.SizeBytes = primary.SizeBytes;
            variant.Md5 = primary.Md5;
        }
    }
}
