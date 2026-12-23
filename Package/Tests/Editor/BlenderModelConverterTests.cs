using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BlenderModelConverterTests
    {
        private string root;
        private IBlenderProcessRunner previousRunner;
        private Func<IReadOnlyList<string>> previousAutoDetect;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBlendConvert_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            previousRunner = BlenderToolchain.Runner;
            previousAutoDetect = BlenderToolchain.AutoDetectCandidates;
        }

        [TearDown]
        public void TearDown()
        {
            BlenderToolchain.Runner = previousRunner;
            BlenderToolchain.AutoDetectCandidates = previousAutoDetect;
            if (Directory.Exists(root)) ForceDelete(root);
        }

        private static BlenderToolStatus Status()
        {
            return new BlenderToolStatus { Available = true, ExecutablePath = "C:/fake/blender.exe", Version = "5.2.3", Major = 5, Minor = 2, Patch = 3 };
        }

        private string DummyScript()
        {
            string script = Path.Combine(root, "helpers", "blend_export.py");
            Directory.CreateDirectory(Path.GetDirectoryName(script));
            File.WriteAllText(script, "#!/usr/bin/env python3\n# unit-test export stand-in\n");
            return script;
        }

        private async Task<StagedBundle> Stage(string sourceName, string blendRelative, params string[] companions)
        {
            string source = Path.Combine(root, "source");
            Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(source, blendRelative)));
            File.WriteAllBytes(Path.Combine(source, blendRelative), Encoding.UTF8.GetBytes("BLEND-BYTES-" + sourceName));
            var variant = new AssetVariant { LocalPath = Path.Combine(source, blendRelative), PrimaryPath = blendRelative, SizeBytes = new FileInfo(Path.Combine(source, blendRelative)).Length };
            if (companions.Length > 0) variant.HasDependencies = true;
            foreach (string companion in companions)
            {
                string full = Path.Combine(source, companion);
                Directory.CreateDirectory(Path.GetDirectoryName(full));
                File.WriteAllBytes(full, Encoding.UTF8.GetBytes("COMPANION-" + companion));
                variant.Dependencies.Add(new ImportFile { RelativePath = companion, LocalPath = full, SizeBytes = new FileInfo(full).Length });
            }
            var plan = ImportPlan.Create(variant);
            return await BundleStager.StageAsync(plan, Path.Combine(root, "staging"), CancellationToken.None);
        }

        private sealed class Invocation
        {
            internal string BlendPath;
            internal string BundleRoot;
            internal string BlendRelative;
            internal string OutputDir;
            internal string ManifestPath;
            internal List<string> Companions = new List<string>();
            internal IReadOnlyList<string> RawArguments;
        }

        private sealed class ExportRunner : IBlenderProcessRunner
        {
            private readonly Func<Invocation, BlenderProcessResult> handler;
            private readonly string versionOutput;
            internal int Calls;
            internal ExportRunner(Func<Invocation, BlenderProcessResult> handler, string versionOutput = "Blender 5.2.3 LTS\n")
            {
                this.handler = handler;
                this.versionOutput = versionOutput;
            }
            public BlenderProcessResult Run(BlenderProcessRequest request, CancellationToken ct)
            {
                if (request.Arguments.Contains("--version"))
                    return new BlenderProcessResult { ExitCode = 0, StandardOutput = versionOutput };
                Calls++;
                var invocation = Parse(request.Arguments);
                return handler(invocation) ?? new BlenderProcessResult { ExitCode = 0 };
            }
            private static Invocation Parse(List<string> arguments)
            {
                var invocation = new Invocation { RawArguments = arguments };
                for (int i = 0; i < arguments.Count; i++)
                {
                    switch (arguments[i])
                    {
                        case "--blend": invocation.BlendPath = arguments[++i]; break;
                        case "--bundle-root": invocation.BundleRoot = arguments[++i]; break;
                        case "--blend-relative": invocation.BlendRelative = arguments[++i]; break;
                        case "--output-dir": invocation.OutputDir = arguments[++i]; break;
                        case "--manifest": invocation.ManifestPath = arguments[++i]; break;
                        case "--companion": invocation.Companions.Add(arguments[++i]); break;
                    }
                }
                return invocation;
            }
        }

        private static string Sha256(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static string Escape(string text)
        {
            if (text == null) return "null";
            var builder = new StringBuilder();
            builder.Append('"');
            foreach (char c in text)
            {
                if (c == '"' || c == '\\') builder.Append('\\').Append(c);
                else if (c == '\n') builder.Append("\\n");
                else if (c == '\r') builder.Append("\\r");
                else if (c == '\t') builder.Append("\\t");
                else if (c < 32) builder.Append("\\u").Append(((int)c).ToString("x4"));
                else builder.Append(c);
            }
            builder.Append('"');
            return builder.ToString();
        }

        private sealed class OutputEntry
        {
            internal string Path;
            internal string Kind;
            internal string Sha256;
            internal long SizeBytes;
        }

        private static OutputEntry WriteOutput(Invocation invocation, string relative, byte[] bytes)
        {
            string target = Path.Combine(invocation.OutputDir, relative.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            File.WriteAllBytes(target, bytes);
            return new OutputEntry { Path = relative, Kind = relative.EndsWith(".fbx", StringComparison.OrdinalIgnoreCase) ? "model" : "texture", Sha256 = Sha256(bytes), SizeBytes = bytes.Length };
        }

        private static string ManifestJson(Invocation invocation, string scriptPath, string blenderVersion, int[] tuple, string profile, string exporter, string exporterVersion, string primary, IEnumerable<OutputEntry> outputs, IEnumerable<KeyValuePair<string, Dictionary<string, string>>> materials, int schemaVersion = 1, string sourceRelative = null, string sourceSha = null, long? sourceSize = null)
        {
            string blendAbs = invocation.BlendPath ?? "";
            string actualRelative = sourceRelative ?? invocation.BlendRelative;
            string actualSha = sourceSha ?? (File.Exists(blendAbs) ? Sha256File(blendAbs) : "");
            long actualSize = sourceSize ?? (File.Exists(blendAbs) ? new FileInfo(blendAbs).Length : 0);
            string scriptSha = Sha256File(scriptPath);
            var builder = new StringBuilder();
            builder.Append("{");
            builder.Append("\"schemaVersion\":").Append(schemaVersion).Append(",");
            builder.Append("\"profile\":").Append(Escape(profile)).Append(",");
            builder.Append("\"exporter\":").Append(Escape(exporter)).Append(",");
            builder.Append("\"exporterVersion\":").Append(Escape(exporterVersion)).Append(",");
            builder.Append("\"scriptSha256\":").Append(Escape(scriptSha)).Append(",");
            builder.Append("\"blenderVersion\":").Append(Escape(blenderVersion)).Append(",");
            builder.Append("\"blenderVersionTuple\":[").Append(tuple[0]).Append(",").Append(tuple[1]).Append(",").Append(tuple[2]).Append("],");
            builder.Append("\"source\":{\"relativePath\":").Append(Escape(actualRelative)).Append(",\"sha256\":").Append(Escape(actualSha)).Append(",\"sizeBytes\":").Append(actualSize).Append("},");
            builder.Append("\"primary\":").Append(Escape(primary)).Append(",");
            builder.Append("\"outputs\":[");
            bool first = true;
            foreach (var output in outputs)
            {
                if (!first) builder.Append(",");
                first = false;
                builder.Append("{\"path\":").Append(Escape(output.Path)).Append(",\"kind\":").Append(Escape(output.Kind))
                    .Append(",\"sha256\":").Append(Escape(output.Sha256)).Append(",\"sizeBytes\":").Append(output.SizeBytes).Append("}");
            }
            builder.Append("],\"materials\":[");
            first = true;
            foreach (var material in materials)
            {
                if (!first) builder.Append(",");
                first = false;
                builder.Append("{\"name\":").Append(Escape(material.Key)).Append(",\"maps\":{");
                bool firstMap = true;
                foreach (var map in material.Value)
                {
                    if (!firstMap) builder.Append(",");
                    firstMap = false;
                    builder.Append(Escape(map.Key)).Append(":").Append(Escape(map.Value));
                }
                builder.Append("}}");
            }
            builder.Append("]}");
            return builder.ToString();
        }

        private static string WriteValidExport(Invocation invocation, string scriptPath, Dictionary<string, string> materialMaps = null)
        {
            Directory.CreateDirectory(invocation.OutputDir);
            byte[] modelBytes = Encoding.UTF8.GetBytes("FBX-STUB:" + invocation.BlendRelative);
            byte[] textureBytes = { 0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4 };
            var outputs = new List<OutputEntry> { WriteOutput(invocation, "model.fbx", modelBytes) };
            var maps = materialMaps ?? new Dictionary<string, string>();
            if (maps.Count == 0)
            {
                outputs.Add(WriteOutput(invocation, "textures/ModelMaterial_baseColor.png", textureBytes));
                maps["baseColor"] = "textures/ModelMaterial_baseColor.png";
            }
            var manifest = ManifestJson(invocation, scriptPath, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", outputs,
                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
            File.WriteAllText(invocation.ManifestPath, manifest);
            return manifest;
        }

        private static void AssertTempRootEmpty(string jobRoot)
        {
            Assert.That(Directory.Exists(jobRoot) ? Directory.GetDirectories(jobRoot).Length : 0, Is.EqualTo(0), "Conversion temporary directories must be cleaned.");
        }

        [Test]
        public async Task SuccessfulConversionProducesDerivedBundleMetadataAndCleansJob()
        {
            using (var staged = await Stage("packed", "model.blend"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                string stagedBlendHash = Sha256File(staged.Files[0].StagedPath);
                byte[] stagedBlendBytes = File.ReadAllBytes(staged.Files[0].StagedPath);
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    WriteValidExport(invocation, script);
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                BlendConversionResult result;
                using (result = await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot))
                {
                    Assert.That(result.Bundle, Is.Not.Null);
                    Assert.That(result.Bundle.Files.Count, Is.EqualTo(2));
                    Assert.That(result.Bundle.Files[0].Source.RelativePath, Is.EqualTo("model.fbx"));
                    Assert.That(result.Bundle.Files[0].Source.LocalPath, Is.EqualTo(staged.Files[0].Source.LocalPath), "Derived provenance source must retain the original local path.");
                    Assert.That(result.Bundle.Files[0].Source.DownloadUrl, Is.EqualTo(staged.Files[0].Source.DownloadUrl));
                    Assert.That(result.Bundle.Files[1].Source.RelativePath, Is.EqualTo("textures/ModelMaterial_baseColor.png"));
                    Assert.That(result.Bundle.Files.All(file => file.IsOwned), Is.True);
                    Assert.That(result.Bundle.Files.All(file => File.Exists(file.StagedPath)), Is.True);
                    Assert.That(result.Bundle.Files.Any(file => file.Source.RelativePath.EndsWith(".blend", StringComparison.OrdinalIgnoreCase)), Is.False);
                    Assert.That(result.Bundle.Files.All(file => stagerHash(file.StagedPath) == file.Sha256), Is.True);
                    Assert.That(Directory.GetDirectories(jobRoot).Length, Is.EqualTo(1), "Only the derived owned bundle directory should remain under the Blender job root.");
                    Assert.That(result.Bundle.DirectoryPath.StartsWith(Path.GetFullPath(jobRoot) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase), Is.True);
                    Assert.That(result.Conversion.SourceRelativePath, Is.EqualTo("model.blend"));
                    Assert.That(result.Conversion.SourceSha256, Is.EqualTo(stagedBlendHash));
                    Assert.That(result.Conversion.SourceSizeBytes, Is.EqualTo(stagedBlendBytes.Length));
                    Assert.That(result.Conversion.BlenderVersion, Is.EqualTo("5.2.3 LTS"));
                    Assert.That(result.Conversion.BlenderVersionTuple, Is.EqualTo(new[] { 5, 2, 3 }));
                    Assert.That(result.Conversion.Profile, Is.EqualTo("unity-fbx-v1"));
                    Assert.That(result.Conversion.Exporter, Is.EqualTo("blend_export.py"));
                    Assert.That(result.Conversion.ExporterVersion, Is.EqualTo("1.0.0"));
                    Assert.That(result.Conversion.ScriptSha256, Is.EqualTo(Sha256File(script)));
                    Assert.That(result.Conversion.PrimaryRelativePath, Is.EqualTo("model.fbx"));
                    Assert.That(result.Conversion.Outputs.Count, Is.EqualTo(2));
                    Assert.That(result.Conversion.Outputs.Select(output => output.RelativePath), Is.EquivalentTo(new[] { "model.fbx", "textures/ModelMaterial_baseColor.png" }));
                    Assert.That(result.Conversion.Materials.Count, Is.EqualTo(1));
                    Assert.That(result.Conversion.Materials[0].Name, Is.EqualTo("ModelMaterial"));
                    Assert.That(result.Conversion.Materials[0].Maps["baseColor"], Is.EqualTo("textures/ModelMaterial_baseColor.png"));
                    Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedBlendHash));
                    Assert.That(File.ReadAllBytes(staged.Files[0].StagedPath), Is.EqualTo(stagedBlendBytes));
                }
                AssertTempRootEmpty(jobRoot);
                Assert.That(File.Exists(staged.Files[0].StagedPath), Is.True, "Staged source bundle remains owned by its caller.");
                Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedBlendHash));
            }
        }

        [Test]
        public async Task ExternalCompanionLayoutIsPassedToExporterAndPredictedOutputsValidated()
        {
            using (var staged = await Stage("external", "external-textured.blend", "textures/base_color.png"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                Invocation seen = null;
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    seen = invocation;
                    WriteValidExport(invocation, script);
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                using (var result = await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot))
                {
                    Assert.That(seen, Is.Not.Null);
                    Assert.That(seen.BlendRelative, Is.EqualTo("external-textured.blend"));
                    Assert.That(seen.BundleRoot, Is.EqualTo(staged.DirectoryPath));
                    Assert.That(seen.Companions, Is.EqualTo(new[] { "textures/base_color.png" }));
                    Assert.That(result.Bundle.Files[0].Source.RelativePath, Is.EqualTo("model.fbx"));
                }
                AssertTempRootEmpty(jobRoot);
            }
        }

        [TestCase("missing")]
        [TestCase("malformed")]
        [TestCase("profile")]
        [TestCase("schema")]
        [TestCase("exporter")]
        [TestCase("scriptHash")]
        [TestCase("blenderVersion")]
        [TestCase("blenderTuple")]
        [TestCase("sourcePath")]
        [TestCase("sourceHash")]
        [TestCase("sourceSize")]
        [TestCase("noOutputs")]
        [TestCase("twoModels")]
        [TestCase("noModel")]
        [TestCase("primaryNotOutput")]
        [TestCase("primaryNotModel")]
        [TestCase("badKind")]
        [TestCase("rawBlendOutput")]
        [TestCase("mapMissingTexture")]
        [TestCase("mapUnsupportedRole")]
        [TestCase("traversal")]
        public async Task MalformedManifestOrInvalidOutputsFailClosedAndCleanTemp(string failure)
        {
            using (var staged = await Stage("malformed", "model.blend"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                string stagedHash = Sha256File(staged.Files[0].StagedPath);
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    Directory.CreateDirectory(invocation.OutputDir);
                    byte[] model = Encoding.UTF8.GetBytes("FBX-STUB");
                    var modelEntry = WriteOutput(invocation, "model.fbx", model);
                    if (failure == "missing")
                    {
                        return new BlenderProcessResult { ExitCode = 0 };
                    }
                    if (failure == "malformed")
                    {
                        File.WriteAllText(invocation.ManifestPath, "{not-json");
                        return new BlenderProcessResult { ExitCode = 0 };
                    }
                    var textureEntry = WriteOutput(invocation, "textures/tex.png", new byte[] { 1, 2, 3 });
                    var outputs = new List<OutputEntry> { modelEntry, textureEntry };
                    var maps = new Dictionary<string, string> { { "baseColor", "textures/tex.png" } };
                    string manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", outputs,
                        new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                    switch (failure)
                    {
                        case "profile": manifest = manifest.Replace("\"unity-fbx-v1\"", "\"other-profile\""); break;
                        case "schema": manifest = manifest.Replace("\"schemaVersion\":1", "\"schemaVersion\":2"); break;
                        case "exporter": manifest = manifest.Replace("\"exporter\":\"blend_export.py\"", "\"exporter\":\"other.py\""); break;
                        case "scriptHash": manifest = manifest.Replace(Sha256File(script), new string('a', 64)); break;
                        case "blenderVersion": manifest = manifest.Replace("\"5.2.3 LTS\"", "\"5.1.0 LTS\""); break;
                        case "blenderTuple": manifest = manifest.Replace("[5,2,3]", "[5,1,0]"); break;
                        case "sourcePath": manifest = manifest.Replace("\"model.blend\"", "\"other.blend\""); break;
                        case "sourceHash": manifest = manifest.Replace(Sha256File(invocation.BlendPath), new string('b', 64)); break;
                        case "sourceSize": manifest = manifest.Replace("\"sizeBytes\":" + new FileInfo(invocation.BlendPath).Length, "\"sizeBytes\":1"); break;
                        case "noOutputs":
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", new OutputEntry[0],
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "twoModels":
                            var second = WriteOutput(invocation, "second.fbx", Encoding.UTF8.GetBytes("SECOND"));
                            outputs.Add(second);
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", outputs,
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "noModel":
                            outputs.Remove(modelEntry);
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "textures/tex.png", outputs,
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "primaryNotOutput": manifest = manifest.Replace("\"primary\":\"model.fbx\"", "\"primary\":\"missing.fbx\""); break;
                        case "primaryNotModel": manifest = manifest.Replace("\"primary\":\"model.fbx\"", "\"primary\":\"textures/tex.png\""); break;
                        case "badKind": manifest = manifest.Replace("\"kind\":\"texture\"", "\"kind\":\"script\""); break;
                        case "rawBlendOutput":
                            var raw = WriteOutput(invocation, "raw.blend", new byte[] { 1 });
                            outputs.Add(raw);
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", outputs,
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "mapMissingTexture":
                            maps["baseColor"] = "textures/missing.png";
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", new[] { modelEntry },
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "mapUnsupportedRole":
                            maps.Clear();
                            maps["emissive"] = "textures/tex.png";
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", outputs,
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                        case "traversal":
                            manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "../escape.fbx", outputs,
                                new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", maps) });
                            break;
                    }
                    File.WriteAllText(invocation.ManifestPath, manifest);
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                var error = Assert.CatchAsync<Exception>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(error, Is.InstanceOf<InvalidDataException>().Or.InstanceOf<ArgumentException>().Or.InstanceOf<IOException>(), failure + " => " + error);
                AssertTempRootEmpty(jobRoot);
                Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedHash));
            }
        }

        [Test]
        public async Task ExtraMissingAndLinkedOutputsFailClosed()
        {
            using (var staged = await Stage("outputs", "model.blend"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    WriteValidExport(invocation, script);
                    File.WriteAllText(Path.Combine(invocation.OutputDir, "extra.txt"), "unexpected");
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                var extra = Assert.ThrowsAsync<InvalidDataException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(extra.Message, Does.Contain("unexpected file"));
                AssertTempRootEmpty(jobRoot);

                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    WriteValidExport(invocation, script);
                    File.Delete(Path.Combine(invocation.OutputDir, "textures/ModelMaterial_baseColor.png"));
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                var missing = Assert.ThrowsAsync<InvalidDataException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(missing.Message, Does.Contain("missing declared files"));
                AssertTempRootEmpty(jobRoot);

                string linkTarget = Path.Combine(root, "link-target");
                Directory.CreateDirectory(linkTarget);
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    string link = Path.Combine(invocation.OutputDir, "linked");
                    CreateJunction(link, linkTarget);
                    File.WriteAllBytes(Path.Combine(linkTarget, "tex.png"), new byte[] { 1, 2 });
                    try
                    {
                        byte[] model = Encoding.UTF8.GetBytes("FBX-STUB");
                        var modelEntry = WriteOutput(invocation, "model.fbx", model);
                        var linkedEntry = new OutputEntry { Path = "linked/tex.png", Kind = "texture", Sha256 = Sha256(new byte[] { 1, 2 }), SizeBytes = 2 };
                        var manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", new[] { modelEntry, linkedEntry },
                            new[] { new KeyValuePair<string, Dictionary<string, string>>("ModelMaterial", new Dictionary<string, string> { { "baseColor", "linked/tex.png" } }) });
                        File.WriteAllText(invocation.ManifestPath, manifest);
                    }
                    finally
                    {
                        // The linked directory must survive until validation observes it.
                    }
                    return new BlenderProcessResult { ExitCode = 0, StandardOutput = link };
                });
                var linkedError = Assert.CatchAsync<Exception>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(linkedError, Is.InstanceOf<IOException>().Or.InstanceOf<InvalidDataException>(), "Linked output must be rejected: " + linkedError);
                AssertTempRootEmpty(jobRoot);
            }
        }

        [Test]
        public async Task DeviatingOutputSizeAndOversizedManifestBoundsFailClosed()
        {
            using (var staged = await Stage("sizes", "model.blend"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    WriteValidExport(invocation, script);
                    File.WriteAllBytes(Path.Combine(invocation.OutputDir, "model.fbx"), Encoding.UTF8.GetBytes("TAMPERED-FBX-BYTES"));
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                var mismatch = Assert.ThrowsAsync<InvalidDataException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(mismatch.Message, Does.Contain("does not match the manifest").Or.Contain("size"));
                AssertTempRootEmpty(jobRoot);

                BlenderToolchain.Runner = new ExportRunner(invocation =>
                {
                    Directory.CreateDirectory(invocation.OutputDir);
                    var model = WriteOutput(invocation, "model.fbx", Encoding.UTF8.GetBytes("FBX"));
                    model.SizeBytes = ImportPlan.MaxBundleBytes + 1;
                    var manifest = ManifestJson(invocation, script, "5.2.3 LTS", new[] { 5, 2, 3 }, "unity-fbx-v1", "blend_export.py", "1.0.0", "model.fbx", new[] { model }, new KeyValuePair<string, Dictionary<string, string>>[0]);
                    File.WriteAllText(invocation.ManifestPath, manifest);
                    return new BlenderProcessResult { ExitCode = 0 };
                });
                var oversized = Assert.ThrowsAsync<InvalidDataException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(oversized.Message, Does.Contain("150 MiB"));
                AssertTempRootEmpty(jobRoot);
            }
        }

        [Test]
        public async Task ProcessFailureTimeoutAndCancellationCleanTempsAndPreserveStagedBytes()
        {
            using (var staged = await Stage("failures", "model.blend"))
            {
                string script = DummyScript();
                string jobRoot = Path.Combine(root, "jobs");
                string stagedHash = Sha256File(staged.Files[0].StagedPath);

                BlenderToolchain.Runner = new ExportRunner(invocation => new BlenderProcessResult { ExitCode = 4, StandardError = "exporter blew up" });
                var nonzero = Assert.ThrowsAsync<BlenderProcessException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                Assert.That(nonzero.Message, Does.Contain("code 4").And.Contain("exporter blew up"));
                AssertTempRootEmpty(jobRoot);
                Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedHash));

                BlenderToolchain.Runner = new ExportRunner(invocation => throw new TimeoutException("fake timeout"));
                Assert.ThrowsAsync<TimeoutException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, CancellationToken.None, jobRoot).ConfigureAwait(false));
                AssertTempRootEmpty(jobRoot);
                Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedHash));

                using (var preCanceled = new CancellationTokenSource())
                {
                    preCanceled.Cancel();
                    Assert.CatchAsync<OperationCanceledException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, preCanceled.Token, jobRoot).ConfigureAwait(false));
                }
                AssertTempRootEmpty(jobRoot);

                using (var cancellation = new CancellationTokenSource())
                {
                    BlenderToolchain.Runner = new ExportRunner(invocation =>
                    {
                        Directory.CreateDirectory(invocation.OutputDir);
                        File.WriteAllText(Path.Combine(invocation.OutputDir, "partial.fbx"), "partial");
                        cancellation.Cancel();
                        throw new OperationCanceledException(cancellation.Token);
                    });
                    Assert.CatchAsync<OperationCanceledException>(async () => await BlenderModelConverter.ConvertAsync(staged, Status(), script, cancellation.Token, jobRoot).ConfigureAwait(false));
                }
                AssertTempRootEmpty(jobRoot);
                Assert.That(File.Exists(staged.Files[0].StagedPath), Is.True);
                Assert.That(Sha256File(staged.Files[0].StagedPath), Is.EqualTo(stagedHash));
            }
        }

        private static string stagerHash(string path) => Sha256File(path);

        private static void CreateJunction(string link, string target)
        {
            var start = new ProcessStartInfo("powershell.exe")
            {
                Arguments = "-NoProfile -NonInteractive -Command \"New-Item -ItemType Junction -Path '" + link.Replace("'", "''") + "' -Target '" + target.Replace("'", "''") + "' | Out-Null\"",
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var process = Process.Start(start))
            {
                Assert.That(process.WaitForExit(10000), Is.True, "Junction creation timed out.");
                Assert.That(process.ExitCode, Is.Zero, "A capable Windows reparse-point run is required.");
            }
        }

        private static void ForceDelete(string directory)
        {
            try
            {
                foreach (string entry in Directory.GetFileSystemEntries(directory, "*", SearchOption.AllDirectories).OrderByDescending(path => path.Length))
                {
                    if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0 && Directory.Exists(entry)) Directory.Delete(entry);
                }
                Directory.Delete(directory, true);
            }
            catch (Exception) { }
        }
    }
}
