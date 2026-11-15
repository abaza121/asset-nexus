# Unity Asset Explorer MVP (0.1.0)

**Starter source package for Unity 6+**. Editor-only UPM package with a searchable catalog browser, local files, Poly Haven (CC0), multiple hosted JSON manifests, asset annotations, collections, thumbnails, variant discovery, safe single-file import and opt-in Unity CLI commands.

> Development scaffold, not a production-certified release. Selected-asset import was compiled and exercised in the Unity 6000.6.0f1 workbench: 14 EditMode tests passed, and a local window smoke check verified two imports and provenance. Live remote-provider compatibility, clean-project setup and the declared minimum Unity version remain unverified.

## Installation

1. Extract `UnityAssetExplorerMVP.zip` anywhere outside the Unity project. The extracted directory should contain `package.json`.
2. Create/open a **Unity 6** project. In **Window > Package Manager > + > Add package from disk**, select the extracted `package.json`.
3. Let Unity resolve `com.unity.nuget.newtonsoft-json`.
4. Open **Window > Asset Explorer**.
5. The local provider defaults to the project's `Assets/` directory; use the Provider settings foldout to change it.
6. Add an HTTPS hosted catalog manifest URL (one per line); click **Apply provider settings**.
7. Search and select an asset to preview, add comments/tags/custom metadata, favorite it or add it to a collection.
8. In the selected asset's details, choose a **Variant** and click **Import into project**. Missing variants load automatically on selection; **Refresh variants** retries discovery. The imported file appears under `Assets/ImportedCatalog/` and is selected in the Project window.
9. For remote files, enable **Enable remote file imports** in Provider settings and click **Apply provider settings**, then select the asset again. Blocked variants explain why they cannot be imported. **Cancel import**, changing selection, searching again, or closing the window cancels staging before the final copy.

## Hosted provider quickstart

`Samples~/HostedCatalog/` contains a fully self-contained manifest, `.obj` model and `.png` thumbnail. Publish that directory to an HTTPS static host such as GitHub Pages or Cloudflare Pages, **preserving the relative folder paths**. Set its manifest URL in Provider settings, e.g. `https://mydomain.example/catalog.json`.

The hosted manifest schema is documented in `Documentation~/ImplementationPlan.md`. For localhost development, `http://localhost/...` is permitted, but ordinary HTTP hosts are rejected.

You can configure multiple hosted providers by placing one manifest URL per line. Providers get stable IDs derived from their URLs.

## Optional Unity CLI adapter

1. Install the standalone official Unity CLI and authenticate:

   ```bash
   unity auth login
   unity pipeline install
   unity pipeline editors
   ```

2. Use a Unity Pipeline version with grouped `[CliCommand]` support (0.9.0-exp.1 or later).
3. In Package Manager, select Asset Explorer > Samples and import **Unity CLI Commands (Optional)**. This brings `Samples~/UnityCLI/Editor/AssetExplorerCliCommands.cs` into your project. Only import this sample after `com.unity.pipeline` is installed.
4. With the Editor running, discover the generated commands:

   ```bash
   unity command
   unity command asset_explorer search --query "crate"
   unity command asset_explorer inspect --id "polyhaven:dirty_football"
   # Import requires a real variant ID from inspect, remote-import permission enabled,
   # and a dependency-free supported file type.
   unity command asset_explorer import_asset --id "<provider-id>:demo-crate-01" --variant obj-original
   ```

5. CLI results are JSON strings containing identifiers, metadata, annotations or imported paths. Search also includes provider errors. **Do not let AI agents call import without user approval**.

## Current behavior / limitations

- Catalog UI is a performant **ListView**, not yet a thumbnail-card grid. The selected asset has a preview panel.
- Poly Haven is discoverable and inspectable, with variants from `/files/{id}`. Import only dependency-free, allowlisted single files; bundled model/material dependencies are **not yet imported**.
- No ZIP extraction, `.unitypackage` import, code execution, automatic material creation, remote auth, global/team sync or semantic embeddings.
- Local folder indexing is a simple bounded recursive scan; very large catalogs need a persistent background index and better cancellation.
- Imported assets are copied into `Assets/ImportedCatalog/` with a unique path. `ProjectSettings/AssetExplorer/imports.json` records provenance. **No overwrite**.
- The final copy, AssetDatabase import and provenance write run on the Editor main thread and cannot be canceled once started. Large files can pause the Editor during this step. Copy/provenance failures are not transactional.
- Annotations and collections are stored at `ProjectSettings/AssetExplorer/annotations.json`. Configure your VCS policy for ProjectSettings as appropriate.
- Remote imports are disabled by default, downloads are size-limited to 150 MiB and only selected extensions are allowed.
- HTTPS URLs cannot redirect in this starter implementation. Some otherwise valid providers may need a redirect-aware, validated downloader.

## Files

- `Editor/Core/`: normalized models, provider registry, HTTP client, settings, JSON annotations.
- `Editor/Providers/`: local, Poly Haven, hosted JSON.
- `Editor/UI/`: UI Toolkit window.
- `Editor/Import/`: safe staging and main-thread import.
- `Samples~/UnityCLI/Editor/`: opt-in CLI adapter.
- `Samples~/HostedCatalog/`: deployable sample static provider.
- `Documentation~/ImplementationPlan.md`: detailed architecture, milestones, acceptance tests and hardening backlog.

## Important provider credit

This package uses the Poly Haven API. Show "Powered by Poly Haven" clearly wherever Poly Haven assets are used. Its assets are CC0; its API additionally requires provider credit and a distinctive User-Agent. See https://polyhaven.com/our-api .
