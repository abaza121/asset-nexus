using System;
using System.IO;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class ImportRecordStoreTests
    {
        private string root;
        private string path;
        [SetUp] public void SetUp() { root = Path.Combine(Path.GetTempPath(), "NexusRecords_" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(root); path = Path.Combine(root, "imports.json"); }
        [TearDown] public void TearDown() { if (Directory.Exists(root)) Directory.Delete(root, true); }

        [Test]
        public void AppendPreservesExistingRecordsAndUnknownFields()
        {
            File.WriteAllText(path, "[{\"GlobalId\":\"old:item\",\"Custom\":\"preserve\"}]");
            var store = new ImportRecordStore(path);
            store.Preflight();
            store.Append(new ImportRecord { GlobalId = "new:item", JobId = "job", Files = new[] { new ImportFileRecord { RelativePath = "model.obj", AssetPath = "Assets/model.obj", Source = "fixture", SizeBytes = 3, Sha256 = "sha", Md5 = "md5" } } });
            string json = File.ReadAllText(path);
            Assert.That(json.TrimStart(), Does.StartWith("["));
            Assert.That(json, Does.Contain("old:item").And.Contain("preserve").And.Contain("new:item").And.Contain("model.obj"));
            Assert.That(Directory.GetFiles(root), Has.Length.EqualTo(1));
        }

        [TestCase("not json")][TestCase("null")][TestCase("{}")][TestCase("[null]")]
        public void CorruptExistingStoreFailsWithoutReplacingBytes(string original)
        {
            File.WriteAllText(path, original);
            var store = new ImportRecordStore(path);
            Assert.Throws<InvalidDataException>(() => store.Preflight());
            Assert.Throws<InvalidDataException>(() => store.Append(new ImportRecord()));
            Assert.That(File.ReadAllText(path), Is.EqualTo(original));
        }

        [Test]
        public void FailureBeforeAtomicReplacePreservesPriorBytesAndCleansTemporaryFile()
        {
            const string original = "[ { \"GlobalId\": \"old:item\" } ]";
            File.WriteAllText(path, original);
            var store = new ImportRecordStore(path, temporary => { throw new IOException("injected publish failure"); });
            Assert.Throws<IOException>(() => store.Append(new ImportRecord { GlobalId = "new:item" }));
            Assert.That(File.ReadAllText(path), Is.EqualTo(original));
            Assert.That(Directory.GetFiles(root), Has.Length.EqualTo(1));
        }

        [Test]
        public void ConcurrentEditIsNotOverwritten()
        {
            File.WriteAllText(path, "[]");
            var store = new ImportRecordStore(path, temporary => File.WriteAllText(path, "[{\"GlobalId\":\"other:writer\"}]"));
            Assert.Throws<IOException>(() => store.Append(new ImportRecord { GlobalId = "new:item" }));
            Assert.That(File.ReadAllText(path), Does.Contain("other:writer").And.Not.Contain("new:item"));
        }

        [Test]
        public void NewStoreCanBePublishedWithoutAnExistingFile()
        {
            var store = new ImportRecordStore(path);
            store.Preflight();
            store.Append(new ImportRecord { GlobalId = "new:item" });
            store.Preflight();
            Assert.That(File.ReadAllText(path), Does.Contain("new:item"));
        }

        [Test]
        public void ActualReplacementFailurePreservesPriorBytes()
        {
            const string original = "[ { \"GlobalId\": \"old:item\" } ]";
            File.WriteAllText(path, original);
            using (var locked = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                Assert.Throws<IOException>(() => new ImportRecordStore(path).Append(new ImportRecord { GlobalId = "new:item" }));
            Assert.That(File.ReadAllText(path), Is.EqualTo(original));
            Assert.That(Directory.GetFiles(root), Has.Length.EqualTo(1));
        }

        [Test]
        public void ModifiedTemporaryFileIsPreservedAndNeverPublished()
        {
            File.WriteAllText(path, "[]");
            var store = new ImportRecordStore(path, temporary => File.WriteAllText(temporary, "another writer"));
            Assert.Throws<IOException>(() => store.Append(new ImportRecord()));
            Assert.That(File.ReadAllText(path), Is.EqualTo("[]"));
            var residuals = Directory.GetFiles(root, "*.tmp");
            Assert.That(residuals, Has.Length.EqualTo(1));
            Assert.That(File.ReadAllText(residuals[0]), Is.EqualTo("another writer"));
        }

        [Test]
        public void PartialTemporaryWriteFailurePreservesPriorBytes()
        {
            const string original = "[ { \"GlobalId\": \"old:item\" } ]";
            File.WriteAllText(path, original);
            var store = new ImportRecordStore(path, writeTemporary: (output, bytes) =>
            {
                output.Write(bytes, 0, 1);
                throw new IOException("injected disk-write failure");
            });
            Assert.Throws<IOException>(() => store.Append(new ImportRecord { GlobalId = "new:item" }));
            Assert.That(File.ReadAllText(path), Is.EqualTo(original));
            Assert.That(Directory.GetFiles(root), Has.Length.EqualTo(1));
        }
    }
}
