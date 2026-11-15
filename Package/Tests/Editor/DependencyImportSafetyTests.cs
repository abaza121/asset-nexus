using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;

namespace Example.AssetExplorer.Tests
{
    public sealed class DependencyImportSafetyTests
    {
        [Test]
        public void DuplicateProvenanceKeysAreRejectedWithoutRewritingPriorData()
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusSafety_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            try
            {
                string path = Path.Combine(root, "imports.json");
                const string original = "[{\"GlobalId\":\"first:item\",\"GlobalId\":\"second:item\"}]";
                File.WriteAllText(path, original);
                Assert.Throws<InvalidDataException>(() => new ImportRecordStore(path).Preflight());
                Assert.That(File.ReadAllText(path), Is.EqualTo(original));
                Assert.That(Directory.GetFiles(root).Length, Is.EqualTo(1));
            }
            finally { Directory.Delete(root, true); }
        }

        [Test]
        public void DuplicatePolyHavenIncludeKeysCannotSilentlyReplaceSources()
        {
            var error = Assert.Catch<Exception>(() => PolyHavenProvider.ParseVariants("{\"obj\":{\"url\":\"https://example.com/model.obj\",\"include\":{\"t.png\":{\"url\":\"https://example.com/a.png\"},\"t.png\":{\"url\":\"https://example.com/b.png\"}}}}"));
            Assert.That(error.GetType().Name, Is.EqualTo("JsonReaderException"));
        }

        [Test]
        public async Task DuplicateHostedDependencyKeysCannotSilentlyReplaceSources()
        {
            using (var server = new LoopbackCatalogFixture())
            {
                server.Add("/catalog.json", "{\"assets\":[{\"id\":\"model\",\"downloads\":[{\"url\":\"model.obj\",\"dependencies\":[{\"path\":\"t.png\",\"url\":\"a.png\",\"url\":\"b.png\"}]}]}]}");
                bool rejected = false;
                try { await new HostedJsonProvider(server.Url + "/catalog.json").GetVariantsAsync("model", CancellationToken.None); }
                catch (Exception error) when (error.GetType().Name == "JsonReaderException") { rejected = true; }
                Assert.That(rejected, Is.True);
                Assert.That(server.Requests.Count, Is.EqualTo(1));
            }
        }

        [TestCase(false)][TestCase(true)]
        public async Task ChecksumFailureCanBeRetriedWithoutSourceOrRecordMutation(bool remote)
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusSafety_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            try
            {
                using (var server = new LoopbackCatalogFixture())
                {
                    const string model = "v 0 0 0\n";
                    File.WriteAllText(Path.Combine(root, "model.obj"), model);
                    server.Add("/model.obj", model);
                    var variant = new AssetVariant { PrimaryPath = "model.obj", LocalPath = remote ? "" : Path.Combine(root, "model.obj"), DownloadUrl = remote ? server.Url + "/model.obj" : "", Md5 = new string('0', 32) };
                    bool rejected = false;
                    try { using (await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None)) { } }
                    catch (InvalidDataException) { rejected = true; }
                    Assert.That(rejected, Is.True);
                    Assert.That(Directory.GetDirectories(Path.Combine(root, "stage")), Is.Empty);
                    Assert.That(File.ReadAllText(Path.Combine(root, "model.obj")), Is.EqualTo(model));
                    variant.Md5 = "";
                    using (var staged = await BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None))
                        Assert.That(staged.Files.Single().Sha256.Length, Is.EqualTo(64));
                }
            }
            finally { Directory.Delete(root, true); }
        }

        [TestCase(false)][TestCase(true)]
        public void BothSourcesHaveTheSameExactFileCountBoundary(bool remote)
        {
            var variant = new AssetVariant { PrimaryPath = "model.fbx", LocalPath = remote ? "" : "C:/fixture/model.fbx", DownloadUrl = remote ? "https://example.com/model.fbx" : "", HasDependencies = true };
            for (int i = 0; i < 63; i++) variant.Dependencies.Add(new ImportFile { RelativePath = i + ".png", LocalPath = remote ? "" : "C:/fixture/" + i + ".png", DownloadUrl = remote ? "https://example.com/" + i + ".png" : "" });
            Assert.That(ImportPlan.Create(variant).Files.Count, Is.EqualTo(64));
            variant.Dependencies.Add(new ImportFile { RelativePath = "overflow.png", LocalPath = remote ? "" : "C:/fixture/overflow.png", DownloadUrl = remote ? "https://example.com/overflow.png" : "" });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [Test]
        public async Task CompletionPreservesTheOriginalFailureWhenStagingCleanupAlsoFails()
        {
            string root = Path.Combine(Path.GetTempPath(), "NexusSafety_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            StagedAsset staged = null;
            string snapshot = null;
            byte[] original = null;
            try
            {
                string source = Path.Combine(root, "model.obj");
                File.WriteAllText(source, "v 0 0 0\n");
                var variant = new AssetVariant { LocalPath = source };
                var prepared = await AssetImportService.PrepareAsync(new CatalogAsset { ProviderId = "fixture", AssetId = "safety", Name = "Safety" }, variant, CancellationToken.None);
                staged = await AssetImportService.StagePreparedAsync(prepared, CancellationToken.None);
                snapshot = staged.FilePath; original = File.ReadAllBytes(snapshot);
                File.WriteAllText(snapshot, "another writer");
                string records = Path.Combine(root, "imports.json"); File.WriteAllText(records, "corrupt prior records");
                var error = Assert.Throws<IOException>(() => AssetImportService.CompleteImport(staged, "Assets/__NexusSafetyUnused", new ImportRecordStore(records)));
                Assert.That(error.InnerException, Is.TypeOf<AggregateException>());
                var failures = ((AggregateException)error.InnerException).InnerExceptions;
                Assert.That(failures[0], Is.TypeOf<InvalidDataException>());
                Assert.That(failures[1].Message, Does.Contain("cleanup"));
                Assert.That(File.ReadAllText(records), Is.EqualTo("corrupt prior records"));
                Assert.That(File.ReadAllText(snapshot), Is.EqualTo("another writer"));
                Assert.That(AssetDatabase.IsValidFolder("Assets/__NexusSafetyUnused"), Is.False);
            }
            finally
            {
                if (snapshot != null && original != null) File.WriteAllBytes(snapshot, original);
                staged?.Dispose();
                Directory.Delete(root, true);
            }
        }
    }
}
