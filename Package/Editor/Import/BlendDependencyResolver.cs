using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Example.AssetExplorer
{
    // Local .blend inspection discovers only explicit external image references beneath
    // the selected .blend directory. It never scans folders or copies the source file.
    internal static class BlendDependencyResolver
    {
        internal const string InspectScriptName = "blend_inspect.py";
        internal const int MaxInspectBytes = 1024 * 1024;
        private static readonly HashSet<string> ImageExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { ".png", ".jpg", ".jpeg", ".tga" };

        internal static Task<ImportPlan> ResolveAsync(string blendPath, BlenderToolStatus status, string scriptPath, CancellationToken ct, string jobRoot = null)
        {
            if (status == null) throw new ArgumentNullException(nameof(status));
            if (string.IsNullOrWhiteSpace(scriptPath)) throw new ArgumentNullException(nameof(scriptPath));
            return Task.Run(() => ResolveCore(blendPath, status, scriptPath, jobRoot, ct), ct);
        }

        private static ImportPlan ResolveCore(string blendPath, BlenderToolStatus status, string scriptPath, string jobRoot, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            string blend = Path.GetFullPath(blendPath);
            if (!string.Equals(Path.GetExtension(blend), ".blend", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Only local .blend reference discovery is supported.");
            if (!File.Exists(blend)) throw new FileNotFoundException("Local .blend file is missing.", blend);
            BundleStager.CheckRoute(blend);
            string root = Path.GetDirectoryName(blend);
            string job = null;
            Exception failure = null;
            try
            {
                job = BlenderToolchain.CreateJobDirectory(jobRoot);
                string outPath = Path.Combine(job, "inspect.json");
                var arguments = new[] { "--blend", blend, "--out", outPath };
                BlenderToolchain.RunScript(status, scriptPath, arguments, job, BlenderToolchain.DefaultScriptTimeoutMilliseconds, ct);
                ct.ThrowIfCancellationRequested();
                BundleStager.CheckRoute(outPath);
                if (!File.Exists(outPath)) throw new InvalidDataException("Blender inspection did not produce a result file.");
                if (new FileInfo(outPath).Length > MaxInspectBytes) throw new InvalidDataException("Blender inspection result exceeds the 1 MiB limit.");
                string json = File.ReadAllText(outPath, new UTF8Encoding(false, true));
                JObject report;
                try
                {
                    report = JObject.Parse(json, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                }
                catch (JsonException error) { throw new InvalidDataException("Blender inspection result is malformed: " + error.Message, error); }
                if ((int?)report["schemaVersion"] != 1) throw new InvalidDataException("Unexpected Blender inspection schema version.");
                if (report["blenderVersion"]?.Type != JTokenType.String) throw new InvalidDataException("Blender inspection did not report a version.");
                var libraries = RequireArray(report, "libraries");
                var texts = RequireArray(report, "texts");
                var externalMedia = RequireArray(report, "externalMedia");
                var images = RequireArray(report, "images");
                if (libraries.Count > 0)
                    throw new ArgumentException("External linked .blend libraries are unsupported: " + (((string)libraries[0]["filepathRaw"]) ?? "unknown"));
                if (texts.Count > 0)
                    throw new ArgumentException("Embedded text/script datablocks are unsupported: " + (((string)texts[0]["name"]) ?? "unknown"));
                if (externalMedia.Count > 0)
                    throw new ArgumentException("Unsupported external " + (((string)externalMedia[0]["kind"]) ?? "media") + " reference: " + (((string)externalMedia[0]["filepathRaw"]) ?? "unknown"));

                var dependencies = new List<ImportFile>();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                long primarySize = new FileInfo(blend).Length;
                long totalBytes = primarySize;
                foreach (var item in images)
                {
                    ct.ThrowIfCancellationRequested();
                    if (!(item is JObject image)) throw new InvalidDataException("Invalid image entry in Blender inspection result.");
                    string kind = (string)image["kind"] ?? "";
                    string name = (string)image["name"] ?? "image";
                    if (kind == "packed" || kind == "generated") continue;
                    if (kind != "external")
                        throw new ArgumentException("Unsupported image reference: " + name + " (" + (((string)image["source"]) ?? kind) + ")");
                    string raw = (string)image["filepathRaw"] ?? "";
                    string resolved = (string)image["filepathResolved"] ?? "";
                    if (string.IsNullOrWhiteSpace(resolved)) throw new ArgumentException("External image reference is missing a path: " + name);
                    string extension = Path.GetExtension(resolved).ToLowerInvariant();
                    if (!ImageExtensions.Contains(extension))
                        throw new ArgumentException("Unsupported image reference: " + (raw.Length > 0 ? raw : name));
                    string full;
                    try { full = Path.GetFullPath(resolved); }
                    catch (Exception error) { throw new ArgumentException("External image reference is invalid: " + raw, error); }
                    if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        throw new ArgumentException("External image reference escapes the .blend directory: " + raw);
                    string relative = full.Substring(root.Length + 1).Replace('\\', '/');
                    ImportPathPolicy.Validate(relative);
                    BundleStager.CheckRoute(full);
                    if (!File.Exists(full))
                        throw new FileNotFoundException("Required external image reference is missing: " + raw + " (expected " + relative + ").", full);
                    if (!seen.Add(relative)) continue;
                    if (dependencies.Count + 1 >= ImportPlan.MaxFiles) throw new ArgumentException("Too many dependency files.");
                    long size = new FileInfo(full).Length;
                    if (size > ImportPlan.MaxBundleBytes - totalBytes) throw new ArgumentException("Declared bundle size exceeds limit.");
                    totalBytes += size;
                    dependencies.Add(new ImportFile { RelativePath = relative, LocalPath = full, SizeBytes = size });
                }
                var variant = new AssetVariant
                {
                    LocalPath = blend,
                    PrimaryPath = Path.GetFileName(blend),
                    SizeBytes = primarySize,
                    HasDependencies = dependencies.Count > 0
                };
                variant.Dependencies.AddRange(dependencies);
                ct.ThrowIfCancellationRequested();
                return ImportPlan.Create(variant);
            }
            catch (Exception error) { failure = error; throw; }
            finally
            {
                if (job != null)
                {
                    try { BlenderToolchain.DeleteJobDirectory(job); }
                    catch (Exception cleanup) when (failure != null)
                    { throw new IOException("Blend inspection failed and cleanup left residuals in " + job, new AggregateException(failure, cleanup)); }
                    catch (Exception cleanup)
                    { throw new IOException("Blend inspection cleanup left residuals in " + job, cleanup); }
                }
            }
        }

        private static JArray RequireArray(JObject report, string name)
        {
            if (!(report[name] is JArray array)) throw new InvalidDataException("Blender inspection result is missing the '" + name + "' array.");
            return array;
        }
    }
}
