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

        [TestCase("http://example.com/file.png")]
        [TestCase("https://user:pass@example.com/file.png")]
        [TestCase("file:///C:/file.png")]
        public void RemoteFilesMustUseExistingUrlPolicy(string url)
        {
            var variant = new AssetVariant { LocalPath = "C:/model.obj", PrimaryPath = "model.obj", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "file.png", DownloadUrl = url });
            Assert.Throws<InvalidOperationException>(() => ImportPlan.Create(variant));
        }

        [Test]
        public void FileMetadataIsFrozenInThePlan()
        {
            var variant = new AssetVariant { DownloadUrl = "https://example.com/model.obj", PrimaryPath = "model.obj", SizeBytes = 23, Md5 = "primary", HasDependencies = true };
            var companion = new ImportFile { RelativePath = "file.png", DownloadUrl = "https://example.com/file.png", SizeBytes = 42, Md5 = "companion" };
            variant.Dependencies.Add(companion);
            var plan = ImportPlan.Create(variant);
            companion.DownloadUrl = "https://example.com/other.png";
            companion.SizeBytes = 99;
            companion.Md5 = "changed";
            Assert.That(plan.Files[0].SizeBytes, Is.EqualTo(23));
            Assert.That(plan.Files[0].Md5, Is.EqualTo("primary"));
            Assert.That(plan.Files[1].DownloadUrl, Is.EqualTo("https://example.com/file.png"));
            Assert.That(plan.Files[1].SizeBytes, Is.EqualTo(42));
            Assert.That(plan.Files[1].Md5, Is.EqualTo("companion"));
        }

        [Test]
        public void DependencyMetadataRoundTripsWithoutChangingAssetIdentity()
        {
            var asset = new CatalogAsset { ProviderId = "provider", AssetId = "item" };
            var variant = new AssetVariant { Id = "original", PrimaryPath = "model.obj", DownloadUrl = "https://example.com/model.obj", SizeBytes = 11, Md5 = "0123456789abcdef0123456789abcdef", HasDependencies = true };
            variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", DownloadUrl = "https://example.com/texture.png", SizeBytes = 42, Md5 = "abcdef0123456789abcdef0123456789" });
            asset.Variants.Add(variant);
            var jsonConvert = Type.GetType("Newtonsoft.Json.JsonConvert, Newtonsoft.Json", true);
            var serialize = jsonConvert.GetMethod("SerializeObject", new[] { typeof(object) });
            var deserialize = jsonConvert.GetMethod("DeserializeObject", new[] { typeof(string), typeof(Type) });
            var json = (string)serialize.Invoke(null, new object[] { asset });
            var copy = (CatalogAsset)deserialize.Invoke(null, new object[] { json, typeof(CatalogAsset) });
            Assert.That(copy.GlobalId, Is.EqualTo("provider:item"));
            Assert.That(copy.Variants[0].Id, Is.EqualTo("original"));
            Assert.That(copy.Variants[0].PrimaryPath, Is.EqualTo("model.obj"));
            Assert.That(copy.Variants[0].SizeBytes, Is.EqualTo(11));
            Assert.That(copy.Variants[0].Dependencies[0].SizeBytes, Is.EqualTo(42));
            Assert.That(copy.Variants[0].Dependencies[0].Md5, Is.EqualTo("abcdef0123456789abcdef0123456789"));
        }
    }
}
