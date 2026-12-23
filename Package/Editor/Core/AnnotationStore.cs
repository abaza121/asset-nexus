using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Example.AssetExplorer
{
    [Serializable]
    internal sealed class AnnotationDocument
    {
        public const int CurrentSchemaVersion = 1;
        public int SchemaVersion;
        public List<AssetAnnotation> Annotations = new List<AssetAnnotation>();
        public List<AssetCollection> Collections = new List<AssetCollection>();
    }

    // Project-local JSON. Explicit persistence avoids dependencies on asset GUIDs.
    public sealed class AnnotationStore
    {
        private static AnnotationStore current;
        public static AnnotationStore Current => current ?? (current = new AnnotationStore());
        private readonly string path;
        private readonly string backupPath;
        private readonly AnnotationDocument document;
        private bool primaryRequiresPreservation;
        private string preservedCorruptPath;

        private AnnotationStore()
            : this(Path.Combine(Directory.GetCurrentDirectory(),
                "ProjectSettings", "AssetExplorer", "annotations.json"))
        {
        }

        public AnnotationStore(string path)
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                throw new ArgumentException("Missing annotation store path.", nameof(path));
            }
            this.path = Path.GetFullPath(path);
            backupPath = this.path + ".bak";
            document = Load();
        }

        public int SchemaVersion => document.SchemaVersion;

        private AnnotationDocument Load()
        {
            if (!File.Exists(path))
            {
                return NewDocument();
            }
            try
            {
                return ReadDocument(path);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("Asset Explorer: annotation load failed: " + ex.Message);
                primaryRequiresPreservation = true;
                preservedCorruptPath = TryPreserveCorrupt(path, "annotation file");
                if (File.Exists(backupPath))
                {
                    try
                    {
                        var recovered = ReadDocument(backupPath);
                        Debug.LogWarning("Asset Explorer: recovered annotations from backup " + backupPath + ".");
                        return recovered;
                    }
                    catch (Exception backupEx)
                    {
                        Debug.LogWarning("Asset Explorer: annotation backup load failed: " + backupEx.Message);
                        TryPreserveCorrupt(backupPath, "annotation backup");
                    }
                }
                return NewDocument();
            }
        }

        private static AnnotationDocument NewDocument()
        {
            return new AnnotationDocument { SchemaVersion = AnnotationDocument.CurrentSchemaVersion };
        }

        private static AnnotationDocument ReadDocument(string filePath)
        {
            string json = File.ReadAllText(filePath, new UTF8Encoding(false, true));
            JToken token;
            using (var reader = new JsonTextReader(new StringReader(json)) { DateParseHandling = DateParseHandling.None })
            {
                token = JToken.Load(reader, new JsonLoadSettings
                {
                    DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error
                });
                if (reader.Read())
                {
                    throw new InvalidDataException("Annotation document contains trailing content.");
                }
            }
            if (!(token is JObject))
            {
                throw new InvalidDataException("Annotation document must be a JSON object.");
            }
            AnnotationDocument loaded = token.ToObject<AnnotationDocument>();
            if (loaded == null)
            {
                throw new InvalidDataException("Annotation document is empty.");
            }
            if (loaded.SchemaVersion < 0 || loaded.SchemaVersion > AnnotationDocument.CurrentSchemaVersion)
            {
                throw new InvalidDataException("Unsupported annotation schema version " + loaded.SchemaVersion + ".");
            }
            if (loaded.Annotations == null || loaded.Collections == null)
            {
                throw new InvalidDataException("Annotation document is missing required lists.");
            }
            if (loaded.Annotations.Any(a => a == null) || loaded.Collections.Any(c => c == null))
            {
                throw new InvalidDataException("Annotation document contains null entries.");
            }
            if (loaded.SchemaVersion == 0)
            {
                // Legacy documents predate SchemaVersion; upgrade in memory without discarding curation.
                loaded.SchemaVersion = AnnotationDocument.CurrentSchemaVersion;
            }
            return loaded;
        }

        private string TryPreserveCorrupt(string sourcePath, string label)
        {
            if (!File.Exists(sourcePath))
            {
                return null;
            }
            try
            {
                string target = NextPreservedPath(sourcePath);
                File.Copy(sourcePath, target, false);
                Debug.LogWarning("Asset Explorer: preserved corrupt " + label + " as " + target + ".");
                return target;
            }
            catch (Exception ex)
            {
                Debug.LogWarning("Asset Explorer: could not preserve corrupt " + label + ": " + ex.Message);
                return null;
            }
        }

        private static string NextPreservedPath(string sourcePath)
        {
            string candidate = sourcePath + ".corrupt";
            if (!File.Exists(candidate))
            {
                return candidate;
            }
            for (int index = 1; ; index++)
            {
                candidate = sourcePath + ".corrupt." + index;
                if (!File.Exists(candidate))
                {
                    return candidate;
                }
            }
        }

        private void EnsurePrimaryPreserved()
        {
            if (preservedCorruptPath != null && File.Exists(preservedCorruptPath))
            {
                return;
            }
            if (!File.Exists(path))
            {
                return;
            }
            string target = NextPreservedPath(path);
            File.Copy(path, target, false);
            preservedCorruptPath = target;
            Debug.LogWarning("Asset Explorer: preserved corrupt annotation file as " + target + ".");
        }

        public AssetAnnotation Get(string globalId) =>
            document.Annotations.FirstOrDefault(a => a.GlobalId == globalId)
            ?? new AssetAnnotation { GlobalId = globalId };

        public IReadOnlyList<AssetCollection> Collections => document.Collections;

        public void Save(AssetAnnotation annotation)
        {
            if (string.IsNullOrWhiteSpace(annotation.GlobalId)) throw new ArgumentException("Missing asset ID.");
            int index = document.Annotations.FindIndex(a => a.GlobalId == annotation.GlobalId);
            if (index < 0) document.Annotations.Add(annotation);
            else document.Annotations[index] = annotation;
            Persist();
        }

        public void AddToCollection(string collectionName, string globalId)
        {
            if (string.IsNullOrWhiteSpace(collectionName)) throw new ArgumentException("Collection name is empty.");
            var collection = document.Collections.FirstOrDefault(c =>
                string.Equals(c.Name, collectionName.Trim(), StringComparison.OrdinalIgnoreCase));
            if (collection == null)
            {
                collection = new AssetCollection { Name = collectionName.Trim() };
                document.Collections.Add(collection);
            }
            if (!collection.AssetIds.Contains(globalId)) collection.AssetIds.Add(globalId);
            Persist();
        }

        private void Persist()
        {
            string directory = Path.GetDirectoryName(path);
            Directory.CreateDirectory(directory);
            byte[] bytes = new UTF8Encoding(false).GetBytes(JsonConvert.SerializeObject(document, Formatting.Indented));
            string temporary = Path.Combine(directory, ".annotations-" + Guid.NewGuid().ToString("N") + ".tmp");
            bool owned = false;
            try
            {
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                {
                    owned = true;
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush(true);
                }
                if (File.Exists(path))
                {
                    if (primaryRequiresPreservation)
                    {
                        EnsurePrimaryPreserved();
                        File.Replace(temporary, path, null);
                        primaryRequiresPreservation = false;
                        preservedCorruptPath = null;
                    }
                    else
                    {
                        File.Replace(temporary, path, backupPath);
                    }
                }
                else
                {
                    File.Move(temporary, path);
                    primaryRequiresPreservation = false;
                    preservedCorruptPath = null;
                }
            }
            catch
            {
                try
                {
                    if (owned && File.Exists(temporary))
                    {
                        File.Delete(temporary);
                    }
                }
                catch
                {
                    // Best effort cleanup; preserve the original failure.
                }
                throw;
            }
        }
    }
}
