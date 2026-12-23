using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer
{
    internal sealed class BundleCommitHooks
    {
        internal Action<string> BeforeCopy;
        internal Action<string> AfterImport;
    }

    // Main-thread, uncancelable publication critical section for prepared imports.
    internal static class BundleCommitter
    {
        internal static string Complete(StagedBundle staged, CatalogAsset asset, AssetVariant variant, ImportRecordStore store, string destination, BundleCommitHooks hooks = null, bool standalone = false, BlendConversionMetadata conversion = null)
        {
            if (staged == null || asset == null || variant == null || store == null) throw new ArgumentNullException("Import arguments");
            ValidateDestination(destination);
            store.Preflight();
            BundleMaterialBinder.Preflight(staged);
            if (staged.Files.Count == 0 || staged.Files.Count > ImportPlan.MaxFiles) throw new InvalidDataException("Invalid staged file count.");
            if (standalone && staged.Files.Count != 1) throw new InvalidDataException("Standalone publication requires exactly one file.");
            foreach (var file in staged.Files)
            {
                ImportPathPolicy.Validate(file.Source.RelativePath);
                BundleStager.CheckRoute(file.StagedPath);
                if (new FileInfo(file.StagedPath).Length != file.SizeBytes || BundleStager.Hash(file.StagedPath, false, CancellationToken.None) != file.Sha256) throw new InvalidDataException("Staged bytes changed before publication: " + file.Source.RelativePath);
            }
            string job = Guid.NewGuid().ToString("N");
            string name = new string((asset.Name ?? asset.AssetId ?? "asset").Where(c => char.IsLetterOrDigit(c) || c == '_' || c == '-').Take(60).ToArray());
            if (name.Length == 0) name = "asset";
            var receipt = new Receipt();
            try
            {
                receipt.EnsureFolder(destination);
                string folder = standalone ? destination : receipt.CreateFolder(destination, name + "_" + job);
                var paths = staged.Files.ToDictionary(f => f, f => folder + "/" + f.Source.RelativePath);
                if (standalone)
                {
                    string safeName = new string((asset.Name ?? asset.AssetId ?? "").Select(c => char.IsLetterOrDigit(c) || c == '-' || c == '_' ? c : '_').Take(80).ToArray());
                    if (string.IsNullOrWhiteSpace(safeName)) safeName = "catalog_asset";
                    paths[staged.Files[0]] = AssetDatabase.GenerateUniqueAssetPath(destination + "/" + safeName + Path.GetExtension(staged.Files[0].Source.RelativePath));
                }
                foreach (string path in paths.Values) receipt.EnsureFolder(Path.GetDirectoryName(path).Replace('\\', '/'));
                var order = staged.Files.Skip(1).Concat(staged.Files.Take(1)).ToArray();
                foreach (var file in order)
                {
                    string target = paths[file];
                    hooks?.BeforeCopy?.Invoke(target);
                    receipt.Copy(file, target);
                }
                receipt.VerifyNoUnownedMetadata();
                var assetPathsByRelative = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var stagedFile in staged.Files)
                    assetPathsByRelative[stagedFile.Source.RelativePath.Replace('\\', '/')] = paths[stagedFile];
                var textureSettings = new Dictionary<string, string>(StringComparer.Ordinal);
                if (conversion != null)
                {
                    foreach (var conversionMaterial in conversion.Materials)
                    {
                        foreach (var pair in conversionMaterial.Maps)
                        {
                            if (!assetPathsByRelative.TryGetValue(pair.Value.Replace('\\', '/'), out string mapPath))
                                throw new InvalidDataException("Converted material map is outside the reviewed bundle: " + pair.Value);
                            if (pair.Key == "normal") textureSettings[mapPath] = "normalMap";
                            else if (pair.Key == "metallicSmoothness" || pair.Key == "occlusion") textureSettings[mapPath] = "linear";
                        }
                    }
                }
                using (var scope = new BundleModelImportScope(paths.Values, textureSettings.Count > 0 ? textureSettings : null))
                {
                    foreach (var file in order)
                    {
                        string path = paths[file];
                        ValidateDestination(path);
                        try { AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceUpdate); }
                        finally { receipt.CaptureMetadata(); }
                        hooks?.AfterImport?.Invoke(path);
                    }
                }
                string primary = paths[staged.Files[0]];
                BundleMaterialBinder.Validate(primary, paths.Values, conversion, assetPathsByRelative);
                var recordFiles = staged.Files.Select(f => new ImportFileRecord
                {
                    RelativePath = f.Source.RelativePath, AssetPath = paths[f], Source = string.IsNullOrWhiteSpace(f.Source.DownloadUrl) ? f.Source.LocalPath : f.Source.DownloadUrl,
                    SizeBytes = f.SizeBytes, Sha256 = f.Sha256, Md5 = f.Source.Md5
                }).ToArray();
                ImportConversionRecord conversionRecord = null;
                if (conversion != null)
                {
                    var outputRecords = new List<ImportConversionOutputRecord>();
                    foreach (var output in conversion.Outputs)
                    {
                        var outputFile = staged.Files.FirstOrDefault(f => string.Equals(f.Source.RelativePath, output.RelativePath, StringComparison.OrdinalIgnoreCase));
                        if (outputFile == null) throw new InvalidDataException("Conversion output is not staged for publication: " + output.RelativePath);
                        outputRecords.Add(new ImportConversionOutputRecord
                        {
                            RelativePath = output.RelativePath, AssetPath = paths[outputFile], Kind = output.Kind, SizeBytes = output.SizeBytes, Sha256 = output.Sha256
                        });
                    }
                    conversionRecord = new ImportConversionRecord
                    {
                        SourceFormat = "blend",
                        SourceRelativePath = conversion.SourceRelativePath,
                        SourceSha256 = conversion.SourceSha256,
                        SourceSizeBytes = conversion.SourceSizeBytes,
                        SourceMd5 = variant.Md5 ?? "",
                        BlenderVersion = conversion.BlenderVersion,
                        ExporterProfile = conversion.Profile,
                        ExporterVersion = conversion.ExporterVersion,
                        ExporterScript = conversion.Exporter,
                        ExporterScriptSha256 = conversion.ScriptSha256,
                        Outputs = outputRecords.ToArray(),
                        Materials = conversion.Materials.Select(material => new ImportConversionMaterialRecord
                        {
                            Name = material.Name,
                            Maps = material.Maps.ToDictionary(pair => pair.Key, pair => pair.Value)
                        }).ToArray()
                    };
                }
                receipt.VerifyUnchanged();
                store.Append(new ImportRecord
                {
                    GlobalId = asset.GlobalId, VariantId = variant.Id, AssetPath = primary,
                    SourceUrl = recordFiles[0].Source, License = asset.LicenseId, Sha256 = staged.Files[0].Sha256,
                    ImportedUtc = DateTime.UtcNow.ToString("o"), JobId = job, Files = recordFiles, Conversion = conversionRecord
                });
                return primary;
            }
            catch (Exception failure)
            {
                var residuals = receipt.Rollback();
                if (residuals.Count > 0) throw new IOException("Bundle import failed; residual owned paths: " + string.Join(", ", residuals), failure);
                throw;
            }
        }

        private static string Full(string path) => Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Application.dataPath), path));

        private static void ValidateDestination(string path)
        {
            if (path == null || !path.StartsWith("Assets/", StringComparison.Ordinal)) throw new ArgumentException("Destination must be below Assets/.");
            ImportPathPolicy.Validate(path);
            string full = Full(path);
            if (!full.StartsWith(Path.GetFullPath(Application.dataPath) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Destination escapes Assets.");
            BundleStager.CheckRoute(full);
        }

        private sealed class OwnedPath
        {
            internal string Path;
            internal string Hash;
            internal string MetaHash;
        }

        private sealed class Receipt
        {
            private readonly List<OwnedPath> files = new List<OwnedPath>();
            private readonly List<OwnedPath> folders = new List<OwnedPath>();

            internal void EnsureFolder(string path)
            {
                if (path == "Assets") return;
                ValidateDestination(path);
                if (Directory.Exists(Full(path))) return;
                string parent = Path.GetDirectoryName(path).Replace('\\', '/');
                EnsureFolder(parent);
                CreateFolder(parent, Path.GetFileName(path));
            }

            internal string CreateFolder(string parent, string name)
            {
                string proposed = parent + "/" + name;
                ValidateDestination(proposed);
                if (Directory.Exists(Full(proposed)) || File.Exists(Full(proposed)) || File.Exists(Full(proposed) + ".meta")) throw new IOException("Output reservation collided: " + proposed);
                string guid = AssetDatabase.CreateFolder(parent, name);
                if (string.IsNullOrEmpty(guid)) throw new IOException("Cannot reserve output folder: " + proposed);
                string actual = AssetDatabase.GUIDToAssetPath(guid);
                folders.Add(new OwnedPath { Path = actual });
                if (actual != proposed) throw new IOException("Unexpected output reservation: " + actual);
                CaptureMetadata();
                return actual;
            }

            internal void Copy(StagedBundleFile source, string target)
            {
                ValidateDestination(target);
                if (File.Exists(Full(target) + ".meta")) throw new IOException("Output metadata already exists: " + target);
                BundleStager.CheckRoute(source.StagedPath);
                using (var input = new FileStream(source.StagedPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var output = new FileStream(Full(target), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                {
                    var owned = new OwnedPath { Path = target };
                    files.Add(owned);
                    try { input.CopyTo(output); }
                    finally
                    {
                        output.Flush();
                        output.Position = 0;
                        using (var hash = SHA256.Create()) owned.Hash = BitConverter.ToString(hash.ComputeHash(output)).Replace("-", "").ToLowerInvariant();
                    }
                    if (owned.Hash != source.Sha256) throw new InvalidDataException("Snapshot changed while publishing: " + source.Source.RelativePath);
                }
            }

            internal void CaptureMetadata()
            {
                foreach (var owned in files.Concat(folders))
                {
                    string meta = Full(owned.Path) + ".meta";
                    BundleStager.CheckRoute(meta);
                    if (owned.MetaHash == null && File.Exists(meta)) owned.MetaHash = BundleStager.Hash(meta, false, CancellationToken.None);
                }
            }

            internal void VerifyNoUnownedMetadata()
            {
                foreach (var owned in files)
                {
                    ValidateDestination(owned.Path);
                    if (File.Exists(Full(owned.Path) + ".meta")) throw new IOException("Unowned metadata appeared before import: " + owned.Path);
                }
            }

            private static void CheckMeta(OwnedPath owned)
            {
                string meta = Full(owned.Path) + ".meta";
                BundleStager.CheckRoute(meta);
                if (File.Exists(meta) && (owned.MetaHash == null || BundleStager.Hash(meta, false, CancellationToken.None) != owned.MetaHash)) throw new IOException("Metadata changed: " + owned.Path);
            }

            internal void VerifyUnchanged()
            {
                var expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var owned in files.Concat(folders))
                {
                    expected.Add(Full(owned.Path));
                    expected.Add(Full(owned.Path) + ".meta");
                }
                foreach (var owned in files)
                {
                    ValidateDestination(owned.Path);
                    CheckMeta(owned);
                    if (owned.Hash == null || !File.Exists(Full(owned.Path)) || BundleStager.Hash(Full(owned.Path), false, CancellationToken.None) != owned.Hash) throw new IOException("Published file changed: " + owned.Path);
                }
                foreach (var owned in folders)
                {
                    ValidateDestination(owned.Path);
                    CheckMeta(owned);
                    foreach (string entry in Directory.GetFileSystemEntries(Full(owned.Path)))
                    {
                        BundleStager.CheckRoute(entry);
                        if (!expected.Contains(Path.GetFullPath(entry))) throw new IOException("Unexpected output in owned folder: " + entry);
                    }
                }
            }

            internal List<string> Rollback()
            {
                var residuals = new List<string>();
                foreach (var owned in files.AsEnumerable().Reverse())
                {
                    try
                    {
                        ValidateDestination(owned.Path);
                        CheckMeta(owned);
                        if (File.Exists(Full(owned.Path)))
                        {
                            if (owned.Hash == null || BundleStager.Hash(Full(owned.Path), false, CancellationToken.None) != owned.Hash) throw new IOException("File acquired unrelated edits.");
                            File.Delete(Full(owned.Path));
                        }
                        if (File.Exists(Full(owned.Path) + ".meta")) File.Delete(Full(owned.Path) + ".meta");
                    }
                    catch (Exception error) { residuals.Add(owned.Path + " (" + error.Message + ")"); }
                }
                foreach (var owned in folders.AsEnumerable().Reverse())
                {
                    try
                    {
                        ValidateDestination(owned.Path);
                        CheckMeta(owned);
                        if (Directory.Exists(Full(owned.Path))) Directory.Delete(Full(owned.Path));
                        if (File.Exists(Full(owned.Path) + ".meta")) File.Delete(Full(owned.Path) + ".meta");
                    }
                    catch (Exception error) { residuals.Add(owned.Path + " (" + error.Message + ")"); }
                }
                if (residuals.Count == 0)
                {
                    try { AssetDatabase.Refresh(); }
                    catch (Exception error) { residuals.Add("AssetDatabase refresh (" + error.Message + ")"); }
                }
                return residuals;
            }
        }
    }
}
