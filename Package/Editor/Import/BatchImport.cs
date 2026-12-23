using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Example.AssetExplorer
{
    public enum BatchImportOutcome
    {
        Pending,
        Importing,
        Imported,
        Failed,
        Skipped,
        Cancelled
    }

    public sealed class BatchImportItem
    {
        public CatalogAsset Asset { get; }
        public List<AssetVariant> Variants { get; internal set; }
        public int VariantIndex { get; internal set; }
        public PreparedImport Prepared { get; internal set; }
        public string PreparationError { get; internal set; }
        public bool IsPreparing { get; internal set; }
        public bool IsResolved { get; internal set; }
        public bool Removed { get; internal set; }
        public string Reason { get; internal set; }
        public int FileCount { get; internal set; }
        public long KnownBytes { get; internal set; }
        public bool SizesUnknown { get; internal set; }
        public BatchImportOutcome Outcome { get; internal set; }
        public string Result { get; internal set; }
        public string ImportedPath { get; internal set; }
        internal CancellationTokenSource PrepareCts;
        internal int PrepareVersion;

        internal BatchImportItem(CatalogAsset asset)
        {
            Asset = asset ?? new CatalogAsset();
            Variants = new List<AssetVariant>(Asset.Variants ?? new List<AssetVariant>());
            VariantIndex = BatchImport.DefaultVariantIndex(Variants);
            Result = "";
        }

        public AssetVariant ChosenVariant =>
            VariantIndex >= 0 && VariantIndex < Variants.Count ? Variants[VariantIndex] : null;

        public bool IsBlocked => !string.IsNullOrEmpty(Reason);

        public bool CanRun => IsResolved && !IsPreparing && !IsBlocked && Prepared != null && Outcome == BatchImportOutcome.Pending;
    }

    public sealed class BatchImportSummary
    {
        public int Total;
        public int Imported;
        public int Failed;
        public int Skipped;
        public int Cancelled;

        public override string ToString()
        {
            return "Imported " + Imported + ", failed " + Failed + ", skipped " + Skipped + ", cancelled " + Cancelled + ".";
        }
    }

    // Batch import state and execution shared by the window and headless tests.
    public sealed class BatchImport
    {
        public const int MaxAssets = 50;
        private readonly List<BatchImportItem> items = new List<BatchImportItem>();

        public event Action<BatchImportItem> ItemChanged;
        public event Action StateChanged;

        public BatchImport(IEnumerable<CatalogAsset> assets)
        {
            if (assets == null) throw new ArgumentNullException(nameof(assets));
            foreach (var asset in assets)
            {
                if (asset != null) items.Add(new BatchImportItem(asset));
            }
        }

        public IReadOnlyList<BatchImportItem> Items => items;
        public int Count => items.Count;
        public bool ExceedsLimit => items.Count > MaxAssets;

        public string LimitMessage => ExceedsLimit
            ? items.Count + " assets selected. Batch import supports at most " + MaxAssets + " assets; remove " + (items.Count - MaxAssets) + " or more to continue."
            : null;

        public bool IsImporting { get; private set; }
        public bool IsCompleting { get; private set; }
        public bool HasRun { get; private set; }

        public int ImportableCount => items.Count(item => item.CanRun);

        public bool CanImport =>
            !ExceedsLimit && items.Count > 0 && !IsImporting && !HasRun &&
            items.Any(item => item.CanRun) &&
            items.All(item => item.IsResolved && !item.IsPreparing);

        public BatchImportSummary Summary
        {
            get
            {
                var summary = new BatchImportSummary { Total = items.Count };
                foreach (var item in items)
                {
                    switch (item.Outcome)
                    {
                        case BatchImportOutcome.Imported: summary.Imported++; break;
                        case BatchImportOutcome.Failed: summary.Failed++; break;
                        case BatchImportOutcome.Skipped: summary.Skipped++; break;
                        case BatchImportOutcome.Cancelled: summary.Cancelled++; break;
                    }
                }
                return summary;
            }
        }

        public static int DefaultVariantIndex(IList<AssetVariant> variants)
        {
            if (variants == null || variants.Count == 0) return -1;
            int index = -1;
            for (int i = 0; i < variants.Count; i++)
            {
                if (AssetImportService.GetImportBlockReason(variants[i]) == null)
                {
                    index = i;
                    break;
                }
            }
            return Math.Max(0, index);
        }

        public static string VariantText(AssetVariant variant)
        {
            return variant.Id + " (" + variant.Format + (variant.HasDependencies ? ", dependencies" : "") + ")";
        }

        public int IndexOf(BatchImportItem item) => items.IndexOf(item);

        public async Task PrepareAllAsync(
            Func<CatalogAsset, CancellationToken, Task<IReadOnlyList<AssetVariant>>> variantLoader,
            CancellationToken ct)
        {
            var snapshot = items.ToList();
            foreach (var item in snapshot)
            {
                ct.ThrowIfCancellationRequested();
                int index = items.IndexOf(item);
                if (index < 0 || item.Removed) continue;
                await PrepareItemAsync(index, variantLoader, ct);
                ct.ThrowIfCancellationRequested();
            }
        }

        public Task ChangeVariantAsync(
            int index,
            int variantIndex,
            Func<CatalogAsset, CancellationToken, Task<IReadOnlyList<AssetVariant>>> variantLoader,
            CancellationToken ct)
        {
            if (index < 0 || index >= items.Count) return Task.CompletedTask;
            return ChangeVariantAsync(items[index], variantIndex, variantLoader, ct);
        }

        public Task ChangeVariantAsync(
            BatchImportItem item,
            int variantIndex,
            Func<CatalogAsset, CancellationToken, Task<IReadOnlyList<AssetVariant>>> variantLoader,
            CancellationToken ct)
        {
            if (item == null || item.Removed || variantIndex < 0 || variantIndex >= item.Variants.Count) return Task.CompletedTask;
            int index = items.IndexOf(item);
            if (index < 0) return Task.CompletedTask;
            item.VariantIndex = variantIndex;
            return PrepareItemAsync(index, variantLoader, ct);
        }

        public async Task PrepareItemAsync(
            int index,
            Func<CatalogAsset, CancellationToken, Task<IReadOnlyList<AssetVariant>>> variantLoader,
            CancellationToken ct)
        {
            if (index < 0 || index >= items.Count) return;
            var item = items[index];
            if (item.Removed) return;
            int version = ++item.PrepareVersion;
            item.PrepareCts?.Cancel();
            var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            item.PrepareCts = cts;
            var token = cts.Token;
            item.IsPreparing = true;
            item.IsResolved = false;
            item.Prepared = null;
            item.PreparationError = null;
            item.Reason = null;
            item.FileCount = 0;
            item.KnownBytes = 0;
            item.SizesUnknown = false;
            NotifyItem(item);
            try
            {
                if (item.Variants.Count == 0 && variantLoader != null)
                {
                    try
                    {
                        var loaded = await variantLoader(item.Asset, token);
                        token.ThrowIfCancellationRequested();
                        if (version == item.PrepareVersion)
                        {
                            item.Variants = new List<AssetVariant>(loaded ?? Array.Empty<AssetVariant>());
                            item.VariantIndex = DefaultVariantIndex(item.Variants);
                        }
                    }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception ex)
                    {
                        if (version == item.PrepareVersion) item.PreparationError = "Variant lookup failed: " + ex.Message;
                    }
                }
                if (version == item.PrepareVersion && item.PreparationError == null && item.Variants.Count > 0)
                {
                    var chosen = item.ChosenVariant;
                    if (chosen == null) item.PreparationError = "Choose a download variant.";
                    else if (!string.IsNullOrEmpty(chosen.DependencyError)) item.PreparationError = chosen.DependencyError;
                    else if (chosen.HasDependencies && (chosen.Dependencies == null || chosen.Dependencies.Count == 0))
                        item.PreparationError = AssetImportService.GetImportBlockReason(chosen);
                    else
                    {
                        var result = await AssetImportService.PrepareAsync(item.Asset, chosen, token);
                        token.ThrowIfCancellationRequested();
                        if (version == item.PrepareVersion)
                        {
                            item.Prepared = result;
                            item.FileCount = result.Plan.Files.Count;
                            item.KnownBytes = result.Plan.Files.Sum(file => file.SizeBytes ?? 0);
                            item.SizesUnknown = result.Plan.Files.Any(file => !file.SizeBytes.HasValue);
                            item.Reason = AssetImportService.GetPreparedImportBlockReason(result);
                        }
                    }
                }
                if (version == item.PrepareVersion)
                {
                    if (item.Prepared == null)
                    {
                        if (item.Variants.Count == 0) item.Reason = item.PreparationError ?? "No download variants available.";
                        else if (item.PreparationError != null) item.Reason = item.PreparationError;
                        else item.Reason = item.Reason ?? "Prepare the selected file set first.";
                    }
                    item.IsResolved = true;
                }
            }
            catch (OperationCanceledException)
            {
                if (version == item.PrepareVersion && item.Prepared == null)
                    item.Reason = item.PreparationError ?? "Preparation canceled.";
                if (ct.IsCancellationRequested) throw;
            }
            catch (Exception ex)
            {
                if (version == item.PrepareVersion)
                {
                    item.PreparationError = "Preparation failed: " + ex.Message;
                    item.Reason = item.PreparationError;
                    item.IsResolved = true;
                }
            }
            finally
            {
                if (ReferenceEquals(item.PrepareCts, cts)) item.PrepareCts = null;
                cts.Dispose();
                if (version == item.PrepareVersion)
                {
                    item.IsPreparing = false;
                    NotifyItem(item);
                }
            }
        }

        public BatchImportItem RemoveAt(int index)
        {
            if (index < 0 || index >= items.Count) return null;
            var item = items[index];
            item.Removed = true;
            item.PrepareVersion++;
            item.PrepareCts?.Cancel();
            item.PrepareCts?.Dispose();
            item.PrepareCts = null;
            items.RemoveAt(index);
            StateChanged?.Invoke();
            return item;
        }

        public async Task<BatchImportSummary> ImportAsync(
            string destination,
            ImportRecordStore store,
            CancellationToken ct,
            Action<BatchImportItem, BundleStageProgress> progress = null)
        {
            if (ExceedsLimit) throw new InvalidOperationException(LimitMessage);
            if (IsImporting) throw new InvalidOperationException("Batch import is already running.");
            if (store == null) throw new ArgumentNullException(nameof(store));
            IsImporting = true;
            HasRun = true;
            StateChanged?.Invoke();
            try
            {
                for (int index = 0; index < items.Count; index++)
                {
                    var item = items[index];
                    if (item.Removed || item.Outcome != BatchImportOutcome.Pending) continue;
                    if (!string.IsNullOrEmpty(item.Reason))
                    {
                        item.Outcome = BatchImportOutcome.Skipped;
                        item.Result = "Skipped: " + item.Reason;
                        NotifyItem(item);
                        continue;
                    }
                    var prepared = item.Prepared;
                    if (prepared == null)
                    {
                        item.Outcome = BatchImportOutcome.Skipped;
                        item.Result = "Skipped: " + (item.Reason ?? "Prepare the selected file set first.");
                        NotifyItem(item);
                        continue;
                    }
                    string blockReason = AssetImportService.GetPreparedImportBlockReason(prepared);
                    if (blockReason != null)
                    {
                        item.Outcome = BatchImportOutcome.Skipped;
                        item.Reason = blockReason;
                        item.Result = "Skipped: " + blockReason;
                        NotifyItem(item);
                        continue;
                    }
                    if (ct.IsCancellationRequested)
                    {
                        item.Outcome = BatchImportOutcome.Cancelled;
                        item.Result = "Cancelled before import.";
                        NotifyItem(item);
                        continue;
                    }
                    item.Outcome = BatchImportOutcome.Importing;
                    item.Result = "Staging...";
                    NotifyItem(item);
                    StagedAsset staged = null;
                    try
                    {
                        IProgress<BundleStageProgress> sink = progress == null ? null :
                            new Progress<BundleStageProgress>(value => progress(item, value));
                        staged = await AssetImportService.StagePreparedAsync(prepared, ct, sink);
                        ct.ThrowIfCancellationRequested();
                        IsCompleting = true;
                        item.Result = "Completing import (cannot cancel)...";
                        NotifyItem(item);
                        StateChanged?.Invoke();
                        try
                        {
                            string imported = AssetImportService.CompleteImport(staged, destination, store);
                            item.ImportedPath = imported;
                            item.Outcome = BatchImportOutcome.Imported;
                            item.Result = "Imported " + item.FileCount + (item.FileCount == 1 ? " file: " : " files: ") + imported;
                        }
                        finally
                        {
                            IsCompleting = false;
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        item.Outcome = BatchImportOutcome.Cancelled;
                        item.Result = "Import canceled.";
                    }
                    catch (Exception ex)
                    {
                        item.Outcome = BatchImportOutcome.Failed;
                        item.Result = "Import failed: " + ex.Message;
                    }
                    finally
                    {
                        try { staged?.Dispose(); }
                        catch (Exception cleanup)
                        {
                            if (item.Outcome == BatchImportOutcome.Imported)
                                item.Result = "Import was published, but staging cleanup left residuals: " + cleanup.Message;
                            else if (item.Outcome == BatchImportOutcome.Failed || item.Outcome == BatchImportOutcome.Cancelled)
                                item.Result += " Staging cleanup: " + cleanup.Message;
                        }
                        NotifyItem(item);
                        StateChanged?.Invoke();
                    }
                }
            }
            finally
            {
                IsImporting = false;
                IsCompleting = false;
                StateChanged?.Invoke();
            }
            return Summary;
        }

        private void NotifyItem(BatchImportItem item)
        {
            ItemChanged?.Invoke(item);
        }
    }
}
