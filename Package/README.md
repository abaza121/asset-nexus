# Asset Nexus (0.1.0)

Editor-only UPM package for browsing, curating and importing assets in Unity. It supports local folders, Poly Haven, hosted JSON catalogs, project-local annotations, reviewed single and batch imports, `.blend` conversion through Blender, and an optional Unity CLI sample. Licensed under the MIT License ([LICENSE.md](LICENSE.md)); bundled sample/test asset origins are in [Third Party Notices.md](Third%20Party%20Notices.md).

**Requirements:** Windows 11 for the first release (Windows only; other operating systems are unverified). Unity **6000.6** or newer (tested on 6000.6.0f1; older versions are unsupported and were not tested). The host also resolves `com.unity.nuget.newtonsoft-json`. Blender 4.2–5.x is required only for `.blend` conversion.

## Installation

1. In **Window > Package Manager**, choose **+ > Add package from disk** and select this package's `package.json`. Alternatively add it to `Packages/manifest.json` with a relative `file:` path.
2. Let Unity resolve `com.unity.nuget.newtonsoft-json`.
3. Open **Window > Asset Nexus**.

For the development host, open `NexusWorkbench/`; the root [README](../README.md) covers the full workspace and optional Server/Admin setup.

## Moving from `com.example.asset-explorer`

Existing projects used the old package ID `com.example.asset-explorer` and namespace `Example.AssetExplorer`. Change the dependency key and `testables` entry in `Packages/manifest.json` to `com.sahara.asset-nexus` with the same local `file:` path, then let Unity resolve and recompile. Data paths and formats stay unchanged: `ProjectSettings/AssetExplorerSettings.asset`, `ProjectSettings/AssetExplorer/` and `Library/AssetExplorer/` keep their names, and existing settings, annotations, collections and provenance load as-is. Provider IDs stay the same; the optional CLI group is now `asset_nexus`.

## Using the window

- **Search and browse.** Choose all providers or one provider, search, then sort or filter fetched results. Switch between the list and compact cards. Hosted catalogs can span multiple pages through a `next` link.
- **Inspect and curate.** Select an asset to see identity, metadata, license state, variants and a preview. Save favorite, tags, review status, custom metadata and comments; add collections. Curation is stored project-locally, not in provider metadata.
- **Import.** Choose a variant, review its file list and destination, then click **Import into project**. Remote files require **Enable remote file imports** in Provider settings. Output goes to a unique folder under `Assets/ImportedCatalog/`, with provenance in `ProjectSettings/AssetExplorer/imports.json`.
- **Batch import.** Select several assets with Ctrl/Shift or keyboard, review variants and block reasons, then import up to 50 assets one at a time. Cancel works between assets and during staging; finished imports remain.
- **`.blend` models.** Install Blender 4.2–5.x or set **Blender executable** in Provider settings (blank auto-detects). A staged copy is converted to FBX plus textures and bound to URP/Lit or Standard; the original `.blend` is never modified or copied into `Assets/`.
- **Optional CLI.** Install Unity Pipeline, import the **Unity CLI Commands (Optional)** sample from Package Manager, then use `unity command asset_nexus search|inspect|import_asset`. Base code does not require Pipeline. Do not let an automated agent import without user approval.

## Safety limits and known limits

- Remote imports are off by default. Redirects, URL credentials, archives, scripts, executables, unresolved dependencies, unsafe paths and overwrites are rejected.
- Limits: catalog JSON `5 MiB`, thumbnail `2 MiB`, remote asset `150 MiB`; prepared bundles at most `64` files and `150 MiB` aggregate; MTL `2 MiB`; OBJ/MTL lines `64 KiB` UTF-8; `.blend` outputs at most `64` files and `150 MiB`.
- Supported import extensions include `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3` and `.ogg`. `.blend` adds conversion to FBX/textures; it does not add general PBR conversion or rig/animation parity.
- Hosted manifests are cached per provider URL (5 minutes); remote redirects are not followed. Unknown license remains `unknown`; `approved` is only a user review state.
- Local folder scanning has no persistent index. Final copy/import steps run on the Editor main thread and cannot be cancelled.
- Browser OBJ/MTL rendering is a neutral fallback. `.blend` has a neutral placeholder in the browser viewer.
- UI theme, keyboard and layout behavior are covered by [Testing](../Docs/Testing.md); exact file, path and material rules are in the [dependency import contract](Documentation~/DependencyImports.md).

## Files

- `Editor/Core/`: models, provider registry, HTTP client, settings and annotations.
- `Editor/Providers/`: local, Poly Haven and hosted JSON providers.
- `Editor/UI/`: UI Toolkit explorer window.
- `Editor/Import/`: staging, prepared imports, Blender conversion, material binding and provenance.
- `Editor/Import/Blender/`: read-only inspect and versioned export scripts.
- `Samples~/UnityCLI/Editor/`: optional CLI adapter.
- `Samples~/HostedCatalog/`: deployable static sample provider.
- `Tests/Editor/`: Editor-only regression fixtures and tests.
- `Documentation~/DependencyImports.md`: import contract and limits.
- `Documentation~/ImplementationPlan.md`: historical starter plan.

## Links

- [Current state](../Docs/CurrentState.md)
- [Testing](../Docs/Testing.md)
- [Requirements](../Docs/requirements.md)
- [Technical architecture](../Docs/TechnicalArchitecture.md)
- [Delivery plan](../Docs/DeliveryPlan.md)
- [Root README](../README.md)
- [Release decisions and migration record](../Docs/log-2026-12-23-f2-release-decisions-and-migration.md)
- [MIT license](LICENSE.md)
- [Third Party Notices](Third%20Party%20Notices.md)

## Provider credit

This package uses the Poly Haven API. Show **Powered by Poly Haven** where Poly Haven assets are used. Its assets are CC0; the API requires provider credit and a distinctive User-Agent. See https://polyhaven.com/our-api .
