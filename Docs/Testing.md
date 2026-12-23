# Testing and verification

This page describes how to run each check and records the latest result per suite. Older dated evidence was moved to [Testing history](log-2026-12-23-testing-history.md) and other dated logs under `Docs/`.

Evidence and logs live in the git-ignored local `TestResults/` folder unless noted. Do not link to files in that folder from tracked Markdown; name them as local evidence.

## Toolchains used by the recorded checks

- Windows 11 for the first release (Windows only; other operating systems are unverified).
- Unity **6000.6**, tested on **6000.6.0f1**; older Unity versions are unsupported and untested (B4 6000.0 matrix dropped by user decision on 2026-12-23). Pipeline `1.0.0`, Test Framework `1.8.0`, URP `17.6.0`, Newtonsoft `3.2.2` resolved in `NexusWorkbench`.
- Rust `1.100.0` with locked dependencies.
- Node `24.14.1`, npm `11.19.0`, Playwright `1.65.1`.
- Blender 4.2–5.x accepted for `.blend`; recorded runs used Windows Blender `5.2.3 LTS` and `5.0.0`.

## Server and Admin checks

Run from the workspace root. Use disposable roots, state and tokens; never point failure tests at real project data.

```powershell
cargo fmt --manifest-path Server/Cargo.toml -- --check
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
cargo build --manifest-path Server/Cargo.toml --locked
cargo test --manifest-path Server/Cargo.toml --locked

npm --prefix Admin ci --ignore-scripts
npm --prefix Admin run typecheck
npm --prefix Admin run lint
npm --prefix Admin run build
npm --prefix Admin run test -- --run
npm --prefix Admin run test:agent-contract
npm --prefix Admin run test:capture
npm --prefix Admin run test:e2e
```

`test:capture` runs the capture Playwright specs and needs Chromium (`npm --prefix Admin exec -- playwright install chromium`). `test:e2e` runs the full browser suite; the build server and `Admin/dist` must exist first.

CI splits only the browser suite into two matrix jobs with Playwright shards:

```powershell
node .github/scripts/check-playwright-shards.mjs
npm --prefix Admin run test:e2e -- --shard=1/2
npm --prefix Admin run test:e2e -- --shard=2/2
```

The shard check runs `playwright test --list` for the full suite and both shards. It fails if the shard union has missing, extra or duplicate tests. It does not hard-code a test count. Do not add Playwright retries.

## Unity EditMode checks

Run from the workspace root with `NexusWorkbench` closed in other Editor processes. Do not run two Editors on the same project. This uses the normal Unity Hub path; locate the installed Editor if it differs.

```powershell
$unityEditor = 'C:\Program Files\Unity\Hub\Editor\6000.6.0f1\Editor\Unity.exe'
if (-not (Test-Path -LiteralPath $unityEditor)) { throw 'Locate the installed Unity Editor executable first.' }
$workbenchPath = Join-Path (Get-Location) 'NexusWorkbench'
$resultsDirectory = Join-Path (Get-Location) 'TestResults'
New-Item -ItemType Directory -Path $resultsDirectory -Force | Out-Null
& $unityEditor -batchmode -projectPath $workbenchPath -runTests -testPlatform EditMode -assemblyNames Sahara.AssetNexus.Editor.Tests -testResults (Join-Path $resultsDirectory 'editmode.xml') -logFile (Join-Path $resultsDirectory 'editmode.log')
```

Omit `-quit`; the inspected Test Framework SettingsBuilder warns it prevents command-line tests. Inspect the result XML and log: require a nonzero test count and no unexplained failures or skips. A process exit alone is not a pass.

Focused suites can be run with the same command plus `-testFilter <name>` (or with `unity command ... --filter <name>` and status polling). Useful filters include `ExplorerWindowTests`, `SelectedAssetImportTests`, `BatchImportWindowTests`, `BundleWindowLifecycleTests`, `BlenderToolchainTests`, `BlendImportPlanTests`, `BlendDependencyResolverTests`, `BlenderExportFixtureTests`, `BlenderModelConverterTests`, `BlendImportWorkflowTests`, `BlendMaterialBindingTests`, `BundleCommitTests`, `HostedPaginationTests` and `CatalogRefreshTests`.

