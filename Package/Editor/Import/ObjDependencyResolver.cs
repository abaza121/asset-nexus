using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    // Explicit references only; never scans the source directory.
    public static class ObjDependencyResolver
    {
        public const int MaxLineBytes = 64 * 1024;
        public const int MaxMaterialBytes = 2 * 1024 * 1024;
        private static readonly HashSet<string> TextureDirectives = new HashSet<string>(StringComparer.Ordinal)
        { "map_Ka", "map_Kd", "map_Ks", "map_Ke", "map_Ns", "map_d", "bump", "map_Bump", "norm", "disp", "decal", "refl" };
        private static readonly HashSet<string> SingleOptions = new HashSet<string>(StringComparer.Ordinal)
        { "-blendu", "-blendv", "-cc", "-clamp", "-imfchan", "-type", "-bm", "-boost", "-texres" };

        public static Task<ImportPlan> ResolveAsync(string objPath, CancellationToken ct)
        {
            return Task.Run(() => Resolve(objPath, null, ct), ct);
        }

        internal static Task<ImportPlan> ResolveSnapshotAsync(string objPath, string root, CancellationToken ct)
        {
            return Task.Run(() => Resolve(objPath, root, ct), ct);
        }

        private static ImportPlan Resolve(string objPath, string sourceRoot, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            string model = Path.GetFullPath(objPath);
            if (!string.Equals(Path.GetExtension(model), ".obj", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Only local OBJ discovery is supported.");
            string root = sourceRoot == null ? Path.GetDirectoryName(model) : Path.GetFullPath(sourceRoot);
            if (!model.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Model escapes source boundary.");
            CheckRoute(model);
            var variant = new AssetVariant { LocalPath = model, PrimaryPath = model.Substring(root.Length + 1).Replace('\\', '/'), SizeBytes = new FileInfo(model).Length };
            ImportPathPolicy.Validate(variant.PrimaryPath);
            var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { variant.PrimaryPath };
            foreach (var line in Lines(model, false, ct))
            {
                var tokens = Tokens(line);
                if (tokens.Count == 0 || tokens[0] != "mtllib") continue;
                if (tokens.Count == 1) throw new ArgumentException("Empty mtllib reference.");
                for (int i = 1; i < tokens.Count; i++)
                {
                    string mtl = ResolveReference(root, Path.GetDirectoryName(model), tokens[i]);
                    if (!string.Equals(Path.GetExtension(mtl), ".mtl", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Unsupported material library: " + tokens[i]);
                    if (!Add(variant, root, mtl, visited)) continue;
                    foreach (var materialLine in Lines(mtl, true, ct))
                    {
                        var material = Tokens(materialLine);
                        if (material.Count == 0) continue;
                        if (!TextureDirectives.Contains(material[0]))
                        {
                            if (material[0].StartsWith("map_", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Unsupported texture directive: " + material[0]);
                            continue;
                        }
                        string reference = TextureReference(material);
                        string texture = ResolveReference(root, Path.GetDirectoryName(mtl), reference);
                        string ext = Path.GetExtension(texture).ToLowerInvariant();
                        if (ext != ".png" && ext != ".jpg" && ext != ".jpeg" && ext != ".tga") throw new ArgumentException("Unsupported texture: " + reference);
                        Add(variant, root, texture, visited);
                    }
                }
            }
            ct.ThrowIfCancellationRequested();
            variant.HasDependencies = variant.Dependencies.Count > 0;
            return ImportPlan.Create(variant);
        }

        private static bool Add(AssetVariant variant, string root, string path, HashSet<string> visited)
        {
            string relative = path.Substring(root.Length + 1).Replace('\\', '/');
            if (!visited.Add(relative)) return false;
            if (visited.Count > ImportPlan.MaxFiles) throw new ArgumentException("Too many dependency files.");
            variant.Dependencies.Add(new ImportFile { RelativePath = relative, LocalPath = path, SizeBytes = new FileInfo(path).Length });
            return true;
        }

        private static string ResolveReference(string root, string directory, string reference)
        {
            string normalized = reference.Replace('\\', '/');
            if (string.IsNullOrWhiteSpace(normalized) || normalized.StartsWith("/") || normalized.IndexOf(':') >= 0) throw new ArgumentException("Unsafe reference: " + reference);
            foreach (string part in normalized.Split('/')) if (part != ".." && part != ".") ImportPathPolicy.Validate(part);
            string full = Path.GetFullPath(Path.Combine(directory, normalized));
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Reference escapes model directory: " + reference);
            ImportPathPolicy.Validate(full.Substring(root.Length + 1).Replace('\\', '/'));
            CheckRoute(full);
            if (!File.Exists(full)) throw new FileNotFoundException("Required reference is missing: " + reference);
            return full;
        }

        private static void CheckRoute(string path)
        {
            string current = path;
            while (!string.IsNullOrEmpty(current))
            {
                if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("Linked source routes are unsupported.");
                current = Path.GetDirectoryName(current);
            }
        }

        private static IEnumerable<string> Lines(string path, bool material, CancellationToken ct)
        {
            CheckRoute(path);
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (material && stream.Length > MaxMaterialBytes) throw new ArgumentException("MTL exceeds 2 MiB: " + Path.GetFileName(path));
                using (var reader = new StreamReader(stream, new UTF8Encoding(false, true), true, 4096))
                {
                    var line = new StringBuilder();
                    int value;
                    while ((value = reader.Read()) >= 0)
                    {
                        ct.ThrowIfCancellationRequested();
                        if (value == '\n')
                        {
                            string text = line.ToString().TrimEnd('\r');
                            if (Encoding.UTF8.GetByteCount(text) > MaxLineBytes) throw new ArgumentException("OBJ/MTL line exceeds 64 KiB.");
                            yield return text;
                            line.Clear();
                        }
                        else
                        {
                            line.Append((char)value);
                            if (line.Length > MaxLineBytes && !(line.Length == MaxLineBytes + 1 && value == '\r')) throw new ArgumentException("OBJ/MTL line exceeds 64 KiB.");
                        }
                    }
                    ct.ThrowIfCancellationRequested();
                    if (Encoding.UTF8.GetByteCount(line.ToString()) > MaxLineBytes) throw new ArgumentException("OBJ/MTL line exceeds 64 KiB.");
                    if (line.Length > 0) yield return line.ToString();
                }
            }
        }

        private static List<string> Tokens(string text)
        {
            var output = new List<string>();
            var token = new StringBuilder();
            bool quoted = false;
            bool started = false;
            foreach (char ch in text)
            {
                if (ch == '"') { quoted = !quoted; started = true; continue; }
                if (!quoted && ch == '#') break;
                if (!quoted && char.IsWhiteSpace(ch))
                {
                    if (started) { output.Add(token.ToString()); token.Clear(); started = false; }
                }
                else { token.Append(ch); started = true; }
            }
            if (quoted) throw new ArgumentException("Unterminated quoted reference.");
            if (started) output.Add(token.ToString());
            return output;
        }

        private static string TextureReference(List<string> tokens)
        {
            int index = 1;
            while (index < tokens.Count && tokens[index].StartsWith("-", StringComparison.Ordinal))
            {
                string option = tokens[index++];
                int count = option == "-mm" ? 2 : SingleOptions.Contains(option) ? 1 : 0;
                if (option == "-o" || option == "-s" || option == "-t")
                {
                    int numeric = 0;
                    while (index < tokens.Count && numeric < 3 && double.TryParse(tokens[index], NumberStyles.Float, CultureInfo.InvariantCulture, out var number))
                    {
                        if (double.IsNaN(number) || double.IsInfinity(number)) throw new ArgumentException("Invalid numeric texture option: " + option);
                        index++;
                        numeric++;
                    }
                    if (numeric == 0) throw new ArgumentException("Missing numeric option values: " + option);
                }
                else
                {
                    if (count == 0 || index + count >= tokens.Count) throw new ArgumentException("Unsupported or incomplete texture option: " + option);
                    if (option == "-mm" || option == "-bm" || option == "-boost" || option == "-texres")
                    {
                        for (int i = 0; i < count; i++)
                            if (!double.TryParse(tokens[index + i], NumberStyles.Float, CultureInfo.InvariantCulture, out var number) || double.IsNaN(number) || double.IsInfinity(number))
                                throw new ArgumentException("Invalid numeric texture option: " + option);
                    }
                    index += count;
                }
            }
            if (index != tokens.Count - 1 || string.IsNullOrEmpty(tokens[index])) throw new ArgumentException("Ambiguous texture reference.");
            return tokens[index];
        }
    }
}
