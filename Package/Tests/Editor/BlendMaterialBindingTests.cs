using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlendMaterialBindingTests
    {
        private string root;
        private string destination;
        private string records;
        private string previousBlenderPath;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;

        [Serializable]
        private sealed class BindingEvidence
        {
            public string blenderExecutable;
            public string blenderVersion;
            public string scriptSha256;
            public string sourceSha256;
            public string imported;
            public float[] bounds;
            public string shader;
            public string baseColor;
            public string normal;
            public string metallicSmoothness;
            public string normalImporterType;
            public bool normalImporterSrgb;
            public bool metallicImporterSrgb;
            public int redPixels;
            public string renderPath;
        }

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlendBinding_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusBlendBinding_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            records = Path.Combine(root, "imports.json");
            previousBlenderPath = ExplorerSettings.instance.BlenderExecutablePath;
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
            BlenderToolchain.InvalidateStatusCache();
        }

        [TearDown]
        public void TearDown()
        {
            ExplorerSettings.instance.BlenderExecutablePath = previousBlenderPath;
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            BlenderToolchain.InvalidateStatusCache();
            AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root))
            {
                try
                {
                    foreach (string entry in Directory.GetFileSystemEntries(root, "*", SearchOption.AllDirectories).OrderByDescending(path => path.Length))
                        if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0 && Directory.Exists(entry)) Directory.Delete(entry);
                    Directory.Delete(root, true);
                }
                catch (Exception) { }
            }
        }

        private static string FixtureFile()
        {
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
            return Path.Combine(package, "Tests/Editor/Fixtures/blender/basic-textured.blend");
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static string WorkspaceEvidencePath(string name)
        {
            string workspace = Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
            string directory = Path.Combine(workspace, "TestResults");
            Directory.CreateDirectory(directory);
            return Path.Combine(directory, name);
        }

        private static BlenderToolStatus RequireRealBlender()
        {
            BlenderToolchain.Runner = SystemBlenderProcessRunner.Instance;
            var status = BlenderToolchain.Probe("", CancellationToken.None);
            if (!status.Available) Assert.Ignore("Real Blender is not installed on this machine: " + status.BlockReason);
            return status;
        }

        private async Task<(CatalogAsset asset, AssetVariant variant, string sourceBlend, string sourceHash, BlenderToolStatus status)> PreparePacked()
        {
            string sourceDir = Path.Combine(root, "source");
            Directory.CreateDirectory(sourceDir);
            string sourceBlend = Path.Combine(sourceDir, "basic-textured.blend");
            File.Copy(FixtureFile(), sourceBlend);
            string sourceHash = Sha256File(sourceBlend);
            var status = RequireRealBlender();
            ExplorerSettings.instance.BlenderExecutablePath = "";
            BlenderToolchain.InvalidateStatusCache();
            var asset = new CatalogAsset { ProviderId = "local", AssetId = "blend-binding", Name = "BlendBinding", LicenseId = "unknown" };
            var variant = new AssetVariant { Id = "original", Format = "blend", LocalPath = sourceBlend };
            asset.Variants.Add(variant);
            return (asset, variant, sourceBlend, sourceHash, status);
        }

        private string AssetFull(string assetPath)
        {
            return Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Application.dataPath), assetPath));
        }

        [Test]
        [Category("RealBlender")]
        public async Task PackedBlendFixtureBindsManifestMapsAndRendersWithExpectedOrientationAndScale()
        {
            var setup = await PreparePacked();
            string script = BlenderToolchain.ResolveHelperScript("blend_export.py");
            string scriptSha = Sha256File(script);
            var prepared = await AssetImportService.PrepareAsync(setup.asset, setup.variant, CancellationToken.None);
            string imported;
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                imported = AssetImportService.CompleteImport(staged, destination, new ImportRecordStore(records));
            Assert.That(Sha256File(setup.sourceBlend), Is.EqualTo(setup.sourceHash), "Original source .blend must remain untouched.");
            string folder = Path.GetDirectoryName(imported).Replace('\\', '/');
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(imported);
            Assert.That(model, Is.Not.Null);
            var renderer = model.GetComponentInChildren<Renderer>();
            var bounds = renderer.bounds;
            Assert.That(bounds.size.x, Is.EqualTo(2f).Within(0.05f));
            Assert.That(bounds.size.y, Is.EqualTo(0.5f).Within(0.05f), "Blender Z-up geometry must convert to Unity Y-up.");
            Assert.That(bounds.size.z, Is.EqualTo(1f).Within(0.05f));
            var material = renderer.sharedMaterial;
            Assert.That(material, Is.Not.Null);
            Assert.That(material.shader, Is.Not.Null);
            Assert.That(material.shader.isSupported, Is.True);
            bool urp = GraphicsSettings.currentRenderPipeline != null;
            if (urp) Assert.That(material.shader.name, Is.EqualTo("Universal Render Pipeline/Lit"));
            else Assert.That(material.shader.name, Is.EqualTo("Standard"));
            string baseColorPath = folder + "/textures/FixtureMaterial_baseColor.png";
            string normalPath = folder + "/textures/FixtureMaterial_normal.png";
            string metallicPath = folder + "/textures/FixtureMaterial_metallicSmoothness.png";
            string baseMapProperty = urp ? "_BaseMap" : "_MainTex";
            Assert.That(AssetDatabase.GetAssetPath(material.GetTexture(baseMapProperty)), Is.EqualTo(baseColorPath));
            Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(baseColorPath));
            Assert.That(AssetDatabase.GetAssetPath(material.GetTexture("_BumpMap")), Is.EqualTo(normalPath));
            Assert.That(material.IsKeywordEnabled("_NORMALMAP"), Is.True);
            Assert.That(AssetDatabase.GetAssetPath(material.GetTexture("_MetallicGlossMap")), Is.EqualTo(metallicPath));
            Assert.That(material.IsKeywordEnabled(urp ? "_METALLICSPECGLOSSMAP" : "_METALLICGLOSSMAP"), Is.True);
            Assert.That(material.GetFloat("_Metallic"), Is.EqualTo(1f));
            Assert.That(material.GetFloat(urp ? "_Smoothness" : "_Glossiness"), Is.EqualTo(1f));
            var normalImporter = AssetImporter.GetAtPath(normalPath) as TextureImporter;
            Assert.That(normalImporter, Is.Not.Null);
            Assert.That(normalImporter.textureType, Is.EqualTo(TextureImporterType.NormalMap));
            Assert.That(normalImporter.sRGBTexture, Is.False);
            var metallicImporter = AssetImporter.GetAtPath(metallicPath) as TextureImporter;
            Assert.That(metallicImporter, Is.Not.Null);
            Assert.That(metallicImporter.sRGBTexture, Is.False);
            var baseImporter = AssetImporter.GetAtPath(baseColorPath) as TextureImporter;
            Assert.That(baseImporter, Is.Not.Null);
            Assert.That(baseImporter.textureType, Is.EqualTo(TextureImporterType.Default));
            var modelImporter = AssetImporter.GetAtPath(imported) as ModelImporter;
            Assert.That(modelImporter.materialSearch, Is.EqualTo(ModelImporterMaterialSearch.Local));
            Assert.That(modelImporter.materialLocation, Is.EqualTo(ModelImporterMaterialLocation.InPrefab));
            Assert.That(modelImporter.materialImportMode, Is.EqualTo(ModelImporterMaterialImportMode.ImportViaMaterialDescription));
            Assert.That(File.Exists(BundleModelImportScope.DescriptorPath(imported)), Is.False);
            Assert.That(File.Exists(BundleModelImportScope.DescriptorPath(normalPath)), Is.False);
            Assert.That(File.Exists(BundleModelImportScope.DescriptorPath(metallicPath)), Is.False);
            string materialAssetPath = AssetDatabase.GetAssetPath(material);
            Assert.That(string.IsNullOrEmpty(materialAssetPath) || materialAssetPath == imported || materialAssetPath.StartsWith("Resources/", StringComparison.Ordinal), Is.True,
                "Converted material must not reference an external material asset: " + materialAssetPath);
            foreach (string property in material.GetTexturePropertyNames())
            {
                var texture = material.GetTexture(property);
                if (texture == null) continue;
                string path = AssetDatabase.GetAssetPath(texture);
                Assert.That(string.IsNullOrEmpty(path) || path.StartsWith(folder + "/", StringComparison.Ordinal), Is.True,
                    "Converted material bound a texture outside the imported folder: " + path);
            }
            Assert.That(Directory.EnumerateFiles(AssetFull(destination), "*.blend", SearchOption.AllDirectories).Any(), Is.False);
            int redPixels = 0;
            string renderPath = null;
            if (urp) redPixels = CaptureUrpSurface(model, out renderPath);
            var evidence = new BindingEvidence
            {
                blenderExecutable = setup.status.ExecutablePath,
                blenderVersion = setup.status.Version,
                scriptSha256 = scriptSha,
                sourceSha256 = setup.sourceHash,
                imported = imported,
                bounds = new[] { bounds.size.x, bounds.size.y, bounds.size.z },
                shader = material.shader.name,
                baseColor = AssetDatabase.GetAssetPath(material.mainTexture),
                normal = AssetDatabase.GetAssetPath(material.GetTexture("_BumpMap")),
                metallicSmoothness = AssetDatabase.GetAssetPath(material.GetTexture("_MetallicGlossMap")),
                normalImporterType = normalImporter.textureType.ToString(),
                normalImporterSrgb = normalImporter.sRGBTexture,
                metallicImporterSrgb = metallicImporter.sRGBTexture,
                redPixels = redPixels,
                renderPath = renderPath
            };
            File.WriteAllText(WorkspaceEvidencePath("blender-b07-binding-evidence.json"), JsonUtility.ToJson(evidence, true), new UTF8Encoding(false));
            if (urp)
            {
                Assert.That(redPixels, Is.GreaterThan(100), "The actual URP surface must render the bound .blend base color texture.");
                Assert.That(renderPath, Is.Not.Null);
                Assert.That(File.Exists(renderPath), Is.True);
            }
        }

        private static int CaptureUrpSurface(GameObject model, out string evidencePath)
        {
            var scene = EditorSceneManager.NewPreviewScene();
            var previous = RenderTexture.active;
            RenderTexture target = null;
            Texture2D pixels = null;
            Camera camera = null;
            evidencePath = null;
            try
            {
                var instance = UnityEngine.Object.Instantiate(model);
                SceneManager.MoveGameObjectToScene(instance, scene);
                var bounds = instance.GetComponentInChildren<Renderer>().bounds;
                var cameraObject = new GameObject("BlendBindingVerificationCamera");
                SceneManager.MoveGameObjectToScene(cameraObject, scene);
                camera = cameraObject.AddComponent<Camera>();
                camera.scene = scene;
                bool horizontal = bounds.size.y < bounds.size.z;
                float size = Mathf.Max(bounds.size.x, bounds.size.y, bounds.size.z);
                camera.transform.position = bounds.center + (horizontal ? Vector3.up : Vector3.forward) * (size * 3 + 1);
                camera.transform.rotation = horizontal ? Quaternion.Euler(90, 0, 0) : Quaternion.Euler(0, 180, 0);
                camera.orthographic = true;
                camera.orthographicSize = Mathf.Max(0.01f, size * 0.8f);
                camera.clearFlags = CameraClearFlags.SolidColor;
                camera.backgroundColor = Color.black;
                var lightObject = new GameObject("BlendBindingVerificationLight");
                SceneManager.MoveGameObjectToScene(lightObject, scene);
                var light = lightObject.AddComponent<Light>();
                light.type = LightType.Directional;
                light.intensity = 2;
                light.transform.rotation = camera.transform.rotation;
                target = new RenderTexture(256, 256, 24);
                camera.targetTexture = target;
                camera.Render();
                RenderTexture.active = target;
                pixels = new Texture2D(256, 256, TextureFormat.RGB24, false);
                pixels.ReadPixels(new Rect(0, 0, 256, 256), 0, 0);
                pixels.Apply();
                int red = 0;
                foreach (var color in pixels.GetPixels())
                    if (color.r > 0.1f && color.r > color.g * 1.2f && color.r > color.b * 1.2f) red++;
                evidencePath = WorkspaceEvidencePath("blend-verified.png");
                File.WriteAllBytes(evidencePath, pixels.EncodeToPNG());
                return red;
            }
            finally
            {
                RenderTexture.active = previous;
                if (camera != null) camera.targetTexture = null;
                if (pixels != null) UnityEngine.Object.DestroyImmediate(pixels);
                if (target != null) UnityEngine.Object.DestroyImmediate(target);
                EditorSceneManager.ClosePreviewScene(scene);
            }
        }

        private sealed class TamperCase
        {
            internal string Name;
            internal Action<BlendConversionMetadata> Apply;
            internal string ExpectedMessage;
        }

        private static BlendConversionMetadata CloneMetadata(BlendConversionMetadata source)
        {
            return new BlendConversionMetadata
            {
                SourceRelativePath = source.SourceRelativePath,
                SourceSha256 = source.SourceSha256,
                SourceSizeBytes = source.SourceSizeBytes,
                BlenderVersion = source.BlenderVersion,
                BlenderVersionTuple = source.BlenderVersionTuple.ToArray(),
                Profile = source.Profile,
                Exporter = source.Exporter,
                ExporterVersion = source.ExporterVersion,
                ScriptSha256 = source.ScriptSha256,
                PrimaryRelativePath = source.PrimaryRelativePath,
                Outputs = source.Outputs.Select(output => new BlendConversionOutput
                {
                    RelativePath = output.RelativePath, Kind = output.Kind, Sha256 = output.Sha256, SizeBytes = output.SizeBytes
                }).ToList(),
                Materials = source.Materials.Select(material => new BlendConversionMaterial
                {
                    Name = material.Name,
                    Maps = material.Maps.ToDictionary(pair => pair.Key, pair => pair.Value)
                }).ToList()
            };
        }

        [Test]
        [Category("RealBlender")]
        public async Task TamperedConversionMapsFailClosedAndRollBackWithoutTouchingSourceOrProvenance()
        {
            var setup = await PreparePacked();
            var prepared = await AssetImportService.PrepareAsync(setup.asset, setup.variant, CancellationToken.None);
            using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
            {
                string stagedSourceHash = Sha256File(setup.sourceBlend);
                var cases = new[]
                {
                    new TamperCase
                    {
                        Name = "missing material",
                        Apply = conversion => conversion.Materials[0].Name = "MissingMaterial",
                        ExpectedMessage = "missing manifest material"
                    },
                    new TamperCase
                    {
                        Name = "map outside bundle",
                        Apply = conversion => conversion.Materials[0].Maps["baseColor"] = "textures/missing.png",
                        ExpectedMessage = "outside the reviewed bundle"
                    },
                    new TamperCase
                    {
                        Name = "map targets model",
                        Apply = conversion => conversion.Materials[0].Maps["baseColor"] = conversion.PrimaryRelativePath,
                        ExpectedMessage = "does not reference a reviewed bundle texture"
                    },
                    new TamperCase
                    {
                        Name = "unsupported role",
                        Apply = conversion => conversion.Materials[0].Maps["emissive"] = "textures/FixtureMaterial_baseColor.png",
                        ExpectedMessage = "Unsupported conversion material map role"
                    },
                    new TamperCase
                    {
                        Name = "duplicate material declaration",
                        Apply = conversion => conversion.Materials.Add(new BlendConversionMaterial
                        {
                            Name = conversion.Materials[0].Name,
                            Maps = conversion.Materials[0].Maps.ToDictionary(pair => pair.Key, pair => pair.Value)
                        }),
                        ExpectedMessage = "Ambiguous duplicate conversion material declaration"
                    }
                };
                foreach (var tamper in cases)
                {
                    var metadata = CloneMetadata(staged.Conversion);
                    tamper.Apply(metadata);
                    var error = Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(staged.Bundle, staged.Asset, staged.Variant,
                        new ImportRecordStore(records), destination, hooks: null, standalone: false, conversion: metadata), tamper.Name);
                    Assert.That(error.Message, Does.Contain(tamper.ExpectedMessage), tamper.Name);
                    Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty, tamper.Name + " must roll back every published path.");
                    Assert.That(File.Exists(records), Is.False, tamper.Name + " must not publish provenance.");
                    Assert.That(Sha256File(setup.sourceBlend), Is.EqualTo(stagedSourceHash), tamper.Name + " must preserve the original source .blend.");
                    Assert.That(File.Exists(setup.sourceBlend), Is.True);
                }
                foreach (var file in staged.Bundle.Files)
                    Assert.That(File.Exists(file.StagedPath), Is.True, "Failed commits must not consume staged derived files.");
            }
        }
    }
}