The `.meta` write failure (`Cannot open file ... .meta for write`) is intermittent in asset-writing tests. Keep that run and repeat; product code and tests do not hide it. The 2026-12-23 watcher comparison counted 5 error lines in 3 workspace runs versus 0 in 3 alternated runs of a temp copy; see [the probe log](log-2026-12-23-meta-write-probe.md). When the error appears, run the suite from a copy of `NexusWorkbench` (with `Library` and sibling `Package`) in a new short-path folder outside the workspace, as in the probe log; do not run copies and the workspace Editor at the same time.

## Manual and live checks

Run a live Unity Editor for UI checks. Set the theme through the Editor, resize the window to normal and narrow widths, and inspect each screenshot. Do not leave the Editor in Play Mode.

1. Compile without the optional CLI sample. Open **Window > Asset Nexus**. Search a local fixture and inspect identity, unknown license, preview and variants.
2. Configure two hosted catalog URLs. Search `crate`; check separate provider IDs, relative URLs and independent provider errors.
3. Save favorite, tags, review status, custom metadata, a comment and a collection. Reopen the Editor and verify all fields. Check that filters apply to fetched results only.
4. Test remote-disabled rejection, then explicitly enable remote imports and import a small declared bundle twice. Verify unique output paths, material binding and provenance hashes.
5. Exercise rapid selection, search cancellation, window close during staging, repeated opening, long text, keyboard traversal, both Editor themes, narrow width and display scaling. Check focus visibility and Console output.
6. Run real OS key events through search, selection, variant choice, import, cancel, batch removal and annotation save.
7. For `.blend`, run the focused Blender tests and the live smoke with a disposable loopback server and host backup. Verify conversion provenance, material maps, source unchanged and no raw `.blend` under `Assets/`. Clean up disposable assets and restore settings.
8. For live Poly Haven, use a separate opt-in run against the public API. Record the date and results; do not make deterministic tests depend on public uptime.
9. For optional CLI, copy the sample into a temporary `Assets/Editor` folder, compile, discover commands and test refusals/import with disposable fixtures, then remove the sample and recompile clean.

Enter Play Mode only to confirm the Editor-only assembly adds no player dependency.

## Latest results

| Suite or check | Latest result | Date |
|---|---|---|
| Server Rust gates (`fmt`, `clippy`, `build`, `test --locked`) | Pass; 119 tests passed, 0 failed (A5 record in `tasks/bulk-release/todo.md`) | 2026-12-23 |
| Admin `typecheck`, `lint`, `build` | Pass (A5 record) | 2026-12-23 |
| Admin unit tests (`vitest run`) | 112 passed (A5/F1a record) | 2026-12-23 |
| Admin agent-contract | 1 passed (A5 record) | 2026-12-23 |
| Admin capture tests | 8 passed (A5 record) | 2026-12-23 |
| Admin Playwright browser suite | 91 tests in two parts: shard 1/2 = 57, shard 2/2 = 34 (57 + 34 = 91; F1c shard check) | 2026-12-23 |
| Unity EditMode full `Sahara.AssetNexus.Editor.Tests` | 331 passed, 0 failed/skipped/inconclusive, 203.3 s from a short-path copy (`final-full.xml`), 0 `.meta` error lines; 2 pre-existing CS1998 async warnings in test files. This run compiled the base package without the optional CLI sample. | 2026-12-23 |
| Legacy data compatibility (`LegacyDataCompatibilityTests`) | 3/3 passed (old annotations/collections load and survive save; old provenance survives append; old settings field names/path kept). Real old-version copy check: settings, annotations, collections and provenance loaded and saved with nothing lost; old saved Editor layout loaded and reopened Asset Nexus window without error. | 2026-12-23 |
| Optional Unity CLI sample (batch mode) | Copied sample compiled in a short-path copy into `Assembly-CSharp-Editor`; `CommandRegistry.DiscoverCommands()` found `asset_nexus search`, `asset_nexus inspect`, `asset_nexus import_asset` from `Sahara.AssetNexus.AssetExplorerCliCommands`. Base package compiles and tests without the sample. | 2026-12-23 |
| F2 real-window check (no injected fields) | Menu `Window > Asset Nexus` opened title `Asset Nexus`; local-folder search found 3 fixtures; single import `alpha.obj` succeeded; 2-asset batch import `beta.obj` + `gamma.obj` succeeded; annotation favorite/tags/status/metadata/comment saved, window closed and reopened from menu, all controls and records matched; provenance 3 new records with matching SHA-256; settings/records restored. | 2026-12-23 |
| F1c live Unity journey (disposable handover library) | 206 active assets over 2 pages, unique, swatch.png absent; dashboard tags visible on supply_crate.obj, rail_crate.fbx and icon.png; real-window 3-asset batch import (7 files) with server SHA-256 provenance and URP/Lit OBJ/FBX materials/textures; archive/restore + Refresh 206→205→206; finished-batch screenshot inspected | 2026-12-23 |
| B3 focused Unity suites | `ExplorerWindowTests` 9/9, `SelectedAssetImportTests` 18/18, `BatchImportWindowTests` 14/14, `BundleWindowLifecycleTests` 9/9 | 2026-12-23 |
| B3 light/dark/narrow visual layout and keyboard journey | 28 screenshots inspected; 15 keyboard screenshots; fixes covered by tests | 2026-12-23 |
| B3 live paged catalog | 520 assets over 3 pages, refresh/archive/search, 3-asset batch import with provenance | 2026-12-23 |
| B3 live Poly Haven | 2405 assets (522 models), `polyhaven:Barrel_01` 304 variants, `fbx/1k/fbx` 5 files imported after opt-in | 2026-12-23 |
| B3 CLI refusals | Remote-disabled, unresolved dependency, unprepared local bundle and hosted missing companion all refused clearly with unchanged state | 2026-12-23 |
| `.blend` live smoke | 42/42 checks passed; Blender 5.2.3 LTS and 5.0.0 test runs passed | 2026-12-18 |
| `.meta` write-race investigation | Workspace: 5 `.meta` error lines in 3 runs (324/326, 325/326, 324/326). Temp copy: 0 error lines in 3 runs (326/326 each). Cause not isolated. | 2026-12-23 |

