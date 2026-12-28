# Current state (updated 2026-12-23)

Asset Nexus is a Unity Editor asset explorer with an optional local Rust service and React admin panel. Release decisions applied on 2026-12-23: package **Asset Nexus** (`com.sahara.asset-nexus`, namespace `Sahara.AssetNexus`), MIT license, first release for Windows only (tested on Windows 11).

## Platform and versions

- The package minimum is **Unity 6000.6**, tested on **6000.6.0f1**. Older Unity versions are unsupported and were not tested. The former Unity 6000.0 matrix (B4) was dropped by user decision on 2026-12-23, not passed by a test.
- `NexusWorkbench/` is the Unity host: Unity `6000.6.0f1`, Pipeline `1.0.0`, Test Framework `1.8.0`, URP `17.6.0`, Newtonsoft `3.2.2`. The package requests Newtonsoft `3.2.1` and is referenced with portable `file:../../Package`.
- Optional Server toolchain: Rust `1.100.0`. Optional Admin toolchain: Node `24.14.1`, npm `11.19.0`, Playwright `1.65.1`.
- Blender is required only for `.blend` conversion. Accepted range is 4.2–5.x; tests ran on Windows with Blender `5.2.3 LTS` and `5.0.0`.
- First release supports Windows only, tested on Windows 11. Other operating systems are unverified. The assemblies are not technically restricted to Windows.

## What exists and works

### Unity package

- **Explorer window**: search local folders, Poly Haven and multiple hosted JSON catalogs. Supports provider/all filtering, Name/Type/Provider sorting, curation filters, list and compact views, paged hosted catalogs, previews, variants, thumbnails and multi-selection. Provider tags are visible in asset details.
- **Curation**: favorites, tags, review status, custom metadata, comments and collections are saved project-locally under `ProjectSettings/AssetExplorer/`. Annotations have schema/backup/corrupt-load recovery.
- **Import**: explicit reviewed single-file, prepared OBJ/FBX bundle and `.blend` imports. Batch import handles up to 50 assets through the same service and uses the same default provenance store. Imports use unique paths under `Assets/ImportedCatalog/` and append per-file provenance to `ProjectSettings/AssetExplorer/imports.json`.
- **Remote safety**: remote imports are disabled by default. Archives, scripts, executables, unresolved dependencies, unsafe paths and overwrites are rejected. Bundles allow at most 64 files and 150 MiB aggregate; MTL is capped at 2 MiB and OBJ/MTL lines at 64 KiB UTF-8. Catalog JSON is capped at 5 MiB and thumbnails at 2 MiB.
- **`.blend` conversion**: a staged copy is inspected and converted to FBX plus textures through an installed Blender CLI using the versioned `unity-fbx-v1` profile. The original `.blend` is never modified or copied raw into `Assets/`. Converted imports can bind base-color, normal, metallic-smoothness and optional occlusion maps. Provenance records conversion details.
- **UI behavior**: Light and Dark themes, list and compact views, narrow layouts and keyboard-only journeys were checked in a live Editor on 2026-12-23. Selected rows use a tested high-contrast palette; the toolbar wraps at the minimum width; multiline annotation fields move focus with Tab without inserting tabs.
- **Optional CLI sample**: `Package/Samples~/UnityCLI/Editor/` exposes `asset_nexus search`, `inspect` and `import_asset` through Unity Pipeline. Base code compiles without Pipeline.
- **Release identity and migration (F2)**: menu and window use Asset Nexus; assemblies are `Sahara.AssetNexus.Editor` / `Sahara.AssetNexus.Editor.Tests`; User-Agent is `AssetNexus/0.1`. Stored paths (`ProjectSettings/AssetExplorerSettings.asset`, `ProjectSettings/AssetExplorer/`, `Library/AssetExplorer/`) and provider IDs stay unchanged, so existing project data keeps loading.

### Server, Admin and CI

