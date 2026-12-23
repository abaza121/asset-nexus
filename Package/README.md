# Unity Asset Explorer MVP (0.1.0)

**Starter source package for Unity 6+**. Editor-only UPM package with a searchable catalog browser, local files, Poly Haven (CC0), multiple hosted JSON manifests, asset annotations, collections, thumbnails, variant discovery, reviewed single-file and dependency-aware import, `.blend` model conversion to Unity FBX/textures via an installed Blender CLI, and opt-in Unity CLI commands.

> Development package, not a production-certified release. Dependency imports have fresh Unity 6000.6.0f1 / URP 17.6.0 execution evidence. See the [V1 usage and safety contract](Documentation~/DependencyImports.md) and [verification record](../Docs/log-2026-11-15-dependency-imports.md) for exact checks, results and limits. Live Poly Haven compatibility and the declared minimum Unity version remain unverified; optional CLI sample discovery is verified only against Unity 6000.6.0f1 / Pipeline 1.0.0 ([CLI research](../Docs/Research-06-UnityCLI.md)).

## Installation

1. Extract `UnityAssetExplorerMVP.zip` anywhere outside the Unity project. The extracted directory should contain `package.json`.
2. Create/open a **Unity 6** project. In **Window > Package Manager > + > Add package from disk**, select the extracted `package.json`.
3. Let Unity resolve `com.unity.nuget.newtonsoft-json`.
4. Open **Window > Asset Explorer**.
5. The local provider defaults to the project's `Assets/` directory; use the Provider settings foldout to change it.
6. Add an HTTPS hosted catalog manifest URL (one per line); click **Apply provider settings**.
7. Search and select an asset to preview, add comments/tags/custom metadata, favorite it or add it to a collection.
8. Choose a **Variant**, review its resolved file list/count/sizes, then click **Import into project**. Missing variants load automatically; **Refresh variants** retries discovery. Local OBJ follows explicit MTL/texture references. Supported declared hosted/Poly Haven bundles use the same importer. The unique output appears below `Assets/ImportedCatalog/` and its primary is selected.
9. For remote files, enable **Enable remote file imports** in Provider settings and click **Apply provider settings**, then select the asset again. Blocked variants explain why they cannot be imported. **Cancel import**, changing selection, searching again, or closing the window cancels staging before the final copy.
10. For `.blend` models, install Blender 4.2–5.x (tested: 5.2.3 LTS and 5.0.0) or set **Blender executable** in Provider settings (blank auto-detects). Preparation uses a read-only inspect pass; import converts a staged copy with the versioned `unity-fbx-v1` export profile into FBX + extracted textures and binds base-color/normal/metallic-smoothness maps. The original `.blend` is never modified or copied into `Assets/`; local external image references are discovered only beneath the `.blend` directory, while hosted/uploaded `.blend` uses declared image companions only. Missing/unsupported Blender, linked libraries, embedded scripts, escaping/missing/ambiguous references and unsupported maps fail closed.

## Hosted provider quickstart

`Samples~/HostedCatalog/` contains a fully self-contained manifest, `.obj` model and `.png` thumbnail. Publish that directory to an HTTPS static host such as GitHub Pages or Cloudflare Pages, **preserving the relative folder paths**. Set its manifest URL in Provider settings, e.g. `https://mydomain.example/catalog.json`.

