using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace Example.AssetExplorer.Tests
{
    public sealed class SelectedAssetImportTests
    {
        private AssetExplorerWindow window;
        private string sourcePath;
        private ScrollView details;
        private Label status;

        [SetUp]
        public void SetUp()
        {
            sourcePath = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".obj");
            File.WriteAllText(sourcePath, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
            window = ScriptableObject.CreateInstance<AssetExplorerWindow>();
            details = new ScrollView();
            status = new Label();
            SetField("detailPane", details);
            SetField("statusLabel", status);
        }

        [TearDown]
        public void TearDown()
        {
            UnityEngine.Object.DestroyImmediate(window);
            if (File.Exists(sourcePath)) File.Delete(sourcePath);
        }

        [Test]
        public async Task ImportControlsPrecedeAnnotationsAndSelectKnownVariant()
        {
            Select(Asset(new AssetVariant { Id = "original", LocalPath = sourcePath, Format = "obj" }));
            var import = details.Q<Button>("importSelectedAsset");
            Assert.That(import, Is.Not.Null, "The primary import action must be easy to find.");
            await WaitForReady();
            Assert.That(import.enabledSelf, Is.True);
            Assert.That(details.Q<DropdownField>("importVariant").index, Is.EqualTo(0));
            var children = details.contentContainer.Children().ToList();
            Assert.That(children.IndexOf(import.parent), Is.LessThan(children.FindIndex(e => e is Toggle)));
        }

        [Test]
        public async Task SelectingAssetLoadsMissingVariantsWithoutAnotherClick()
        {
            var provider = new DeferredProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            SetField("service", service);
            Select(Asset());
            Assert.That(provider.Requested, Is.True);
            Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.False);
            provider.Result.SetResult(new[] { new AssetVariant { Id = "original", LocalPath = sourcePath } });
            await WaitForReady();
            Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.True);
        }

        [Test]
        public async Task ChangingSelectionCancelsVariantLookupAndIgnoresLateResult()
        {
            var provider = new DeferredProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            SetField("service", service);
            Select(Asset());
            Select(null);
            Assert.That(provider.Token.IsCancellationRequested, Is.True);
            provider.Result.SetResult(new[] { new AssetVariant { Id = "late", LocalPath = sourcePath } });
            await Task.Yield();
            Assert.That(details.Q<DropdownField>("importVariant"), Is.Null);
            Assert.That(status.text, Does.Not.Contain("Loaded"));
        }

        [Test]
        public void DependentVariantDisablesImportWithReason()
        {
            Select(Asset(new AssetVariant { Id = "bundle", LocalPath = sourcePath, HasDependencies = true }));
            Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.False);
            Assert.That(details.Q<Label>("importStatus").text, Does.Contain("companion"));
        }

        [Test]
        public async Task LegacyCallsRejectCompanionsAndMissingLocalSetStaysBlocked()
        {
            var variant = new AssetVariant { LocalPath = sourcePath };
            variant.Dependencies.Add(new ImportFile { RelativePath = "texture.png", LocalPath = "C:/texture.png" });
            Assert.That(AssetImportService.GetImportBlockReason(variant), Does.Contain("companion"));
            Select(Asset(variant));
            for (int i = 0; i < 200 && details.Q<Label>("importStatus").text.Contains("Resolving"); i++) await Task.Delay(10);
            Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.False);
        }

        private async Task WaitForReady()
        {
            for (int i = 0; i < 200 && !details.Q<Button>("importSelectedAsset").enabledSelf; i++) await Task.Delay(10);
        }

        [Test]
        public void ChoosingBlockedVariantDisablesImportImmediately()
        {
            Select(Asset(
                new AssetVariant { Id = "original", LocalPath = sourcePath },
                new AssetVariant { Id = "bundle", LocalPath = sourcePath, HasDependencies = true }));
            var host = ScriptableObject.CreateInstance<TestPanelWindow>();
            try
            {
                host.ShowUtility();
                host.rootVisualElement.Add(details);
                details.Q<DropdownField>("importVariant").index = 1;
                Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.False);
                Assert.That(details.Q<Label>("importStatus").text, Does.Contain("companion"));
            }
            finally { host.Close(); }
        }

        [Test]
        public async Task ClosingWindowCancelsLookupAndIgnoresLateFailure()
        {
            var provider = new DeferredProvider();
            var service = new CatalogService();
            service.Providers.Add(provider);
            SetField("service", service);
            Select(Asset());
            UnityEngine.Object.DestroyImmediate(window);
            Assert.That(provider.Token.IsCancellationRequested, Is.True);
            provider.Result.SetException(new IOException("Late provider failure"));
            await Task.Yield();
            Assert.That(status.text, Is.Empty);
        }

        [Test]
        public void PreCanceledLocalStagingDoesNotProduceAnImport()
        {
            var variant = new AssetVariant { Id = "original", LocalPath = sourcePath };
            Assert.CatchAsync<OperationCanceledException>(async () =>
                await AssetImportService.StageAsync(Asset(variant), variant, new CancellationToken(true)));
        }

        [Test]
        public async Task LocalStagingHashesBytesAndPreservesOriginalFile()
        {
            var variant = new AssetVariant { Id = "original", LocalPath = sourcePath };
            using (var staged = await AssetImportService.StageAsync(Asset(variant), variant, CancellationToken.None))
            using (var hash = System.Security.Cryptography.SHA256.Create())
            {
                var expected = BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(sourcePath)))
                    .Replace("-", "").ToLowerInvariant();
                Assert.That(staged.Sha256, Is.EqualTo(expected));
                Assert.That(staged.IsTemporary, Is.False);
            }
            Assert.That(File.Exists(sourcePath), Is.True);
        }

        [TestCase(".zip")]
        [TestCase(".cs")]
        [TestCase(".prefab")]
        [TestCase(".hdr")]
        public void UnsupportedVariantCannotBeImported(string extension)
        {
            var variant = new AssetVariant { LocalPath = "fixture" + extension };
            Assert.That(AssetImportService.GetImportBlockReason(variant), Does.Contain("not supported"));
            Assert.ThrowsAsync<NotSupportedException>(async () =>
                await AssetImportService.StageAsync(Asset(variant), variant, CancellationToken.None));
        }

        [Test]
        public void RemoteDisabledVariantExplainsHowToEnableImports()
        {
            bool previous = ExplorerSettings.instance.AllowRemoteImports;
            try
            {
                ExplorerSettings.instance.AllowRemoteImports = false;
                Select(Asset(new AssetVariant { Id = "remote", DownloadUrl = "https://example.com/model.obj" }));
                Assert.That(details.Q<Button>("importSelectedAsset").enabledSelf, Is.False);
                Assert.That(details.Q<Label>("importStatus").text, Does.Contain("Remote imports disabled"));
            }
            finally { ExplorerSettings.instance.AllowRemoteImports = previous; }
        }

        [Test]
        public void InvalidDestinationAlsoRemovesTemporaryStagingFile()
        {
            var staged = new StagedAsset
            {
                Asset = Asset(), Variant = new AssetVariant(), FilePath = sourcePath, IsTemporary = true
            };
            Assert.Throws<ArgumentException>(() => AssetImportService.CompleteImport(staged, "../outside"));
            Assert.That(File.Exists(sourcePath), Is.False);
        }

        private CatalogAsset Asset(params AssetVariant[] variants) => new CatalogAsset
        {
            ProviderId = "fixture", AssetId = "selected-import", Name = "Import fixture",
            Variants = variants.ToList()
        };

        private void Select(CatalogAsset asset)
        {
            SetField("selected", asset);
            typeof(AssetExplorerWindow).GetMethod("BuildDetails", BindingFlags.Instance | BindingFlags.NonPublic)
                .Invoke(window, null);
        }

        private void SetField(string name, object value) => typeof(AssetExplorerWindow)
            .GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).SetValue(window, value);

        private sealed class TestPanelWindow : EditorWindow { }

        private sealed class DeferredProvider : IAssetCatalogProvider
        {
            public string Id => "fixture";
            public string DisplayName => "Fixture";
            public bool Requested;
            public CancellationToken Token;
            public readonly TaskCompletionSource<IReadOnlyList<AssetVariant>> Result =
                new TaskCompletionSource<IReadOnlyList<AssetVariant>>();

            public Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct)
            {
                Requested = true;
                Token = ct;
                return Result.Task;
            }

            public Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct)
                => throw new NotSupportedException();
            public Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct)
                => throw new NotSupportedException();
        }
    }
}
