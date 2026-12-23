# Asset Nexus verification plan

Current import verification: the authored Editor assembly and deterministic filesystem/loopback fixtures exist in `Package/Tests/Editor/`. The workbench includes the package in `testables`. See the [dependency-import execution record](log-2026-11-15-dependency-imports.md) for final counts and artifacts. Historical documentation-only baseline results do not satisfy these gates.

From `NexusWorkbench/`, outside Play Mode:

```powershell
unity command editor set_auto_tick --enabled true --persist false --format json
unity command script recompile --format json
unity command script recompile_status --format json
unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json
unity command test status --format json
```

Poll compile and test status to completion; require a nonzero count with no unexplained failures/skips. Restore temporary auto-tick state afterward. Installed Pipeline 1.0.0 uses `--enabled`, despite older skill examples using `--enable`. A compile request or process exit is not a successful test result.

The reviewable `TestResults/LocalBundleWindowSmoke.cs` entries `Run` and `HostedRun` exercise actual search/selection, reviewed sets, remote opt-in, two keyboard imports, native texture paths and all provenance hashes. `SampleBundleWindowSmoke.HostedRun` serves the final distributed sample. Each uses a private destination/store, cleans owned fixtures and restores selection/remote settings in memory. They leave a check window for appearance inspection; call their `Close` entry afterward. `ThemeCheck` changes the Editor skin for approved appearance checks; restore the original skin. These local helpers and raw results are verification artifacts, not shipped package dependencies.

Focused suites include `ImportPlanTests`, `ObjDependencyResolverTests`, `BundleStagingTests`, `ImportRecordStoreTests`, `BundleCommitTests`, `BundleMaterialBindingTests`, `LocalBundleWorkflowTests`, `PolyHavenDependencyTests`, `HostedDependencyTests`, `HostedFbxBundleTests`, `BundleWindowLifecycleTests`, `DependencyImportSafetyTests` and the retained `SelectedAssetImportTests`. Use `--filter <fixture>` with the same async/poll sequence. Real byte-limit cases allocate/transfer up to 150 MiB; allow about 90 seconds for a full run. Native URP checks render and assert the basic surface, as well as inspecting texture objects.

## Setup and test boundaries

Complete the remaining [Delivery D1](DeliveryPlan.md) checks: verify the now-configured sibling package reference, compile it without the optional CLI sample, and record host/package/resolved dependency versions. Use disposable data for destructive/error cases and preserve existing curation files.

