using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Sahara.AssetNexus.Tests
{
    public sealed class LegacyDataCompatibilityTests
    {
        private string root;
        private string fixtures;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusLegacy_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AnnotationStore).Assembly).resolvedPath;
            fixtures = Path.Combine(package, "Tests/Editor/Fixtures/legacy");
        }

        [TearDown]
        public void TearDown()
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        [Test]
        public void OldAnnotationsAndCollectionsLoadAndSurviveSave()
        {
            string target = Path.Combine(root, "annotations.json");
            File.Copy(Path.Combine(fixtures, "annotations.json"), target);
            var store = new AnnotationStore(target);
            var annotation = store.Get("hosted-123456789abc:legacy-1");
            Assert.That(annotation.Favorite, Is.True);
            Assert.That(annotation.Status, Is.EqualTo("approved"));
            Assert.That(annotation.Tags, Is.EqualTo(new[] { "legacy", "crate" }));
            Assert.That(annotation.Comments.Single().Text, Is.EqualTo("old comment"));
            Assert.That(annotation.Comments.Single().CreatedUtc, Is.EqualTo("2026-12-01T10:00:00Z"));
            Assert.That(annotation.CustomMetadata["source"], Is.EqualTo("legacy"));
            Assert.That(annotation.CustomMetadata["note"], Is.EqualTo("keep"));
            Assert.That(store.Collections.Select(c => c.Name), Is.EqualTo(new[] { "Legacy Collection", "Second Collection" }));

            annotation.Tags.Add("saved-new");
            store.Save(annotation);
            store.AddToCollection("Third Collection", annotation.GlobalId);
            var reloaded = new AnnotationStore(target);
            var kept = reloaded.Get(annotation.GlobalId);
            Assert.That(kept.Tags, Is.EqualTo(new[] { "legacy", "crate", "saved-new" }));
            Assert.That(kept.Favorite, Is.True);
            Assert.That(kept.Status, Is.EqualTo("approved"));
            Assert.That(kept.Comments.Single().Text, Is.EqualTo("old comment"));
            Assert.That(kept.CustomMetadata["note"], Is.EqualTo("keep"));
            Assert.That(reloaded.Collections.Select(c => c.Name), Is.EqualTo(new[] { "Legacy Collection", "Second Collection", "Third Collection" }));
            Assert.That(File.Exists(target + ".corrupt"), Is.False);
        }

        [Test]
        public void OldProvenanceLoadsAndSurvivesAppend()
        {
            string target = Path.Combine(root, "imports.json");
            File.Copy(Path.Combine(fixtures, "imports.json"), target);
            var store = new ImportRecordStore(target);
            store.Preflight();
            string before = File.ReadAllText(target);
            Assert.That(Regex.Matches(before, "\"GlobalId\":").Count, Is.EqualTo(1));
            Assert.That(before, Does.Contain("hosted-123456789abc:legacy-1"));
            Assert.That(before, Does.Contain(new string('a', 64)));

            store.Append(new ImportRecord
            {
                GlobalId = "hosted-123456789abc:legacy-2",
                VariantId = "original",
                AssetPath = "Assets/ImportedCatalog/new.obj",
                SourceUrl = "http://127.0.0.1:55555/files/new.obj",
                License = "unknown",
                Sha256 = new string('c', 64),
                ImportedUtc = "2026-12-23T10:00:00.0000000Z",
                JobId = "new-job",
                Files = new[]
                {
                    new ImportFileRecord
                    {
                        RelativePath = "new.obj",
                        AssetPath = "Assets/ImportedCatalog/new.obj",
                        Source = "http://127.0.0.1:55555/files/new.obj",
                        SizeBytes = 7,
                        Sha256 = new string('c', 64),
                        Md5 = "dddddddddddddddddddddddddddddddd"
                    }
                }
            });
            string after = File.ReadAllText(target);
            Assert.That(Regex.Matches(after, "\"GlobalId\":").Count, Is.EqualTo(2));
            Assert.That(after, Does.Contain("hosted-123456789abc:legacy-1"));
            Assert.That(after, Does.Contain("hosted-123456789abc:legacy-2"));
            Assert.That(after, Does.Contain(new string('a', 64)));
            Assert.That(after, Does.Contain(new string('c', 64)));
            Assert.That(after, Does.Contain("new-job"));
        }

        [Test]
        public void OldSettingsFixtureKeepsSerializedFieldNamesAndKeptFilePath()
        {
            string fixture = File.ReadAllText(Path.Combine(fixtures, "AssetExplorerSettings.asset"));
            Assert.That(fixture, Does.Contain("m_EditorClassIdentifier:"));
            Assert.That(fixture, Does.Contain("ExplorerSettings"));
            Assert.That(fixture, Does.Contain("HostedManifestUrl: https://legacy.example/catalog.json"));
            foreach (string field in new[] { "LocalFolder", "HostedManifestUrl", "AllowRemoteImports", "BlenderExecutablePath" })
                Assert.That(typeof(ExplorerSettings).GetField(field), Is.Not.Null, "Settings field was renamed: " + field);
            Assert.That(typeof(ExplorerSettings).FullName, Is.EqualTo("Sahara.AssetNexus.ExplorerSettings"));
        }
    }
}
