using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BatchImportTests
    {
        private string root;
        private string destination;
        private bool previousRemote;
        private string staging;
        private HashSet<string> priorJobs;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusBatch_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusBatch_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            staging = Path.Combine(Path.GetDirectoryName(Application.dataPath), "Library/AssetExplorer/Staging");
            priorJobs = new HashSet<string>(Directory.Exists(staging) ? Directory.GetDirectories(staging) : Array.Empty<string>());
            previousRemote = ExplorerSettings.instance.AllowRemoteImports;
        }

        [TearDown]
        public void TearDown()
        {
            ExplorerSettings.instance.AllowRemoteImports = previousRemote;
            if (AssetDatabase.IsValidFolder(destination)) AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        private async Task WaitForNoNewJobs()
        {
            for (int i = 0; i < 300 && Directory.Exists(staging) && Directory.GetDirectories(staging).Any(p => !priorJobs.Contains(p)); i++)
                await Task.Delay(10);
            Assert.That(Directory.Exists(staging) ? Directory.GetDirectories(staging).Where(p => !priorJobs.Contains(p)).ToArray() : Array.Empty<string>(), Is.Empty);
        }

        private string Obj(string name)
        {
            string path = Path.Combine(root, name + ".obj");
            File.WriteAllText(path, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
            return path;
        }

        private CatalogAsset LocalAsset(string id, string name, string localPath)
        {
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = id, Name = name, LicenseId = "unknown" };
            asset.Variants.Add(new AssetVariant { Id = "original", Format = "obj", LocalPath = localPath });
            return asset;
        }

        private CatalogAsset BlockedExtensionAsset(string id, string name)
        {
            string path = Path.Combine(root, id + ".zip");
            File.WriteAllText(path, "not really a zip");
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = id, Name = name, LicenseId = "unknown" };
            asset.Variants.Add(new AssetVariant { Id = "zip", Format = "zip", LocalPath = path });
            return asset;
        }

        private static string Sha256Hex(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        [Serializable]
        private sealed class Record
        {
            public string GlobalId;
            public string VariantId;
            public string AssetPath;
            public string SourceUrl;
            public string License;
            public string Sha256;
            public FileRecord[] Files;
        }

        [Serializable]
        private sealed class FileRecord
        {
            public string RelativePath;
            public string AssetPath;
            public string Source;
            public long SizeBytes;
            public string Sha256;
            public string Md5;
        }

        [Serializable]
        private sealed class RecordList
        {
            public Record[] items;
        }

        private static Record[] ReadRecords(string path)
        {
            return JsonUtility.FromJson<RecordList>("{\"items\":" + File.ReadAllText(path) + "}").items;
        }

        [Test]
        public async Task MixedBatchImportsReadyAssetsSkipsBlockedAndRecordsProvenance()
        {
            ExplorerSettings.instance.AllowRemoteImports = false;
            string first = Obj("first");
            string second = Obj("second");
            var readyA = LocalAsset("a", "Ready A", first);
            var readyB = LocalAsset("b", "Ready B", second);
            var unsupported = BlockedExtensionAsset("zip", "Zip asset");
            var remote = new CatalogAsset { ProviderId = "fixture", AssetId = "remote", Name = "Remote" };
            remote.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", DownloadUrl = "https://example.com/remote.obj" });
            var batch = new BatchImport(new[] { readyA, unsupported, readyB, remote });

            await batch.PrepareAllAsync(null, CancellationToken.None);

            Assert.That(batch.Items.All(item => item.IsResolved && !item.IsPreparing), Is.True);
            Assert.That(batch.Items[0].Reason, Is.Null);
            Assert.That(batch.Items[0].FileCount, Is.EqualTo(1));
            Assert.That(batch.Items[0].KnownBytes, Is.EqualTo(new FileInfo(first).Length));
            Assert.That(batch.Items[1].Reason, Does.Contain("Unsupported").Or.Contain("not supported"));
            Assert.That(batch.Items[2].Reason, Is.Null);
            Assert.That(batch.Items[3].Reason, Does.Contain("Remote imports disabled"));
            Assert.That(batch.ImportableCount, Is.EqualTo(2));
            Assert.That(batch.CanImport, Is.True);

            string recordsPath = Path.Combine(root, "imports.json");
            var summary = await batch.ImportAsync(destination, new ImportRecordStore(recordsPath), CancellationToken.None);

            Assert.That(summary.Total, Is.EqualTo(4));
            Assert.That(summary.Imported, Is.EqualTo(2));
            Assert.That(summary.Failed, Is.Zero);
            Assert.That(summary.Skipped, Is.EqualTo(2));
            Assert.That(summary.Cancelled, Is.Zero);
            Assert.That(batch.Items[0].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
            Assert.That(batch.Items[0].Result, Does.StartWith("Imported 1 file:"));
            Assert.That(batch.Items[1].Outcome, Is.EqualTo(BatchImportOutcome.Skipped));
            Assert.That(batch.Items[1].Result, Does.StartWith("Skipped:"));
            Assert.That(batch.Items[2].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
            Assert.That(batch.Items[3].Outcome, Is.EqualTo(BatchImportOutcome.Skipped));
            Assert.That(batch.Items[3].Result, Does.Contain("Remote imports disabled"));
            Assert.That(File.Exists(batch.Items[0].ImportedPath), Is.True);
            Assert.That(File.Exists(batch.Items[2].ImportedPath), Is.True);
            Assert.That(batch.Items[0].ImportedPath, Is.Not.EqualTo(batch.Items[2].ImportedPath));
            var records = ReadRecords(recordsPath);
            Assert.That(records, Has.Length.EqualTo(2));
            Assert.That(records.Select(r => r.GlobalId), Is.EquivalentTo(new[] { "fixture:a", "fixture:b" }));
            Assert.That(records.Single(r => r.GlobalId == "fixture:a").Sha256, Is.EqualTo(Sha256Hex(File.ReadAllBytes(first))));
            Assert.That(records.Single(r => r.GlobalId == "fixture:b").Sha256, Is.EqualTo(Sha256Hex(File.ReadAllBytes(second))));
            Assert.That(records.All(r => r.VariantId == "original"), Is.True);
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task FailureInTheMiddleDoesNotStopOrUndoTheOthers()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            string first = Obj("first");
            string third = Obj("third");
            using (var server = new LoopbackCatalogFixture())
            {
                var failing = new CatalogAsset { ProviderId = "fixture", AssetId = "missing", Name = "Missing" };
                failing.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "missing.obj", DownloadUrl = server.Url + "/missing.obj" });
                var batch = new BatchImport(new[]
                {
                    LocalAsset("first", "First", first),
                    failing,
                    LocalAsset("third", "Third", third)
                });
                await batch.PrepareAllAsync(null, CancellationToken.None);
                Assert.That(batch.Items.All(item => item.IsResolved), Is.True);

                string recordsPath = Path.Combine(root, "imports.json");
                var summary = await batch.ImportAsync(destination, new ImportRecordStore(recordsPath), CancellationToken.None);

                Assert.That(summary.Imported, Is.EqualTo(2));
                Assert.That(summary.Failed, Is.EqualTo(1));
                Assert.That(summary.Skipped, Is.Zero);
                Assert.That(summary.Cancelled, Is.Zero);
                Assert.That(batch.Items[0].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
                Assert.That(batch.Items[1].Outcome, Is.EqualTo(BatchImportOutcome.Failed));
                Assert.That(batch.Items[1].Result, Does.StartWith("Import failed:"));
                Assert.That(batch.Items[2].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
                var records = ReadRecords(recordsPath);
                Assert.That(records.Select(r => r.GlobalId), Is.EquivalentTo(new[] { "fixture:first", "fixture:third" }));
                Assert.That(records.Any(r => r.GlobalId == "fixture:missing"), Is.False);
                Assert.That(File.Exists(batch.Items[0].ImportedPath), Is.True);
                Assert.That(File.Exists(batch.Items[2].ImportedPath), Is.True);
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/missing.obj" }));
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task CancellationBetweenAssetsKeepsCompletedImportsAndCancelsTheRest()
        {
            string first = Obj("first");
            string second = Obj("second");
            var batch = new BatchImport(new[]
            {
                LocalAsset("first", "First", first),
                LocalAsset("second", "Second", second)
            });
            await batch.PrepareAllAsync(null, CancellationToken.None);
            string recordsPath = Path.Combine(root, "imports.json");
            using (var cts = new CancellationTokenSource())
            {
                batch.ItemChanged += item =>
                {
                    if (item.Outcome == BatchImportOutcome.Imported && !cts.IsCancellationRequested) cts.Cancel();
                };
                var summary = await batch.ImportAsync(destination, new ImportRecordStore(recordsPath), cts.Token);
                Assert.That(summary.Imported, Is.EqualTo(1));
                Assert.That(summary.Cancelled, Is.EqualTo(1));
                Assert.That(batch.Items[0].Outcome, Is.EqualTo(BatchImportOutcome.Imported));
                Assert.That(batch.Items[1].Outcome, Is.EqualTo(BatchImportOutcome.Cancelled));
                Assert.That(batch.Items[1].Result, Does.Contain("Cancelled"));
            }
            Assert.That(File.Exists(batch.Items[0].ImportedPath), Is.True);
            var records = ReadRecords(recordsPath);
            Assert.That(records, Has.Length.EqualTo(1));
            Assert.That(records[0].GlobalId, Is.EqualTo("fixture:first"));
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task CancellationDuringStagingLeavesNoFilesRecordsOrStagingFolders()
        {
            ExplorerSettings.instance.AllowRemoteImports = true;
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/slow.obj", 2 * 1024 * 1024, chunked: true, delayMs: 100);
                var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "slow", Name = "Slow" };
                asset.Variants.Add(new AssetVariant { Id = "remote", Format = "obj", PrimaryPath = "slow.obj", DownloadUrl = server.Url + "/slow.obj" });
                var batch = new BatchImport(new[] { asset });
                await batch.PrepareAllAsync(null, CancellationToken.None);
                Assert.That(batch.CanImport, Is.True);
                string recordsPath = Path.Combine(root, "imports.json");
                using (var cts = new CancellationTokenSource())
                {
                    var task = batch.ImportAsync(destination, new ImportRecordStore(recordsPath), cts.Token);
                    Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));
                    cts.Cancel();
                    var summary = await task;
                    Assert.That(summary.Cancelled, Is.EqualTo(1));
                    Assert.That(batch.Items[0].Outcome, Is.EqualTo(BatchImportOutcome.Cancelled));
                    Assert.That(batch.Items[0].Result, Does.Contain("canceled"));
                }
                Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
                Assert.That(File.Exists(recordsPath), Is.False);
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public void MoreThanFiftyAssetsExplainsTheLimitAndRefusesToImport()
        {
            var many = Enumerable.Range(0, 51)
                .Select(i => new CatalogAsset { ProviderId = "fixture", AssetId = "a" + i, Name = "Asset " + i })
                .ToList();
            var batch = new BatchImport(many);
            Assert.That(batch.ExceedsLimit, Is.True);
            Assert.That(batch.LimitMessage, Does.Contain("51").And.Contain("50"));
            Assert.That(batch.CanImport, Is.False);
            Assert.ThrowsAsync<InvalidOperationException>(() =>
                batch.ImportAsync(destination, new ImportRecordStore(Path.Combine(root, "imports.json")), CancellationToken.None));

            var exactly = new BatchImport(many.Take(50).ToList());
            Assert.That(exactly.ExceedsLimit, Is.False);
            Assert.That(exactly.LimitMessage, Is.Null);
        }

        [Test]
        public async Task BundleProvenanceAndUniqueFoldersMatchSingleImport()
        {
            string source = Path.Combine(root, "bundle");
            Directory.CreateDirectory(source);
            string obj = Path.Combine(source, "model.obj");
            string mtl = Path.Combine(source, "material.mtl");
            string texture = Path.Combine(source, "texture.png");
            File.WriteAllText(obj, "mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Basic\nf 1/1 2/2 3/3\n");
            File.WriteAllText(mtl, "newmtl Basic\nmap_Kd texture.png\n");
            var image = new Texture2D(2, 2);
            image.SetPixels32(new[] { new Color32(255, 0, 0, 255), new Color32(0, 255, 0, 255), new Color32(0, 0, 255, 255), new Color32(255, 255, 255, 255) });
            image.Apply();
            byte[] png = image.EncodeToPNG();
            UnityEngine.Object.DestroyImmediate(image);
            File.WriteAllBytes(texture, png);

            AssetVariant BundleVariant()
            {
                var variant = new AssetVariant { Id = "bundle", Format = "obj", PrimaryPath = "model.obj", LocalPath = obj, HasDependencies = true };
                variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = mtl });
                variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = texture });
                return variant;
            }

            var first = new CatalogAsset { ProviderId = "fixture", AssetId = "crate-one", Name = "Crate One", LicenseId = "unknown" };
            first.Variants.Add(BundleVariant());
            var second = new CatalogAsset { ProviderId = "fixture", AssetId = "crate-two", Name = "Crate Two", LicenseId = "unknown" };
            second.Variants.Add(BundleVariant());
            var batch = new BatchImport(new[] { first, second });
            await batch.PrepareAllAsync(null, CancellationToken.None);
            Assert.That(batch.CanImport, Is.True);

            string recordsPath = Path.Combine(root, "batch-imports.json");
            var summary = await batch.ImportAsync(destination, new ImportRecordStore(recordsPath), CancellationToken.None);
            Assert.That(summary.Imported, Is.EqualTo(2));
            string folderOne = Path.GetDirectoryName(batch.Items[0].ImportedPath).Replace('\\', '/');
            string folderTwo = Path.GetDirectoryName(batch.Items[1].ImportedPath).Replace('\\', '/');
            Assert.That(folderOne, Is.Not.EqualTo(folderTwo));
            foreach (string folder in new[] { folderOne, folderTwo })
            {
                Assert.That(folder, Does.StartWith(destination + "/"));
                Assert.That(File.Exists(Path.Combine(Directory.GetCurrentDirectory(), folder, "model.obj")), Is.True);
                Assert.That(File.Exists(Path.Combine(Directory.GetCurrentDirectory(), folder, "material.mtl")), Is.True);
                Assert.That(File.Exists(Path.Combine(Directory.GetCurrentDirectory(), folder, "texture.png")), Is.True);
            }
            var records = ReadRecords(recordsPath);
            Assert.That(records, Has.Length.EqualTo(2));
            foreach (var record in records)
            {
                Assert.That(record.VariantId, Is.EqualTo("bundle"));
                Assert.That(record.License, Is.EqualTo("unknown"));
                Assert.That(record.Files, Has.Length.EqualTo(3));
                Assert.That(record.Sha256, Is.EqualTo(Sha256Hex(File.ReadAllBytes(obj))));
                Assert.That(record.Files.Select(f => f.RelativePath), Is.EquivalentTo(new[] { "model.obj", "material.mtl", "texture.png" }));
                Assert.That(record.Files.Single(f => f.RelativePath == "texture.png").Sha256, Is.EqualTo(Sha256Hex(png)));
            }

            // The same prepared import path through single import produces the same folder and provenance shape.
            string singleDestination = "Assets/__NexusBatchSingle_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(singleDestination));
            try
            {
                var prepared = await AssetImportService.PrepareAsync(first, BundleVariant(), CancellationToken.None);
                using (var staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None))
                {
                    string singleRecords = Path.Combine(root, "single-imports.json");
                    string singlePath = AssetImportService.CompleteImport(staged, singleDestination, new ImportRecordStore(singleRecords));
                    Assert.That(singlePath, Does.StartWith(singleDestination + "/"));
                    Assert.That(File.Exists(Path.Combine(Directory.GetCurrentDirectory(), Path.GetDirectoryName(singlePath).Replace('\\', '/'), "model.obj")), Is.True);
                    var single = ReadRecords(singleRecords);
                    Assert.That(single, Has.Length.EqualTo(1));
                    Assert.That(single[0].VariantId, Is.EqualTo("bundle"));
                    Assert.That(single[0].Files, Has.Length.EqualTo(3));
                    Assert.That(single[0].Sha256, Is.EqualTo(Sha256Hex(File.ReadAllBytes(obj))));
                }
            }
            finally
            {
                if (AssetDatabase.IsValidFolder(singleDestination)) AssetDatabase.DeleteAsset(singleDestination);
            }
            await WaitForNoNewJobs();
        }

        [Test]
        public async Task DefaultVariantFollowsSingleImportRuleAndCanBeChanged()
        {
            string valid = Obj("valid");
            string other = Obj("other");
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "variant", Name = "Variant" };
            asset.Variants.Add(new AssetVariant { Id = "zip", Format = "zip", LocalPath = Path.Combine(root, "bad.zip") });
            asset.Variants.Add(new AssetVariant { Id = "obj", Format = "obj", LocalPath = valid });
            asset.Variants.Add(new AssetVariant { Id = "second", Format = "obj", LocalPath = other });
            var noReady = new CatalogAsset { ProviderId = "fixture", AssetId = "none", Name = "None" };
            noReady.Variants.Add(new AssetVariant { Id = "zip", Format = "zip", LocalPath = Path.Combine(root, "bad.zip") });
            var noVariants = new CatalogAsset { ProviderId = "fixture", AssetId = "empty", Name = "Empty" };

            var batch = new BatchImport(new[] { asset, noReady, noVariants });
            Assert.That(batch.Items[0].VariantIndex, Is.EqualTo(1));
            Assert.That(batch.Items[1].VariantIndex, Is.EqualTo(0));
            Assert.That(batch.Items[2].VariantIndex, Is.EqualTo(-1));

            await batch.PrepareAllAsync(null, CancellationToken.None);
            Assert.That(batch.Items[0].Reason, Is.Null);
            Assert.That(batch.Items[2].Reason, Is.EqualTo("No download variants available."));

            await batch.ChangeVariantAsync(0, 0, null, CancellationToken.None);
            Assert.That(batch.Items[0].Prepared, Is.Null);
            Assert.That(batch.Items[0].Reason, Does.Contain("Unsupported").Or.Contain("not supported"));

            await batch.ChangeVariantAsync(0, 2, null, CancellationToken.None);
            Assert.That(batch.Items[0].Reason, Is.Null);
            Assert.That(batch.Items[0].FileCount, Is.EqualTo(1));
        }

        [Test]
        public async Task LazyVariantLookupIsResolvedBeforeImportIsAllowed()
        {
            string valid = Obj("lazy");
            var asset = new CatalogAsset { ProviderId = "fixture", AssetId = "lazy", Name = "Lazy" };
            var batch = new BatchImport(new[] { asset });
            bool loaderCalled = false;
            Task<IReadOnlyList<AssetVariant>> Loader(CatalogAsset lookup, CancellationToken ct)
            {
                loaderCalled = true;
                IReadOnlyList<AssetVariant> variants = new[] { new AssetVariant { Id = "original", Format = "obj", LocalPath = valid } };
                return Task.FromResult(variants);
            }
            Assert.That(batch.CanImport, Is.False);
            await batch.PrepareAllAsync(Loader, CancellationToken.None);
            Assert.That(loaderCalled, Is.True);
            Assert.That(batch.Items[0].Variants.Count, Is.EqualTo(1));
            Assert.That(batch.Items[0].VariantIndex, Is.EqualTo(0));
            Assert.That(batch.CanImport, Is.True);
        }
    }
}
