using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    public sealed class BundleStageProgress
    {
        public string RelativePath { get; }
        public int FileIndex { get; }
        public int FileCount { get; }
        public long BytesTransferred { get; }
        public string Phase { get; }
        internal BundleStageProgress(string path, int index, int count, long bytes, string phase = "Staging")
        { RelativePath = path; FileIndex = index; FileCount = count; BytesTransferred = bytes; Phase = phase; }
    }

    public sealed class StagedBundleFile
    {
        public PlannedFile Source { get; }
        public string StagedPath { get; }
        public long SizeBytes { get; internal set; }
        public string Sha256 { get; internal set; }
        internal bool IsOwned;
        internal StagedBundleFile(PlannedFile source, string path) { Source = source; StagedPath = path; }
    }

    public sealed class StagedBundle : IDisposable
    {
        public string DirectoryPath { get; }
        public IReadOnlyList<StagedBundleFile> Files { get; }
        internal readonly List<string> OwnedDirectories = new List<string>();
        internal StagedBundle(string directory, List<StagedBundleFile> files)
        {
            DirectoryPath = directory;
            Files = new ReadOnlyCollection<StagedBundleFile>(files);
        }

        public void Dispose()
        {
            if (!Directory.Exists(DirectoryPath)) return;
            BundleStager.CheckRoute(DirectoryPath);
            foreach (var file in Files)
            {
                BundleStager.CheckRoute(file.StagedPath);
                if (!File.Exists(file.StagedPath)) continue;
                if (!file.IsOwned || file.Sha256 == null || BundleStager.Hash(file.StagedPath, false, CancellationToken.None) != file.Sha256)
                    throw new IOException("Staging cleanup refused a changed file: " + file.StagedPath);
                File.Delete(file.StagedPath);
            }
            foreach (string directory in OwnedDirectories.OrderByDescending(p => p.Length))
            {
                BundleStager.CheckRoute(directory);
                if (Directory.Exists(directory)) Directory.Delete(directory);
            }
            Directory.Delete(DirectoryPath);
        }
    }

    // Private snapshot I/O only. Does not read Editor settings or call Unity APIs.
    public static class BundleStager
    {
        public static Task<StagedBundle> StageAsync(ImportPlan plan, string stagingParent, CancellationToken ct, IProgress<BundleStageProgress> progress = null)
        {
            if (plan == null) throw new ArgumentNullException(nameof(plan));
            return Task.Run(() => StageCoreAsync(plan, stagingParent, ct, progress), ct);
        }

        private static async Task<StagedBundle> StageCoreAsync(ImportPlan plan, string stagingParent, CancellationToken ct, IProgress<BundleStageProgress> progress)
        {
            ct.ThrowIfCancellationRequested();
            string parent = Path.GetFullPath(stagingParent);
            CheckRoute(parent);
            Directory.CreateDirectory(parent);
            string owned = Path.Combine(parent, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(owned);
            var files = new List<StagedBundleFile>();
            var bundle = new StagedBundle(owned, files);
            long total = 0;
            bool limited = plan.Files.Count > 1;
            try
            {
                foreach (var member in plan.Files)
                {
                    ct.ThrowIfCancellationRequested();
                    ImportPathPolicy.Validate(member.RelativePath);
                    string target = Path.GetFullPath(Path.Combine(owned, member.RelativePath));
                    if (!target.StartsWith(owned + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Staging path escapes job.");
                    string directory = Path.GetDirectoryName(target);
                    var missing = new Stack<string>();
                    for (string p = directory; p != owned && !Directory.Exists(p); p = Path.GetDirectoryName(p)) missing.Push(p);
                    while (missing.Count > 0) { string p = missing.Pop(); Directory.CreateDirectory(p); bundle.OwnedDirectories.Add(p); }
                    CheckRoute(directory);
                    var file = new StagedBundleFile(member, target);
                    files.Add(file);
                    progress?.Report(new BundleStageProgress(member.RelativePath, files.Count, plan.Files.Count, total));
                    long remaining = limited ? ImportPlan.MaxBundleBytes - total : long.MaxValue;
                    if (!string.IsNullOrWhiteSpace(member.LocalPath))
                    {
                        CheckRoute(member.LocalPath);
                        using (var input = new FileStream(member.LocalPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                        {
                            file.IsOwned = true;
                            try
                            {
                                var buffer = new byte[65536];
                                long copied = 0;
                                int count;
                                while ((count = await input.ReadAsync(buffer, 0, buffer.Length, ct).ConfigureAwait(false)) > 0)
                                {
                                    if (count > remaining - copied) throw new InvalidDataException("Bundle exceeds 150 MiB actual byte limit.");
                                    await output.WriteAsync(buffer, 0, count, ct).ConfigureAwait(false);
                                    copied += count;
                                    progress?.Report(new BundleStageProgress(member.RelativePath, files.Count, plan.Files.Count, total + copied));
                                }
                            }
                            finally { RecordReceipt(file, output); }
                        }
                    }
                    else await CatalogClient.DownloadAsync(member.DownloadUrl, target, remaining, ct, output =>
                    {
                        file.IsOwned = true;
                        RecordReceipt(file, output);
                    }, copied => progress?.Report(new BundleStageProgress(member.RelativePath, files.Count, plan.Files.Count, total + copied))).ConfigureAwait(false);
                    CheckRoute(target);
                    file.SizeBytes = new FileInfo(target).Length;
                    total = checked(total + file.SizeBytes);
                    if (Hash(target, false, ct) != file.Sha256) throw new IOException("Staged bytes changed after transfer: " + member.RelativePath);
                    if (!string.IsNullOrEmpty(member.Md5) && !string.Equals(Hash(target, true, ct), member.Md5, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Provider checksum mismatch: " + member.RelativePath);
                }
                if (string.Equals(Path.GetExtension(plan.Files[0].RelativePath), ".obj", StringComparison.OrdinalIgnoreCase))
                {
                    var resolved = await ObjDependencyResolver.ResolveSnapshotAsync(files[0].StagedPath, owned, ct).ConfigureAwait(false);
                    var declared = new HashSet<string>(plan.Files.Select(f => f.RelativePath), StringComparer.OrdinalIgnoreCase);
                    foreach (var file in resolved.Files) if (!declared.Contains(file.RelativePath)) throw new InvalidDataException("Undeclared snapshot reference: " + file.RelativePath);
                    var referenced = new HashSet<string>(resolved.Files.Select(f => f.RelativePath), StringComparer.OrdinalIgnoreCase);
                    foreach (var file in plan.Files) if (Path.GetExtension(file.RelativePath).Equals(".mtl", StringComparison.OrdinalIgnoreCase) && !referenced.Contains(file.RelativePath)) throw new InvalidDataException("Unreferenced MTL sidecar: " + file.RelativePath);
                }
                ct.ThrowIfCancellationRequested();
                return bundle;
            }
            catch (Exception failure)
            {
                try { bundle.Dispose(); }
                catch (Exception cleanup) { throw new IOException("Staging failed and cleanup left residuals in " + owned, new AggregateException(failure, cleanup)); }
                throw;
            }
        }

        internal static string Hash(string path, bool md5, CancellationToken ct)
        {
            using (var input = File.OpenRead(path))
            using (HashAlgorithm hash = md5 ? (HashAlgorithm)MD5.Create() : SHA256.Create())
            {
                var buffer = new byte[65536];
                int count;
                while ((count = input.Read(buffer, 0, buffer.Length)) > 0) { ct.ThrowIfCancellationRequested(); hash.TransformBlock(buffer, 0, count, buffer, 0); }
                ct.ThrowIfCancellationRequested();
                hash.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                return BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
            }
        }

        private static void RecordReceipt(StagedBundleFile file, FileStream output)
        {
            // Capture even a canceled/failed partial write while the created file is still exclusively held.
            output.Flush();
            output.Position = 0;
            using (var hash = SHA256.Create()) file.Sha256 = BitConverter.ToString(hash.ComputeHash(output)).Replace("-", "").ToLowerInvariant();
            file.SizeBytes = output.Length;
        }

        internal static void CheckRoute(string path)
        {
            for (string current = Path.GetFullPath(path); !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
                if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked staging/source routes are unsupported.");
        }
    }
}
