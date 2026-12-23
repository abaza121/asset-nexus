using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer
{
    // Import workers are separate processes, so the short-lived exact-path scope is
    // persisted outside Assets. Descriptors authorize settings only, never commands.
    internal sealed class BundleModelImportScope : IDisposable
    {
        private readonly Dictionary<string, string> descriptors = new Dictionary<string, string>();
        internal static string DescriptorPath(string assetPath)
        {
            using (var hash = SHA256.Create())
            {
                string key = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(assetPath))).Replace("-", "");
                return Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/ImportScopes", key + ".txt");
            }
        }

        internal BundleModelImportScope(IEnumerable<string> paths, IDictionary<string, string> textureSettings = null)
        {
            using (var process = Process.GetCurrentProcess())
            {
                try
                {
                    foreach (string assetPath in paths.Where(p => p.EndsWith(".obj", StringComparison.OrdinalIgnoreCase) || p.EndsWith(".fbx", StringComparison.OrdinalIgnoreCase)))
                    {
                        ImportPathPolicy.Validate(assetPath);
                        string descriptor = DescriptorPath(assetPath);
                        BundleStager.CheckRoute(descriptor);
                        Directory.CreateDirectory(Path.GetDirectoryName(descriptor));
                        string content = process.Id + "\n" + process.StartTime.ToUniversalTime().Ticks + "\n" + assetPath;
                        using (var output = new FileStream(descriptor, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                        {
                            descriptors.Add(descriptor, content);
                            byte[] bytes = new UTF8Encoding(false).GetBytes(content);
                            output.Write(bytes, 0, bytes.Length);
                        }
                    }
                    if (textureSettings != null)
                    {
                        foreach (var pair in textureSettings)
                        {
                            if (string.IsNullOrEmpty(pair.Key)) continue;
                            ImportPathPolicy.Validate(pair.Key);
                            string descriptor = DescriptorPath(pair.Key);
                            BundleStager.CheckRoute(descriptor);
                            Directory.CreateDirectory(Path.GetDirectoryName(descriptor));
                            string content = process.Id + "\n" + process.StartTime.ToUniversalTime().Ticks + "\n" + pair.Key + "\n" + (pair.Value ?? "linear");
                            using (var output = new FileStream(descriptor, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                            {
                                descriptors.Add(descriptor, content);
                                byte[] bytes = new UTF8Encoding(false).GetBytes(content);
                                output.Write(bytes, 0, bytes.Length);
                            }
                        }
                    }
                }
                catch (Exception failure)
                {
                    try { Dispose(); }
                    catch (Exception cleanup) { throw new IOException("Model import scope creation failed with residual descriptors.", new AggregateException(failure, cleanup)); }
                    throw;
                }
            }
        }

        internal static bool IsActive(string assetPath)
        {
            return TryReadActive(assetPath, out _);
        }

        internal static bool TryGetTextureKind(string assetPath, out string kind)
        {
            kind = null;
            if (!TryReadActive(assetPath, out string[] fields)) return false;
            if (fields.Length == 4 && fields[2] == assetPath)
            {
                kind = fields[3];
                return kind == "normalMap" || kind == "linear";
            }
            return false;
        }

        private static bool TryReadActive(string assetPath, out string[] fields)
        {
            fields = null;
            string descriptor = DescriptorPath(assetPath);
            BundleStager.CheckRoute(descriptor);
            if (!File.Exists(descriptor)) return false;
            if (new FileInfo(descriptor).Length > 4096) throw new InvalidDataException("Invalid model import scope descriptor.");
            fields = File.ReadAllText(descriptor).Split('\n');
            if ((fields.Length != 3 && fields.Length != 4) || fields[2] != assetPath || !int.TryParse(fields[0], out int pid) || !long.TryParse(fields[1], out long start))
                throw new InvalidDataException("Invalid model import scope descriptor.");
            try { using (var process = Process.GetProcessById(pid)) return !process.HasExited && process.StartTime.ToUniversalTime().Ticks == start; }
            catch (ArgumentException) { return false; }
        }

        public void Dispose()
        {
            foreach (var descriptor in descriptors)
            {
                BundleStager.CheckRoute(descriptor.Key);
                if (!File.Exists(descriptor.Key)) continue;
                if (File.ReadAllText(descriptor.Key) != descriptor.Value) throw new IOException("Changed model import scope descriptor was preserved: " + descriptor.Key);
                File.Delete(descriptor.Key);
            }
        }
    }

    internal sealed class BundleModelPostprocessor : AssetPostprocessor
    {
        private void OnPreprocessModel()
        {
            if (!BundleModelImportScope.IsActive(assetPath)) return;
            var importer = (ModelImporter)assetImporter;
            importer.materialSearch = ModelImporterMaterialSearch.Local;
            importer.materialLocation = ModelImporterMaterialLocation.InPrefab;
            importer.materialImportMode = ModelImporterMaterialImportMode.ImportViaMaterialDescription;
        }

        private void OnPreprocessTexture()
        {
            if (!BundleModelImportScope.TryGetTextureKind(assetPath, out string kind)) return;
            var importer = (TextureImporter)assetImporter;
            if (kind == "normalMap")
            {
                importer.textureType = TextureImporterType.NormalMap;
                importer.sRGBTexture = false;
            }
            else if (kind == "linear")
            {
                importer.sRGBTexture = false;
            }
        }
    }
}
