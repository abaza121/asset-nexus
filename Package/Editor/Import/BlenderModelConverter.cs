using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    internal sealed class BlendConversionOutput
    {
        internal string RelativePath = "";
        internal string Kind = "";
        internal string Sha256 = "";
        internal long SizeBytes;
    }

    internal sealed class BlendConversionMaterial
    {
        internal string Name = "";
        internal Dictionary<string, string> Maps = new Dictionary<string, string>(StringComparer.Ordinal);
    }

    internal sealed class BlendConversionMetadata
    {
        internal string SourceRelativePath = "";
        internal string SourceSha256 = "";
        internal long SourceSizeBytes;
        internal string BlenderVersion = "";
        internal int[] BlenderVersionTuple = new int[0];
        internal string Profile = "";
        internal string Exporter = "";
        internal string ExporterVersion = "";
        internal string ScriptSha256 = "";
        internal string PrimaryRelativePath = "";
        internal List<BlendConversionOutput> Outputs = new List<BlendConversionOutput>();
        internal List<BlendConversionMaterial> Materials = new List<BlendConversionMaterial>();
    }

    internal sealed class BlendConversionResult : IDisposable
    {
        internal StagedBundle Bundle;
        internal BlendConversionMetadata Conversion;
        public void Dispose() { Bundle?.Dispose(); }
    }

    // Off-main-thread conversion of a staged .blend bundle into an owned derived FBX/texture bundle.
    // Never mutates staged sources or Assets; all temporary directories are owned and cleaned.
    internal static class BlenderModelConverter
    {
        internal const string ExportScriptName = "blend_export.py";
        internal const string ExpectedProfile = "unity-fbx-v1";
        internal const string ExpectedExporter = "blend_export.py";
        internal const int MaxManifestBytes = 1024 * 1024;
        internal const int ConversionTimeoutMilliseconds = 120000;
        private static readonly HashSet<string> ImageExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { ".png", ".jpg", ".jpeg", ".tga" };
        private static readonly HashSet<string> MapRoles = new HashSet<string>(StringComparer.Ordinal)
        { "baseColor", "normal", "metallicSmoothness", "occlusion" };

        internal static Task<BlendConversionResult> ConvertAsync(
            StagedBundle staged,
            BlenderToolStatus status,
            string scriptPath,
            CancellationToken ct,
            string jobRoot = null,
            int timeoutMilliseconds = ConversionTimeoutMilliseconds)
        {
            if (staged == null) throw new ArgumentNullException(nameof(staged));
            if (status == null) throw new ArgumentNullException(nameof(status));
            if (string.IsNullOrWhiteSpace(scriptPath)) throw new ArgumentNullException(nameof(scriptPath));
            return Task.Run(() => ConvertCore(staged, status, scriptPath, jobRoot, timeoutMilliseconds, ct), ct);
        }

        private static BlendConversionResult ConvertCore(StagedBundle staged, BlenderToolStatus status, string scriptPath, string jobRoot, int timeoutMilliseconds, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (!status.Available)
                throw new InvalidOperationException(string.IsNullOrWhiteSpace(status.BlockReason) ? "Blender is unavailable." : status.BlockReason);
            if (staged.Files == null || staged.Files.Count == 0) throw new InvalidDataException("Staged bundle has no files.");
            var primary = staged.Files[0];
            if (!string.Equals(Path.GetExtension(primary.Source.RelativePath), ".blend", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Blender conversion requires a .blend primary.");
            if (!File.Exists(primary.StagedPath)) throw new FileNotFoundException("Staged .blend is missing.", primary.StagedPath);
            BundleStager.CheckRoute(primary.StagedPath);
            BundleStager.CheckRoute(staged.DirectoryPath);
            string expectedScriptHash = BundleStager.Hash(scriptPath, false, CancellationToken.None);
            string parentRoot = string.IsNullOrWhiteSpace(jobRoot)
                ? Path.Combine(Directory.GetCurrentDirectory(), "Library", "AssetExplorer", "Blender")
                : Path.GetFullPath(jobRoot);
            string job = null;
            string derivedDirectory = null;
            string sourceHashBefore = BundleStager.Hash(primary.StagedPath, false, ct);
            if (!string.Equals(sourceHashBefore, primary.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Staged .blend changed before conversion.");
            Exception failure = null;
            BlendConversionResult result = null;
            try
            {
                job = BlenderToolchain.CreateJobDirectory(parentRoot);
                string outputDirectory = Path.Combine(job, "output");
                string manifestPath = Path.Combine(job, "conversion.json");
                var arguments = new List<string>
                {
                    "--blend", primary.StagedPath,
                    "--bundle-root", staged.DirectoryPath,
                    "--blend-relative", primary.Source.RelativePath,
                    "--output-dir", outputDirectory,
                    "--manifest", manifestPath
                };
                foreach (var companion in staged.Files.Skip(1))
                {
                    ct.ThrowIfCancellationRequested();
                    ImportPathPolicy.Validate(companion.Source.RelativePath);
                    arguments.Add("--companion");
                    arguments.Add(companion.Source.RelativePath);
                }
                BlenderToolchain.RunScript(status, scriptPath, arguments, job, timeoutMilliseconds, ct);
                ct.ThrowIfCancellationRequested();
                string sourceHashAfter = BundleStager.Hash(primary.StagedPath, false, ct);
                if (!string.Equals(sourceHashAfter, primary.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Staged .blend changed during conversion.");
                var parsed = ReadManifest(manifestPath);
                var metadata = ValidateManifest(parsed, staged, primary, status, expectedScriptHash, sourceHashAfter);
                ValidateOutputInventory(outputDirectory, metadata, ct);
                ct.ThrowIfCancellationRequested();
                derivedDirectory = BlenderToolchain.CreateJobDirectory(parentRoot);
                var orderedOutputs = OrderOutputs(metadata);
                var files = new List<StagedBundleFile>();
                var createdDirectories = new List<string>();
                foreach (var output in orderedOutputs)
                {
                    ct.ThrowIfCancellationRequested();
                    string source = Path.GetFullPath(Path.Combine(outputDirectory, output.RelativePath));
                    if (!source.StartsWith(Path.GetFullPath(outputDirectory) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Converted output escapes the job directory: " + output.RelativePath);
                    string target = Path.GetFullPath(Path.Combine(derivedDirectory, output.RelativePath));
                    if (!target.StartsWith(derivedDirectory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Derived output escapes the derived directory: " + output.RelativePath);
                    string directory = Path.GetDirectoryName(target);
                    var missing = new Stack<string>();
                    for (string current = directory; !string.IsNullOrEmpty(current) && current != derivedDirectory && !Directory.Exists(current); current = Path.GetDirectoryName(current))
                        missing.Push(current);
                    while (missing.Count > 0)
                    {
                        string created = missing.Pop();
                        Directory.CreateDirectory(created);
                        createdDirectories.Add(created);
                    }
                    File.Move(source, target);
                    var planned = new PlannedFile(new ImportFile
                    {
                        RelativePath = output.RelativePath,
                        LocalPath = primary.Source.LocalPath,
                        DownloadUrl = primary.Source.DownloadUrl,
                        SizeBytes = output.SizeBytes,
                        Md5 = ""
                    });
                    var file = new StagedBundleFile(planned, target)
                    {
                        SizeBytes = output.SizeBytes,
                        Sha256 = output.Sha256,
                        IsOwned = true
                    };
                    files.Add(file);
                }
                result = new BlendConversionResult { Conversion = metadata };
                var bundle = new StagedBundle(derivedDirectory, files);
                foreach (string created in createdDirectories) if (!bundle.OwnedDirectories.Contains(created)) bundle.OwnedDirectories.Add(created);
                result.Bundle = bundle;
                derivedDirectory = null;
                if (job != null)
                {
                    BlenderToolchain.DeleteJobDirectory(job);
                    job = null;
                }
                return result;
            }
            catch (Exception error)
            {
                failure = error;
                throw;
            }
            finally
            {
                Exception cleanupFailure = null;
                try
                {
                    if (result != null && failure != null) { result.Dispose(); result = null; }
                }
                catch (Exception cleanup) { cleanupFailure = cleanup; }
                try
                {
                    if (derivedDirectory != null && Directory.Exists(derivedDirectory)) BlenderToolchain.DeleteJobDirectory(derivedDirectory);
                    if (job != null && Directory.Exists(job)) BlenderToolchain.DeleteJobDirectory(job);
                }
                catch (Exception cleanup) { cleanupFailure = cleanupFailure ?? cleanup; }
                if (cleanupFailure != null)
                {
                    if (failure != null) throw new IOException("Blend conversion failed and cleanup left residuals.", new AggregateException(failure, cleanupFailure));
                    throw new IOException("Blend conversion cleanup left residuals.", cleanupFailure);
                }
            }
        }

        private static List<BlendConversionOutput> OrderOutputs(BlendConversionMetadata metadata)
        {
            var ordered = new List<BlendConversionOutput>();
            var primary = metadata.Outputs.First(output => string.Equals(output.RelativePath, metadata.PrimaryRelativePath, StringComparison.OrdinalIgnoreCase));
            ordered.Add(primary);
            ordered.AddRange(metadata.Outputs.Where(output => !ReferenceEquals(output, primary)).OrderBy(output => output.RelativePath, StringComparer.OrdinalIgnoreCase));
            return ordered;
        }

        private static JObject ReadManifest(string manifestPath)
        {
            BundleStager.CheckRoute(manifestPath);
            if (!File.Exists(manifestPath)) throw new InvalidDataException("Blender export did not produce a conversion manifest.");
            if (new FileInfo(manifestPath).Length > MaxManifestBytes) throw new InvalidDataException("Conversion manifest exceeds the 1 MiB limit.");
            string json = File.ReadAllText(manifestPath, new UTF8Encoding(false, true));
            try
            {
                return JObject.Parse(json, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
            }
            catch (JsonException error) { throw new InvalidDataException("Conversion manifest is malformed: " + error.Message, error); }
        }

        private static BlendConversionMetadata ValidateManifest(
            JObject manifest,
            StagedBundle staged,
            StagedBundleFile primary,
            BlenderToolStatus status,
            string expectedScriptHash,
            string sourceHash)
        {
            if ((int?)manifest["schemaVersion"] != 1) throw new InvalidDataException("Unexpected conversion manifest schema version.");
            string profile = manifest["profile"]?.Type == JTokenType.String ? (string)manifest["profile"] : null;
            if (profile != ExpectedProfile) throw new InvalidDataException("Unexpected conversion profile: " + (profile ?? "missing"));
            string exporter = manifest["exporter"]?.Type == JTokenType.String ? (string)manifest["exporter"] : null;
            if (exporter != ExpectedExporter) throw new InvalidDataException("Unexpected conversion exporter: " + (exporter ?? "missing"));
            string exporterVersion = manifest["exporterVersion"]?.Type == JTokenType.String ? (string)manifest["exporterVersion"] : "";
            if (string.IsNullOrWhiteSpace(exporterVersion)) throw new InvalidDataException("Conversion manifest is missing exporterVersion.");
            string scriptSha = manifest["scriptSha256"]?.Type == JTokenType.String ? (string)manifest["scriptSha256"] : "";
            if (!string.Equals(scriptSha, expectedScriptHash, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Exporter script SHA-256 does not match the manifest.");
            string blenderVersion = manifest["blenderVersion"]?.Type == JTokenType.String ? (string)manifest["blenderVersion"] : "";
            if (string.IsNullOrWhiteSpace(blenderVersion)) throw new InvalidDataException("Conversion manifest is missing blenderVersion.");
            if (!(manifest["blenderVersionTuple"] is JArray tuple) || tuple.Count != 3 || tuple.Any(token => token.Type != JTokenType.Integer))
                throw new InvalidDataException("Conversion manifest has an invalid blenderVersionTuple.");
            int major = (int)tuple[0], minor = (int)tuple[1], patch = (int)tuple[2];
            if (major != status.Major || minor != status.Minor || patch != status.Patch)
                throw new InvalidDataException("Conversion manifest Blender version does not match the executed toolchain.");
            string expectedVersionPrefix = major + "." + minor + "." + patch;
            if (!blenderVersion.StartsWith(expectedVersionPrefix, StringComparison.Ordinal))
                throw new InvalidDataException("Conversion manifest Blender version string does not match its tuple.");

            if (!(manifest["source"] is JObject source)) throw new InvalidDataException("Conversion manifest is missing source metadata.");
            string sourceRelative = source["relativePath"]?.Type == JTokenType.String ? (string)source["relativePath"] : "";
            if (!string.Equals(sourceRelative, primary.Source.RelativePath, StringComparison.Ordinal))
                throw new InvalidDataException("Conversion source relative path does not match the staged primary.");
            string sourceSha = source["sha256"]?.Type == JTokenType.String ? (string)source["sha256"] : "";
            if (!string.Equals(sourceSha, sourceHash, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Conversion source SHA-256 does not match the staged .blend.");
            long expectedSourceSize = new FileInfo(primary.StagedPath).Length;
            if (source["sizeBytes"]?.Type != JTokenType.Integer || (long)source["sizeBytes"] != expectedSourceSize)
                throw new InvalidDataException("Conversion source size does not match the staged .blend.");

            if (!(manifest["outputs"] is JArray outputsToken) || outputsToken.Count == 0) throw new InvalidDataException("Conversion manifest has no outputs.");
            if (outputsToken.Count > ImportPlan.MaxFiles) throw new InvalidDataException("Conversion outputs exceed the 64-file limit.");
            var outputs = new List<BlendConversionOutput>();
            var seenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long totalBytes = 0;
            int modelCount = 0;
            foreach (var token in outputsToken)
            {
                if (!(token is JObject output)) throw new InvalidDataException("Invalid conversion output entry.");
                string path = output["path"]?.Type == JTokenType.String ? (string)output["path"] : "";
                ImportPathPolicy.Validate(path);
                if (!seenPaths.Add(path)) throw new InvalidDataException("Duplicate conversion output path: " + path);
                string kind = output["kind"]?.Type == JTokenType.String ? (string)output["kind"] : "";
                string extension = Path.GetExtension(path).ToLowerInvariant();
                if (extension == ".blend") throw new InvalidDataException("Raw .blend must never be a conversion output: " + path);
                if (kind == "model")
                {
                    if (extension != ".fbx") throw new InvalidDataException("Unsupported converted model type: " + path);
                    modelCount++;
                }
                else if (kind == "texture")
                {
                    if (!ImageExtensions.Contains(extension)) throw new InvalidDataException("Unsupported converted texture type: " + path);
                }
                else throw new InvalidDataException("Unsupported conversion output kind: " + kind);
                string sha = output["sha256"]?.Type == JTokenType.String ? (string)output["sha256"] : "";
                if (sha.Length != 64) throw new InvalidDataException("Conversion output is missing a SHA-256: " + path);
                if (output["sizeBytes"]?.Type != JTokenType.Integer || (long)output["sizeBytes"] < 0) throw new InvalidDataException("Conversion output has an invalid size: " + path);
                long declaredSize = (long)output["sizeBytes"];
                outputs.Add(new BlendConversionOutput { RelativePath = path, Kind = kind, Sha256 = sha.ToLowerInvariant(), SizeBytes = declaredSize });
                if (declaredSize > ImportPlan.MaxBundleBytes - totalBytes) throw new InvalidDataException("Conversion outputs exceed the 150 MiB limit.");
                totalBytes += declaredSize;
            }
            if (modelCount != 1) throw new InvalidDataException("Conversion manifest must declare exactly one model output.");
            string primaryRelative = manifest["primary"]?.Type == JTokenType.String ? (string)manifest["primary"] : "";
            ImportPathPolicy.Validate(primaryRelative);
            if (!primaryRelative.EndsWith(".fbx", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Conversion primary is not an FBX file.");
            if (!seenPaths.Contains(primaryRelative)) throw new InvalidDataException("Conversion primary is not in the output inventory.");
            var primaryOutput = outputs.First(output => string.Equals(output.RelativePath, primaryRelative, StringComparison.OrdinalIgnoreCase));
            if (primaryOutput.Kind != "model") throw new InvalidDataException("Conversion primary is not declared as the model output.");

            if (!(manifest["materials"] is JArray materialsToken)) throw new InvalidDataException("Conversion manifest is missing materials.");
            var materials = new List<BlendConversionMaterial>();
            var materialNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var token in materialsToken)
            {
                if (!(token is JObject material)) throw new InvalidDataException("Invalid conversion material entry.");
                string name = material["name"]?.Type == JTokenType.String ? (string)material["name"] : "";
                if (string.IsNullOrWhiteSpace(name)) throw new InvalidDataException("Conversion material is missing a name.");
                if (!materialNames.Add(name)) throw new InvalidDataException("Duplicate conversion material name: " + name);
                if (!(material["maps"] is JObject mapsToken)) throw new InvalidDataException("Conversion material is missing maps: " + name);
                var maps = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var property in mapsToken.Properties())
                {
                    if (!MapRoles.Contains(property.Name)) throw new InvalidDataException("Unsupported conversion material map role: " + property.Name);
                    if (property.Value.Type != JTokenType.String) throw new InvalidDataException("Conversion material map path must be a string.");
                    string mapPath = (string)property.Value;
                    ImportPathPolicy.Validate(mapPath);
                    var target = outputs.FirstOrDefault(output => string.Equals(output.RelativePath, mapPath, StringComparison.OrdinalIgnoreCase));
                    if (target == null || target.Kind != "texture") throw new InvalidDataException("Conversion material map does not reference a declared texture output: " + mapPath);
                    maps[property.Name] = target.RelativePath;
                }
                materials.Add(new BlendConversionMaterial { Name = name, Maps = maps });
            }
            return new BlendConversionMetadata
            {
                SourceRelativePath = sourceRelative,
                SourceSha256 = sourceHash.ToLowerInvariant(),
                SourceSizeBytes = expectedSourceSize,
                BlenderVersion = blenderVersion,
                BlenderVersionTuple = new[] { major, minor, patch },
                Profile = profile,
                Exporter = exporter,
                ExporterVersion = exporterVersion,
                ScriptSha256 = scriptSha.ToLowerInvariant(),
                PrimaryRelativePath = primaryRelative,
                Outputs = outputs,
                Materials = materials
            };
        }

        internal static void ValidateOutputInventory(string outputDirectory, BlendConversionMetadata metadata, CancellationToken ct)
        {
            string root = Path.GetFullPath(outputDirectory);
            BundleStager.CheckRoute(root);
            if (!Directory.Exists(root)) throw new InvalidDataException("Conversion output directory is missing.");
            var expected = metadata.Outputs.ToDictionary(output => output.RelativePath, StringComparer.OrdinalIgnoreCase);
            var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string entry in Directory.EnumerateFileSystemEntries(root, "*", SearchOption.AllDirectories))
            {
                ct.ThrowIfCancellationRequested();
                BundleStager.CheckRoute(entry);
                if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("Conversion output contains a linked path: " + entry);
                if (!File.Exists(entry)) continue;
                string relative = entry.Substring(root.Length + 1).Replace('\\', '/');
                ImportPathPolicy.Validate(relative);
                if (!expected.TryGetValue(relative, out var declared))
                    throw new InvalidDataException("Conversion output contains an unexpected file: " + relative);
                if (actual.Contains(relative)) throw new InvalidDataException("Duplicate conversion output path: " + relative);
                actual.Add(relative);
                var info = new FileInfo(entry);
                if (info.Length != declared.SizeBytes)
                    throw new InvalidDataException("Converted output size does not match the manifest: " + relative);
                if (info.Length > ImportPlan.MaxBundleBytes)
                    throw new InvalidDataException("Converted output exceeds the 150 MiB limit: " + relative);
                string actualHash = BundleStager.Hash(entry, false, ct);
                if (!string.Equals(actualHash, declared.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Converted output SHA-256 does not match the manifest: " + relative);
            }
            if (actual.Count != expected.Count)
            {
                var missing = expected.Keys.Where(key => !actual.Contains(key)).OrderBy(key => key).ToArray();
                throw new InvalidDataException("Conversion output is missing declared files: " + string.Join(", ", missing));
            }
            long total = actual.Sum(path => new FileInfo(Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar))).Length);
            if (total > ImportPlan.MaxBundleBytes) throw new InvalidDataException("Conversion outputs exceed the 150 MiB limit.");
            if (actual.Count > ImportPlan.MaxFiles) throw new InvalidDataException("Conversion outputs exceed the 64-file limit.");
        }
    }
}