## Continuous integration

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on pushes, pull requests and manual dispatch on `windows-2025`. It uses Rust `1.100.0`, Node `24.14.1` and npm `11.19.0`. A newer run on the same branch or pull request cancels the older one. The workflow has read-only `contents` permission and pins third-party actions to commit SHAs.

- **Server gates** (30 min): toolchain setup, Cargo cache, `cargo fmt --check`, `clippy -D warnings`, `build` and `test --locked`. On failure it redacts `ci-logs/` and uploads `server-test-results-<run_attempt>`.
- **Admin gates** (45 min): Rust build, Node/npm/Deps setup, Chromium install, Playwright shard partition check, `typecheck`, `lint`, `build`, unit tests, agent-contract and capture tests. It does not run the full browser suite. On failure it redacts `ci-logs/` and `Admin/test-results/` and uploads `admin-test-results-<run_attempt>`.
- **Admin browser shard** (45 min, matrix `1/2` and `2/2`, fail-fast false): same Rust/Node/npm/deps/Chromium setup, server build, UI build and `test:e2e -- --shard=<shard>/2`. On failure it redacts `ci-logs/` and `Admin/test-results/` and uploads `admin-e2e-results-shard-<shard>-<run_attempt>`.

Redaction runs before every upload so disposable fixture tokens in traces are overwritten; token files and server state stay in the runner's temporary folder and are not uploaded. The live GitHub job log is not rewritten.

**Unity EditMode tests are not run in CI**; they remain a local gate. Adding them needs a Unity license/runner decision, an Editor matching `6000.6.0f1`, and Blender 4.2–5.x or an explicit decision to keep real-Blender tests local.

## Historical records

- [Testing history](log-2026-12-23-testing-history.md): archived previous Testing.md content and dated check details.
- [Current state history](log-2026-12-23-current-state-history.md), [DeliveryPlan history](log-2026-12-23-delivery-plan-history.md), [Package README history](log-2026-12-23-package-readme-history.md), [root README history](log-2026-12-23-root-readme-history.md), [`.meta` write probe](log-2026-12-23-meta-write-probe.md).
- Existing session logs: `Docs/log-2026-11-14-*.md`, `Docs/log-2026-11-15-*.md`.
