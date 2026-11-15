using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Example.AssetExplorer.Tests
{
    public sealed class BundleCommitTests
    {
        private string root;
        private string destination;
        private string records;
        private AssetVariant variant;
        private CatalogAsset asset;

        [SetUp]
        public void SetUp()
        {
            root = Path.Combine(Path.GetTempPath(), "NexusCommit_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            destination = "Assets/__NexusCommit_" + Guid.NewGuid().ToString("N");
            AssetDatabase.CreateFolder("Assets", Path.GetFileName(destination));
            records = Path.Combine(root, "imports.json");
            File.WriteAllText(records, "[{\"GlobalId\":\"prior:item\"}]");
            File.WriteAllText(Path.Combine(root, "model.obj"), "mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
            File.WriteAllText(Path.Combine(root, "material.mtl"), "newmtl basic\n");
            variant = new AssetVariant { Id = "original", PrimaryPath = "model.obj", LocalPath = Path.Combine(root, "model.obj"), HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = Path.Combine(root, "material.mtl") });
            asset = new CatalogAsset { ProviderId = "fixture", AssetId = "model", Name = "Model", LicenseId = "unknown" };
        }

        [TearDown]
        public void TearDown()
        {
            AssetDatabase.DeleteAsset(destination);
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        private Task<StagedBundle> Stage() => BundleStager.StageAsync(ImportPlan.Create(variant), Path.Combine(root, "stage"), CancellationToken.None);

        [Test]
        public async Task RepeatImportsUseDistinctFoldersAndPreserveEarlierRecords()
        {
            string first;
            using (var stage = await Stage()) first = BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination);
            string second;
            using (var stage = await Stage()) second = BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination);
            Assert.That(first, Is.Not.EqualTo(second));
            Assert.That(AssetDatabase.LoadAssetAtPath<GameObject>(first), Is.Not.Null);
            Assert.That(AssetDatabase.LoadAssetAtPath<GameObject>(second), Is.Not.Null);
            Assert.That(File.Exists(Path.Combine(Path.GetDirectoryName(first), "material.mtl")), Is.True);
            Assert.That(File.ReadAllText(records), Does.Contain("prior:item").And.Contain(first).And.Contain(second).And.Contain("Sha256"));
        }

        [Test]
        public async Task CorruptRecordsFailBeforeCreatingAnyOutput()
        {
            File.WriteAllText(records, "corrupt");
            using (var stage = await Stage()) Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination));
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
            Assert.That(File.ReadAllText(records), Is.EqualTo("corrupt"));
        }

        [TestCase("copy")][TestCase("import")][TestCase("record")]
        public async Task HandledFailuresRemoveOnlyJobOutputs(string failure)
        {
            string before = File.ReadAllText(records);
            var hooks = new BundleCommitHooks();
            if (failure == "copy") hooks.BeforeCopy = path => { if (path.EndsWith("model.obj")) throw new IOException("copy failure"); };
            if (failure == "import") hooks.AfterImport = path => { throw new IOException("import failure"); };
            var store = new ImportRecordStore(records, failure == "record" ? (Action<string>)(path => { throw new IOException("record failure"); }) : null);
            using (var stage = await Stage()) Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, store, destination, hooks));
            Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
            Assert.That(File.ReadAllText(records), Is.EqualTo(before));
        }

        [Test]
        public async Task ChangedOutputIsPreservedAndResidualIsReported()
        {
            string changed = null;
            var hooks = new BundleCommitHooks { AfterImport = path => { changed = path; File.WriteAllText(path, "another writer"); throw new IOException("injected import failure"); } };
            using (var stage = await Stage())
            {
                var error = Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination, hooks));
                Assert.That(error.Message, Does.Contain("residual"));
            }
            Assert.That(File.ReadAllText(changed), Is.EqualTo("another writer"));
            Assert.That(File.ReadAllText(records), Does.Not.Contain("fixture:model"));
        }

        [Test]
        public async Task CleanupSharingFailurePreservesFileAndOriginalFailure()
        {
            FileStream locker = null;
            string lockedPath = null;
            try
            {
                var hooks = new BundleCommitHooks { AfterImport = path => { lockedPath = path; locker = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); throw new IOException("original import failure"); } };
                using (var stage = await Stage())
                {
                    var error = Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination, hooks));
                    Assert.That(error.Message, Does.Contain("residual").And.Contain(lockedPath));
                    Assert.That(error.InnerException.Message, Is.EqualTo("original import failure"));
                }
                Assert.That(File.Exists(lockedPath), Is.True);
                Assert.That(File.ReadAllText(records), Does.Not.Contain("fixture:model"));
            }
            finally { locker?.Dispose(); }
        }

        [Test]
        public async Task StagedMutationFailsBeforeCreatingOutput()
        {
            using (var stage = await Stage())
            {
                string original = File.ReadAllText(stage.Files[0].StagedPath);
                try
                {
                    File.WriteAllText(stage.Files[0].StagedPath, "changed");
                    Assert.Throws<InvalidDataException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination));
                    Assert.That(Directory.GetFileSystemEntries(destination), Is.Empty);
                }
                finally { File.WriteAllText(stage.Files[0].StagedPath, original); }
            }
        }

        [Test]
        public async Task LinkSwapIsNotDeletedThroughOrExplicitlyRefreshed()
        {
            string linked = null;
            string moved = null;
            string target = Path.Combine(root, "other");
            Directory.CreateDirectory(target);
            File.WriteAllText(Path.Combine(target, "keep.txt"), "unrelated bytes");
            try
            {
                var hooks = new BundleCommitHooks { AfterImport = path =>
                {
                    linked = Path.GetDirectoryName(path).Replace('\\', '/');
                    moved = linked + "_moved";
                    Directory.Move(linked, moved);
                    using (var process = Process.Start(new ProcessStartInfo("powershell.exe")
                    {
                        Arguments = "-NoProfile -NonInteractive -Command \"New-Item -ItemType Junction -Path '" + Path.GetFullPath(linked).Replace("'", "''") + "' -Target '" + target.Replace("'", "''") + "' | Out-Null\"",
                        UseShellExecute = false, CreateNoWindow = true
                    }))
                    {
                        Assert.That(process.WaitForExit(10000), Is.True);
                        Assert.That(process.ExitCode, Is.Zero);
                    }
                    Assert.That(File.GetAttributes(linked) & FileAttributes.ReparsePoint, Is.Not.Zero);
                    throw new IOException("link swap failure");
                } };
                using (var stage = await Stage())
                {
                    var error = Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination, hooks));
                    Assert.That(error.Message, Does.Contain("residual"));
                    Assert.That(error.InnerException.Message, Is.EqualTo("link swap failure"));
                }
                Assert.That(File.ReadAllText(Path.Combine(target, "keep.txt")), Is.EqualTo("unrelated bytes"));
                Assert.That(AssetDatabase.AssetPathToGUID(linked + "/keep.txt"), Is.Empty, "Recovery must not explicitly refresh a linked residual into the project.");
            }
            finally
            {
                if (linked != null && Directory.Exists(linked) && (File.GetAttributes(linked) & FileAttributes.ReparsePoint) != 0) Directory.Delete(linked);
                if (moved != null && Directory.Exists(moved) && !Directory.Exists(linked)) Directory.Move(moved, linked);
            }
        }

        [Test]
        public async Task MetadataCollisionIsNotClaimedAsGeneratedByThisJob()
        {
            string metadata = null;
            var hooks = new BundleCommitHooks
            {
                BeforeCopy = path =>
                {
                    if (metadata != null) return;
                    metadata = path + ".meta";
                    File.WriteAllText(metadata, "fileFormatVersion: 2\nguid: " + Guid.NewGuid().ToString("N") + "\nDefaultImporter:\n  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n");
                },
                AfterImport = path => { throw new IOException("injected import failure"); }
            };
            using (var stage = await Stage()) Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination, hooks));
            Assert.That(File.Exists(metadata), Is.True, "Preexisting metadata belongs to the other writer.");
            Assert.That(File.ReadAllText(records), Does.Not.Contain("fixture:model"));
        }

        [Test]
        public async Task UnexpectedOutputsArePreservedAndCannotBeReportedAsComplete()
        {
            string unexpected = null;
            var hooks = new BundleCommitHooks { AfterImport = path =>
            {
                unexpected = Path.Combine(Path.GetDirectoryName(path), "unowned.txt");
                File.WriteAllText(unexpected, "another writer");
            } };
            using (var stage = await Stage()) Assert.Throws<IOException>(() => BundleCommitter.Complete(stage, asset, variant, new ImportRecordStore(records), destination, hooks));
            Assert.That(File.ReadAllText(unexpected), Is.EqualTo("another writer"));
            Assert.That(File.ReadAllText(records), Does.Not.Contain("fixture:model"));
        }
    }
}
