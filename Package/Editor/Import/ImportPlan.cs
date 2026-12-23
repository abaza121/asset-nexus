using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;

namespace Example.AssetExplorer
{
    public sealed class PlannedFile
    {
        public string RelativePath { get; }
        public string LocalPath { get; }
        public string DownloadUrl { get; }
        public long? SizeBytes { get; }
        public string Md5 { get; }

        internal PlannedFile(ImportFile file)
        {
            RelativePath = file.RelativePath;
            LocalPath = file.LocalPath;
            DownloadUrl = file.DownloadUrl;
            SizeBytes = file.SizeBytes;
            Md5 = file.Md5;
        }
    }

    public sealed class ImportPlan
    {
        public const int MaxFiles = 64;
        public const long MaxBundleBytes = 150L * 1024 * 1024;
        public IReadOnlyList<PlannedFile> Files { get; }

        private ImportPlan(List<PlannedFile> files) { Files = new ReadOnlyCollection<PlannedFile>(files); }

        public static ImportPlan Create(AssetVariant variant)
        {
            if (variant == null) throw new ArgumentNullException(nameof(variant));
            if (!string.IsNullOrEmpty(variant.DependencyError)) throw new ArgumentException(variant.DependencyError);
            if (variant.HasDependencies && (variant.Dependencies == null || variant.Dependencies.Count == 0))
                throw new ArgumentException("Companion files are unresolved.");
            var primary = new ImportFile { RelativePath = variant.PrimaryPath, LocalPath = variant.LocalPath, DownloadUrl = variant.DownloadUrl, SizeBytes = variant.SizeBytes, Md5 = variant.Md5 };
            var input = new List<ImportFile> { primary };
            if (variant.Dependencies != null) input.AddRange(variant.Dependencies);
            bool bundle = input.Count > 1;
            string primaryExtension = Path.GetExtension(primary.RelativePath ?? "");
            if (bundle && !string.Equals(primaryExtension, ".obj", StringComparison.OrdinalIgnoreCase) && !string.Equals(primaryExtension, ".fbx", StringComparison.OrdinalIgnoreCase) && !string.Equals(primaryExtension, ".blend", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Only OBJ, FBX and BLEND models can have companions.");
            var output = new List<PlannedFile>();
            long declared = 0;
            foreach (var file in input)
            {
                if (file == null) throw new ArgumentException("Missing file declaration.");
                ImportPathPolicy.Validate(file.RelativePath);
                if (string.IsNullOrWhiteSpace(file.LocalPath) == string.IsNullOrWhiteSpace(file.DownloadUrl)) throw new ArgumentException("Each file requires exactly one source.");
                if (!string.IsNullOrWhiteSpace(file.DownloadUrl)) CatalogClient.ValidateUrl(file.DownloadUrl);
                if (file.SizeBytes < 0) throw new ArgumentException("Negative file size.");
                bool duplicate = false;
                foreach (var existing in output)
                {
                    if (string.Equals(existing.RelativePath, file.RelativePath, StringComparison.OrdinalIgnoreCase))
                    {
                        if (ReferenceEquals(existing, output[0])) throw new ArgumentException("Companion collides with primary: " + file.RelativePath);
                        if (existing.RelativePath == file.RelativePath && existing.LocalPath == file.LocalPath && existing.DownloadUrl == file.DownloadUrl && existing.SizeBytes == file.SizeBytes && existing.Md5 == file.Md5) { duplicate = true; break; }
                        throw new ArgumentException("Conflicting file paths: " + file.RelativePath);
                    }
                    if (existing.RelativePath.StartsWith(file.RelativePath + "/", StringComparison.OrdinalIgnoreCase) || file.RelativePath.StartsWith(existing.RelativePath + "/", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("File/directory collision: " + file.RelativePath);
                }
                if (duplicate) continue;
                string ext = Path.GetExtension(file.RelativePath).ToLowerInvariant();
                if (output.Count == 0)
                {
                    if (Array.IndexOf(new[] { ".obj", ".fbx", ".blend", ".png", ".jpg", ".jpeg", ".tga", ".wav", ".mp3", ".ogg" }, ext) < 0) throw new ArgumentException("Unsupported primary file.");
                }
                else if ((ext != ".mtl" || !string.Equals(Path.GetExtension(primary.RelativePath), ".obj", StringComparison.OrdinalIgnoreCase)) && Array.IndexOf(new[] { ".png", ".jpg", ".jpeg", ".tga" }, ext) < 0) throw new ArgumentException("Unsupported companion file.");
                if (bundle && file.SizeBytes.HasValue)
                {
                    if (file.SizeBytes.Value > MaxBundleBytes - declared) throw new ArgumentException("Declared bundle size exceeds limit.");
                    declared += file.SizeBytes.Value;
                }
                output.Add(new PlannedFile(file));
                if (output.Count > MaxFiles) throw new ArgumentException("Too many bundle files.");
            }
            return new ImportPlan(output);
        }
    }

    public static class ImportPathPolicy
    {
        public static void Validate(string path)
        {
            if (string.IsNullOrEmpty(path) || path.IndexOf('\\') >= 0 || path[0] == '/') throw new ArgumentException("Path must be a canonical relative path.");
            foreach (string part in path.Split('/'))
            {
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ")) throw new ArgumentException("Unsafe path component.");
                foreach (char c in part) if (char.IsControl(c) || "<>:\"|?*".IndexOf(c) >= 0) throw new ArgumentException("Unsafe path character.");
                string stem = part.Split('.')[0].TrimEnd(' ');
                if (string.Equals(stem, "CON", StringComparison.OrdinalIgnoreCase) || string.Equals(stem, "PRN", StringComparison.OrdinalIgnoreCase) || string.Equals(stem, "AUX", StringComparison.OrdinalIgnoreCase) || string.Equals(stem, "NUL", StringComparison.OrdinalIgnoreCase) || System.Text.RegularExpressions.Regex.IsMatch(stem, "^(COM|LPT)[1-9¹²³]$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) throw new ArgumentException("Reserved path component.");
            }
        }
    }
}