Authored test location: `Package/Tests/Editor/`, with Editor-only assembly `Example.AssetExplorer.Editor.Tests` referencing the production assembly and test framework. Keep the package in host `testables` for discovery as a dependency; confirm the actual tests appear. This is consistent with [Unity package test guidance](https://docs.unity.com/en-us/engine/6000.0/manual/packages-list/cus-pkg-development/cus-tests), accessed 2026-11-14. The test assembly is Editor-only and does not require Pipeline.

Prefer deterministic provider/HTTP/filesystem fixtures. Live Poly Haven availability is an opt-in integration check, not a prerequisite for unit test success. Existing static singletons/current-directory storage may require a small injection seam when adding isolated tests; do not point failure tests at real project annotations.

## Broader delivery coverage (some still proposed)

| Area | Meaningful cases | Expected outcome |
|---|---|---|
| Registry/identity | Two hosted URLs with same entry ID; malformed global IDs; missing provider | Distinct global IDs or clear failures; no cross-provider annotation collision |
| Hosted schema | Missing assets, unknown version, duplicate/invalid IDs, relative URLs, missing fields | Defined validation errors; unknown values preserved; explicit partial-entry policy |
| Search | Healthy plus failing provider, canceled request, total cap | Healthy results retained, providerErrors accurate, cancellation not disguised as empty success |
| Local scan | No matches in large tree, unsupported files, inaccessible directories, symlinks | Bounded/responsive policy demonstrated; failures identified; identity changes documented |
| Curation | Round trip all fields/collections, malformed JSON, interrupted replace, repeated writer | Recoverable data and visible errors under the chosen single-writer policy |
| HTTP | Redirect, non-loopback HTTP, credentials, invalid scheme, allowed host policy, slow/chunked bodies | Reject forbidden targets; enforce counted byte limits and cancellation/deadlines |
| Media | Invalid bytes and huge decoded dimensions | Controlled failure and bounded memory; no stale preview attached |
| Import | Unsupported/unresolved variants, disabled remote, local missing file, unsafe/symlink destination | Reject before final project mutation under documented policy |
| Provenance | Two copies, hash match, failed record write after copy | Unique outputs with accurate records or explicit recoverable partial job state |
| CLI sample | Separate compilation/discovery, JSON serialization and shared service parity | Intended command names and parseable payloads, no Pipeline requirement in base package |

Some rows target missing hardening rather than describing current behavior. Write failing tests when implementing those requirements, then make the smallest supporting change.

## Batch execution

Run from the workspace root with the workbench closed in other Editor processes. This example assumes the normal Hub installation path; verify it on the actual machine. The assembly name below is the authored test assembly. Use a separate disposable host if the workbench is open; do not run two Editors on the same project.

```powershell
$unityEditor = 'C:\Program Files\Unity\Hub\Editor\6000.6.0f1\Editor\Unity.exe'
if (-not (Test-Path -LiteralPath $unityEditor)) { throw 'Locate the installed Unity Editor executable first.' }
$workbenchPath = Join-Path (Get-Location) 'NexusWorkbench'
$resultsDirectory = Join-Path (Get-Location) 'TestResults'
New-Item -ItemType Directory -Path $resultsDirectory -Force | Out-Null
& $unityEditor -batchmode -projectPath $workbenchPath -runTests -testPlatform EditMode -assemblyNames Example.AssetExplorer.Editor.Tests -testResults (Join-Path $resultsDirectory 'editmode.xml') -logFile (Join-Path $resultsDirectory 'editmode.log')
```

The invocation follows [Unity batch test guidance](https://docs.unity3d.com/6000.6/Documentation/Manual/test-framework/run-tests-from-command-line.html), accessed 2026-11-14, and was cross-checked against cached Test Framework 1.8.0 option parsing. Omit `-quit`: the inspected SettingsBuilder explicitly warns it prevents command-line test execution. Inspect logs and result XML, assert that the intended assembly ran with a nonzero test count, and record failures/skips. A process exit alone or zero tests does not satisfy a gate. Keep generated results out of a future source distribution.

## Manual end-to-end acceptance

1. Compile without sample; open `Window > Asset Explorer`; search a supported fixture under host Assets and inspect its ID, unknown license, and preview.
2. Serve the provided HostedCatalog layout via HTTPS or loopback HTTP; configure two independent catalog URLs. Search `crate`; confirm separate provider IDs and relative PNG/OBJ paths. The bundled OBJ is 245 bytes.
3. Make one provider fail; verify successful results plus its error. Test offline local-only selection as well as all-provider behavior.
4. Explicitly save favorite/tags/review state/custom metadata; add comment/collection; restart Unity and verify all fields. Confirm filtering is limited to fetched results.
5. With a deliberately selected fixture and authorization to import, first test the remote-disabled rejection, then enable remote imports and import `obj-original` twice. Verify unique outputs and both provenance records, including SHA-256.
6. Import the structured textured dependency sample twice and inspect its material/texture object paths and per-file hashes. Reject archives, scripts, unresolved dependency variants, `.prefab`, `.mat`, and unsupported `.hdr`/`.exr` variants without pretending a complete model/material was imported.
7. Exercise rapid selection, search cancellation, delayed preview/window closure, repeated opening, long text, keyboard traversal, both Editor themes, and display scaling. Inspect Console and object/memory lifetime.
8. After resolving the [CLI mismatch](Research-06-UnityCLI.md), import the optional sample in a separate baseline, discover commands, search/inspect, and test an authorized fixture import. Check its output against UI results.
9. Enter Play mode and verify the Editor-only assembly introduces no player dependency. Test a clean Unity 6000.0 install before claiming the package minimum.

## Evidence required

Record date, exact Editor/Pipeline/CLI versions, resolved Newtonsoft version, fixture IDs, commands, test counts, result/log locations, manual outcomes, failures, and unresolved limitations. For NFR-04 use the 20-run/10,000-file benchmark in [UX research](Research-04-ExplorerUXAndPerformance.md) and record hardware/storage plus cold/warm conditions. Do not substitute network latency for local-search timing or claim an unmeasured performance result.

## Continuous integration

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push, on pull requests and on manual dispatch, on `windows-2025` runners with Rust `1.100.0`, Node `24.14.1` and npm `11.19.0`. A newer commit on the same branch or pull request cancels the older run. The token is read-only, no secrets are used, and third-party actions are pinned to commit SHAs.

| Job | Runs | Time limit |
|---|---|---|
| Server gates | `cargo fmt --check`, then `clippy -D warnings`, `build` and `test` with `--locked` | 30 min |
| Admin gates | `npm ci --ignore-scripts`, Playwright Chromium install, debug server build, then `typecheck`, `lint`, `build`, `test -- --run`, `test:agent-contract`, `test:capture`, `test:e2e` | 45 min |

The UI build comes before the unit tests on purpose: the agent contract test is part of `test -- --run` and starts the debug server with `Admin/dist`, so a clean checkout needs both builds and Chromium first.

A failed run keeps command logs, and for the Admin job Playwright traces and test output, as artifacts for 7 days. Token files and server state stay in the runner's temporary folder and are not uploaded. Traces and failure logs do record the disposable fixture tokens, so [`.github/scripts/redact-artifacts.py`](../.github/scripts/redact-artifacts.py) overwrites every 64-hex string (tokens and SHA-256 values alike) before the upload. The live job log on GitHub is not rewritten.

**Unity EditMode tests are not run in CI; they remain a local gate** (see [Batch execution](#batch-execution)). Adding them would need:

- A Unity license stored as a repository secret, and a decision on which license terms allow that use.
- An Editor matching the host version (`6000.6.0f1`, and `6000.0` once the minimum is verified): a container image or a runner with the Editor installed. The current suite has been run only on Windows.
- Blender 4.2–5.x on the runner, or an explicit decision to leave the real-Blender tests local.

## Paged hosted catalogs and batch import (2026-12-23)

Unity `6000.6.0f1` EditMode, `NexusWorkbench`, `-runTests -testPlatform EditMode -assemblyNames Example.AssetExplorer.Editor.Tests` (results under `TestResults/bulk-release/b2/`):

- **Red before implementation:** `red-pagination-failing.xml` — `HostedPaginationTests` failed against the single-page `HostedJsonProvider`.
- **Paged catalog focused fixtures:** `HostedPaginationTests` **11/11 passed** (`hosted-pagination.xml`); all `Hosted*` fixtures **33/33 passed** (`hosted-affected.xml`). Covers multiple pages, unchanged IDs relative URL resolution and caching, foreign links (host/scheme/port/path), repeated and self-looping links, over/at 16 pages, failing later page, cancellation with no partial cache, refresh, and duplicate IDs (first wins).
- **Batch import focused fixtures (B2 review fixes):** `BatchImportTests` 8 and `BatchImportWindowTests` 12, **20/20 passed** (`review-batch.xml`); `CatalogRefreshTests` **10/10 passed** (`review-catalog.xml`, including overlapping search, failed search and new user selection winning). Covers mixed ready/blocked assets, failure in the middle, cancellation between assets and during staging, 50-asset limit (and removing from 51 down to 50 starting preparation), bundle provenance and unique folders matching single import, default/change/remove variant, removing a row keeping other choices/resolved sets without re-lookup or rebuild, lazy variant lookup, single-selection details unchanged, selection across sort/filter/view/search, per-asset results and counts, window closed or details rebuilt during a batch (staging cleaned, earlier imports kept), list/rebuild controls disabled while importing and re-enabled on finish/cancel/failure with Cancel batch available, Shift+Arrow shrink/extend/scroll, no stale row-index callbacks and no stale callbacks. `batch-focused-meta-race.xml` records an earlier 14/15 run with the transient `.meta` write race; `review-full-meta-race.xml` records the same race in `BundleCommitTests` on the B2 review pass.
- **Full assembly:** clean run **316 total, 316 passed, 0 failed, 0 skipped, 0 inconclusive** (`review-full-editmode.xml`, 151.0 s, no compiler errors or warnings). The previous review run passed **315/316** with the transient `.meta` write race in `BundleCommitTests.RepeatImportsUseDistinctFoldersAndPreserveEarlierRecords` (`review-full-meta-race.xml`). Earlier B2 runs remain in `full-editmode.xml` (308/308) and `full-editmode-meta-race.xml` (305/308).
- **Live batch-view visual check (2026-12-23, 6000.6.0f1):** disposable local fixtures in a live `NexusWorkbench` Editor: ready assets with one blocked asset, 51-asset limit, run in progress, and finished results (imported/failed/skipped counts and per-asset results), in Dark and Light and at normal (1120 px) and narrow (680 px) widths — 16 screenshots `TestResults/bulk-release/b2/batch-{ready,over50,running,finished}[-narrow]-{dark,light}.png`, with `visual-check-{dark,light}.json` recording clean cleanup (`leftoverStaging: []`, destination/root removed, remote setting restored, original dark theme restored). Inspected fixes: readable B/KB/MB sizes in rows and progress, singular/plural `Imported 1 file`, running summary/button no longer saying `Batch finished`, omitted zero resolving count, and 51-asset limit button wording `Import 51 assets`. Live key probe: built-in `SelectionType.Multiple` handled Ctrl+A and scrolled with Shift+Down, but Shift+Up from rows 1-3 extended to 0-3 instead of shrinking to 1-2, so the custom handler was kept/fixed (deferred enforcement after ListView's built-in mutation); observations in `live-key-probe.txt`.
- **Meta write error probe:** disposable `MetaProbe.cs` in the live Editor reproduced `Cannot open file ... .meta for write` after 15-24 rapid new-file imports; the `.meta` existed with valid GUID, retry+Refresh kept the same GUID/path, bytes were unchanged and the asset loaded as `GameObject` — no asset damage observed. External watchers present include the session's `tgrep serve` indexing this checkout, Windows Search, Defender and OneDrive; exact lock holder was not isolated. Details in `meta-errors-findings.md`; product code was not changed for this and tests do not suppress the error.
- **Not covered here:** B3 list/compact-view screenshots, broader keyboard-focus traversal outside Shift+Arrow/Ctrl+A and the batch view's keyboard-only end-to-end journey remain B3 checks; this checkout's tests did not add CI Unity execution.

## Rust service and admin panel checks (2026-12-17)

The optional local Rust service and admin panel have their own locked toolchain and check commands documented in [Server/README.md](../Server/README.md) and [Admin/README.md](../Admin/README.md); final executed gates and counts are recorded in the [implementation record](log-2026-11-15-rust-admin-implementation.md) and local reports under `TestResults/rust-admin/`. Run the Rust gates (`cargo fmt ... --check`, `cargo clippy ... -D warnings`, `cargo build --locked`, `cargo test --locked`) and Admin gates (`npm --prefix Admin run typecheck`, `lint`, `test -- --run`, `build`, `test:capture`, `test:agent-contract`, `test:e2e`) from the workspace root against disposable roots/state; no cloud account or AI vendor is needed. For the Unity host on this GUI machine, full EditMode assembly runs needed `AssetDatabase.DisallowAutoRefresh()` temporarily and restored `AssetDatabase.AllowAutoRefresh()` afterward to avoid the known unrelated `.meta` write race; the batch alternative above remains documented. Platform note: the `#[cfg(unix)]` unreadable-directory test is not compiled/executed on Windows, and this Windows host was the only platform executed.

## T12 hosted FBX bundle test and T10 live Rust-to-Unity smoke (2026-12-17)

`Package/Tests/Editor/HostedFbxBundleTests.cs` (with `Package/Tests/Editor/Fixtures/basic-textured.fbx`) covers a hosted structured-dependency FBX bundle; its focused run passed 1/1 (`TestResults/t12-hosted-fbx-filter.xml`) and the clean full `Example.AssetExplorer.Editor.Tests` assembly passed 210/210 after transient known `.meta` race reruns (`TestResults/t12-editmode-rerun3.xml`). The live T10 evidence passed 49/49 checks against a built Rust server on a disposable loopback port/root/state: structured `/catalog.json` dependencies; exact-byte GET/HEAD for OBJ/MTL/texture (200, matching media types/lengths) and escaping/unindexed rejection (400/404); real Unity `6000.6.0f1` Explorer-window import twice through `HostedJsonProvider`/`AssetImportService` with URP/Lit material binding, unique output folders and per-file SHA-256 provenance; live admin annotation edit plus window Refresh picking up refreshed metadata; corrupt-annotation reload recovering the valid `.bak` while preserving corrupt evidence; and cleanup that restored host settings, stopped the server, closed Unity, removed disposable assets/temp and left `git status --short NexusWorkbench` unchanged. Raw summary, console log, script and helper source are `TestResults/t10-live-smoke-summary.json`, `TestResults/t10-live-smoke-console.log`, `TestResults/t10-live-smoke.py` and `TestResults/T10LiveBundleSmoke.cs`. These runs close the earlier open T01 manual companion HTTP loopback bytes check, T03 corrupt-annotation reload smoke, C02 live Refresh workflow and C04 live textured OBJ import UI smoke; manual Explorer Light/Dark theme, keyboard navigation and view-mode checks, live Poly Haven compatibility, CLI rejection-path toggles, naming/licensing decisions and the Unity `6000.0` minimum-version matrix remain unverified.

## Uploaded model companion bundles (2026-12-18)

Phase 5 (U1-U5) upload/store/serve/viewer work and the Unity FBX fallback were verified with these commands and evidence:

- **Rust/Server (re-run 2026-12-18):** `cargo fmt --manifest-path Server/Cargo.toml -- --check` exit 0; `cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings` exit 0; `cargo build --manifest-path Server/Cargo.toml --locked` exit 0; `cargo test --manifest-path Server/Cargo.toml --locked` **99 passed, 0 failed, 0 ignored**. Bundle upload tests cover one `file` plus optional `companion` parts for `.obj/.fbx`, <=64 files / 150 MiB aggregate caps, companion extension/relative-path/duplicate validation, hidden `uploads/.companions/{id}/` storage and `asset_companions` rows, public companion manifest/bytes routes with traversal rejection, `/catalog.json` structured dependencies for uploaded bundles, and unchanged scanned FBX (`["unverified-companions"]`) / scanned OBJ behavior.
- **Admin (re-run 2026-12-18):** `npm --prefix Admin run typecheck` and `lint` exit 0; `npm --prefix Admin run test -- --run` **3 files / 14 tests passed**; `npm --prefix Admin run build` exit 0 (upstream Radix `use client` warnings only); `npm --prefix Admin run test:agent-contract` **1/1** (OpenAPI companion routes and generated TS in sync); `npm --prefix Admin run test:capture` **8/8**; `npm --prefix Admin run test:e2e` **44/44 passed** (includes `add-asset.spec.ts`, `viewer.spec.ts` companion/role-fallback and capture-worker allowlist cases).
- **Unity EditMode (recorded 2026-12-17, not re-run 2026-12-18):** focused `BundleMaterialBindingTests` **8/8** (`TestResults/u5-focused-editmode.xml`) covers the FBX unique-diffuse fallback (`texture_0_base_color.png`, replay), ambiguous diffuse candidates and non-diffuse-only companions failing closed; full `Example.AssetExplorer.Editor.Tests` **214/214** (`TestResults/u5-full-editmode.xml`).
- **Live Aegis upload (U4):** `TestResults/dashboard-demo/aegis-textured-front.png` and `aegis-textured-isometric.png` show the textured browser preview; a 2026-12-18 loopback re-check of demo server `127.0.0.1:8787` (PID 39772) confirmed `/catalog.json` 200 (8 assets), structured companions for asset `1f127da6-a4d9-44e8-836f-9096e727f196`, `GET /files/{id}/companions` 200 with four items, and `HEAD .../companions/texture_0_base_color.png` 200 `image/png` length `5283214`. Scanned FBX entries retained `["unverified-companions"]` and scanned `crate.obj` retained structured OBJ companions.

Remaining limitations: browser OBJ/MTL material rendering is still the neutral fallback; Add asset companion selection is flat multi-file; Unity embedded material binding is session-cached (hard model reimport resets it); an untracked imported Aegis copy remains under `NexusWorkbench/Assets/ImportedCatalog/Aegis-Rail-Artilleryfbx_6b660e0b065a453cb1c670ae834e5963/` from the live check. Earlier open gates (Explorer Light/Dark and keyboard manual checks, live Poly Haven compatibility, CLI rejection-path toggles, Unity `6000.0` minimum-version matrix, naming/licensing decisions) remain unverified.


## `.blend` model support verification (2026-12-18)

Verification for the `.blend` feature (B01–B11 in `tasks/todo.md`) was executed on 2026-12-18 on this Windows machine with Unity `6000.6.0f1`, Pipeline `1.0.0`, installed Blender **5.2.3 LTS** (`C:\Program Files\Blender Foundation\Blender 5.2\blender.exe`) and secondary installed Blender **5.0.0** (`...\Blender 5.0\blender.exe`). Script and fixture hashes used by the evidence:

- `Package/Editor/Import/Blender/blend_inspect.py` SHA-256: `a7eaf252a625d1aa79f022582fa8b73c5760d4d4889ff81a5bd76fa5731dcf20`
- `Package/Editor/Import/Blender/blend_export.py` (profile `unity-fbx-v1`, exporter `1.0.0`) SHA-256: `4dfee4402f02e7e63c0a78f4c727f0fd4ab3f863eeeb40fb216a72dba401af3c`
- Fixtures: `basic-textured.blend` `85c307b58bc6d169f36fea86b8f18a3fd17e0d224a1613b4bc6b75b8b7b22847`; `external-textured/external-textured.blend` `c6fde16787b2ecfb4340f535326fda473d3490cbc84b71748691fa56e4ffb1d4`; `external-textured/textures/base_color.png` `5d318ee6d996ef5bb87eaa712e51adfc32506c06a6da99a5136f1aa9282024b8`. Fixture generation steps are in `Package/Tests/Editor/Fixtures/blender/README.md`.

### Focused Unity EditMode tests

Run from the workspace root with `unity command --project-path NexusWorkbench test run --mode editor --filter <name> --async-tests true --format json` and polling `unity command --project-path NexusWorkbench test status --format json` to completion (results under ignored `TestResults/`):

| Focused filter | Result | Evidence |
|---|---|---|
| `BlenderToolchainTests` | **18 passed, 0 failed/skipped** | `TestResults/b01-toolchain-tests.json` |
| `BlendImportPlanTests` | **7 passed** | `TestResults/b02-blend-import-plan.json` |
| `ImportPlanTests` / `HostedDependencyTests` / `SelectedAssetImportTests` | **36 / 12 / 15 passed** | `TestResults/b02-ImportPlanTests.json`, `TestResults/b02-HostedDependencyTests.json`, `TestResults/b06-SelectedAssetImportTests.json` |
| `BlendDependencyResolverTests` | **8 passed** (includes real-Blender fixture inspection) | `TestResults/b03-blend-dependency-resolver.json`; `TestResults/blender-b03-real-evidence.json` |
| `BlenderExportFixtureTests` | **2 passed** (real Blender 5.2.3 LTS + 5.0.0 exports and failure cases) | `TestResults/b04-blender-export-fixture.json`; `TestResults/blender-b04-real-evidence.json` |
| `BlenderModelConverterTests` | **26 passed** | `TestResults/b05-blender-model-converter.json` |
| `BlendImportWorkflowTests` | **5 passed** | `TestResults/b06-blend-import-workflow.json` |
| `BundleCommitTests` / `HostedFbxBundleTests` / `ImportRecordStoreTests` / `SelectedAssetImportTests` | **11 / 1 / 11 / 15 passed** | `TestResults/b06-BundleCommitTests.json`, `TestResults/b06-HostedFbxBundleTests.json`, `TestResults/b06-ImportRecordStoreTests.json`, `TestResults/b06-SelectedAssetImportTests.json` |
| `BlendMaterialBindingTests` / `BundleMaterialBindingTests` | **2 / 8 passed** | `TestResults/b07-blend-material-binding.json`, `TestResults/b07-BundleMaterialBindingTests.json`; `TestResults/blender-b07-binding-evidence.json`, `TestResults/blend-verified.png` |

### Full assemblies, compile and CLI sample

- `unity command --project-path NexusWorkbench script recompile` / `script recompile_status`: clean (`failed:false`, `errors:[]`, `compilationFailed:false`).
- Full `Example.AssetExplorer.Editor.Tests` assembly in `NexusWorkbench` (`unity command --project-path NexusWorkbench test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json` + status poll): final clean run **282 total, 282 passed, 0 failed, 0 skipped, 0 inconclusive** (127.73 s) — `TestResults/c02-full-editmode-clean2.json`. Earlier runs hit the pre-existing transient `.meta` write race (281/282 and 280/282); a temporary `AssetDatabase.DisallowAutoRefresh()` experiment was restored and the Editor restarted before the clean run. On 2026-12-18 that mitigation did not eliminate the transient race and the restored `AllowAutoRefresh` left an assertion state until restart; the accepted run was without it.
- Base package without `com.unity.pipeline`: `unity test TestResults/T05PipelineFreeHost --mode EditMode --filter Example.AssetExplorer.Editor.Tests --output TestResults/c02-pipeline-free.xml --timeout 900` — **282 total, 282 passed, 0 failed, 0 skipped** (126.9 s). That disposable host references only `com.unity.test-framework` + `com.example.asset-explorer` (no Pipeline/URP) and compiled the updated base package/tests.
- Optional CLI sample: copied `Package/Samples~/UnityCLI/Editor/AssetExplorerCliCommands.cs` into a temporary `Assets/__NexusCliSampleCheck`, `script recompile` clean and `unity command --project-path NexusWorkbench --query asset_explorer --format json` discovered `asset_explorer search`, `asset_explorer inspect`, `asset_explorer import_asset`; the temporary folder was deleted and recompile returned clean/`up_to_date` — `TestResults/b06-cli-sample-discovery.json`. CLI `.blend` import/rejection paths were not separately toggled through `unity command` (shared prepared API is covered by tests/helper).
- B01 settings check via `script eval` (with settings backup restored byte-identical): missing executable reported `Blender unavailable: Blender executable not found ...`; blank path auto-detected `Blender 5.2.3` — `TestResults/b01-manual-blender-settings.json`. No literal Provider-settings GUI click was performed.

### Live `.blend` verification (local + hosted/Rust-served)

Script/helper/evidence: `TestResults/b11-live-blend-smoke.py`, `TestResults/B11LiveBlendSmoke.cs`, `TestResults/b11-live-blend/summary.json`, `TestResults/b11-live-blend/unity-live-result.json`, `TestResults/b11-live-blend/unity-live-envelope.json`, `TestResults/b11-live-blend/toolchain.json`. The Python smoke started the built `Server/target/debug/asset-nexus-server.exe` on a disposable IPv4 loopback port/root/state with an outside-root admin token, uploaded the external `.blend` + declared image companion `textures/base_color.png` through the authenticated multipart API, and ran `B11LiveBlendSmoke.Run` in the live `NexusWorkbench` Unity Editor via `unity command script run --file ../TestResults/B11LiveBlendSmoke.cs --entry B11LiveBlendSmoke.Run ...`. All **42 checks passed**; the helper used `LocalFolderProvider`/prepared `AssetImportService` for the local packed fixture (twice) and `HostedJsonProvider`/prepared `AssetImportService` for the hosted uploaded bundle (a live UI-window click smoke was not repeated; the window and helper share the prepared API and window plumbing was previously exercised by T10).

Verified results:

- **Local packed fixture:** imported twice through `PrepareAsync` → `StagePreparedAsync` (real Blender inspect/export) → `CompleteImport`; distinct unique folders, 4 converted outputs (FBX + base/normal/metallic-smoothness PNGs), bounds `(2.0, 0.5, 1.0)` proving Blender Z-up → Unity Y-up and scale, URP/Lit material with `_BaseMap`/`_MainTex`, `_BumpMap` + `_NORMALMAP`, `_MetallicGlossMap` + `_METALLICSPECGLOSSMAP`/`_Metallic`/`_Smoothness`, normal `TextureImporterType.NormalMap` + sRGB false, metallic-smoothness sRGB false, model importer Local/InPrefab/ImportViaMaterialDescription, two additive provenance records with `Conversion` source path/SHA-256 (`85c307...`), Blender 5.2.3, profile `unity-fbx-v1`, script SHA-256, output mapping and material maps; original source `.blend` path/bytes unchanged; no raw `.blend` under the destination. B07 test additionally rendered the URP surface (`redPixels: 12800`, `TestResults/blend-verified.png`).
- **Hosted/Rust-served uploaded bundle:** `/catalog.json` exposed the uploaded `.blend` as `model` with structured dependency `{path:"textures/base_color.png", url:"files/{id}/companions/textures/base_color.png", sizeBytes:188}`; scanned `.blend` was indexed as `model`, omitted dependencies, and returned exact bytes; `GET/HEAD /files/{id}.blend` returned exact original bytes/headers; companion GET/HEAD returned exact image bytes/media type; escaping companion path was rejected (400/404, no outside bytes); stored `uploads/{id}.blend` and `uploads/.companions/{id}/textures/base_color.png` stayed exact; no server `.fbx` output. The Unity helper confirmed remote-disabled blocking, authorized opt-in, staged paths `{id}.blend` + `textures/base_color.png`, real Blender conversion to `{id}.fbx`, `ExternalMaterial` base-color binding to `textures/ExternalMaterial_baseColor.png` with exact companion bytes, bounds `(2.0, 0.5, 1.0)`, provenance `Conversion.SourceSha256` = uploaded original `.blend` SHA-256 (`c6fde167...`) and original `SourceUrl` = `/files/{id}.blend`; server storage remained unchanged after the import.
- **Cleanup/residuals:** summary records `serverStopped: true`, `serverPortClosed: true`, `disposableTempRemoved: true`, `hostSettingsRestored: true`, `gitStatusNexusWorkbenchUnchanged: true`, `leftoverSmokeAssets: []`; helper removed its disposable `Assets/__B11LiveBlendSmoke_*` destination and restored provenance bytes; no residual `Library/AssetExplorer` job/staging/scope directories. The pre-existing running Editor instance was left running as found.

### Server/Admin `.blend` gates (Worker B C03 evidence, cited)

`.blend` Server/Admin work (B08–B10) was executed by Worker B on the same working tree and is recorded in `TestResults/c03-server-admin-blend/report.md` with raw logs in `TestResults/c03-server-admin-blend/`: `cargo fmt --check` exit 0, `cargo clippy --locked --all-targets -- -D warnings` exit 0, `cargo build --locked` exit 0, `cargo test --locked` **102 passed / 0 failed / 0 ignored** (`04-rust-test.log`); Admin `typecheck`/`lint`/`build` exit 0, `test -- --run` **3 files / 15 passed**, `test:agent-contract` **1/1**, `test:capture` **8/8**, `test:e2e` **46/46** (`05`–`11` logs); disposable loopback dashboard/live check `TestResults/c03-server-admin-blend/live-check.mjs` / `live-check-result.json` (24 checks: `.blend` upload, placeholder, original download `/files/{id}.blend`, structured catalog dependency, companion exact bytes, scanned `.blend` omission, capture `422 UNSUPPORTED_CAPTURE`, loopback-only requests, cleanup) and screenshot `live-dashboard-blend-placeholder.png`. These Rust/Admin gates were not re-run by B11; they are cited from the same tree's Worker B evidence.

### `.blend` confirmed limitations and open gates

- Real Blender execution is verified only on this Windows machine with Blender **5.2.3 LTS** and **5.0.0**; other OSes, Blender 4.2–4.x, Blender 6.x, and the Unity `6000.0` minimum-version matrix remain unverified. The accepted toolchain range is 4.2–5.x; 6.x is rejected.
- Rig/skinned-mesh/animation parity is unverified (`bake_anim=False` static profile; armatures/empties are exported but not animated-verified). Optional `occlusion` map role is implemented in the manifest/exporter/binder contract but is not exercised by the committed fixtures or live evidence; only packed base/normal/metallic-smoothness (local) and external base-color (hosted) were executed.
- Manual Explorer Light/Dark theme, keyboard navigation, view-mode, Provider-settings literal GUI click, and live visual `.blend` model inspection in the window were not performed; live `.blend` import was verified via the shared prepared API helper. Live Poly Haven compatibility, CLI rejection-path toggles, public naming/licensing decisions and the Unity `6000.0` matrix remain open.
- Committed `.blend` fixtures under `Package/Tests/Editor/Fixtures/blender/` are imported by Unity as model assets with Unity-generated adjacent `.meta` files; preserve those GUIDs and do not hand-edit generated metadata. Historical `.meta` write races in asset-writing tests remain a known unrelated flakiness; the final 282/282 run above is the accepted evidence.
