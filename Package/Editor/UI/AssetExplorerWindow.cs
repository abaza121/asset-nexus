using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace Example.AssetExplorer
{
    public sealed class AssetExplorerWindow : EditorWindow
    {
        private CatalogService service;
        private List<CatalogAsset> assets = new List<CatalogAsset>();
        private List<CatalogAsset> fetchedAssets = new List<CatalogAsset>();
        private CancellationTokenSource searchCts;
        private CancellationTokenSource detailsCts;
        private readonly List<Texture2D> previewTextures = new List<Texture2D>();
        private const float DetailedItemHeight = 53;
        private const float CompactItemHeight = 30;
        private const string CurationScopeLabel = "Fetched results only (max 250)";
        private const string CurationScopeTooltip = "Filters only the assets fetched by the last search (up to 250). It does not search or filter every asset in the providers.";
        private const string CompactViewTooltip = "Toggle between detailed list rows and compact cards; virtualization and selection are preserved.";
        private static readonly string[] SortChoices = { "Name", "Type", "Provider" };
        private ListView browser;
        private VisualElement detailPane;
        private DropdownField providerFilter;
        private DropdownField curationFilter;
        private DropdownField sortField;
        private Toggle compactViewToggle;
        private TextField queryField;
        private Label statusLabel;
        private CatalogAsset selected;
        private readonly List<CatalogAsset> selectedAssets = new List<CatalogAsset>();
        private int selectionAnchorIndex = -1;
        private int selectionFocusIndex = -1;
        private List<string> rememberedSelection = new List<string>();
        private Button searchButton;
        private Button refreshButton;
        private Button applySettingsButton;
        private Label batchHeaderLabel;
        private Label batchLimitLabel;
        private BatchImport currentBatch;
        private CancellationTokenSource batchCts;
        private Action<BatchImportItem> batchItemHandler;
        private Action batchStateHandler;
        private Dictionary<BatchImportItem, BatchRowControls> batchRows;
        private Label batchStatusLabel;
        private Label batchSummaryLabel;
        private Button batchImportButton;
        private Button batchCancelButton;
        private bool suppressBatchCallbacks;
        private bool browserFocusCallbacksRegistered;
        private bool compactView;
        private bool suppressSelectionNotifications;

        private sealed class BatchRowControls
        {
            public BatchImportItem Item;
            public VisualElement Root;
            public DropdownField Variant;
            public Label Files;
            public Label Reason;
            public Button Remove;
        }
        private string importDestination = "Assets/ImportedCatalog";
        private ImportRecordStore importRecordStore;

        [MenuItem("Window/Asset Explorer")]
        public static void ShowWindow()
        {
            var window = GetWindow<AssetExplorerWindow>("Asset Explorer");
            window.minSize = new Vector2(650, 400);
        }

        private void OnDisable()
        {
            CancelBatch();
            searchCts?.Cancel();
            searchCts?.Dispose();
            searchCts = null;
            detailsCts?.Cancel();
            detailsCts?.Dispose();
            detailsCts = null;
            foreach (var texture in previewTextures) if (texture) DestroyImmediate(texture);
            previewTextures.Clear();
        }

        public void CreateGUI()
        {
            detailsCts?.Cancel();
            service = service ?? CatalogService.CreateConfigured();
            var root = rootVisualElement;
            root.Clear();
            root.style.flexDirection = FlexDirection.Column;

            var header = new VisualElement { style = { flexDirection = FlexDirection.Row, paddingLeft = 8, paddingRight = 8, paddingTop = 8, paddingBottom = 8 } };
            queryField = new TextField { value = "" };
            queryField.style.flexGrow = 1;
            queryField.tooltip = "Search names, descriptions and provider tags";
            queryField.RegisterValueChangedCallback(_ => { /* Click Search to avoid remote requests every keystroke. */ });
            header.Add(queryField);
            providerFilter = new DropdownField { style = { width = 175, marginLeft = 6 } };
            header.Add(providerFilter);
            searchButton = new Button(() => { _ = RefreshAsync(false); }) { text = "Search" };
            header.Add(searchButton);
            refreshButton = new Button(() => { _ = RefreshAsync(true); })
            {
                text = "Refresh",
                name = "refreshCatalog",
                tooltip = "Bypass provider caches and fetch fresh catalog data"
            };
            header.Add(refreshButton);
            root.Add(header);

            root.Add(CreateToolbar());

            var settings = new Foldout { text = "Provider settings", value = false };
            settings.style.marginLeft = 8;
            settings.style.marginRight = 8;
            var localFolder = new TextField("Local folder") { value = ExplorerSettings.instance.LocalFolder };
            localFolder.tooltip = "Empty means this project's Assets folder";
            settings.Add(localFolder);
            var manifests = new TextField("Hosted URLs") { value = ExplorerSettings.instance.HostedManifestUrl, multiline = true };
            manifests.tooltip = "One HTTPS catalog manifest URL per line (HTTP only for localhost)";
            settings.Add(manifests);
            var allowRemote = new Toggle("Enable remote file imports") { value = ExplorerSettings.instance.AllowRemoteImports };
            settings.Add(allowRemote);
            var blenderPath = new TextField("Blender executable (blank = auto-detect)")
            {
                value = ExplorerSettings.instance.BlenderExecutablePath,
                name = "blenderExecutablePath"
            };
            blenderPath.tooltip = "Absolute path to blender.exe. Leave blank to detect an installed Blender 4.2 through 5.x.";
            settings.Add(blenderPath);
            var blenderStatus = new Label(BlenderToolchain.Describe(BlenderToolchain.GetStatus())) { name = "blenderStatus" };
            blenderStatus.style.whiteSpace = WhiteSpace.Normal;
            settings.Add(blenderStatus);
            applySettingsButton = new Button(() =>
            {
                var config = ExplorerSettings.instance;
                config.LocalFolder = localFolder.value.Trim();
                config.HostedManifestUrl = manifests.value.Trim();
                config.AllowRemoteImports = allowRemote.value;
                config.BlenderExecutablePath = blenderPath.value.Trim();
                config.Persist();
                BlenderToolchain.InvalidateStatusCache();
                blenderStatus.text = BlenderToolchain.Describe(BlenderToolchain.GetStatus());
                try { service = CatalogService.CreateConfigured(); RebuildProviderDropdown(); _ = RefreshAsync(false); }
                catch (Exception ex) { EditorUtility.DisplayDialog("Invalid provider settings", ex.Message, "OK"); }
            }) { text = "Apply provider settings" };
            settings.Add(applySettingsButton);
            root.Add(settings);

            var content = new VisualElement { style = { flexDirection = FlexDirection.Row, flexGrow = 1 } };
            root.Add(content);
            browser = new ListView
            {
                fixedItemHeight = compactView ? CompactItemHeight : DetailedItemHeight,
                selectionType = SelectionType.Multiple,
                style = { flexGrow = 1, minWidth = 225 }
            };
            ConfigureBrowser();
            browser.RegisterCallback<KeyDownEvent>(OnBrowserKeyDown, TrickleDown.TrickleDown);
            browser.selectedIndicesChanged += indices =>
            {
                if (suppressSelectionNotifications || this == null || browser == null) return;
                ApplyBrowserSelection(indices);
            };
            content.Add(browser);

            var detailScroll = new ScrollView { style = { flexGrow = 1, minWidth = 270, paddingLeft = 10, paddingRight = 10 } };
            detailPane = detailScroll;
            detailScroll.RegisterCallback<FocusInEvent>(evt =>
            {
                if (this == null || detailPane == null) return;
                if (evt.target is VisualElement target) detailScroll.ScrollTo(target);
            }, TrickleDown.NoTrickleDown);
            content.Add(detailPane);
            statusLabel = new Label("Ready") { style = { paddingLeft = 8, paddingBottom = 5 } };
            root.Add(statusLabel);
            RebuildProviderDropdown();
            RebuildCurationFilter();
            BuildDetails();
            _ = RefreshAsync(false);
        }

        private VisualElement CreateToolbar()
        {
            var toolbar = new VisualElement
            {
                style =
                {
                    flexDirection = FlexDirection.Row,
                    flexWrap = Wrap.Wrap,
                    alignItems = Align.Center,
                    paddingLeft = 8,
                    paddingRight = 8,
                    paddingBottom = 4
                }
            };
            var curationCaption = new Label(CurationScopeLabel)
            {
                name = "curationScopeLabel",
                tooltip = CurationScopeTooltip,
                style = { marginRight = 4, flexShrink = 1, whiteSpace = WhiteSpace.Normal }
            };
            toolbar.Add(curationCaption);
            curationFilter = new DropdownField
            {
                style = { width = 165 },
                tooltip = CurationScopeTooltip,
                name = "curationFilter"
            };
            curationFilter.RegisterValueChangedCallback(_ => ApplyCurationFilter());
            toolbar.Add(curationFilter);
            toolbar.Add(new Label("Sort") { style = { marginLeft = 12, marginRight = 4 } });
            sortField = new DropdownField
            {
                choices = new List<string>(SortChoices),
                index = 0,
                style = { width = 100 },
                name = "sortField",
                tooltip = "Sort the fetched results before applying curation filtering"
            };
            sortField.RegisterValueChangedCallback(_ => ApplyCurationFilter());
            toolbar.Add(sortField);
            compactViewToggle = new Toggle("Compact cards")
            {
                value = compactView,
                name = "compactViewToggle",
                tooltip = CompactViewTooltip,
                style = { marginLeft = 12 }
            };
            compactViewToggle.RegisterValueChangedCallback(change => ApplyViewMode(change.newValue));
            toolbar.Add(compactViewToggle);
            return toolbar;
        }

        private void RebuildProviderDropdown()
        {
            providerFilter.choices = new List<string> { "All providers" };
            providerFilter.choices.AddRange(service.Providers.Select(x => x.DisplayName + " [" + x.Id + "]"));
            providerFilter.value = "All providers";
        }

        private void RebuildCurationFilter()
        {
            string previous = curationFilter.value;
            var choices = new List<string> { "All assets", "Favorites" };
            choices.AddRange(AnnotationStore.Current.Collections.Select(c => "Collection: " + c.Name));
            curationFilter.choices = choices;
            curationFilter.SetValueWithoutNotify(choices.Contains(previous) ? previous : "All assets");
        }

        private void ConfigureBrowser()
        {
            if (browser == null) return;
            browser.fixedItemHeight = compactView ? CompactItemHeight : DetailedItemHeight;
            browser.makeItem = () =>
            {
                var row = new VisualElement
                {
                    style =
                    {
                        paddingLeft = 8,
                        paddingTop = compactView ? 2 : 4,
                        paddingRight = compactView ? 8 : 0,
                        flexDirection = compactView ? FlexDirection.Row : FlexDirection.Column,
                        alignItems = compactView ? Align.Center : Align.Stretch
                    }
                };
                row.Add(new Label { name = "name", style = { unityFontStyleAndWeight = FontStyle.Bold } });
                var provider = new Label { name = "provider" };
                if (compactView)
                {
                    provider.style.marginLeft = 8;
                    provider.style.flexGrow = 1;
                    provider.style.flexShrink = 1;
                    provider.style.unityTextAlign = TextAnchor.MiddleLeft;
                    provider.style.overflow = Overflow.Hidden;
                    provider.style.textOverflow = TextOverflow.Ellipsis;
                }
                row.Add(provider);
                return row;
            };
            browser.bindItem = (row, i) =>
            {
                if (this == null || row == null || i < 0 || i >= assets.Count) return;
                var item = assets[i];
                var name = row.Q<Label>("name");
                var provider = row.Q<Label>("provider");
                if (name != null) name.text = item.Name;
                if (provider != null)
                    provider.text = item.ProviderId + "  •  " + item.AssetType + "  •  " + item.LicenseId;
                ApplyRowSelectionStyle(row, name, provider, item);
            };
            if (!browserFocusCallbacksRegistered)
            {
                browserFocusCallbacksRegistered = true;
                browser.RegisterCallback<FocusInEvent>(_ => { if (this != null && browser != null) ApplyBrowserFocus(true); }, TrickleDown.NoTrickleDown);
                browser.RegisterCallback<FocusOutEvent>(_ => { if (this != null && browser != null) ApplyBrowserFocus(false); }, TrickleDown.NoTrickleDown);
            }
        }

        private bool IsSelectedAsset(CatalogAsset item)
        {
            if (item == null) return false;
            if (selectedAssets.Count > 0) return selectedAssets.Any(asset => asset.GlobalId == item.GlobalId);
            return selected != null && selected.GlobalId == item.GlobalId;
        }

        internal static void GetSelectedRowColors(bool dark, out Color background, out Color name, out Color secondary, out Color accent)
        {
            // A single high-contrast selection palette works in both Editor skins: Unity's
            // focused-row style forces white text, so the background and both text colours are
            // chosen together rather than inheriting a theme text colour.
            background = new Color32(31, 78, 121, 255);
            name = Color.white;
            secondary = new Color32(217, 230, 242, 255);
            accent = new Color32(154, 208, 255, 255);
        }

        private void ApplyRowSelectionStyle(VisualElement row, Label name, Label provider, CatalogAsset item)
        {
            if (row == null) return;
            bool selected = IsSelectedAsset(item);
            if (selected)
            {
                GetSelectedRowColors(EditorGUIUtility.isProSkin, out Color background, out Color nameColor, out Color secondary, out Color accent);
                row.style.backgroundColor = background;
                row.style.borderLeftWidth = 4;
                row.style.borderLeftColor = accent;
                if (name != null) name.style.color = nameColor;
                if (provider != null) provider.style.color = secondary;
            }
            else
            {
                row.style.backgroundColor = new StyleColor(StyleKeyword.Null);
                row.style.borderLeftWidth = 0;
                row.style.borderLeftColor = new StyleColor(StyleKeyword.Null);
                if (name != null) name.style.color = new StyleColor(StyleKeyword.Null);
                if (provider != null) provider.style.color = new StyleColor(StyleKeyword.Null);
            }
        }

        private void RefreshBrowserRows()
        {
            if (browser != null) browser.RefreshItems();
        }

        private void ApplyBrowserFocus(bool focused)
        {
            if (browser == null) return;
            bool dark = EditorGUIUtility.isProSkin;
            Color color = dark ? new Color32(104, 178, 255, 255) : new Color32(32, 102, 178, 255);
            float width = focused ? 2 : 0;
            browser.style.borderTopWidth = width;
            browser.style.borderBottomWidth = width;
            browser.style.borderLeftWidth = width;
            browser.style.borderRightWidth = width;
            browser.style.borderTopColor = focused ? color : new StyleColor(StyleKeyword.Null);
            browser.style.borderBottomColor = focused ? color : new StyleColor(StyleKeyword.Null);
            browser.style.borderLeftColor = focused ? color : new StyleColor(StyleKeyword.Null);
            browser.style.borderRightColor = focused ? color : new StyleColor(StyleKeyword.Null);
            RefreshBrowserRows();
        }

        private void ApplyViewMode(bool compact)
        {
            compactView = compact;
            if (compactViewToggle != null && compactViewToggle.value != compact)
                compactViewToggle.SetValueWithoutNotify(compact);
            var keepIds = CurrentSelectedIds();
            ConfigureBrowser();
            if (browser != null) browser.Rebuild();
            RestoreSelection(keepIds);
        }

        private void ApplyCurationFilter() => ApplyCurationFilterAndRestore(CurrentSelectedIds());

        private void ApplyCurationFilterAndRestore(IEnumerable<string> keepIds)
        {
            if (browser == null || curationFilter == null || this == null) return;
            var store = AnnotationStore.Current;
            var filtered = FilterFetchedAssets(
                fetchedAssets,
                curationFilter.value,
                id => store.Get(id).Favorite,
                name => store.Collections.FirstOrDefault(c => string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase)));
            int sortMode = sortField == null ? 0 : Math.Max(0, sortField.index);
            assets = SortAssets(filtered, sortMode);
            browser.itemsSource = assets;
            browser.Rebuild();
            RestoreSelection(keepIds);
        }

        private List<string> CurrentSelectedIds()
        {
            if (selectedAssets.Count > 0) return selectedAssets.Select(asset => asset.GlobalId).ToList();
            if (selected != null) return new List<string> { selected.GlobalId };
            return new List<string>();
        }

        private List<int> CurrentSelectedIndices()
        {
            var indices = new List<int>();
            if (assets == null) return indices;
            if (selectedAssets.Count > 0)
            {
                for (int i = 0; i < assets.Count; i++)
                    if (selectedAssets.Any(asset => ReferenceEquals(asset, assets[i]) || asset.GlobalId == assets[i].GlobalId)) indices.Add(i);
                return indices;
            }
            if (selected != null)
            {
                for (int i = 0; i < assets.Count; i++)
                    if (ReferenceEquals(selected, assets[i]) || selected.GlobalId == assets[i].GlobalId) { indices.Add(i); break; }
            }
            return indices;
        }

        private void ApplyBrowserSelection(IEnumerable<int> indices)
        {
            var sorted = NormalizeSelection(indices);
            UpdateSelectionAnchorAndFocus(sorted);
            ApplySelectedIndices(sorted);
        }

        private List<int> NormalizeSelection(IEnumerable<int> indices)
        {
            return (indices ?? Enumerable.Empty<int>())
                .Where(index => index >= 0 && index < assets.Count)
                .Distinct()
                .OrderBy(index => index)
                .ToList();
        }

        private void UpdateSelectionAnchorAndFocus(List<int> sorted)
        {
            if (sorted.Count == 0)
            {
                selectionAnchorIndex = -1;
                selectionFocusIndex = -1;
                return;
            }
            if (sorted.Count == 1)
            {
                selectionAnchorIndex = sorted[0];
                selectionFocusIndex = sorted[0];
                return;
            }
            var previous = CurrentSelectedIndices();
            bool contiguous = sorted[sorted.Count - 1] - sorted[0] + 1 == sorted.Count;
            if (!contiguous)
            {
                var added = sorted.Where(index => !previous.Contains(index)).ToList();
                var removed = previous.Where(index => !sorted.Contains(index)).ToList();
                int focus = added.Count == 1 ? added[0] : removed.Count == 1 ? removed[0] : sorted[0];
                selectionAnchorIndex = focus;
                selectionFocusIndex = focus;
                return;
            }
            int low = sorted[0], high = sorted[sorted.Count - 1];
            if (previous.Count == 0)
            {
                selectionAnchorIndex = low;
                selectionFocusIndex = high;
                return;
            }
            if (previous.Count == 1)
            {
                int old = previous[0];
                if (old >= low && old <= high)
                {
                    selectionAnchorIndex = old;
                    selectionFocusIndex = old == low ? high : low;
                }
                else
                {
                    selectionAnchorIndex = low;
                    selectionFocusIndex = high;
                }
                return;
            }
            int previousLow = previous.Min(), previousHigh = previous.Max();
            if (selectionAnchorIndex < low || selectionAnchorIndex > high) selectionAnchorIndex = low;
            if (high > previousHigh) selectionFocusIndex = high;
            else if (low < previousLow) selectionFocusIndex = low;
            else if (high < previousHigh) selectionFocusIndex = high;
            else if (low > previousLow) selectionFocusIndex = low;
            else if (selectionFocusIndex < low || selectionFocusIndex > high) selectionFocusIndex = high;
        }

        private void ApplySelectedIndices(List<int> sorted)
        {
            selectedAssets.Clear();
            foreach (int index in sorted) selectedAssets.Add(assets[index]);
            selected = selectedAssets.Count > 0 ? selectedAssets[0] : null;
            rememberedSelection = selectedAssets.Select(asset => asset.GlobalId).ToList();
            RefreshBrowserRows();
            BuildDetails();
        }

        private int keyboardSelectionVersion;

        private void SetBrowserSelection(List<int> range)
        {
            suppressSelectionNotifications = true;
            try
            {
                if (range.Count > 0) browser.SetSelection(range);
                else browser.ClearSelection();
            }
            finally
            {
                suppressSelectionNotifications = false;
            }
            ApplySelectedIndices(range);
        }

        private void OnBrowserKeyDown(KeyDownEvent evt)
        {
            if (browser == null || assets == null || assets.Count == 0) return;
            bool ctrl = evt.ctrlKey || evt.commandKey;
            if (ctrl && evt.keyCode == KeyCode.A)
            {
                var all = Enumerable.Range(0, assets.Count).ToList();
                selectionAnchorIndex = 0;
                selectionFocusIndex = assets.Count - 1;
                keyboardSelectionVersion++;
                SetBrowserSelection(all);
                evt.StopPropagation();
                evt.StopImmediatePropagation();
                return;
            }
            if (evt.shiftKey && (evt.keyCode == KeyCode.UpArrow || evt.keyCode == KeyCode.DownArrow))
            {
                var current = CurrentSelectedIndices();
                if (selectionAnchorIndex < 0 || selectionAnchorIndex >= assets.Count)
                    selectionAnchorIndex = current.Count > 0 ? current[0] : 0;
                if (selectionFocusIndex < 0 || selectionFocusIndex >= assets.Count)
                    selectionFocusIndex = current.Count > 0 ? current[current.Count - 1] : selectionAnchorIndex;
                int anchor = selectionAnchorIndex;
                int delta = evt.keyCode == KeyCode.DownArrow ? 1 : -1;
                int newFocus = Math.Max(0, Math.Min(assets.Count - 1, selectionFocusIndex + delta));
                selectionFocusIndex = newFocus;
                int low = Math.Min(anchor, newFocus);
                int high = Math.Max(anchor, newFocus);
                var range = Enumerable.Range(low, high - low + 1).ToList();
                int version = ++keyboardSelectionVersion;
                // ListView's own multiple-selection keyboard handling runs after element callbacks and
                // would extend from a stale anchor. Update window state immediately, suppress that
                // intermediate list selection change, then enforce the exact range on the next tick.
                suppressSelectionNotifications = true;
                ApplySelectedIndices(range);
                browser.schedule.Execute(() =>
                {
                    if (this == null || browser == null || version != keyboardSelectionVersion) return;
                    suppressSelectionNotifications = true;
                    try
                    {
                        if (range.Count > 0) browser.SetSelection(range);
                        else browser.ClearSelection();
                    }
                    finally
                    {
                        suppressSelectionNotifications = false;
                    }
                    browser.ScrollToItem(newFocus);
                });
                evt.StopPropagation();
                evt.StopImmediatePropagation();
            }
        }

        private static List<CatalogAsset> FilterFetchedAssets(
            IEnumerable<CatalogAsset> fetched,
            string choice,
            Func<string, bool> isFavorite,
            Func<string, AssetCollection> findCollection)
        {
            var source = fetched ?? Enumerable.Empty<CatalogAsset>();
            if (string.IsNullOrEmpty(choice) || choice == "All assets")
            {
                return source.ToList();
            }
            if (choice == "Favorites")
            {
                return source.Where(a => isFavorite != null && isFavorite(a.GlobalId)).ToList();
            }
            if (choice.StartsWith("Collection: ", StringComparison.Ordinal))
            {
                var collection = findCollection?.Invoke(choice.Substring("Collection: ".Length));
                return collection == null ? new List<CatalogAsset>() :
                    source.Where(a => collection.AssetIds.Contains(a.GlobalId)).ToList();
            }
            return source.ToList();
        }

        private static List<CatalogAsset> SortAssets(IEnumerable<CatalogAsset> source, int sortMode)
        {
            if (source == null) return new List<CatalogAsset>();
            return source
                .Select((asset, index) => new { asset, index })
                .OrderBy(entry => entry.asset, Comparer<CatalogAsset>.Create((left, right) => CompareAssets(left, right, sortMode)))
                .ThenBy(entry => entry.index)
                .Select(entry => entry.asset)
                .ToList();
        }

        private static int CompareAssets(CatalogAsset left, CatalogAsset right, int sortMode)
        {
            if (ReferenceEquals(left, right)) return 0;
            if (left == null) return -1;
            if (right == null) return 1;
            int primary = sortMode == 1 ? CompareText(left.AssetType, right.AssetType)
                : sortMode == 2 ? CompareText(left.ProviderId, right.ProviderId)
                : CompareText(left.Name, right.Name);
            if (primary != 0) return primary;
            int byName = sortMode == 0 ? 0 : CompareText(left.Name, right.Name);
            if (byName != 0) return byName;
            return CompareText(left.GlobalId, right.GlobalId);
        }

        private static int CompareText(string left, string right)
        {
            return StringComparer.OrdinalIgnoreCase.Compare(left ?? string.Empty, right ?? string.Empty);
        }

        private void RestoreSelection(IEnumerable<string> globalIds)
        {
            if (browser == null) return;
            var wanted = new HashSet<string>(globalIds ?? Enumerable.Empty<string>(), StringComparer.Ordinal);
            selectedAssets.Clear();
            var indices = new List<int>();
            for (int i = 0; i < assets.Count; i++)
            {
                if (!wanted.Contains(assets[i].GlobalId)) continue;
                indices.Add(i);
                selectedAssets.Add(assets[i]);
            }
            selected = selectedAssets.Count > 0 ? selectedAssets[0] : null;
            selectionAnchorIndex = indices.Count > 0 ? indices[0] : -1;
            selectionFocusIndex = indices.Count > 0 ? indices[indices.Count - 1] : -1;
            suppressSelectionNotifications = true;
            try
            {
                if (indices.Count > 0) browser.SetSelection(indices);
                else browser.ClearSelection();
            }
            finally
            {
                suppressSelectionNotifications = false;
            }
            RefreshBrowserRows();
            BuildDetails();
        }

        private async System.Threading.Tasks.Task RefreshAsync(bool forceRefresh = false)
        {
            searchCts?.Cancel();
            var cts = new CancellationTokenSource();
            searchCts = cts;
            var ct = cts.Token;
            var current = CurrentSelectedIds();
            if (current.Count > 0) rememberedSelection = current;
            selected = null;
            selectedAssets.Clear();
            selectionAnchorIndex = -1;
            selectionFocusIndex = -1;
            suppressSelectionNotifications = true;
            try
            {
                if (browser != null) browser.ClearSelection();
            }
            finally
            {
                suppressSelectionNotifications = false;
            }
            BuildDetails();
            if (statusLabel != null)
                statusLabel.text = forceRefresh ? "Refreshing catalogs..." : "Searching catalogs...";
            try
            {
                string filter = "";
                if (providerFilter.index > 0 && providerFilter.index - 1 < service.Providers.Count)
                    filter = service.Providers[providerFilter.index - 1].Id;
                var found = await service.SearchWithDiagnosticsAsync(queryField.value, filter, 250, ct, forceRefresh);
                if (ct.IsCancellationRequested || browser == null || curationFilter == null || this == null) return;
                fetchedAssets = found.Assets.ToList();
                bool searchFailed = found.ProviderErrors.Count > 0 && found.Assets.Count == 0;
                var restoreIds = new List<string>(rememberedSelection);
                ApplyCurationFilterAndRestore(restoreIds);
                if (!searchFailed) rememberedSelection.Clear();
                if (!ct.IsCancellationRequested && statusLabel != null && this != null)
                    statusLabel.text = $"{assets.Count} visible / {fetchedAssets.Count} fetched (max 250). Powered by Poly Haven. " +
                        (found.ProviderErrors.Count == 0 ? "" :
                         "Provider errors: " + string.Join("; ", found.ProviderErrors.Select(x => x.Key + ": " + x.Value)));
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                if (!ct.IsCancellationRequested && statusLabel != null && this != null)
                    statusLabel.text = "Search failed: " + ex.Message;
            }
            finally
            {
                if (ReferenceEquals(searchCts, cts)) searchCts = null;
                cts.Dispose();
            }
        }

        private void BuildDetails()
        {
            CancelBatch();
            SetListControlsEnabled(true);
            detailsCts?.Cancel();
            detailsCts?.Dispose();
            detailsCts = new CancellationTokenSource();
            var ct = detailsCts.Token;
            if (this == null || detailPane == null) return;
            detailPane.Clear();
            foreach (var texture in previewTextures) if (texture) DestroyImmediate(texture);
            previewTextures.Clear();
            if (selectedAssets.Count > 1)
            {
                BuildBatchDetails(new List<CatalogAsset>(selectedAssets), ct);
                return;
            }
            var asset = selectedAssets.Count == 1 ? selectedAssets[0] : selected;
            if (asset == null)
            {
                detailPane.Add(new Label("Select an asset to preview, import or annotate."));
                return;
            }
            selected = asset;
            detailPane.Add(new Label(asset.Name) { style = { fontSize = 17, unityFontStyleAndWeight = FontStyle.Bold, marginBottom = 5 } });
            var descriptionLabel = new Label(asset.Description) { name = "assetDescription" };
            descriptionLabel.style.whiteSpace = WhiteSpace.Normal;
            detailPane.Add(descriptionLabel);
            detailPane.Add(new Label($"ID: {asset.GlobalId}\nType: {asset.AssetType}\nLicense: {asset.LicenseId}"));
            if (asset.Tags != null && asset.Tags.Count > 0)
            {
                var providerTags = new Label("Provider tags: " + string.Join(", ", asset.Tags)) { name = "providerTags" };
                providerTags.style.whiteSpace = WhiteSpace.Normal;
                detailPane.Add(providerTags);
            }
            BuildImportControls(asset, ct);
            var preview = new Image { scaleMode = ScaleMode.ScaleToFit, style = { height = 145, marginTop = 8, marginBottom = 8 } };
            detailPane.Add(preview);
            _ = ShowPreviewAsync(asset, preview, ct);

            var annotation = AnnotationStore.Current.Get(asset.GlobalId);
            var favorite = new Toggle("Favorite") { value = annotation.Favorite };
            detailPane.Add(favorite);
            var tags = new TextField("Tags (comma-separated)") { value = string.Join(", ", annotation.Tags) };
            detailPane.Add(tags);
            var status = new DropdownField("Review status", new List<string> { "unreviewed", "shortlisted", "approved", "rejected" }, 0);
            status.value = new[] { "unreviewed", "shortlisted", "approved", "rejected" }.Contains(annotation.Status)
                ? annotation.Status : "unreviewed";
            detailPane.Add(status);
            var metadata = new TextField("Custom metadata (key=value per line)")
            {
                multiline = true,
                value = string.Join("\n", annotation.CustomMetadata.Select(x => x.Key + "=" + x.Value))
            };
            detailPane.Add(metadata);
            var saveAnnotations = new Button(() =>
            {
                annotation.Favorite = favorite.value;
                annotation.Status = status.value;
                annotation.Tags = tags.value.Split(',').Select(t => t.Trim()).Where(t => t.Length > 0).Distinct().ToList();
                var parsed = new Dictionary<string, string>();
                foreach (var line in metadata.value.Split('\n'))
                {
                    int equal = line.IndexOf('=');
                    if (equal > 0) parsed[line.Substring(0, equal).Trim()] = line.Substring(equal + 1).Trim();
                }
                annotation.CustomMetadata = parsed;
                AnnotationStore.Current.Save(annotation);
                statusLabel.text = "Saved annotations for " + asset.GlobalId;
                if (curationFilter.value == "Favorites") ApplyCurationFilter();
            }) { text = "Save tags, status and metadata" };
            detailPane.Add(saveAnnotations);
            RegisterMultilineTabNavigation(metadata, status, saveAnnotations);

            detailPane.Add(new Label("Comments") { style = { unityFontStyleAndWeight = FontStyle.Bold, marginTop = 10 } });
            foreach (var comment in annotation.Comments)
                detailPane.Add(new Label(comment.CreatedUtc + ": " + comment.Text));
            var newComment = new TextField { multiline = true };
            detailPane.Add(newComment);
            var addComment = new Button(() =>
            {
                if (string.IsNullOrWhiteSpace(newComment.value)) return;
                annotation.Comments.Add(new AssetComment { Text = newComment.value.Trim(), CreatedUtc = DateTime.UtcNow.ToString("o") });
                AnnotationStore.Current.Save(annotation);
                BuildDetails();
            }) { text = "Add comment" };
            detailPane.Add(addComment);
            RegisterMultilineTabNavigation(newComment, saveAnnotations, addComment);

            var collectionName = new TextField("Collection name");
            detailPane.Add(collectionName);
            detailPane.Add(new Button(() =>
            {
                if (string.IsNullOrWhiteSpace(collectionName.value)) return;
                AnnotationStore.Current.AddToCollection(collectionName.value, asset.GlobalId);
                RebuildCurationFilter();
                statusLabel.text = "Added to collection " + collectionName.value;
            }) { text = "Add to collection" });

            if (!string.IsNullOrEmpty(asset.SourceUrl))
                detailPane.Add(new Button(() => Application.OpenURL(asset.SourceUrl)) { text = "Open source website" });
        }

        private static void RegisterMultilineTabNavigation(TextField field, VisualElement previous, VisualElement next)
        {
            field.RegisterCallback<KeyDownEvent>(evt =>
            {
                bool tabKey = evt.keyCode == KeyCode.Tab;
                bool syntheticTabCharacter = evt.keyCode == KeyCode.None && evt.character == '\t';
                if (!tabKey && !syntheticTabCharacter) return;
                evt.StopPropagation();
                evt.StopImmediatePropagation();
                if (syntheticTabCharacter) return;
                var target = evt.shiftKey ? previous : next;
                if (target != null && target.enabledSelf) target.Focus();
            }, TrickleDown.TrickleDown);
        }

        private void BuildImportControls(CatalogAsset asset, CancellationToken ct)
        {
            var group = new VisualElement { name = "importControls" };
            detailPane.Add(group);
            var variants = new List<AssetVariant>(asset.Variants);
            var choices = new DropdownField("Variant") { name = "importVariant" };
            var feedback = new Label { name = "importStatus" };
            feedback.style.whiteSpace = WhiteSpace.Normal;
            var fileSet = new Label { name = "importFileSet" };
            fileSet.style.whiteSpace = WhiteSpace.Normal;
            var import = new Button { name = "importSelectedAsset", text = "Import into project" };
            var refresh = new Button { text = "Refresh variants" };
            var cancel = new Button { text = "Cancel import" };
            CancellationTokenSource importCts = null;
            CancellationTokenSource prepareCts = null;
            PreparedImport prepared = null;
            string preparationError = null;
            bool preparing = false;
            bool populating = false;
            int preparationVersion = 0;
            bool loading = false;

            AssetVariant ChosenVariant() => choices.index >= 0 && choices.index < variants.Count
                ? variants[choices.index] : null;

            void UpdateControls()
            {
                string reason = variants.Count == 0 ? "No download variants available." : prepared == null ?
                    preparationError ?? "Prepare the selected file set first." : AssetImportService.GetPreparedImportBlockReason(prepared);
                choices.SetEnabled(!loading && importCts == null && variants.Count > 0);
                refresh.SetEnabled(!loading && importCts == null);
                import.SetEnabled(!loading && !preparing && importCts == null && reason == null);
                cancel.SetEnabled(importCts != null && !importCts.IsCancellationRequested);
                feedback.text = loading ? "Loading download variants..." : preparing ? "Resolving selected files..." : reason ?? "Ready to import the reviewed file set.";
            }

            async Task PrepareChosenAsync()
            {
                int version = ++preparationVersion;
                prepareCts?.Cancel();
                prepareCts = null;
                prepared = null;
                preparationError = null;
                var chosen = ChosenVariant();
                if (chosen == null || !string.IsNullOrEmpty(chosen.DependencyError) || (chosen.HasDependencies && (chosen.Dependencies == null || chosen.Dependencies.Count == 0)))
                {
                    preparing = false;
                    preparationError = chosen == null ? "Choose a download variant." : !string.IsNullOrEmpty(chosen.DependencyError) ? chosen.DependencyError : AssetImportService.GetImportBlockReason(chosen);
                    fileSet.text = "No resolved file set.";
                    UpdateControls();
                    return;
                }
                var source = CancellationTokenSource.CreateLinkedTokenSource(ct);
                prepareCts = source;
                var token = source.Token;
                preparing = true;
                fileSet.text = "Resolving selected files...";
                UpdateControls();
                try
                {
                    var result = await AssetImportService.PrepareAsync(asset, chosen, token);
                    if (token.IsCancellationRequested || ct.IsCancellationRequested || version != preparationVersion || this == null || detailPane == null) return;
                    prepared = result;
                    long knownBytes = result.Plan.Files.Sum(f => f.SizeBytes ?? 0);
                    bool unknown = result.Plan.Files.Any(f => !f.SizeBytes.HasValue);
                    fileSet.text = result.Plan.Files.Count + (result.Plan.Files.Count == 1 ? " file; " : " files; ") +
                        FormatSizeSummary(knownBytes, unknown) + "\n" +
                        string.Join("\n", result.Plan.Files.Select(f => f.RelativePath + " — " + (f.SizeBytes.HasValue ? FormatSize(f.SizeBytes.Value) : "size unknown")));
                }
                catch (OperationCanceledException) { }
                catch (Exception ex)
                {
                    if (!token.IsCancellationRequested && version == preparationVersion) preparationError = "Preparation failed: " + ex.Message;
                }
                finally
                {
                    source.Dispose();
                    if (ReferenceEquals(prepareCts, source)) prepareCts = null;
                    if (!ct.IsCancellationRequested && version == preparationVersion && this != null) { preparing = false; UpdateControls(); }
                }
            }

            void PopulateVariants()
            {
                populating = true;
                choices.choices = variants.Select(v => v.Id + " (" + v.Format +
                    (v.HasDependencies ? ", dependencies" : "") + ")").ToList();
                int index = variants.FindIndex(v => AssetImportService.GetImportBlockReason(v) == null);
                choices.index = variants.Count == 0 ? -1 : Math.Max(0, index);
                populating = false;
                _ = PrepareChosenAsync();
            }

            async Task LoadVariantsAsync()
            {
                ++preparationVersion;
                prepareCts?.Cancel();
                prepared = null;
                preparing = false;
                loading = true;
                UpdateControls();
                string error = null;
                try
                {
                    var provider = service.FindProvider(asset.GlobalId, out var assetId);
                    var loaded = await provider.GetVariantsAsync(assetId, ct);
                    ct.ThrowIfCancellationRequested();
                    if (this == null || detailPane == null) return;
                    variants = loaded.ToList();
                    PopulateVariants();
                }
                catch (OperationCanceledException) { }
                catch (Exception ex) { error = "Variant lookup failed: " + ex.Message; }
                finally
                {
                    loading = false;
                    if (!ct.IsCancellationRequested)
                    {
                        UpdateControls();
                        if (error != null) feedback.text = error;
                    }
                }
            }

            async Task ImportAsync()
            {
                if (loading || preparing || importCts != null || ct.IsCancellationRequested) return;
                var job = prepared;
                if (AssetImportService.GetPreparedImportBlockReason(job) != null) return;
                if (CancelPendingSearchForImport() && statusLabel != null)
                    statusLabel.text = "Pending search canceled when import started.";
                bool restoreFocus = import.focusController?.focusedElement == import;
                importCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                var importToken = importCts.Token;
                var jobCts = importCts;
                UpdateControls();
                feedback.text = "Staging selected asset...";
                if (restoreFocus && cancel.enabledSelf) cancel.Focus();
                StagedAsset staged = null;
                string result = "Import did not complete.";
                try
                {
                    var progress = new Progress<BundleStageProgress>(value =>
                    {
                        if (this == null || ct.IsCancellationRequested || importToken.IsCancellationRequested || !ReferenceEquals(importCts, jobCts)) return;
                        feedback.text = value.Phase == "Converting" ? "Converting " + value.RelativePath + " with Blender..." : "Staging " + value.FileIndex + "/" + value.FileCount + ": " + value.RelativePath + " (" + FormatSize(value.BytesTransferred) + ")";
                    });
                    staged = await AssetImportService.StagePreparedAsync(job, importToken, progress);
                    importToken.ThrowIfCancellationRequested();
                    feedback.text = "Completing import (cannot cancel)...";
                    cancel.SetEnabled(false);
                    string imported = AssetImportService.CompleteImport(staged, importDestination, importRecordStore);
                    result = "Imported " + job.Plan.Files.Count + (job.Plan.Files.Count == 1 ? " file: " : " files: ") + imported;
                    Selection.activeObject = AssetDatabase.LoadMainAssetAtPath(imported);
                    EditorGUIUtility.PingObject(Selection.activeObject);
                }
                catch (OperationCanceledException) { result = "Import canceled."; }
                catch (Exception ex) { result = "Import failed: " + ex.Message; }
                finally
                {
                    try { staged?.Dispose(); }
                    catch (Exception cleanup) { result += " Staging cleanup: " + cleanup.Message; }
                    jobCts.Dispose();
                    if (ReferenceEquals(importCts, jobCts)) importCts = null;
                }
                if (ct.IsCancellationRequested || this == null || detailPane == null) return;
                UpdateControls();
                if (restoreFocus && import.enabledSelf && import.panel != null) import.Focus();
                feedback.text = result;
                if (statusLabel != null) statusLabel.text = result;
            }

            choices.RegisterValueChangedCallback(change => { if (!populating) _ = PrepareChosenAsync(); });
            import.clicked += () => { _ = ImportAsync(); };
            refresh.clicked += () => { _ = LoadVariantsAsync(); };
            cancel.clicked += () => { importCts?.Cancel(); cancel.SetEnabled(false); };
            group.Add(choices);
            group.Add(fileSet);
            group.Add(new Label("Destination: " + importDestination + " (unique output)"));
            group.Add(import);
            group.Add(cancel);
            group.Add(refresh);
            group.Add(feedback);
            PopulateVariants();
            if (variants.Count == 0) _ = LoadVariantsAsync();
        }

        private bool CancelPendingSearchForImport()
        {
            var pending = searchCts;
            if (pending == null) return false;
            try
            {
                pending.Cancel();
                return true;
            }
            catch (ObjectDisposedException) { return false; }
        }

        private void CancelBatch()
        {
            var batch = currentBatch;
            if (batch != null)
            {
                if (batchItemHandler != null) batch.ItemChanged -= batchItemHandler;
                if (batchStateHandler != null) batch.StateChanged -= batchStateHandler;
            }
            batchItemHandler = null;
            batchStateHandler = null;
            batchRows = null;
            batchStatusLabel = null;
            batchSummaryLabel = null;
            batchImportButton = null;
            batchCancelButton = null;
            batchHeaderLabel = null;
            batchLimitLabel = null;
            currentBatch = null;
            var cts = batchCts;
            batchCts = null;
            if (cts != null)
            {
                cts.Cancel();
                cts.Dispose();
            }
        }

        private Task<IReadOnlyList<AssetVariant>> LoadBatchVariantsAsync(CatalogAsset asset, CancellationToken token)
        {
            if (service == null) throw new InvalidOperationException("Catalog service is unavailable.");
            var provider = service.FindProvider(asset.GlobalId, out var assetId);
            return provider.GetVariantsAsync(assetId, token);
        }

        private void BuildBatchDetails(List<CatalogAsset> selection, CancellationToken ct)
        {
            var batch = new BatchImport(selection);
            currentBatch = batch;
            var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            batchCts = cts;
            var token = cts.Token;
            var rows = new Dictionary<BatchImportItem, BatchRowControls>();
            batchRows = rows;
            batchHeaderLabel = new Label("Batch import (" + batch.Count + " selected)")
            {
                style = { fontSize = 17, unityFontStyleAndWeight = FontStyle.Bold, marginBottom = 5 }
            };
            detailPane.Add(batchHeaderLabel);
            batchLimitLabel = null;
            if (batch.ExceedsLimit)
            {
                batchLimitLabel = new Label(batch.LimitMessage) { name = "batchLimitMessage" };
                batchLimitLabel.style.whiteSpace = WhiteSpace.Normal;
                detailPane.Add(batchLimitLabel);
            }
            batchSummaryLabel = new Label { name = "batchSummary" };
            batchSummaryLabel.style.whiteSpace = WhiteSpace.Normal;
            batchStatusLabel = new Label { name = "batchStatus" };
            batchStatusLabel.style.whiteSpace = WhiteSpace.Normal;
            batchImportButton = new Button { name = "batchImportButton", text = "Import 0 assets" };
            batchCancelButton = new Button { name = "batchCancelButton", text = "Cancel batch" };
            detailPane.Add(batchSummaryLabel);
            detailPane.Add(new Label("Destination: " + importDestination + " (unique output)"));
            detailPane.Add(batchImportButton);
            detailPane.Add(batchCancelButton);
            detailPane.Add(batchStatusLabel);

            foreach (var item in batch.Items)
            {
                var row = new VisualElement { name = "batchRow", style = { marginTop = 6, marginBottom = 6, paddingBottom = 4 } };
                row.Add(new Label(item.Asset.Name) { style = { unityFontStyleAndWeight = FontStyle.Bold } });
                var variant = new DropdownField("Variant") { name = "batchVariant" };
                variant.style.whiteSpace = WhiteSpace.Normal;
                var files = new Label { name = "batchFileSet" };
                files.style.whiteSpace = WhiteSpace.Normal;
                var reason = new Label { name = "batchReason" };
                reason.style.whiteSpace = WhiteSpace.Normal;
                var remove = new Button(() => RemoveBatchItem(batch, item)) { name = "batchRemove", text = "Remove from batch" };
                variant.RegisterValueChangedCallback(change =>
                {
                    if (suppressBatchCallbacks || batch.IsImporting || batch.HasRun || !ReferenceEquals(currentBatch, batch)) return;
                    if (batch.IndexOf(item) < 0) return;
                    _ = batch.ChangeVariantAsync(item, variant.index, LoadBatchVariantsAsync, token);
                });
                row.Add(variant);
                row.Add(files);
                row.Add(reason);
                row.Add(remove);
                detailPane.Add(row);
                rows[item] = new BatchRowControls { Item = item, Root = row, Variant = variant, Files = files, Reason = reason, Remove = remove };
            }

            batchItemHandler = item =>
            {
                if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch)) return;
                if (rows.TryGetValue(item, out var row)) UpdateBatchRow(row, item, batch);
                UpdateBatchControls(batch);
            };
            batchStateHandler = () =>
            {
                if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch)) return;
                if (batchRows != null)
                {
                    foreach (var row in batchRows.Values) UpdateBatchRow(row, row.Item, batch);
                }
                SetListControlsEnabled(!batch.IsImporting);
                UpdateBatchControls(batch);
                if (batch.IsImporting && !batch.IsCompleting && batchCancelButton != null && batchCancelButton.enabledSelf)
                {
                    var focused = browser != null ? browser.focusController?.focusedElement as VisualElement : null;
                    if (focused == null || ReferenceEquals(focused, batchImportButton) || ReferenceEquals(focused, batchCancelButton))
                        batchCancelButton.Focus();
                }
            };
            batch.ItemChanged += batchItemHandler;
            batch.StateChanged += batchStateHandler;
            batchImportButton.clicked += () =>
            {
                if (!ReferenceEquals(currentBatch, batch) || batch.IsImporting || !batch.CanImport) return;
                _ = RunBatchImportAsync(batch, token);
            };
            batchCancelButton.clicked += () =>
            {
                if (!ReferenceEquals(currentBatch, batch) || !batch.IsImporting || batch.IsCompleting) return;
                cts.Cancel();
                if (batchStatusLabel != null && ReferenceEquals(currentBatch, batch)) batchStatusLabel.text = "Cancelling batch import...";
                UpdateBatchControls(batch);
            };
            foreach (var item in batch.Items)
            {
                if (rows.TryGetValue(item, out var row)) UpdateBatchRow(row, item, batch);
            }
            UpdateBatchControls(batch);
            if (!batch.ExceedsLimit) _ = PrepareBatchAsync(batch, token);
        }

        private void RemoveBatchItem(BatchImport batch, BatchImportItem item)
        {
            if (batch == null || item == null || batch.IsImporting || batch.HasRun || !ReferenceEquals(currentBatch, batch)) return;
            int position = batch.IndexOf(item);
            if (position < 0) return;
            bool wasOversized = batch.ExceedsLimit;
            var focusedBefore = browser != null ? browser.focusController?.focusedElement as VisualElement : null;
            batchRows.TryGetValue(item, out var removedRow);
            bool focusInRemovedRow = removedRow != null && removedRow.Root != null && focusedBefore != null &&
                (ReferenceEquals(focusedBefore, removedRow.Root) || removedRow.Root.Contains(focusedBefore));
            bool focusWasVariant = focusInRemovedRow && removedRow.Variant != null &&
                (ReferenceEquals(focusedBefore, removedRow.Variant) || removedRow.Variant.Contains(focusedBefore));
            batch.RemoveAt(position);
            var remaining = selectedAssets.Where(asset => !ReferenceEquals(asset, item.Asset) && asset.GlobalId != item.Asset.GlobalId).ToList();
            selectedAssets.Clear();
            selectedAssets.AddRange(remaining);
            selected = selectedAssets.Count > 0 ? selectedAssets[0] : null;
            SyncBrowserSelectionFromSelectedAssets();
            if (batch.Count <= 1)
            {
                BuildDetails();
                if (focusInRemovedRow && browser != null) browser.Focus();
                return;
            }
            if (batchRows != null && batchRows.TryGetValue(item, out var row))
            {
                row.Root?.RemoveFromHierarchy();
                batchRows.Remove(item);
            }
            if (batchHeaderLabel != null) batchHeaderLabel.text = "Batch import (" + batch.Count + " selected)";
            if (batchLimitLabel != null)
            {
                if (batch.ExceedsLimit) batchLimitLabel.text = batch.LimitMessage;
                else
                {
                    batchLimitLabel.RemoveFromHierarchy();
                    batchLimitLabel = null;
                }
            }
            if (wasOversized && !batch.ExceedsLimit)
            {
                if (batchRows != null)
                    foreach (var remainingRow in batchRows.Values) UpdateBatchRow(remainingRow, remainingRow.Item, batch);
                UpdateBatchControls(batch);
                RestoreFocusAfterBatchRemoval(batch, focusInRemovedRow, focusWasVariant, position);
                var token = batchCts != null ? batchCts.Token : CancellationToken.None;
                _ = PrepareBatchAsync(batch, token);
                return;
            }
            UpdateBatchControls(batch);
            RestoreFocusAfterBatchRemoval(batch, focusInRemovedRow, focusWasVariant, position);
        }

        private void RestoreFocusAfterBatchRemoval(BatchImport batch, bool focusInRemovedRow, bool focusWasVariant, int removedPosition)
        {
            if (!focusInRemovedRow || batch == null || browser == null) return;
            if (batch.Count > 1 && batchRows != null)
            {
                int nextPosition = Math.Min(removedPosition, batch.Count - 1);
                if (nextPosition >= 0 && batchRows.TryGetValue(batch.Items[nextPosition], out var nextRow))
                {
                    VisualElement target = focusWasVariant ? (VisualElement)nextRow.Variant : nextRow.Remove;
                    if (target != null && target.enabledSelf)
                    {
                        target.Focus();
                        return;
                    }
                }
            }
            if (browser.enabledSelf) browser.Focus();
        }

        private void SyncBrowserSelectionFromSelectedAssets()
        {
            if (browser == null || assets == null) return;
            var wanted = new HashSet<string>(selectedAssets.Select(asset => asset.GlobalId), StringComparer.Ordinal);
            var indices = new List<int>();
            for (int i = 0; i < assets.Count; i++)
            {
                if (wanted.Contains(assets[i].GlobalId)) indices.Add(i);
            }
            selectionAnchorIndex = indices.Count > 0 ? indices[0] : -1;
            selectionFocusIndex = indices.Count > 0 ? indices[indices.Count - 1] : -1;
            suppressSelectionNotifications = true;
            try
            {
                if (indices.Count > 0) browser.SetSelection(indices);
                else browser.ClearSelection();
            }
            finally
            {
                suppressSelectionNotifications = false;
            }
            RefreshBrowserRows();
        }

        private void SetListControlsEnabled(bool enabled)
        {
            if (browser != null) browser.SetEnabled(enabled);
            if (queryField != null) queryField.SetEnabled(enabled);
            if (providerFilter != null) providerFilter.SetEnabled(enabled);
            if (searchButton != null) searchButton.SetEnabled(enabled);
            if (refreshButton != null) refreshButton.SetEnabled(enabled);
            if (curationFilter != null) curationFilter.SetEnabled(enabled);
            if (sortField != null) sortField.SetEnabled(enabled);
            if (compactViewToggle != null) compactViewToggle.SetEnabled(enabled);
            if (applySettingsButton != null) applySettingsButton.SetEnabled(enabled);
        }

        private static string FormatSizeSummary(long knownBytes, bool sizesUnknown)
        {
            if (knownBytes == 0 && sizesUnknown) return "size unknown";
            return FormatSize(knownBytes) + (sizesUnknown ? " known; some sizes unknown" : "");
        }

        private static string FormatSize(long bytes)
        {
            if (bytes < 1024) return bytes + " B";
            string[] units = { "KB", "MB", "GB" };
            double value = bytes;
            int unit = -1;
            do
            {
                value /= 1024;
                unit++;
            }
            while (value >= 1024 && unit < units.Length - 1);
            string format = value >= 100 ? "0" : value >= 10 ? "0.#" : "0.0";
            return value.ToString(format, CultureInfo.InvariantCulture) + " " + units[unit];
        }

        private void UpdateBatchRow(BatchRowControls row, BatchImportItem item, BatchImport batch)
        {
            if (row == null || item == null || batch == null) return;
            suppressBatchCallbacks = true;
            try
            {
                row.Variant.choices = item.Variants.Select(BatchImport.VariantText).ToList();
                row.Variant.index = item.VariantIndex;
            }
            finally
            {
                suppressBatchCallbacks = false;
            }
            if (batch.ExceedsLimit) row.Files.text = "Not prepared: batch limit exceeded.";
            else if (item.IsPreparing) row.Files.text = "Resolving selected files...";
            else if (item.Prepared != null)
            {
                row.Files.text = item.FileCount + (item.FileCount == 1 ? " file; " : " files; ") + FormatSizeSummary(item.KnownBytes, item.SizesUnknown);
            }
            else row.Files.text = "No resolved file set.";
            if (item.Outcome != BatchImportOutcome.Pending && !string.IsNullOrEmpty(item.Result)) row.Reason.text = item.Result;
            else if (!string.IsNullOrEmpty(item.Reason)) row.Reason.text = "Cannot import: " + item.Reason;
            else row.Reason.text = "";
            row.Variant.SetEnabled(!batch.IsImporting && !batch.HasRun && item.Variants.Count > 0);
            row.Remove.SetEnabled(!batch.IsImporting && !batch.HasRun);
        }

        private void UpdateBatchControls(BatchImport batch)
        {
            if (batch == null || batchStatusLabel == null || batchSummaryLabel == null || batchImportButton == null || batchCancelButton == null) return;
            var summary = batch.Summary;
            int importable = batch.ImportableCount;
            if (batch.IsImporting)
                batchSummaryLabel.text = "Importing: " + summary.Imported + " imported, " + summary.Failed + " failed, " + summary.Skipped + " skipped, " + summary.Cancelled + " cancelled so far.";
            else if (batch.HasRun) batchSummaryLabel.text = "Batch finished: " + summary;
            else if (batch.ExceedsLimit) batchSummaryLabel.text = "Batch limit exceeded.";
            else
            {
                int blocked = batch.Items.Count(item => item.IsBlocked && !item.IsPreparing);
                int resolving = batch.Items.Count(item => item.IsPreparing || !item.IsResolved);
                batchSummaryLabel.text = importable + " ready to import, " + blocked + " blocked" + (resolving > 0 ? ", " + resolving + " resolving" : "") + ".";
            }
            int displayCount = batch.ExceedsLimit ? batch.Count : importable;
            batchImportButton.text = batch.IsImporting ? "Importing..." : batch.HasRun ? "Batch finished" : "Import " + displayCount + " asset" + (displayCount == 1 ? "" : "s");
            batchImportButton.SetEnabled(batch.CanImport);
            batchCancelButton.SetEnabled(batch.IsImporting && !batch.IsCompleting && batchCts != null && !batchCts.IsCancellationRequested);
            if (batchRows != null)
            {
                foreach (var row in batchRows.Values)
                {
                    if (row == null || row.Item == null) continue;
                    row.Variant.SetEnabled(!batch.IsImporting && !batch.HasRun && row.Item.Variants.Count > 0);
                    row.Remove.SetEnabled(!batch.IsImporting && !batch.HasRun);
                }
            }
        }

        private async Task PrepareBatchAsync(BatchImport batch, CancellationToken token)
        {
            try
            {
                await batch.PrepareAllAsync(LoadBatchVariantsAsync, token);
            }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch)) return;
                if (batchStatusLabel != null) batchStatusLabel.text = "Batch preparation failed: " + ex.Message;
            }
        }

        private ImportRecordStore ResolveImportRecordStore()
        {
            return importRecordStore ?? new ImportRecordStore(Path.Combine(Path.GetDirectoryName(Application.dataPath), "ProjectSettings/AssetExplorer/imports.json"));
        }

        private async Task RunBatchImportAsync(BatchImport batch, CancellationToken token)
        {
            if (CancelPendingSearchForImport() && statusLabel != null)
                statusLabel.text = "Pending search canceled when batch import started.";
            try
            {
                var summary = await batch.ImportAsync(importDestination, ResolveImportRecordStore(), token, (item, progress) =>
                {
                    if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch) || batchStatusLabel == null) return;
                    batchStatusLabel.text = "Importing " + item.Asset.Name + ": " + (progress.Phase == "Converting"
                        ? "Converting " + progress.RelativePath + " with Blender..."
                        : "Staging " + progress.FileIndex + "/" + progress.FileCount + ": " + progress.RelativePath + " (" + FormatSize(progress.BytesTransferred) + ")");
                });
                if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch)) return;
                string text = "Batch finished: " + summary;
                if (batchStatusLabel != null) batchStatusLabel.text = text;
                if (statusLabel != null) statusLabel.text = text;
                UpdateBatchControls(batch);
            }
            catch (Exception ex)
            {
                if (this == null || detailPane == null || !ReferenceEquals(currentBatch, batch)) return;
                string text = "Batch failed: " + ex.Message;
                if (batchStatusLabel != null) batchStatusLabel.text = text;
                if (statusLabel != null) statusLabel.text = text;
                UpdateBatchControls(batch);
            }
            finally
            {
                if (this != null && detailPane != null && ReferenceEquals(currentBatch, batch) && browser != null && browser.enabledSelf)
                {
                    var focused = browser.focusController?.focusedElement as VisualElement;
                    if (focused == null || ReferenceEquals(focused, batchImportButton) || ReferenceEquals(focused, batchCancelButton))
                        browser.Focus();
                }
            }
        }

        private async Task ShowPreviewAsync(CatalogAsset asset, Image view, CancellationToken ct)
        {
            if (!string.IsNullOrEmpty(asset.LocalPath))
            {
                string fullPath = Path.GetFullPath(asset.LocalPath);
                string root = Path.GetFullPath(Directory.GetCurrentDirectory()) + Path.DirectorySeparatorChar;
                if (fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                {
                    string path = fullPath.Substring(root.Length).Replace('\\', '/');
                    if (path.StartsWith("Assets/", StringComparison.Ordinal))
                    {
                        var obj = AssetDatabase.LoadMainAssetAtPath(path);
                        if (obj != null) { view.image = AssetPreview.GetAssetPreview(obj) ?? AssetPreview.GetMiniThumbnail(obj); return; }
                    }
                }
                var ext = Path.GetExtension(fullPath).ToLowerInvariant();
                if (ext == ".png" || ext == ".jpg" || ext == ".jpeg")
                {
                    try
                    {
                        var tex = new Texture2D(2, 2);
                        try
                        {
                            tex.LoadImage(File.ReadAllBytes(fullPath));
                        }
                        catch
                        {
                            DestroyImmediate(tex);
                            throw;
                        }
                        if (ct.IsCancellationRequested || this == null || view == null) { DestroyImmediate(tex); return; }
                        previewTextures.Add(tex);
                        view.image = tex;
                    }
                    catch (Exception ex) { Debug.LogWarning(ex.Message); }
                }
                return;
            }
            if (string.IsNullOrWhiteSpace(asset.ThumbnailUrl)) return;
            try
            {
                var bytes = await CatalogClient.GetThumbnailAsync(asset.ThumbnailUrl, ct);
                if (ct.IsCancellationRequested || this == null || view == null) return;
                var tex = new Texture2D(2, 2);
                if (!tex.LoadImage(bytes)) { DestroyImmediate(tex); return; }
                if (ct.IsCancellationRequested || this == null || view == null) { DestroyImmediate(tex); return; }
                previewTextures.Add(tex);
                view.image = tex;
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { if (!ct.IsCancellationRequested && this != null) Debug.LogWarning("Asset Explorer preview: " + ex.Message); }
        }
    }
}
