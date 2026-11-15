using System;
using System.Collections.Generic;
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
        private ListView browser;
        private VisualElement detailPane;
        private DropdownField providerFilter;
        private DropdownField curationFilter;
        private TextField queryField;
        private Label statusLabel;
        private CatalogAsset selected;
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
            curationFilter = new DropdownField { style = { width = 145, marginLeft = 6 } };
            curationFilter.RegisterValueChangedCallback(_ => ApplyCurationFilter());
            header.Add(curationFilter);
            header.Add(new Button(() => { _ = RefreshAsync(); }) { text = "Search" });
            root.Add(header);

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
            settings.Add(new Button(() =>
            {
                var config = ExplorerSettings.instance;
                config.LocalFolder = localFolder.value.Trim();
                config.HostedManifestUrl = manifests.value.Trim();
                config.AllowRemoteImports = allowRemote.value;
                config.Persist();
                try { service = CatalogService.CreateConfigured(); RebuildProviderDropdown(); _ = RefreshAsync(); }
                catch (Exception ex) { EditorUtility.DisplayDialog("Invalid provider settings", ex.Message, "OK"); }
            }) { text = "Apply provider settings" });
            root.Add(settings);

            var content = new VisualElement { style = { flexDirection = FlexDirection.Row, flexGrow = 1 } };
            root.Add(content);
            browser = new ListView
            {
                fixedItemHeight = 53,
                selectionType = SelectionType.Single,
                style = { flexGrow = 1, minWidth = 225 }
            };
            browser.makeItem = () =>
            {
                var row = new VisualElement { style = { paddingLeft = 8, paddingTop = 4 } };
                row.Add(new Label { name = "name", style = { unityFontStyleAndWeight = FontStyle.Bold } });
                row.Add(new Label { name = "provider" });
                return row;
            };
            browser.bindItem = (row, i) =>
            {
                var item = assets[i];
                row.Q<Label>("name").text = item.Name;
                row.Q<Label>("provider").text = item.ProviderId + "  •  " + item.AssetType + "  •  " + item.LicenseId;
            };
            browser.selectedIndicesChanged += indices =>
            {
                int i = -1;
                foreach (var index in indices) { i = index; break; }
                selected = i >= 0 && i < assets.Count ? assets[i] : null;
                BuildDetails();
            };
            content.Add(browser);

            detailPane = new ScrollView { style = { flexGrow = 1, minWidth = 270, paddingLeft = 10, paddingRight = 10 } };
            content.Add(detailPane);
            statusLabel = new Label("Ready") { style = { paddingLeft = 8, paddingBottom = 5 } };
            root.Add(statusLabel);
            RebuildProviderDropdown();
            RebuildCurationFilter();
            BuildDetails();
            _ = RefreshAsync();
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

        private void ApplyCurationFilter()
        {
            if (browser == null || curationFilter == null) return;
            string choice = curationFilter.value;
            if (choice == "Favorites")
                assets = fetchedAssets.Where(a => AnnotationStore.Current.Get(a.GlobalId).Favorite).ToList();
            else if (!string.IsNullOrEmpty(choice) && choice.StartsWith("Collection: ", StringComparison.Ordinal))
            {
                var name = choice.Substring("Collection: ".Length);
                var collection = AnnotationStore.Current.Collections.FirstOrDefault(c => c.Name == name);
                assets = collection == null ? new List<CatalogAsset>() :
                    fetchedAssets.Where(a => collection.AssetIds.Contains(a.GlobalId)).ToList();
            }
            else assets = fetchedAssets.ToList();
            browser.itemsSource = assets;
            browser.Rebuild();
            selected = null;
            BuildDetails();
        }

        private async System.Threading.Tasks.Task RefreshAsync()
        {
            searchCts?.Cancel();
            searchCts?.Dispose();
            searchCts = new CancellationTokenSource();
            var ct = searchCts.Token;
            selected = null;
            BuildDetails();
            statusLabel.text = "Searching catalogs...";
            try
            {
                string filter = "";
                if (providerFilter.index > 0 && providerFilter.index - 1 < service.Providers.Count)
                    filter = service.Providers[providerFilter.index - 1].Id;
                var found = await service.SearchWithDiagnosticsAsync(queryField.value, filter, 250, ct);
                if (ct.IsCancellationRequested || browser == null) return;
                fetchedAssets = found.Assets.ToList();
                ApplyCurationFilter();
                statusLabel.text = $"{assets.Count} visible / {fetchedAssets.Count} fetched (max 250). Powered by Poly Haven. " +
                    (found.ProviderErrors.Count == 0 ? "" :
                     "Provider errors: " + string.Join("; ", found.ProviderErrors.Select(x => x.Key + ": " + x.Value)));
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { if (!ct.IsCancellationRequested) statusLabel.text = "Search failed: " + ex.Message; }
        }

        private void BuildDetails()
        {
            detailsCts?.Cancel();
            detailsCts?.Dispose();
            detailsCts = new CancellationTokenSource();
            var ct = detailsCts.Token;
            if (detailPane == null) return;
            detailPane.Clear();
            foreach (var texture in previewTextures) if (texture) DestroyImmediate(texture);
            previewTextures.Clear();
            if (selected == null)
            {
                detailPane.Add(new Label("Select an asset to preview, import or annotate."));
                return;
            }
            var asset = selected;
            detailPane.Add(new Label(asset.Name) { style = { fontSize = 17, unityFontStyleAndWeight = FontStyle.Bold, marginBottom = 5 } });
            detailPane.Add(new Label(asset.Description));
            detailPane.Add(new Label($"ID: {asset.GlobalId}\nType: {asset.AssetType}\nLicense: {asset.LicenseId}"));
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
            detailPane.Add(new Button(() =>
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
            }) { text = "Save tags, status and metadata" });

            detailPane.Add(new Label("Comments") { style = { unityFontStyleAndWeight = FontStyle.Bold, marginTop = 10 } });
            foreach (var comment in annotation.Comments)
                detailPane.Add(new Label(comment.CreatedUtc + ": " + comment.Text));
            var newComment = new TextField { multiline = true };
            detailPane.Add(newComment);
            detailPane.Add(new Button(() =>
            {
                if (string.IsNullOrWhiteSpace(newComment.value)) return;
                annotation.Comments.Add(new AssetComment { Text = newComment.value.Trim(), CreatedUtc = DateTime.UtcNow.ToString("o") });
                AnnotationStore.Current.Save(annotation);
                BuildDetails();
            }) { text = "Add comment" });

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
                    if (token.IsCancellationRequested || ct.IsCancellationRequested || version != preparationVersion || this == null) return;
                    prepared = result;
                    long knownBytes = result.Plan.Files.Sum(f => f.SizeBytes ?? 0);
                    bool unknown = result.Plan.Files.Any(f => !f.SizeBytes.HasValue);
                    fileSet.text = result.Plan.Files.Count + " files; " + knownBytes + " known bytes" + (unknown ? "; some sizes unknown" : "") + "\n" +
                        string.Join("\n", result.Plan.Files.Select(f => f.RelativePath + " — " + (f.SizeBytes.HasValue ? f.SizeBytes.Value + " bytes" : "size unknown")));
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
                bool restoreFocus = import.focusController?.focusedElement == import;
                importCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                var importToken = importCts.Token;
                var jobCts = importCts;
                UpdateControls();
                feedback.text = "Staging selected asset...";
                StagedAsset staged = null;
                string result = "Import did not complete.";
                try
                {
                    var progress = new Progress<BundleStageProgress>(value =>
                    {
                        if (this == null || ct.IsCancellationRequested || importToken.IsCancellationRequested || !ReferenceEquals(importCts, jobCts)) return;
                        feedback.text = "Staging " + value.FileIndex + "/" + value.FileCount + ": " + value.RelativePath + " (" + value.BytesTransferred + " bytes)";
                    });
                    staged = await AssetImportService.StagePreparedAsync(job, importToken, progress);
                    importToken.ThrowIfCancellationRequested();
                    feedback.text = "Completing import (cannot cancel)...";
                    cancel.SetEnabled(false);
                    string imported = AssetImportService.CompleteImport(staged, importDestination, importRecordStore);
                    result = "Imported " + job.Plan.Files.Count + " files: " + imported;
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
                if (ct.IsCancellationRequested) return;
                UpdateControls();
                if (restoreFocus && import.focusController?.focusedElement == null) import.Focus();
                feedback.text = result;
                statusLabel.text = result;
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
                        tex.LoadImage(File.ReadAllBytes(fullPath));
                        if (ct.IsCancellationRequested) { DestroyImmediate(tex); return; }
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
                if (ct.IsCancellationRequested) return;
                var tex = new Texture2D(2, 2);
                if (!tex.LoadImage(bytes)) { DestroyImmediate(tex); return; }
                previewTextures.Add(tex);
                view.image = tex;
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { if (!ct.IsCancellationRequested) Debug.LogWarning("Asset Explorer preview: " + ex.Message); }
        }
    }
}
