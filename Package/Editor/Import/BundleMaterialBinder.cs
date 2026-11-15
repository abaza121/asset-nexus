using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer
{
    internal static class BundleMaterialBinder
    {
        internal static bool IsTexture(string path)
        {
            string ext = Path.GetExtension(path).ToLowerInvariant();
            return ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".tga";
        }

        internal static void Preflight(StagedBundle staged)
        {
            var duplicates = staged.Files.Where(f => IsTexture(f.Source.RelativePath))
                .GroupBy(f => Path.GetFileNameWithoutExtension(f.Source.RelativePath), StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault(group => group.Count() > 1);
            if (duplicates != null) throw new InvalidDataException("Ambiguous texture basename in bundle: " + duplicates.Key);
        }

        internal static void Validate(string primary, IEnumerable<string> files)
        {
            string extension = Path.GetExtension(primary);
            if (!extension.Equals(".obj", StringComparison.OrdinalIgnoreCase) && !extension.Equals(".fbx", StringComparison.OrdinalIgnoreCase)) return;
            var allowed = new HashSet<string>(files.Where(IsTexture), StringComparer.OrdinalIgnoreCase);
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(primary);
            if (model == null) throw new InvalidDataException("Native model import did not produce a model.");
            var importer = AssetImporter.GetAtPath(primary) as ModelImporter;
            if (importer == null || importer.materialSearch != ModelImporterMaterialSearch.Local || importer.materialLocation != ModelImporterMaterialLocation.InPrefab)
                throw new InvalidDataException("Native importer settings escaped the bundle scope.");
            int diffuseBindings = 0;
            foreach (var renderer in model.GetComponentsInChildren<Renderer>(true))
            {
                foreach (var material in renderer.sharedMaterials)
                {
                    if (material == null || material.shader == null || !material.shader.isSupported) throw new InvalidDataException("Unsupported native material/shader.");
                    string materialPath = AssetDatabase.GetAssetPath(material);
                    if (!string.IsNullOrEmpty(materialPath) && materialPath != primary && !materialPath.StartsWith("Resources/", StringComparison.Ordinal))
                        throw new InvalidDataException("Native model bound an external material: " + materialPath);
                    foreach (string property in material.GetTexturePropertyNames())
                    {
                        var texture = material.GetTexture(property);
                        if (texture == null) continue;
                        string path = AssetDatabase.GetAssetPath(texture);
                        if (!string.IsNullOrEmpty(path) && !allowed.Contains(path)) throw new InvalidDataException("Native material bound a texture outside the reviewed bundle: " + path);
                    }
                    if (material.mainTexture != null && allowed.Contains(AssetDatabase.GetAssetPath(material.mainTexture))) diffuseBindings++;
                }
            }
            if (allowed.Count > 0 && diffuseBindings == 0) throw new InvalidDataException("No supported diffuse material bound to a reviewed bundle texture.");
        }
    }
}