The additive dependency schema and textured sample are documented in [Dependency imports](Documentation~/DependencyImports.md) and [sample instructions](Samples~/HostedCatalog/Dependencies/README.md). The original standalone sample remains unchanged. For localhost development, `http://localhost/...` is permitted, but ordinary HTTP hosts are rejected.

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
   # Import requires a real variant ID from inspect (prepared imports support declared
   # bundles and .blend conversion; remote files need remote-import permission enabled).
   unity command asset_explorer import_asset --id "<provider-id>:demo-crate-01" --variant obj-original
   ```

5. CLI results are JSON strings containing identifiers, metadata, annotations or imported paths. Search also includes provider errors. **Do not let AI agents call import without user approval**.

## Current behavior / limitations

- Catalog UI is a performant **ListView**, not yet a thumbnail-card grid. The selected asset has a preview panel.
- Poly Haven object include declarations and structured hosted dependencies normalize to reviewed plans. Malformed or unresolved variants remain blocked. Deterministic provider tests do not certify live API compatibility.
- No ZIP extraction, `.unitypackage` import, code execution, arbitrary/general PBR material conversion (the `.blend` V1 profile supports only Principled baseColor, normal, shared metallic/smoothness and optional occlusion roles), remote auth, global/team sync or semantic embeddings.
- Local folder indexing is a simple bounded recursive scan; very large catalogs need a persistent background index and better cancellation.
- Imported assets are copied into `Assets/ImportedCatalog/` with a unique path. `ProjectSettings/AssetExplorer/imports.json` records provenance. **No overwrite**.
- Final copy, native import/binding checks and provenance run on the Editor main thread and cannot be canceled. Prepared imports use atomic provenance publication and ownership-aware rollback for handled failures; residuals are explicit. Crash recovery and arbitrary concurrent importer changes are outside V1. Legacy unprepared API/CLI single-file completion retains earlier recovery limitations.
- Annotations and collections are stored at `ProjectSettings/AssetExplorer/annotations.json`. Configure your VCS policy for ProjectSettings as appropriate.
- Remote imports default off. Bundles allow at most 64 files / 150 MiB actual aggregate bytes; each remote file stays capped at 150 MiB. MTL is capped at 2 MiB and OBJ/MTL lines at 64 KiB UTF-8. Single local files retain their existing policy. See the linked contract for paths, checksum, cancellation and material limits.
- HTTPS URLs cannot redirect in this starter implementation. Some otherwise valid providers may need a redirect-aware, validated downloader.
- `.blend` conversion requires an installed Blender 4.2–5.x executable (Windows Blender 5.2.3 LTS and 5.0.0 executed; other OSes, Blender 4.2–4.x and 6.x remain unverified/rejected as applicable). Conversion runs off the Editor main thread in an owned temporary job under `Library/AssetExplorer/Blender/` with `ArgumentList`, `--background --factory-startup --disable-autoexec`, isolated user directories, bounded output, timeout/cancellation process-tree kill and owned-temp cleanup; this is a native third-party processor boundary, not a kernel sandbox. Converted `.blend` outputs are validated before commit (manifest <= 1 MiB, per-texture 64 MiB, <= 64 files / 150 MiB actual, no `.blend`/links/extra files) and receive an additive optional `Conversion` provenance record. Rig/skinned-mesh/animation parity is unverified (`bake_anim=False`); optional occlusion map binding is implemented but not exercised by committed fixtures. Server/Admin support for `.blend` upload/index/catalog and the neutral browser placeholder with original download/capture rejection is documented in [Server/README.md](../Server/README.md) and [Admin/README.md](../Admin/README.md).

## Files

- `Editor/Core/`: normalized models, provider registry, HTTP client, settings, JSON annotations.
- `Editor/Providers/`: local, Poly Haven, hosted JSON.
- `Editor/UI/`: UI Toolkit window.
- `Editor/Import/`: safe staging, Blender toolchain/inspect/export/conversion and main-thread import/binding.
- `Editor/Import/Blender/`: read-only `blend_inspect.py` and versioned `blend_export.py` helpers.
- `Tests/Editor/Fixtures/blender/`: committed packed/external `.blend` fixtures, generator and README with hashes.
- `Samples~/UnityCLI/Editor/`: opt-in CLI adapter.
- `Samples~/HostedCatalog/`: deployable sample static provider.
- `Documentation~/ImplementationPlan.md`: detailed architecture, milestones, acceptance tests and hardening backlog.

## Verification snapshot (2026-12-17)

- **Host package resolution and compile (earlier 2026-12-17 evidence):** `NexusWorkbench` references the package through portable `file:../../Package`; Unity regenerated the tracked lockfile version line to match. Unity `6000.6.0f1` recompiled cleanly (`compilationFailed:false`, `errors:[]`) and the latest clean full `Example.AssetExplorer.Editor.Tests` assembly passed **210/210** (0 failed, 0 skipped, 0 inconclusive) after transient known `.meta` race reruns (the earlier T07 run passed 209/209 in 89.38 s via `unity command` with temporary `AssetDatabase.DisallowAutoRefresh()` restored afterward). Results: `../TestResults/t12-editmode-rerun3.xml`, earlier `../TestResults/t07-unity-full-status.json`. The run includes `AnnotationStoreRecoveryTests` 19, `CatalogRefreshTests` 7, `ExplorerWindowTests` 5, `HostedProviderServerTests` 3 and the new T12 `HostedFbxBundleTests` 1; two direct batchmode attempts hit the known `.meta` write race (208/209 each).
- **Rust/Server and Admin gates:** T09 applied canonical rustfmt formatting to `Server/src/dependencies.rs`, `Server/src/files.rs` and `Server/tests/provider_dependencies.rs`; after that formatting-only change, `cargo fmt --manifest-path Server/Cargo.toml -- --check`, clippy (`-D warnings`), locked build and locked tests all passed (**89 passed, 0 failed, 0 ignored**). Admin typecheck, lint, build, unit tests 9/9, contract check 1/1 (regenerated OpenAPI companion route and generated TypeScript types/examples in sync), capture tests 8/8 and Playwright e2e 41/41 passed.
- **Optional CLI sample and Explorer UI:** the sample compiled with Pipeline 1.0.0, discovery listed `asset_explorer search`, `inspect` and `import_asset`, and a loopback local fixture search/inspect/import succeeded (`Assets/ImportedCatalog/crate.obj`, SHA-256 `b34c383582c67ae57e88ae0e76b89150b235007fa17d41c01c174b790545d939`) with temporary fixtures/settings restored; the Pipeline-free host passed **204/204** (`../TestResults/t05-pipeline-free-tests.xml`). Explorer sorting, fetched-result curation scope and list/compact-card controls are covered by 5 passing tests. CLI remote-disabled, unresolved-dependency and prepared-bundle paths were verified by source review and existing package tests, not separately toggled through the CLI.
- **T12 hosted FBX bundle test and T10 live Rust → Unity smoke:** `Package/Tests/Editor/HostedFbxBundleTests.cs` (with `Tests/Editor/Fixtures/basic-textured.fbx`) covers a hosted structured-dependency FBX bundle and passed 1/1 focused (`../TestResults/t12-hosted-fbx-filter.xml`). The T10 smoke passed 49/49 checks against a live built Rust server on a disposable loopback port/root/state: structured `/catalog.json` dependencies; exact-byte GET/HEAD for OBJ/MTL/texture (200 with matching media types/lengths) and escaping/unindexed rejection (400/404); a real Unity `6000.6.0f1` Explorer window through `HostedJsonProvider`/`AssetImportService` imported the textured OBJ bundle twice with URP/Lit material, texture binding, unique output folders and per-file SHA-256 provenance; live admin annotation edit + window Refresh picked up refreshed metadata; disposable corrupt-annotation reload recovered the valid `.bak` and preserved corrupt evidence; cleanup restored host settings, stopped the server, closed Unity, removed disposable assets/temp and left `git status --short NexusWorkbench` unchanged. Evidence: `../TestResults/t10-live-smoke-summary.json`, `../TestResults/t10-live-smoke-console.log`, `../TestResults/t10-live-smoke.py`, `../TestResults/T10LiveBundleSmoke.cs`.
- **Remaining open release gates:** Unity `6000.0` minimum-version matrix; public `com.example.asset-explorer` naming and code license/notice decisions; live Poly Haven compatibility; manual Explorer Light/Dark theme, keyboard navigation and view-mode checks (not performed); and CLI remote-disabled/unresolved/prepared-bundle rejection paths not separately toggled through `unity command`. The earlier open live Rust Admin annotation → Unity Refresh and live textured OBJ import UI smoke items are closed by the T10 49/49 run above. These remaining items are unverified and must not be treated as passed.

## Verification snapshot (2026-12-18)

Uploaded model companion bundles (Phase 5 U1-U5): Unity EditMode focused `BundleMaterialBindingTests` passed **8/8** (`../TestResults/u5-focused-editmode.xml`) and the full `Example.AssetExplorer.Editor.Tests` assembly passed **214/214** (`../TestResults/u5-full-editmode.xml`), recorded from the 2026-12-17 session and not re-run on 2026-12-18. `BundleMaterialBinder` now applies a deterministic unique diffuse-candidate fallback only to FBX bundles whose native import bound no diffuse texture (mismatched companion names such as `texture_0_base_color.png`); multiple or non-diffuse-only candidates still fail closed and OBJ behavior is unchanged. Unity embedded material binding is session-cached (a hard model reimport resets it). Rust gates re-run 2026-12-18 passed with **99 tests** (`cargo fmt --check`, `clippy -D warnings`, `build --locked`, `test --locked`); Admin gates re-run 2026-12-18 passed typecheck/lint/build, 14 unit tests, 1 agent-contract, 8 capture and 44 Playwright e2e tests. Browser OBJ/MTL material rendering remains the neutral fallback and Add asset companion selection is flat multi-file.

### `.blend` model support verification (2026-12-18)

Blender `.blend` support is verified on this Windows machine with Unity `6000.6.0f1` / URP `17.6.0` and installed Blender **5.2.3 LTS** plus **5.0.0** (`blend_inspect.py` SHA-256 `a7eaf252a625d1aa79f022582fa8b73c5760d4d4889ff81a5bd76fa5731dcf20`; `blend_export.py` profile `unity-fbx-v1`, exporter 1.0.0, SHA-256 `4dfee4402f02e7e63c0a78f4c727f0fd4ab3f863eeeb40fb216a72dba401af3c`; fixture hashes in `Tests/Editor/Fixtures/blender/README.md`). Focused EditMode suites passed: `BlenderToolchainTests` 18/18, `BlendImportPlanTests` 7/7, `BlendDependencyResolverTests` 8/8, `BlenderExportFixtureTests` 2/2, `BlenderModelConverterTests` 26/26, `BlendImportWorkflowTests` 5/5, `BlendMaterialBindingTests` 2/2 plus existing regressions. Clean full `Example.AssetExplorer.Editor.Tests` workbench assembly passed **282/282** (0 failed/skipped/inconclusive; `../TestResults/c02-full-editmode-clean2.json`; earlier runs hit the pre-existing transient `.meta` race) and the Pipeline-free host passed **282/282** (`../TestResults/c02-pipeline-free.xml`); the optional CLI sample compiled and discovered `asset_explorer search/inspect/import_asset` (`../TestResults/b06-cli-sample-discovery.json`). Live verification `B11LiveBlendSmoke` passed **42/42 checks** against a disposable loopback built Rust server and live Unity prepared path: local packed fixture imported twice (unique folders, bounds `(2.0, 0.5, 1.0)`, URP/Lit base/normal/metallic-smoothness maps and importer settings, `Conversion` provenance, source `.blend` unchanged, no raw `.blend` under `Assets/`), hosted uploaded `.blend` + companion bundle verified structured `/catalog.json` dependencies, exact-byte GET/HEAD `/files/{id}.blend` and companion URLs, hosted prepared import with remote gate/opt-in, bound `ExternalMaterial` base color and unchanged server storage; cleanup restored settings/provenance and left `git status --short NexusWorkbench` unchanged (`../TestResults/b11-live-blend/summary.json`, `../TestResults/b11-live-blend/unity-live-result.json`, `../TestResults/B11LiveBlendSmoke.cs`, `../TestResults/b11-live-blend-smoke.py`). Server/Admin `.blend` gates (Worker B C03, cited from the same tree) passed Rust `cargo fmt --check`/`clippy -D warnings`/`build --locked`/`test --locked` **102 passed**, Admin `typecheck`/`lint`/`build`/unit **15 passed**/agent-contract **1/1**/capture **8/8**/e2e **46/46**, plus a disposable live dashboard placeholder/original-download/capture-rejection check (**24 checks**) — see `../TestResults/c03-server-admin-blend/report.md`. Remaining `.blend` limitations: Windows Blender 5.2.3 LTS/5.0.0 only (4.2–4.x/other OS/Unity `6000.0` matrix unverified; 6.x rejected), rig/animation parity unverified (`bake_anim=False`), optional occlusion map role not fixture/live-exercised, manual Provider-settings GUI click and live visual `.blend` window inspection not performed (live import used the shared prepared API), and committed `.blend` fixtures are Unity auto-imported model assets with generated adjacent `.meta` files whose GUIDs must be preserved. Existing open gates (Explorer Light/Dark/keyboard/view checks, live Poly Haven compatibility, CLI rejection-path toggles, naming/licensing) remain open.

## Important provider credit

This package uses the Poly Haven API. Show "Powered by Poly Haven" clearly wherever Poly Haven assets are used. Its assets are CC0; its API additionally requires provider credit and a distinctive User-Agent. See https://polyhaven.com/our-api .
