using System;
using System.Collections.Generic;
using System.IO;
using NUnit.Framework;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class AnnotationStoreRecoveryTests
    {
        private string root;
        private string path;
        private string backupPath;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusAnnotations_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            path = Path.Combine(root, "annotations.json");
            backupPath = path + ".bak";
        }

        [TearDown]
        public void TearDown()
        {
            if (Directory.Exists(root))
            {
                Directory.Delete(root, true);
            }
        }

        private AnnotationStore LoadCapturingWarnings(out List<string> warnings)
        {
            var captured = new List<string>();
            Application.LogCallback handler = (condition, stackTrace, type) =>
            {
                if (type == LogType.Warning)
                {
                    captured.Add(condition);
                }
            };
            Application.logMessageReceived += handler;
            try
            {
                warnings = captured;
                return new AnnotationStore(path);
            }
            finally
            {
                Application.logMessageReceived -= handler;
            }
        }

        [Test]
        public void SaveWritesSchemaVersionAndRotatesPriorFileToBackup()
        {
            var store = new AnnotationStore(path);
            store.Save(new AssetAnnotation { GlobalId = "host:one", Favorite = true });

            Assert.That(store.SchemaVersion, Is.EqualTo(1));
            string first = File.ReadAllText(path);
            Assert.That(first, Does.Contain("\"SchemaVersion\": 1").And.Contain("host:one"));
            Assert.That(File.Exists(backupPath), Is.False);

            store.Save(new AssetAnnotation { GlobalId = "host:two", Status = "approved" });

            string second = File.ReadAllText(path);
            Assert.That(second, Does.Contain("\"SchemaVersion\": 1").And.Contain("host:one").And.Contain("host:two"));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(first));
            Assert.That(File.ReadAllText(backupPath), Does.Not.Contain("host:two"));
        }

        [Test]
        public void RoundTripPreservesAllAnnotationFieldsAndCollections()
        {
            var store = new AnnotationStore(path);
            store.Save(new AssetAnnotation
            {
                GlobalId = "provider:asset",
                Favorite = true,
                Status = "approved",
                Tags = new List<string> { "hero", "metal" },
                Comments = new List<AssetComment>
                {
                    new AssetComment { Text = "looks good", CreatedUtc = "2026-12-17T00:00:00Z" }
                },
                CustomMetadata = new Dictionary<string, string> { { "artist", "Ada" } }
            });
            store.AddToCollection("Favorites", "provider:asset");

            var reloaded = new AnnotationStore(path);
            AssetAnnotation loaded = reloaded.Get("provider:asset");
            Assert.That(loaded.Favorite, Is.True);
            Assert.That(loaded.Status, Is.EqualTo("approved"));
            Assert.That(loaded.Tags, Is.EqualTo(new[] { "hero", "metal" }));
            Assert.That(loaded.Comments, Has.Count.EqualTo(1));
            Assert.That(loaded.Comments[0].Text, Is.EqualTo("looks good"));
            Assert.That(loaded.Comments[0].CreatedUtc, Is.EqualTo("2026-12-17T00:00:00Z"));
            Assert.That(loaded.CustomMetadata["artist"], Is.EqualTo("Ada"));
            Assert.That(reloaded.Collections, Has.Count.EqualTo(1));
            Assert.That(reloaded.Collections[0].Name, Is.EqualTo("Favorites"));
            Assert.That(reloaded.Collections[0].AssetIds, Is.EqualTo(new[] { "provider:asset" }));
        }

        [Test]
        public void LegacyDocumentWithoutSchemaVersionLoadsAndMigratesWithoutLosingCuration()
        {
            const string legacy =
                "{\"Annotations\":[{\"GlobalId\":\"legacy:one\",\"Favorite\":true,\"Status\":\"approved\",\"Tags\":[\"keep\"]," +
                "\"Comments\":[{\"Text\":\"note\",\"CreatedUtc\":\"2026-01-01T00:00:00Z\"}],\"CustomMetadata\":{\"author\":\"artist\"}}]," +
                "\"Collections\":[{\"Name\":\"Favorites\",\"AssetIds\":[\"legacy:one\"]}]}";
            File.WriteAllText(path, legacy);

            var store = new AnnotationStore(path);
            Assert.That(store.SchemaVersion, Is.EqualTo(1));
            AssetAnnotation annotation = store.Get("legacy:one");
            Assert.That(annotation.Favorite, Is.True);
            Assert.That(annotation.Status, Is.EqualTo("approved"));
            Assert.That(annotation.Tags, Is.EqualTo(new[] { "keep" }));
            Assert.That(annotation.Comments, Has.Count.EqualTo(1));
            Assert.That(annotation.Comments[0].Text, Is.EqualTo("note"));
            Assert.That(annotation.CustomMetadata["author"], Is.EqualTo("artist"));
            Assert.That(store.Collections, Has.Count.EqualTo(1));
            Assert.That(store.Collections[0].Name, Is.EqualTo("Favorites"));
            Assert.That(store.Collections[0].AssetIds, Is.EqualTo(new[] { "legacy:one" }));

            store.Save(new AssetAnnotation { GlobalId = "legacy:two" });
            string saved = File.ReadAllText(path);
            Assert.That(saved, Does.Contain("\"SchemaVersion\": 1").And.Contain("legacy:one").And.Contain("legacy:two"));
            Assert.That(saved, Does.Contain("Favorites").And.Contain("keep"));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(legacy));
        }

        [Test]
        public void CorruptMainRecoversValidBackupAndPreservesCorruptEvidence()
        {
            const string validBackup =
                "{\"SchemaVersion\":1,\"Annotations\":[{\"GlobalId\":\"backup:item\",\"Favorite\":true,\"Status\":\"approved\"," +
                "\"Tags\":[\"saved\"],\"Comments\":[],\"CustomMetadata\":{}}]," +
                "\"Collections\":[{\"Name\":\"BackupSet\",\"AssetIds\":[\"backup:item\"]}]}";
            const string corrupt = "{ this is not valid json";
            File.WriteAllText(backupPath, validBackup);
            File.WriteAllText(path, corrupt);

            var store = LoadCapturingWarnings(out var warnings);
            Assert.That(string.Join("\n", warnings), Does.Contain("annotation load failed"));
            Assert.That(File.ReadAllText(path), Is.EqualTo(corrupt));
            string preserved = path + ".corrupt";
            Assert.That(File.Exists(preserved), Is.True);
            Assert.That(File.ReadAllText(preserved), Is.EqualTo(corrupt));

            AssetAnnotation recovered = store.Get("backup:item");
            Assert.That(recovered.Favorite, Is.True);
            Assert.That(recovered.Status, Is.EqualTo("approved"));
            Assert.That(store.Collections, Has.Count.EqualTo(1));
            Assert.That(store.Collections[0].Name, Is.EqualTo("BackupSet"));

            store.Save(new AssetAnnotation { GlobalId = "after:recovery", Status = "approved" });
            string main = File.ReadAllText(path);
            Assert.That(main, Does.Contain("\"SchemaVersion\": 1").And.Contain("backup:item").And.Contain("after:recovery"));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(validBackup));
            Assert.That(File.ReadAllText(preserved), Is.EqualTo(corrupt));

            store.Save(new AssetAnnotation { GlobalId = "after:second" });
            Assert.That(File.ReadAllText(backupPath), Does.Contain("after:recovery").And.Not.Contain("not valid json"));
            Assert.That(File.ReadAllText(preserved), Is.EqualTo(corrupt));
        }

        [Test]
        public void CorruptMainWithoutBackupPreservesCorruptEvidenceBeforeSave()
        {
            const string corrupt = "{\"Annotations\": [ null ]}";
            File.WriteAllText(path, corrupt);

            var store = LoadCapturingWarnings(out var warnings);
            Assert.That(string.Join("\n", warnings), Does.Contain("annotation load failed"));
            Assert.That(File.ReadAllText(path), Is.EqualTo(corrupt));
            Assert.That(File.ReadAllText(path + ".corrupt"), Is.EqualTo(corrupt));
            Assert.That(store.Collections, Is.Empty);

            store.Save(new AssetAnnotation { GlobalId = "new:item" });
            Assert.That(File.ReadAllText(path), Does.Contain("new:item").And.Contain("\"SchemaVersion\": 1"));
            Assert.That(File.ReadAllText(path + ".corrupt"), Is.EqualTo(corrupt));
            Assert.That(File.Exists(backupPath), Is.False);
        }

        [Test]
        public void CorruptBackupIsAlsoPreservedWhenRecoveryFails()
        {
            const string corruptMain = "not json";
            const string corruptBackup = "{ still bad";
            File.WriteAllText(path, corruptMain);
            File.WriteAllText(backupPath, corruptBackup);

            var store = LoadCapturingWarnings(out var warnings);
            string messages = string.Join("\n", warnings);
            Assert.That(messages, Does.Contain("annotation load failed"));
            Assert.That(messages, Does.Contain("annotation backup load failed"));
            Assert.That(File.ReadAllText(path), Is.EqualTo(corruptMain));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(corruptBackup));
            Assert.That(File.ReadAllText(path + ".corrupt"), Is.EqualTo(corruptMain));
            Assert.That(File.ReadAllText(backupPath + ".corrupt"), Is.EqualTo(corruptBackup));

            store.Save(new AssetAnnotation { GlobalId = "after:loss" });
            Assert.That(File.ReadAllText(path), Does.Contain("after:loss"));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(corruptBackup));
            Assert.That(File.ReadAllText(path + ".corrupt"), Is.EqualTo(corruptMain));
            Assert.That(File.ReadAllText(backupPath + ".corrupt"), Is.EqualTo(corruptBackup));
        }

        [TestCase("not json")]
        [TestCase("{")]
        [TestCase("null")]
        [TestCase("[]")]
        [TestCase("{\"Annotations\":null}")]
        [TestCase("{\"Collections\":null}")]
        [TestCase("{\"Annotations\":[null]}")]
        [TestCase("{\"SchemaVersion\":2,\"Annotations\":[],\"Collections\":[]}")]
        [TestCase("{\"SchemaVersion\":-1,\"Annotations\":[],\"Collections\":[]}")]
        [TestCase("{\"SchemaVersion\":1,\"Annotations\":[],\"Annotations\":[],\"Collections\":[]}")]
        [TestCase("{\"SchemaVersion\":1,\"Annotations\":[],\"Collections\":[]} trailing")]
        [TestCase("{\"SchemaVersion\":1,\"Annotations\":[],\"Collections\":[]} {}")]
        public void MalformedDocumentIsPreservedAndLogged(string malformed)
        {
            File.WriteAllText(path, malformed);

            var store = LoadCapturingWarnings(out var warnings);
            Assert.That(string.Join("\n", warnings), Does.Contain("annotation load failed"));
            Assert.That(File.ReadAllText(path), Is.EqualTo(malformed));
            Assert.That(File.ReadAllText(path + ".corrupt"), Is.EqualTo(malformed));
            Assert.That(store.Collections, Is.Empty);
        }

        [Test]
        public void FailedAtomicReplacementPreservesPriorFilesAndCleansTemporary()
        {
            var store = new AnnotationStore(path);
            store.Save(new AssetAnnotation { GlobalId = "first:item" });
            store.Save(new AssetAnnotation { GlobalId = "second:item" });
            string beforeMain = File.ReadAllText(path);
            string beforeBackup = File.ReadAllText(backupPath);

            using (var locked = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                Assert.Throws<IOException>(() => store.Save(new AssetAnnotation { GlobalId = "third:item" }));
            }

            Assert.That(File.ReadAllText(path), Is.EqualTo(beforeMain));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(beforeBackup));
            Assert.That(Directory.GetFiles(root, "*.tmp"), Is.Empty);
            Assert.That(Directory.GetFiles(root), Has.Length.EqualTo(2));

            store.Save(new AssetAnnotation { GlobalId = "after:unlock" });
            Assert.That(File.ReadAllText(path), Does.Contain("after:unlock"));
            Assert.That(File.ReadAllText(backupPath), Is.EqualTo(beforeMain));
        }
    }
}
