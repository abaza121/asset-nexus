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
        private const string DiffuseFailure = "No supported diffuse material bound to a reviewed bundle texture.";
        private static readonly string[] DiffuseKeywords = { "base_color", "basecolor", "albedo", "diffuse", "color" };
        private static readonly string[] NonDiffuseKeywords =
        {
            "normal", "nrm", "bump", "roughness", "rough", "metallic", "metalness", "metal",
            "ao", "ambient", "occlusion", "emissive", "emission", "opacity", "height", "specular"
        };
        private static readonly string[] AllowedConvertedShaders = { "Universal Render Pipeline/Lit", "Standard" };

        private sealed class RoleProperties
        {
            internal string UrpProperty;
            internal string StandardProperty;
            internal string UrpKeyword;
            internal string StandardKeyword;
            internal bool NormalMap;
            internal bool Linear;
        }

        private static readonly Dictionary<string, RoleProperties> Roles = new Dictionary<string, RoleProperties>(StringComparer.Ordinal)
        {
            { "baseColor", new RoleProperties { UrpProperty = "_BaseMap", StandardProperty = "_MainTex" } },
            { "normal", new RoleProperties { UrpProperty = "_BumpMap", StandardProperty = "_BumpMap", UrpKeyword = "_NORMALMAP", StandardKeyword = "_NORMALMAP", NormalMap = true, Linear = true } },
            { "metallicSmoothness", new RoleProperties { UrpProperty = "_MetallicGlossMap", StandardProperty = "_MetallicGlossMap", UrpKeyword = "_METALLICSPECGLOSSMAP", StandardKeyword = "_METALLICGLOSSMAP", Linear = true } },
            { "occlusion", new RoleProperties { UrpProperty = "_OcclusionMap", StandardProperty = "_OcclusionMap", UrpKeyword = "_OCCLUSIONMAP", StandardKeyword = "_OCCLUSIONMAP", Linear = true } }
        };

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

        internal static void Validate(string primary, IEnumerable<string> files, BlendConversionMetadata conversion = null, IDictionary<string, string> assetPathsByRelative = null)
        {
            string extension = Path.GetExtension(primary);
            if (!extension.Equals(".obj", StringComparison.OrdinalIgnoreCase) && !extension.Equals(".fbx", StringComparison.OrdinalIgnoreCase)) return;
            var allowed = new HashSet<string>(files.Where(IsTexture), StringComparer.OrdinalIgnoreCase);
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(primary);
            if (model == null) throw new InvalidDataException("Native model import did not produce a model.");
            var importer = AssetImporter.GetAtPath(primary) as ModelImporter;
            if (importer == null || importer.materialSearch != ModelImporterMaterialSearch.Local || importer.materialLocation != ModelImporterMaterialLocation.InPrefab)
                throw new InvalidDataException("Native importer settings escaped the bundle scope.");
            if (conversion != null)
            {
                ApplyConversionMaps(model, primary, allowed, conversion, assetPathsByRelative);
            }
            int diffuseBindings = ValidateMaterials(model, primary, allowed);
            if (allowed.Count > 0 && diffuseBindings == 0 && extension.Equals(".fbx", StringComparison.OrdinalIgnoreCase) && conversion == null)
            {
                ApplyFbxFallback(model, allowed);
                diffuseBindings = ValidateMaterials(model, primary, allowed);
            }
            if (allowed.Count > 0 && diffuseBindings == 0) throw new InvalidDataException(DiffuseFailure);
            if (conversion != null) VerifyConversionBindings(model, allowed, conversion, assetPathsByRelative);
        }

        private static void ApplyConversionMaps(GameObject model, string primary, HashSet<string> allowed, BlendConversionMetadata conversion, IDictionary<string, string> assetPathsByRelative)
        {
            if (conversion == null) return;
            if (assetPathsByRelative == null) throw new InvalidDataException("Conversion output mapping is missing.");
            var materials = CollectMaterials(model);
            var declaredNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var declared in conversion.Materials)
            {
                if (!declaredNames.Add(declared.Name))
                    throw new InvalidDataException("Ambiguous duplicate conversion material declaration: " + declared.Name);
                if (!materials.TryGetValue(declared.Name, out Material material))
                    throw new InvalidDataException("Converted model is missing manifest material: " + declared.Name);
                string shaderName = material.shader == null ? "" : material.shader.name;
                if (material.shader == null || !material.shader.isSupported || Array.IndexOf(AllowedConvertedShaders, shaderName) < 0)
                    throw new InvalidDataException("Unsupported converted material shader: " + shaderName);
                bool urp = shaderName == "Universal Render Pipeline/Lit";
                foreach (var pair in declared.Maps)
                {
                    if (!Roles.TryGetValue(pair.Key, out RoleProperties properties))
                        throw new InvalidDataException("Unsupported conversion material map role: " + pair.Key);
                    if (!assetPathsByRelative.TryGetValue(pair.Value, out string assetPath))
                        throw new InvalidDataException("Converted material map is outside the reviewed bundle: " + pair.Value);
                    if (!allowed.Contains(assetPath))
                        throw new InvalidDataException("Converted material map does not reference a reviewed bundle texture: " + pair.Value);
                    var texture = AssetDatabase.LoadAssetAtPath<Texture2D>(assetPath);
                    if (texture == null)
                        throw new InvalidDataException("Converted material map did not import as a Texture2D: " + pair.Value);
                    string property = urp ? properties.UrpProperty : properties.StandardProperty;
                    string keyword = urp ? properties.UrpKeyword : properties.StandardKeyword;
                    material.SetTexture(property, texture);
                    if (pair.Key == "baseColor") material.mainTexture = texture;
                    if (!string.IsNullOrEmpty(keyword)) material.EnableKeyword(keyword);
                    if (pair.Key == "metallicSmoothness")
                    {
                        material.SetFloat("_Metallic", 1f);
                        material.SetFloat(urp ? "_Smoothness" : "_Glossiness", 1f);
                    }
                    EditorUtility.SetDirty(material);
                    AssetDatabase.SaveAssetIfDirty(material);
                }
            }
        }

        private static Dictionary<string, Material> CollectMaterials(GameObject model)
        {
            var materials = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);
            foreach (var renderer in model.GetComponentsInChildren<Renderer>(true))
            {
                foreach (var material in renderer.sharedMaterials)
                {
                    if (material == null) throw new InvalidDataException("Unsupported native material/shader.");
                    if (materials.TryGetValue(material.name, out Material existing))
                    {
                        if (!ReferenceEquals(existing, material))
                            throw new InvalidDataException("Ambiguous imported material name: " + material.name);
                        continue;
                    }
                    materials[material.name] = material;
                }
            }
            return materials;
        }

        private static void VerifyConversionBindings(GameObject model, HashSet<string> allowed, BlendConversionMetadata conversion, IDictionary<string, string> assetPathsByRelative)
        {
            if (assetPathsByRelative == null) throw new InvalidDataException("Conversion output mapping is missing.");
            var materials = CollectMaterials(model);
            foreach (var declared in conversion.Materials)
            {
                if (!materials.TryGetValue(declared.Name, out Material material))
                    throw new InvalidDataException("Converted model is missing manifest material: " + declared.Name);
                string shaderName = material.shader == null ? "" : material.shader.name;
                if (material.shader == null || !material.shader.isSupported || Array.IndexOf(AllowedConvertedShaders, shaderName) < 0)
                    throw new InvalidDataException("Unsupported converted material shader: " + shaderName);
                bool urp = shaderName == "Universal Render Pipeline/Lit";
                foreach (var pair in declared.Maps)
                {
                    if (!Roles.TryGetValue(pair.Key, out RoleProperties properties))
                        throw new InvalidDataException("Unsupported conversion material map role: " + pair.Key);
                    if (!assetPathsByRelative.TryGetValue(pair.Value, out string assetPath))
                        throw new InvalidDataException("Converted material map is outside the reviewed bundle: " + pair.Value);
                    if (!allowed.Contains(assetPath))
                        throw new InvalidDataException("Converted material map does not reference a reviewed bundle texture: " + pair.Value);
                    string property = urp ? properties.UrpProperty : properties.StandardProperty;
                    var texture = material.GetTexture(property);
                    if (texture == null || !string.Equals(AssetDatabase.GetAssetPath(texture), assetPath, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Converted material map is not bound to the reviewed bundle texture: " + pair.Value);
                    if (pair.Key == "baseColor" && !string.Equals(AssetDatabase.GetAssetPath(material.mainTexture), assetPath, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Converted base color map is not bound as the main texture: " + pair.Value);
                    string keyword = urp ? properties.UrpKeyword : properties.StandardKeyword;
                    if (!string.IsNullOrEmpty(keyword) && !material.IsKeywordEnabled(keyword))
                        throw new InvalidDataException("Converted material map keyword is not enabled: " + keyword);
                    var importer = AssetImporter.GetAtPath(assetPath) as TextureImporter;
                    if (importer == null) throw new InvalidDataException("Converted material map has no texture importer: " + pair.Value);
                    if (properties.NormalMap && importer.textureType != TextureImporterType.NormalMap)
                        throw new InvalidDataException("Converted normal map was not imported as a NormalMap: " + pair.Value);
                    if (properties.Linear && importer.sRGBTexture)
                        throw new InvalidDataException("Converted linear texture was imported as sRGB: " + pair.Value);
                }
            }
        }

        private static int ValidateMaterials(GameObject model, string primary, HashSet<string> allowed)
        {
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
            return diffuseBindings;
        }

        private static void ApplyFbxFallback(GameObject model, HashSet<string> allowed)
        {
            var candidates = allowed.Where(IsDiffuseCandidate).ToArray();
            if (candidates.Length != 1) throw new InvalidDataException(DiffuseFailure);
            string candidate = candidates[0];
            var texture = AssetDatabase.LoadAssetAtPath<Texture2D>(candidate);
            if (texture == null) throw new InvalidDataException(DiffuseFailure);
            foreach (var renderer in model.GetComponentsInChildren<Renderer>(true))
            {
                foreach (var material in renderer.sharedMaterials)
                {
                    if (material == null || material.shader == null || !material.shader.isSupported) throw new InvalidDataException("Unsupported native material/shader.");
                    if (material.mainTexture != null && allowed.Contains(AssetDatabase.GetAssetPath(material.mainTexture))) continue;
                    material.mainTexture = texture;
                    EditorUtility.SetDirty(material);
                    AssetDatabase.SaveAssetIfDirty(material);
                }
            }
        }

        private static bool IsDiffuseCandidate(string assetPath)
        {
            string basename = Path.GetFileNameWithoutExtension(assetPath);
            if (!DiffuseKeywords.Any(keyword => basename.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0)) return false;
            return !NonDiffuseKeywords.Any(keyword => basename.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0);
        }
    }
}