- **Optional Rust service (`Server/`)**: loopback-only catalog, uploads, safe file/companion serving, annotations, review, suggestions, capture jobs/worker artifacts, archive/restore/delete, paged `/catalog.json` and token roles (`admin`, `agent`, `capture-worker`).
- **React Admin (`Admin/`)**: asset library with grid/list views, archive/restore/delete, bulk add from folder, bulk tag/capture/archive, human review, browser viewer and capture worker controls.
- **AI auto-tag tool**: opt-in command-line tool in `Admin/tools/auto-tag.ts`. It uses a local model in LM Studio by default (`qwen/qwen3-vl-4b`); Anthropic is an explicit choice that needs consent to send images. It supports dry-run and asset limits, reads keys from the environment and submits suggestions for human review. Live LM Studio run on 2026-12-23: 6 of 6 sample assets tagged in 33 seconds. No live Anthropic run was done.
- **CI (`.github/workflows/ci.yml`)**: Server gates, Admin gates and two parallel Playwright browser shard jobs (`1/2` and `2/2`). A local pre-run check compares the two shards with the full `playwright test --list`. Unity EditMode tests remain a local gate.
- **End-to-end journey (F1)**: a disposable Server handover library (206 active assets over two pages) loaded in the real Unity window; dashboard tags were visible; three assets batch-imported with checked OBJ/FBX materials, textures and server-matching SHA-256 provenance; an additional archive/restore round trip was visible after Refresh.

## Known limits

- Browser OBJ/MTL rendering uses declared companion materials (MTL 2 MiB, 64 KiB lines, at most 64 files; exact paths; vertex colours and neutral fallback for faces without material). Missing materials warn `materialsIncomplete` and are not colour-tagged by the auto-tag prompt. Uploaded `.blend` files show a browser placeholder with original download; browsers never convert them.
- No general PBR/FBX companion discovery, rename/move identity migration, cloud sync, LAN/TLS access, authenticated hosted providers, archive extraction, script/executable import, folder watching, or persistent local search index.
- Local catalog scans and final import steps still run on the Editor main thread; the 10,000-file performance benchmark in NFR-04 has not been measured.
- Unity embedded material binding is session-cached; a hard model reimport resets it. Add-asset companion selection is flat multi-file.
- `.blend` rig/skinned-mesh/animation parity is unverified (`bake_anim=False`). The optional `occlusion` map role is implemented but not exercised by fixtures or live evidence.
- Manual Provider-settings GUI clicks and live visual inspection of `.blend` imports in the window were not performed; `.blend` live verification used the shared prepared API.
- Poly Haven compatibility is verified only for the 2026-12-23 API snapshot; live provider responses can change.
- Intermittent `.meta` write failures (`Cannot open file ... .meta for write`) occur in some Unity asset-writing tests. Product code and tests do not suppress them; keep that run and repeat. The probe saw errors only in the normal workspace folder (5 lines in 3 runs) and none in a temp copy (0 in 3); cause unknown ([probe log](log-2026-12-23-meta-write-probe.md)).
- `.meta` files in `Package/` and `Package/Tests/Editor/Fixtures/blender/` carry stable GUIDs. Preserve them.
- Unity EditMode tests are not run in CI yet; they need a licensed Unity runner, matching Editor/Blender installs and a CI plan.

## Open decisions and work

- **AI auto-tag quality**: checked only on six simple sample assets and a few single pictures. The default model makes mistakes; complete-material OBJ captures now render MTL colours, while missing-material captures carry `materialsIncomplete` and are not colour-tagged.
- **Release channel**: publishing and distribution outside this repository have not been set up; the release identity, MIT license and Windows-only first platform are decided.
- **Old Unity support**: no work is planned for Unity versions older than 6000.6; B4 is dropped.

## Where to look

- [Testing](Testing.md): how to run each check and the latest result table.
- [Delivery plan](DeliveryPlan.md): completed work and open work.
- [Requirements](requirements.md), [Technical architecture](TechnicalArchitecture.md).
- [Package README](../Package/README.md) and [root README](../README.md).
- [Documentation index](README.md) and dated history logs under `Docs/log-*.md`.
- [Release decisions and migration record](log-2026-12-23-f2-release-decisions-and-migration.md).
