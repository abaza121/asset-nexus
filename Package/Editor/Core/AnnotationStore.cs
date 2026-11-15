using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using UnityEngine;

namespace Example.AssetExplorer
{
    [Serializable]
    internal sealed class AnnotationDocument
    {
        public List<AssetAnnotation> Annotations = new List<AssetAnnotation>();
        public List<AssetCollection> Collections = new List<AssetCollection>();
    }

    // Project-local JSON. Explicit persistence avoids dependencies on asset GUIDs.
    public sealed class AnnotationStore
    {
        private static AnnotationStore current;
        public static AnnotationStore Current => current ?? (current = new AnnotationStore());
        private readonly string path;
        private readonly AnnotationDocument document;

        private AnnotationStore()
        {
            path = Path.Combine(Directory.GetCurrentDirectory(),
                "ProjectSettings", "AssetExplorer", "annotations.json");
            if (!File.Exists(path))
            {
                document = new AnnotationDocument();
                return;
            }
            try { document = JsonConvert.DeserializeObject<AnnotationDocument>(File.ReadAllText(path)) ?? new AnnotationDocument(); }
            catch (Exception ex)
            {
                Debug.LogWarning("Asset Explorer: annotation load failed: " + ex.Message);
                document = new AnnotationDocument();
            }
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
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var temp = path + ".tmp";
            File.WriteAllText(temp, JsonConvert.SerializeObject(document, Formatting.Indented));
            if (File.Exists(path)) File.Delete(path);
            File.Move(temp, path);
        }
    }
}
