using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using NUnit.Framework;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlenderExportFixtureTests
    {
        private string root;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;

        [Serializable]
        private sealed class ExportManifest
        {
            public int schemaVersion;
            public string profile;
            public string exporter;
            public string exporterVersion;
            public string scriptSha256;
            public string blenderVersion;
            public int[] blenderVersionTuple;
            public SourceInfo source;
            public string primary;
            public OutputInfo[] outputs;
            public MaterialInfo[] materials;
        }

        [Serializable]
        private sealed class SourceInfo
        {
            public string relativePath;
            public string sha256;
            public long sizeBytes;
        }

        [Serializable]
        private sealed class OutputInfo
        {
            public string path;
            public string kind;
            public string sha256;
            public long sizeBytes;
        }

        [Serializable]
        private sealed class MaterialInfo
        {
            public string name;
            public MaterialMaps maps;
        }

        [Serializable]
        private sealed class MaterialMaps
        {
            public string baseColor;
            public string normal;
            public string metallicSmoothness;
            public string occlusion;
        }

        [Serializable]
        private sealed class RealExportEvidence
        {
            public string blenderExecutable;
            public string blenderVersion;
            public string scriptPath;
            public string scriptSha256;
            public string fixturePackedPath;
            public string fixturePackedSha256;
            public string fixtureExternalPath;
            public string fixtureExternalSha256;
            public string fixtureExternalTexturePath;
            public string fixtureExternalTextureSha256;
            public string packedStagedSha256;
            public string externalStagedSha256;
            public string packedManifestJson;
            public string externalManifestJson;
            public string secondaryBlenderExecutable;
            public string secondaryBlenderVersion;
            public string secondaryPackedManifestJson;
        }

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlenderExport_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
        }

        [TearDown]
        public void TearDown()
        {
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            if (Directory.Exists(root))
            {
                try { Directory.Delete(root, true); } catch (Exception) { }
            }
        }

        private static string FixtureDirectory()
        {
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetImportService).Assembly).resolvedPath;
            return Path.Combine(package, "Tests/Editor/Fixtures/blender");
        }

        private static string WorkspaceEvidencePath(string name)
        {
            string workspace = Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
            string directory = Path.Combine(workspace, "TestResults");
            Directory.CreateDirectory(directory);
            return Path.Combine(directory, name);
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static BlenderToolStatus RealBlender(string configured = "")
        {
            BlenderToolchain.Runner = SystemBlenderProcessRunner.Instance;
            var status = BlenderToolchain.Probe(configured, CancellationToken.None);
            return status;
        }

        private string StagePacked(string name, out string blendRelative)
        {
            string stage = Path.Combine(root, name);
            Directory.CreateDirectory(stage);
            blendRelative = "basic-textured.blend";
            string source = Path.Combine(FixtureDirectory(), "basic-textured.blend");
            File.Copy(source, Path.Combine(stage, blendRelative));
            return stage;
        }

        private string StageExternal(string name, out string blendRelative, out string companion)
        {
            string stage = Path.Combine(root, name);
            Directory.CreateDirectory(Path.Combine(stage, "textures"));
            blendRelative = "external-textured.blend";
            companion = "textures/base_color.png";
            string fixture = FixtureDirectory();
            File.Copy(Path.Combine(fixture, "external-textured/external-textured.blend"), Path.Combine(stage, blendRelative));
            File.Copy(Path.Combine(fixture, "external-textured/textures/base_color.png"), Path.Combine(stage, companion));
            return stage;
        }

        private (string manifestPath, string outputDir, string manifestJson) Export(BlenderToolStatus status, string stage, string blendRelative, IEnumerable<string> companions)
        {
            Assert.That(status.Available, Is.True, status.BlockReason);
            string scriptPath = BlenderToolchain.ResolveHelperScript("blend_export.py");
            string job = BlenderToolchain.CreateJobDirectory(root);
            string outputDir = Path.Combine(job, "out");
            string manifestPath = Path.Combine(job, "conversion.json");
            var arguments = new List<string>
            {
                "--blend", Path.Combine(stage, blendRelative),
                "--bundle-root", stage,
                "--blend-relative", blendRelative,
                "--output-dir", outputDir,
                "--manifest", manifestPath
            };
            foreach (string companion in companions)
            {
                arguments.Add("--companion");
                arguments.Add(companion);
            }
            BlenderToolchain.RunScript(status, scriptPath, arguments, job, 60000, CancellationToken.None);
            Assert.That(File.Exists(manifestPath), Is.True, "Export did not write a conversion manifest.");
            return (manifestPath, outputDir, File.ReadAllText(manifestPath));
        }

        private static ExportManifest ValidateOutputs(string stage, string blendRelative, string outputDir, string manifestJson, string scriptSha, string statusVersion, int expectedOutputs, string expectedMaterial)
        {
            var manifest = JsonUtility.FromJson<ExportManifest>(manifestJson);
            Assert.That(manifest, Is.Not.Null);
            Assert.That(manifest.schemaVersion, Is.EqualTo(1));
            Assert.That(manifest.profile, Is.EqualTo("unity-fbx-v1"));
            Assert.That(manifest.exporter, Is.EqualTo("blend_export.py"));
            Assert.That(manifest.exporterVersion, Is.EqualTo("1.0.0"));
            Assert.That(manifest.scriptSha256, Is.EqualTo(scriptSha));
            Assert.That(manifest.blenderVersion, Does.StartWith(statusVersion));
            Assert.That(manifest.blenderVersionTuple, Has.Length.EqualTo(3));
            Assert.That(manifest.source.relativePath, Is.EqualTo(blendRelative));
            string stagedBlend = Path.Combine(stage, blendRelative);
            Assert.That(manifest.source.sha256, Is.EqualTo(Sha256File(stagedBlend)));
            Assert.That(manifest.source.sizeBytes, Is.EqualTo(new FileInfo(stagedBlend).Length));
            Assert.That(manifest.primary, Is.EqualTo(Path.GetFileNameWithoutExtension(blendRelative) + ".fbx"));
            Assert.That(manifest.outputs, Has.Length.EqualTo(expectedOutputs));
            Assert.That(manifest.outputs.Any(entry => entry.kind == "model" && entry.path == manifest.primary), Is.True);
            Assert.That(manifest.outputs.Where(entry => entry.kind == "model").Count(), Is.EqualTo(1));
            Assert.That(manifest.outputs.All(entry => entry.path.EndsWith(".fbx") || entry.path.EndsWith(".png") || entry.path.EndsWith(".jpg") || entry.path.EndsWith(".jpeg") || entry.path.EndsWith(".tga")), Is.True);
            Assert.That(manifest.outputs.All(entry => !entry.path.EndsWith(".blend", StringComparison.OrdinalIgnoreCase)), Is.True, "Raw .blend must never be an export output.");
            var expectedPaths = new HashSet<string>(manifest.outputs.Select(entry => entry.path), StringComparer.OrdinalIgnoreCase);
            var actualPaths = new HashSet<string>(Directory.GetFiles(outputDir, "*", SearchOption.AllDirectories).Select(path => path.Substring(outputDir.Length + 1).Replace('\\', '/')), StringComparer.OrdinalIgnoreCase);
            Assert.That(actualPaths, Is.EquivalentTo(expectedPaths));
            foreach (string file in Directory.GetFiles(outputDir, "*", SearchOption.AllDirectories))
            {
                Assert.That(((int)(File.GetAttributes(file) & FileAttributes.ReparsePoint)), Is.Zero, "Export output must not be a link.");
                string relative = file.Substring(outputDir.Length + 1).Replace('\\', '/');
                var entry = manifest.outputs.First(item => string.Equals(item.path, relative, StringComparison.OrdinalIgnoreCase));
                Assert.That(new FileInfo(file).Length, Is.EqualTo(entry.sizeBytes));
                Assert.That(Sha256File(file), Is.EqualTo(entry.sha256));
            }
            Assert.That(manifest.materials, Has.Length.EqualTo(1));
            Assert.That(manifest.materials[0].name, Is.EqualTo(expectedMaterial));
            foreach (string map in new[] { manifest.materials[0].maps.baseColor, manifest.materials[0].maps.normal, manifest.materials[0].maps.metallicSmoothness })
            {
                if (string.IsNullOrEmpty(map)) continue;
                Assert.That(expectedPaths.Contains(map), Is.True, "Material map must reference a declared output: " + map);
                Assert.That(File.Exists(Path.Combine(outputDir, map.Replace('/', Path.DirectorySeparatorChar))), Is.True);
            }
            Assert.That(File.ReadAllText(Path.Combine(stage, blendRelative)).Length, Is.GreaterThan(0));
            return manifest;
        }

        [Test]
        public void RealBlenderExportProducesValidatedManifestsAndLeavesSourcesUntouched()
        {
            string fixtureDir = FixtureDirectory();
            string packedFixture = Path.Combine(fixtureDir, "basic-textured.blend");
            string externalFixture = Path.Combine(fixtureDir, "external-textured/external-textured.blend");
            string externalTexture = Path.Combine(fixtureDir, "external-textured/textures/base_color.png");
            string packedFixtureHash = Sha256File(packedFixture);
            string externalFixtureHash = Sha256File(externalFixture);
            string externalTextureHash = Sha256File(externalTexture);
            var status = RealBlender();
            if (!status.Available) Assert.Ignore("Real Blender is not installed on this machine: " + status.BlockReason);
            string scriptPath = BlenderToolchain.ResolveHelperScript("blend_export.py");
            string scriptSha = Sha256File(scriptPath);

            string packedStage = StagePacked("stage-packed", out string packedRelative);
            string packedStageHash = Sha256File(Path.Combine(packedStage, packedRelative));
            var packed = Export(status, packedStage, packedRelative, Array.Empty<string>());
            var packedManifest = ValidateOutputs(packedStage, packedRelative, packed.outputDir, packed.manifestJson, scriptSha, status.Version, 4, "FixtureMaterial");
            Assert.That(packedManifest.materials[0].maps.baseColor, Is.EqualTo("textures/FixtureMaterial_baseColor.png"));
            Assert.That(packedManifest.materials[0].maps.normal, Is.EqualTo("textures/FixtureMaterial_normal.png"));
            Assert.That(packedManifest.materials[0].maps.metallicSmoothness, Is.EqualTo("textures/FixtureMaterial_metallicSmoothness.png"));
            Assert.That(packedManifest.materials[0].maps.occlusion, Is.Null.Or.Empty);
            foreach (string map in new[] { "textures/FixtureMaterial_baseColor.png", "textures/FixtureMaterial_normal.png", "textures/FixtureMaterial_metallicSmoothness.png" })
            {
                byte[] bytes = File.ReadAllBytes(Path.Combine(packed.outputDir, map.Replace('/', Path.DirectorySeparatorChar)));
                Assert.That(bytes.Take(8).ToArray(), Is.EqualTo(new byte[] { 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a }), "Extracted packed texture must be a valid PNG.");
            }
            Assert.That(Sha256File(Path.Combine(packedStage, packedRelative)), Is.EqualTo(packedStageHash));

            string externalStage = StageExternal("stage-external", out string externalRelative, out string companion);
            string externalStageHash = Sha256File(Path.Combine(externalStage, externalRelative));
            var external = Export(status, externalStage, externalRelative, new[] { companion });
            var externalManifest = ValidateOutputs(externalStage, externalRelative, external.outputDir, external.manifestJson, scriptSha, status.Version, 2, "ExternalMaterial");
            Assert.That(externalManifest.materials[0].maps.baseColor, Is.EqualTo("textures/ExternalMaterial_baseColor.png"));
            Assert.That(File.ReadAllBytes(Path.Combine(external.outputDir, "textures/ExternalMaterial_baseColor.png")), Is.EqualTo(File.ReadAllBytes(externalTexture)));
            Assert.That(Sha256File(Path.Combine(externalStage, externalRelative)), Is.EqualTo(externalStageHash));

            string secondaryExecutable = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Blender Foundation", "Blender 5.0", "blender.exe");
            string secondaryExecutableRecord = null;
            string secondaryVersion = null;
            string secondaryManifestJson = null;
            if (File.Exists(secondaryExecutable))
            {
                var secondary = RealBlender(secondaryExecutable);
                Assert.That(secondary.Available, Is.True, secondary.BlockReason);
                Assert.That(secondary.Version, Is.EqualTo("5.0.0"));
                string secondaryStage = Path.Combine(root, "stage-secondary");
                Directory.CreateDirectory(secondaryStage);
                File.Copy(packedFixture, Path.Combine(secondaryStage, "basic-textured.blend"));
                var secondaryExport = Export(secondary, secondaryStage, "basic-textured.blend", Array.Empty<string>());
                var secondaryManifest = ValidateOutputs(secondaryStage, "basic-textured.blend", secondaryExport.outputDir, secondaryExport.manifestJson, scriptSha, "5.0.0", 4, "FixtureMaterial");
                Assert.That(secondaryManifest.blenderVersion, Is.EqualTo("5.0.0"));
                secondaryExecutableRecord = secondary.ExecutablePath;
                secondaryVersion = secondary.Version;
                secondaryManifestJson = secondaryExport.manifestJson;
            }

            var evidence = new RealExportEvidence
            {
                blenderExecutable = status.ExecutablePath,
                blenderVersion = status.Version,
                scriptPath = scriptPath,
                scriptSha256 = scriptSha,
                fixturePackedPath = packedFixture,
                fixturePackedSha256 = packedFixtureHash,
                fixtureExternalPath = externalFixture,
                fixtureExternalSha256 = externalFixtureHash,
                fixtureExternalTexturePath = externalTexture,
                fixtureExternalTextureSha256 = externalTextureHash,
                packedStagedSha256 = packedStageHash,
                externalStagedSha256 = externalStageHash,
                packedManifestJson = packed.manifestJson,
                externalManifestJson = external.manifestJson,
                secondaryBlenderExecutable = secondaryExecutableRecord,
                secondaryBlenderVersion = secondaryVersion,
                secondaryPackedManifestJson = secondaryManifestJson
            };
            File.WriteAllText(WorkspaceEvidencePath("blender-b04-real-evidence.json"), JsonUtility.ToJson(evidence, true), new UTF8Encoding(false));

            Assert.That(Sha256File(packedFixture), Is.EqualTo(packedFixtureHash), "Original packed fixture must remain unchanged.");
            Assert.That(Sha256File(externalFixture), Is.EqualTo(externalFixtureHash), "Original external fixture must remain unchanged.");
            Assert.That(Sha256File(externalTexture), Is.EqualTo(externalTextureHash), "Original external texture must remain unchanged.");
        }

        [Test]
        public void RealBlenderExportFailsCleanlyForMissingAmbiguousEscapingAndUnsupportedData()
        {
            var status = RealBlender();
            if (!status.Available) Assert.Ignore("Real Blender is not installed on this machine: " + status.BlockReason);
            string scriptPath = BlenderToolchain.ResolveHelperScript("blend_export.py");
            string scriptSha = Sha256File(scriptPath);

            string missingStage = StageExternal("stage-missing", out string missingRelative, out _);
            var missingError = Assert.Throws<BlenderProcessException>(() => Export(status, missingStage, missingRelative, Array.Empty<string>()));
            Assert.That(missingError.Message, Does.Contain("Missing declared image companion"));

            string ambiguousStage = StageExternal("stage-ambiguous", out string ambiguousRelative, out string companion);
            string companionBytes = Path.Combine(ambiguousStage, companion);
            Directory.CreateDirectory(Path.Combine(ambiguousStage, "a"));
            Directory.CreateDirectory(Path.Combine(ambiguousStage, "b"));
            File.Copy(companionBytes, Path.Combine(ambiguousStage, "a/base_color.png"));
            File.Copy(companionBytes, Path.Combine(ambiguousStage, "b/base_color.png"));
            var ambiguousError = Assert.Throws<BlenderProcessException>(() => Export(status, ambiguousStage, ambiguousRelative, new[] { "a/base_color.png", "b/base_color.png" }));
            Assert.That(ambiguousError.Message, Does.Contain("Ambiguous declared companions"));

            var escapingError = Assert.Throws<BlenderProcessException>(() => Export(status, ambiguousStage, ambiguousRelative, new[] { "../outside.png" }));
            Assert.That(escapingError.Message, Does.Contain("unsafe component"));

            string generatorJob = BlenderToolchain.CreateJobDirectory(root);
            string generatorPath = Path.Combine(generatorJob, "generate_blends.py");
            File.WriteAllText(generatorPath, "import sys, os, bpy\nargv = sys.argv[sys.argv.index('--') + 1:]\nout_dir = argv[0]\n" +
                "bpy.ops.wm.read_factory_settings(use_empty=True)\n" +
                "bpy.ops.mesh.primitive_cube_add(size=1.0)\n" +
                "obj = bpy.context.object\n" +
                "if not obj.data.uv_layers: obj.data.uv_layers.new(name='UVMap')\n" +
                "bpy.ops.object.mode_set(mode='EDIT')\nbpy.ops.mesh.select_all(action='SELECT')\nbpy.ops.uv.smart_project()\nbpy.ops.object.mode_set(mode='OBJECT')\n" +
                "bpy.data.texts.new('EmbeddedScript')\n" +
                "bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, 'text-block.blend'))\n" +
                "bpy.ops.wm.read_factory_settings(use_empty=True)\n" +
                "bpy.ops.mesh.primitive_cube_add(size=1.0)\n" +
                "obj = bpy.context.object\n" +
                "if not obj.data.uv_layers: obj.data.uv_layers.new(name='UVMap')\n" +
                "bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, 'camera-only.blend'))\n" +
                "bpy.ops.wm.read_factory_settings(use_empty=True)\n" +
                "bpy.ops.object.camera_add()\nbpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, 'no-mesh.blend'))\n");
            string generatedDir = Path.Combine(root, "generated");
            Directory.CreateDirectory(generatedDir);
            BlenderToolchain.RunScript(status, generatorPath, new[] { generatedDir }, generatorJob, 60000, CancellationToken.None);

            string textStage = Path.Combine(root, "stage-text");
            Directory.CreateDirectory(textStage);
            File.Copy(Path.Combine(generatedDir, "text-block.blend"), Path.Combine(textStage, "text-block.blend"));
            var textError = Assert.Throws<BlenderProcessException>(() => Export(status, textStage, "text-block.blend", Array.Empty<string>()));
            Assert.That(textError.Message, Does.Contain("Embedded text/script"));

            string noMeshStage = Path.Combine(root, "stage-nomesh");
            Directory.CreateDirectory(noMeshStage);
            File.Copy(Path.Combine(generatedDir, "no-mesh.blend"), Path.Combine(noMeshStage, "no-mesh.blend"));
            var noMeshError = Assert.Throws<BlenderProcessException>(() => Export(status, noMeshStage, "no-mesh.blend", Array.Empty<string>()));
            Assert.That(noMeshError.Message, Does.Contain("No supported mesh geometry"));
            Assert.That(Sha256File(scriptPath), Is.EqualTo(scriptSha));
        }
    }
}
