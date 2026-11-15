using System;
using NUnit.Framework;

namespace Example.AssetExplorer.Tests
{
    public sealed class ImportPlanTests
    {
        [TestCase("../escape.png")]
        [TestCase("/root.png")]
        [TestCase("C:drive.png")]
        [TestCase("dir/file.png:stream")]
        [TestCase("dir/CON.txt")]
        [TestCase("dir/name. ")]
        [TestCase("dir//file.png")]
        [TestCase("dir/COM¹.png")]
        [TestCase("dir/LPT².txt")]
        [TestCase("dir/NUL .txt")]
        public void UnsafePathsAreRejected(string path)
        {
            Assert.Throws<ArgumentException>(() => ImportPathPolicy.Validate(path));
        }

        [Test]
        public void PlanFreezesFilesAndDeduplicatesIdenticalDeclarations()
        {
            var variant = new AssetVariant { LocalPath = "C:/source/model.obj", HasDependencies = true, PrimaryPath = "model.obj" };
            variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = "C:/source/material.mtl" });
            variant.Dependencies.Add(new ImportFile { RelativePath = "material.mtl", LocalPath = "C:/source/material.mtl" });
            var plan = ImportPlan.Create(variant);
            variant.Dependencies[0].RelativePath = "changed.mtl";
            variant.Dependencies.Add(new ImportFile { RelativePath = "new.png", LocalPath = "C:/new.png" });
            Assert.That(plan.Files.Count, Is.EqualTo(2));
            Assert.That(plan.Files[1].RelativePath, Is.EqualTo("material.mtl"));
        }

        [TestCase("MODEL.obj")]
        [TestCase("model.obj/child.png")]
        public void CollidingPathsAreRejected(string path)
        {
            var variant = new AssetVariant { LocalPath = "C:/source/model.obj", HasDependencies = true, PrimaryPath = "model.obj" };
            variant.Dependencies.Add(new ImportFile { RelativePath = path, LocalPath = "C:/other.png" });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [Test]
        public void BareDependencyFlagIsUnresolved()
        {
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(new AssetVariant { LocalPath = "C:/model.obj", HasDependencies = true, PrimaryPath = "model.obj" }));
        }

        [Test]
        public void CompanionCannotAliasPrimaryEvenWithIdenticalSource()
        {
            var variant = new AssetVariant { LocalPath = "C:/model.obj", PrimaryPath = "model.obj", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "model.obj", LocalPath = "C:/model.obj" });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [Test]
        public void OldVariantJsonRetainsIdentityAndDefaults()
        {
            var variant = UnityEngine.JsonUtility.FromJson<AssetVariant>("{\"Id\":\"old\",\"LocalPath\":\"model.obj\",\"HasDependencies\":false}");
            Assert.That(variant.Id, Is.EqualTo("old"));
            Assert.That(variant.LocalPath, Is.EqualTo("model.obj"));
            Assert.That(variant.HasDependencies, Is.False);
        }

        [Test]
        public void StandaloneLocalFileDoesNotAcquireBundleSizeCap()
        {
            var variant = new AssetVariant { LocalPath = "C:/big.obj", PrimaryPath = "big.obj", SizeBytes = ImportPlan.MaxBundleBytes + 1 };
            Assert.That(ImportPlan.Create(variant).Files.Count, Is.EqualTo(1));
        }

        [Test]
        public void NonModelPrimaryCannotCarryCompanions()
        {
            var variant = new AssetVariant { LocalPath = "C:/image.png", PrimaryPath = "image.png", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "other.png", LocalPath = "C:/other.png" });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [Test]
        public void ExactBundleLimitsAreEnforced()
        {
            var variant = new AssetVariant { LocalPath = "C:/model.obj", PrimaryPath = "model.obj", HasDependencies = true, SizeBytes = ImportPlan.MaxBundleBytes };
            for (int i = 0; i < 63; i++) variant.Dependencies.Add(new ImportFile { RelativePath = "t" + i + ".png", LocalPath = "C:/t" + i + ".png", SizeBytes = 0 });
            Assert.That(ImportPlan.Create(variant).Files.Count, Is.EqualTo(64));
            variant.Dependencies.Add(new ImportFile { RelativePath = "extra.png", LocalPath = "C:/extra.png", SizeBytes = 0 });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
            variant.Dependencies.RemoveAt(63);
            variant.Dependencies[0].SizeBytes = 1;
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [TestCase(null, null)]
        [TestCase("C:/file.png", "https://example.com/file.png")]
        public void EveryFileRequiresExactlyOneSource(string local, string remote)
        {
            var variant = new AssetVariant { LocalPath = "C:/model.obj", PrimaryPath = "model.obj", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "file.png", LocalPath = local, DownloadUrl = remote });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }

        [TestCase("material.mtl", "model.fbx")]
        [TestCase("script.cs", "model.obj")]
        [TestCase("texture.png.meta", "model.obj")]
        public void UnsupportedCompanionsAreRejected(string companion, string primary)
        {
            var variant = new AssetVariant { LocalPath = "C:/" + primary, PrimaryPath = primary, HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = companion, LocalPath = "C:/" + companion });
            Assert.Throws<ArgumentException>(() => ImportPlan.Create(variant));
        }
    }
}
