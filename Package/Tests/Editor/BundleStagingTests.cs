using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class BundleStagingTests
    {
        private string root;
        [SetUp] public void SetUp() { root = Path.Combine(Path.GetTempPath(), "NexusStage_" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(root); }
        [TearDown] public void TearDown() { if (Directory.Exists(root)) Directory.Delete(root, true); }
        private AssetVariant Fixture()
        {
            File.WriteAllText(Path.Combine(root, "model.obj"), "mtllib material.mtl\n");
            File.WriteAllText(Path.Combine(root, "material.mtl"), "map_Kd texture.png\n");
            File.WriteAllText(Path.Combine(root, "texture.png"), "abc");
            var variant = new AssetVariant { LocalPath = Path.Combine(root, "model.obj"), PrimaryPath = "model.obj", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { LocalPath = Path.Combine(root, "material.mtl"), RelativePath = "material.mtl" });
            variant.Dependencies.Add(new ImportFile { LocalPath = Path.Combine(root, "texture.png"), RelativePath = "texture.png", Md5 = "900150983cd24fb0d6963f7d28e17f72" });
            return variant;
        }

        [Test]
        public async Task LocalBundleIsSnapshottedAndHasPerFileHashes()
        {
            var variant = Fixture();
            string staging = Path.Combine(root, "stage");
            string owned;
            using (var bundle = await BundleStager.StageAsync(ImportPlan.Create(variant), staging, CancellationToken.None))
            {
                owned = bundle.DirectoryPath;
                File.WriteAllText(Path.Combine(root, "texture.png"), "changed");
                Assert.That(File.ReadAllText(bundle.Files[2].StagedPath), Is.EqualTo("abc"));
                Assert.That(bundle.Files[2].SizeBytes, Is.EqualTo(3));
                Assert.That(bundle.Files[2].Sha256, Is.EqualTo("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
            }
            Assert.That(Directory.Exists(owned), Is.False);
            Assert.That(File.ReadAllText(Path.Combine(root, "texture.png")), Is.EqualTo("changed"));
        }

        [Test]
        public void ChecksumFailureRemovesOwnedStaging()
        {
            var variant = Fixture();
            variant.Dependencies[1].Md5 = new string('0', 32);
            string stage = Path.Combine(root, "stage");
            Assert.ThrowsAsync<InvalidDataException>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None).ConfigureAwait(false));
            Assert.That(Directory.GetDirectories(stage), Is.Empty);
            Assert.That(File.Exists(Path.Combine(root, "texture.png")), Is.True);
        }

        [Test]
        public void NewlyReferencedFileCannotEnlargeReviewedPlan()
        {
            var variant = Fixture();
            var plan = ImportPlan.Create(variant);
            File.WriteAllText(Path.Combine(root, "material.mtl"), "map_Kd undeclared.png\n");
            File.WriteAllText(Path.Combine(root, "undeclared.png"), "never copied");
            Assert.ThrowsAsync<FileNotFoundException>(async () => await BundleStager.StageAsync(plan, Path.Combine(root, "stage"), CancellationToken.None).ConfigureAwait(false));
        }

        [Test]
        public void PreCancellationCreatesNoStaging()
        {
            var plan = ImportPlan.Create(Fixture());
            string stage = Path.Combine(root, "stage");
            Assert.CatchAsync<OperationCanceledException>(async () => await BundleStager.StageAsync(plan, stage, new CancellationToken(true)).ConfigureAwait(false));
            Assert.That(Directory.Exists(stage), Is.False);
        }

        [Test]
        public async Task RemoteSnapshotPreservesNestedLayoutAndReferences()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/model", "mtllib ../materials/material.mtl\n");
                server.Add("/material", "map_Kd ../textures/texture.png\n");
                server.Add("/texture", "abc");
                var variant = new AssetVariant { PrimaryPath = "models/model.obj", DownloadUrl = server.Url + "/model", HasDependencies = true };
                variant.Dependencies.Add(new ImportFile { RelativePath = "materials/material.mtl", DownloadUrl = server.Url + "/material" });
                variant.Dependencies.Add(new ImportFile { RelativePath = "textures/texture.png", DownloadUrl = server.Url + "/texture" });
                using (var bundle = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
                {
                    Assert.That(bundle.Files.Count, Is.EqualTo(3));
                    Assert.That(File.ReadAllText(bundle.Files[2].StagedPath), Is.EqualTo("abc"));
                    Assert.That(server.Requests.Count, Is.EqualTo(3));
                }
            }
        }

        [Test]
        public void RedirectDoesNotFetchTheTarget()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Redirect("/model", server.Url + "/target");
                var variant = new AssetVariant { PrimaryPath = "model.obj", DownloadUrl = server.Url + "/model" };
                Assert.CatchAsync<Exception>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None).ConfigureAwait(false));
                Assert.That(server.Requests.ToArray(), Is.EqualTo(new[] { "/model" }));
            }
        }

        [Test]
        public void UnknownActualLocalSizesCannotBypassAggregateLimit()
        {
            var variant = Fixture();
            variant.Dependencies[1].Md5 = "";
            using (var stream = new FileStream(Path.Combine(root, "texture.png"), FileMode.Open, FileAccess.Write)) stream.SetLength(ImportPlan.MaxBundleBytes);
            string stage = Path.Combine(root, "stage");
            Assert.ThrowsAsync<InvalidDataException>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None).ConfigureAwait(false));
            Assert.That(Directory.GetDirectories(stage), Is.Empty);
        }

        [Test]
        public async Task CancelingSlowRemoteTransferRemovesPartialStaging()
        {
            using (var server = new LoopbackCatalogFixture())
            using (var cancellation = new CancellationTokenSource())
            {
                server.Stream("/texture", 1024 * 1024, chunked: true, delayMs: 100);
                var variant = new AssetVariant { PrimaryPath = "texture.png", DownloadUrl = server.Url + "/texture" };
                string stage = Path.Combine(root, "stage");
                var job = BundleStager.StageAsync(ImportPlan.Create(variant), stage, cancellation.Token);
                Assert.That(await Task.WhenAny(server.BodyStarted.Task, Task.Delay(10000)), Is.SameAs(server.BodyStarted.Task));
                cancellation.Cancel();
                try { using (await job) { Assert.Fail("Canceled transfer completed."); } }
                catch (OperationCanceledException) { }
                Assert.That(Directory.GetDirectories(stage), Is.Empty);
            }
        }

        [TestCase(false)][TestCase(true)]
        public void MissingLengthCannotBypassActualRemoteFileLimit(bool chunked)
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/texture", ImportPlan.MaxBundleBytes + 1, chunked: chunked);
                var variant = new AssetVariant { PrimaryPath = "texture.png", DownloadUrl = server.Url + "/texture", SizeBytes = 1 };
                string stage = Path.Combine(root, "stage");
                Assert.ThrowsAsync<InvalidOperationException>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None).ConfigureAwait(false));
                Assert.That(Directory.GetDirectories(stage), Is.Empty);
            }
        }

        [Test]
        public async Task CleanupRefusesToDeleteChangedStagedBytes()
        {
            var bundle = await BundleStager.StageAsync(ImportPlan.Create(Fixture()), Path.Combine(root, "stage"), CancellationToken.None);
            string path = bundle.Files[0].StagedPath;
            string original = File.ReadAllText(path);
            File.WriteAllText(path, "unrelated edit");
            Assert.Throws<IOException>(() => bundle.Dispose());
            Assert.That(File.ReadAllText(path), Is.EqualTo("unrelated edit"));
            File.WriteAllText(path, original);
            bundle.Dispose();
        }

        [Test]
        public void RemoteAggregateLimitCountsEveryFileDespiteUnderstatedSizes()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/model", 80L * 1024 * 1024);
                server.Stream("/texture", 71L * 1024 * 1024, chunked: true);
                var variant = new AssetVariant { PrimaryPath = "model.fbx", DownloadUrl = server.Url + "/model", SizeBytes = 1, HasDependencies = true };
                variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", DownloadUrl = server.Url + "/texture", SizeBytes = 1 });
                string stage = Path.Combine(root, "stage");
                Assert.ThrowsAsync<InvalidOperationException>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None).ConfigureAwait(false));
                Assert.That(server.Requests.Count, Is.EqualTo(2));
                Assert.That(Directory.GetDirectories(stage), Is.Empty);
            }
        }

        [Test]
        public async Task ExactRemoteFileByteLimitIsAccepted()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/texture", ImportPlan.MaxBundleBytes);
                var variant = new AssetVariant { PrimaryPath = "texture.png", DownloadUrl = server.Url + "/texture" };
                using (var bundle = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
                    Assert.That(bundle.Files[0].SizeBytes, Is.EqualTo(ImportPlan.MaxBundleBytes));
            }
        }

        [Test]
        public void TruncatedHttpResponseCannotBecomeSuccessfulSnapshot()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Stream("/texture", 3, declaredBytes: 100);
                var variant = new AssetVariant { PrimaryPath = "texture.png", DownloadUrl = server.Url + "/texture" };
                string stage = Path.Combine(root, "stage");
                Assert.CatchAsync<Exception>(async () => await BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None).ConfigureAwait(false));
                Assert.That(server.Requests.Count, Is.EqualTo(1));
                Assert.That(Directory.GetDirectories(stage), Is.Empty);
            }
        }

        [Test]
        public async Task FailedCreateCannotDeleteAFileCreatedByAnotherWriter()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.ResponseGate = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                server.Add("/texture", "abc");
                var variant = new AssetVariant { PrimaryPath = "texture.png", DownloadUrl = server.Url + "/texture" };
                string stage = Path.Combine(root, "stage");
                var job = BundleStager.StageAsync(ImportPlan.Create(variant), stage, CancellationToken.None);
                Assert.That(await Task.WhenAny(server.RequestReceived.Task, Task.Delay(10000)), Is.SameAs(server.RequestReceived.Task));
                string collision = Path.Combine(Directory.GetDirectories(stage)[0], "texture.png");
                File.WriteAllText(collision, "another writer");
                server.ResponseGate.TrySetResult(true);
                try { using (await job) { Assert.Fail("An occupied output path must fail."); } }
                catch (IOException) { }
                Assert.That(File.Exists(collision), Is.True, "Failed creation does not establish ownership.");
                Assert.That(File.ReadAllText(collision), Is.EqualTo("another writer"));
            }
        }

        private sealed class CancelAfterProgress : IProgress<BundleStageProgress>
        {
            public CancellationTokenSource Cancellation;
            public long Bytes;
            public void Report(BundleStageProgress value)
            {
                Bytes = value.BytesTransferred;
                if (Bytes > 0) Cancellation.Cancel();
            }
        }

        [Test]
        public async Task LocalCopyCancellationAfterActualProgressCleansPartialSnapshot()
        {
            string source = Path.Combine(root, "large.png");
            using (var file = File.Create(source)) file.SetLength(2 * 1024 * 1024);
            var plan = ImportPlan.Create(new AssetVariant { PrimaryPath = "large.png", LocalPath = source });
            string stage = Path.Combine(root, "stage");
            using (var cancellation = new CancellationTokenSource())
            {
                var progress = new CancelAfterProgress { Cancellation = cancellation };
                try { using (await BundleStager.StageAsync(plan, stage, cancellation.Token, progress)) { Assert.Fail("Canceled copy completed."); } }
                catch (OperationCanceledException) { }
                Assert.That(progress.Bytes, Is.GreaterThan(0).And.LessThan(new FileInfo(source).Length));
                Assert.That(Directory.GetDirectories(stage), Is.Empty);
                Assert.That(new FileInfo(source).Length, Is.EqualTo(2 * 1024 * 1024));
            }
        }
    }
}
