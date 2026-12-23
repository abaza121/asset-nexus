using System;
using System.IO;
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
    public sealed class BundleMaterialBindingTests
    {
        private string root;
        private string destination;
        private string records;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBinding_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusBinding_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            AssetDatabase.CreateFolder(destination, "competitor");
            records = Path.Combine(root, "imports.json");
            var texture = new Texture2D(2, 2);
            texture.SetPixels(new[] { Color.red, Color.red, Color.red, Color.red });
            texture.Apply();
            File.WriteAllBytes(Path.Combine(root, "diffuse.png"), texture.EncodeToPNG());
            texture.SetPixels(new[] { Color.green, Color.green, Color.green, Color.green });
            texture.Apply();
            File.WriteAllBytes(destination + "/competitor/diffuse.png", texture.EncodeToPNG());
            UnityEngine.Object.DestroyImmediate(texture);
            AssetDatabase.ImportAsset(destination + "/competitor/diffuse.png");
        }

        [TearDown]
        public void TearDown() { AssetDatabase.DeleteAsset(destination); if (Directory.Exists(root)) Directory.Delete(root, true); }

        private AssetVariant Fixture(string extension)
        {
            string source = Path.Combine(root, "model." + extension);
            var variant = new AssetVariant { Id = extension, LocalPath = source, PrimaryPath = "model." + extension, HasDependencies = true };
            if (extension == "obj")
            {
                File.WriteAllText(source, "mtllib material.mtl\no triangle\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl ProbeMaterial\nf 1/1 2/2 3/3\n");
                File.WriteAllText(Path.Combine(root, "material.mtl"), "newmtl ProbeMaterial\nKd 1 1 1\nmap_Kd diffuse.png\n");
                variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = Path.Combine(root, "material.mtl") });
            }
            else
            {
                string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
                File.Copy(Path.Combine(package, "Tests/Editor/Fixtures/basic-textured.fbx"), source);
            }
            variant.Dependencies.Add(new ImportFile { RelativePath = "diffuse.png", LocalPath = Path.Combine(root, "diffuse.png") });
            return variant;
        }

        [TestCase("obj")][TestCase("fbx")]
        public async Task BasicMaterialBindsToTheTextureInItsOwnBundle(string extension)
        {
            var variant = Fixture(extension);
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
            {
                string modelPath = BundleCommitter.Complete(staged, new CatalogAsset { ProviderId = "fixture", AssetId = "model", Name = "Model" }, variant, new ImportRecordStore(records), destination);
                var model = AssetDatabase.LoadAssetAtPath<GameObject>(modelPath);
                var material = model.GetComponentInChildren<Renderer>().sharedMaterial;
                Assert.That(material.shader.isSupported, Is.True);
                Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(Path.GetDirectoryName(modelPath).Replace('\\', '/') + "/diffuse.png"));
                var importer = (ModelImporter)AssetImporter.GetAtPath(modelPath);
                Assert.That(importer.materialSearch, Is.EqualTo(ModelImporterMaterialSearch.Local));
                Assert.That(importer.materialLocation, Is.EqualTo(ModelImporterMaterialLocation.InPrefab));
                Assert.That(importer.materialImportMode, Is.EqualTo(ModelImporterMaterialImportMode.ImportViaMaterialDescription));
                Assert.That(File.Exists(BundleModelImportScope.DescriptorPath(modelPath)), Is.False);
                if (GraphicsSettings.currentRenderPipeline != null) CaptureUrpSurface(model, extension);
            }
        }

        private static void CaptureUrpSurface(GameObject model, string extension)
        {
            var scene = EditorSceneManager.NewPreviewScene();
            var previous = RenderTexture.active;
            RenderTexture target = null;
            Texture2D pixels = null;
            Camera camera = null;
            try
            {
                var instance = UnityEngine.Object.Instantiate(model);
                SceneManager.MoveGameObjectToScene(instance, scene);
                var bounds = instance.GetComponentInChildren<Renderer>().bounds;
                var cameraObject = new GameObject("BindingVerificationCamera");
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
                var lightObject = new GameObject("BindingVerificationLight");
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
                foreach (var color in pixels.GetPixels()) if (color.r > 0.1f && color.r > color.g * 1.2f && color.r > color.b * 1.2f) red++;
                string evidence = Path.Combine(Path.GetDirectoryName(Application.dataPath), "TestResults");
                Directory.CreateDirectory(evidence);
                File.WriteAllBytes(Path.Combine(evidence, "bundle-" + extension + "-verified.png"), pixels.EncodeToPNG());
                Assert.That(red, Is.GreaterThan(100), "The actual URP surface must render the intended red diffuse texture.");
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

        [Test]
        public async Task FbxFallbackBindsUniqueBaseColorCompanionAndReplays()
        {
            var variant = Fixture("fbx");
            variant.Dependencies[0].RelativePath = "texture_0_base_color.png";
            string first;
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage-first"), CancellationToken.None))
            {
                first = BundleCommitter.Complete(staged, new CatalogAsset { ProviderId = "fixture", AssetId = "model", Name = "Model" }, variant, new ImportRecordStore(records), destination);
            }
            Assert.That(File.Exists(records), Is.True);
            AssertFbxFallbackBinding(first, "texture_0_base_color.png");
            string second;
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage-second"), CancellationToken.None))
            {
                second = BundleCommitter.Complete(staged, new CatalogAsset { ProviderId = "fixture", AssetId = "model", Name = "Model" }, variant, new ImportRecordStore(records), destination);
            }
            Assert.That(second, Is.Not.EqualTo(first));
            Assert.That(Path.GetDirectoryName(second).Replace('\\', '/'), Is.Not.EqualTo(Path.GetDirectoryName(first).Replace('\\', '/')));
            AssertFbxFallbackBinding(second, "texture_0_base_color.png");
        }

        private static void AssertFbxFallbackBinding(string modelPath, string textureName)
        {
            string folder = Path.GetDirectoryName(modelPath).Replace('\\', '/');
            var model = AssetDatabase.LoadAssetAtPath<GameObject>(modelPath);
            Assert.That(model, Is.Not.Null);
            var renderer = model.GetComponentInChildren<Renderer>();
            Assert.That(renderer, Is.Not.Null);
            var material = renderer.sharedMaterial;
            Assert.That(material, Is.Not.Null);
            Assert.That(material.shader, Is.Not.Null);
            Assert.That(material.shader.isSupported, Is.True);
            Assert.That(AssetDatabase.GetAssetPath(material.mainTexture), Is.EqualTo(folder + "/" + textureName));
            string materialPath = AssetDatabase.GetAssetPath(material);
            Assert.That(string.IsNullOrEmpty(materialPath) || materialPath == modelPath, Is.True, "Fallback must not bind an external material.");
            foreach (string property in material.GetTexturePropertyNames())
            {
                var texture = material.GetTexture(property);
                if (texture == null) continue;
                string path = AssetDatabase.GetAssetPath(texture);
                Assert.That(string.IsNullOrEmpty(path) || path == folder + "/" + textureName, Is.True, "Fallback must not bind an external texture: " + path);
            }
            var importer = (ModelImporter)AssetImporter.GetAtPath(modelPath);
            Assert.That(importer, Is.Not.Null);
            Assert.That(importer.materialSearch, Is.EqualTo(ModelImporterMaterialSearch.Local));
            Assert.That(importer.materialLocation, Is.EqualTo(ModelImporterMaterialLocation.InPrefab));
            Assert.That(importer.materialImportMode, Is.EqualTo(ModelImporterMaterialImportMode.ImportViaMaterialDescription));
        }

        [Test]
        public async Task AmbiguousDiffuseFallbackFailsClosedWithoutPublishingProvenance()
        {
            var variant = Fixture("fbx");
            variant.Dependencies[0].RelativePath = "texture_0_base_color.png";
            variant.Dependencies.Add(new ImportFile { RelativePath = "texture_1_albedo.png", LocalPath = Path.Combine(root, "diffuse.png") });
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
            {
                var error = Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(staged, new CatalogAsset { Name = "Model" }, variant, new ImportRecordStore(records), destination));
                Assert.That(error.Message, Does.Contain("No supported diffuse material bound to a reviewed bundle texture."));
            }
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Directory.GetDirectories(destination), Has.Length.EqualTo(1), "Only the unrelated competitor folder remains.");
        }

        [TestCase("texture_0_normal.png")]
        [TestCase("texture_0_base_color_normal.png")]
        public async Task NonDiffuseCompanionFailsClosedWithoutPublishingProvenance(string companion)
        {
            var variant = Fixture("fbx");
            variant.Dependencies[0].RelativePath = companion;
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
            {
                var error = Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(staged, new CatalogAsset { Name = "Model" }, variant, new ImportRecordStore(records), destination));
                Assert.That(error.Message, Does.Contain("No supported diffuse material bound to a reviewed bundle texture."));
            }
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Directory.GetDirectories(destination), Has.Length.EqualTo(1), "Only the unrelated competitor folder remains.");
        }

        [Test]
        public async Task AmbiguousTextureBasenamesFailWithoutPublishingProvenance()
        {
            var variant = Fixture("fbx");
            variant.Dependencies[0].RelativePath = "a/diffuse.png";
            variant.Dependencies.Add(new ImportFile { RelativePath = "b/diffuse.png", LocalPath = Path.Combine(root, "diffuse.png") });
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
                Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(staged, new CatalogAsset { Name = "Model" }, variant, new ImportRecordStore(records), destination));
            Assert.That(File.Exists(records), Is.False);
            Assert.That(Directory.GetDirectories(destination), Has.Length.EqualTo(1), "Only the unrelated competitor folder remains.");
        }

        [Test]
        public async Task UnresolvedDiffuseBindingFailsWithoutClaimingACompleteModel()
        {
            var variant = Fixture("fbx");
            variant.Dependencies[0].RelativePath = "unused.png";
            using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
                Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(staged, new CatalogAsset { Name = "Model" }, variant, new ImportRecordStore(records), destination));
            Assert.That(File.Exists(records), Is.False);
        }
    }
}
