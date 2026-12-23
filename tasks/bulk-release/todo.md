# Checklist: bulk add, library management and release readiness

Plan and shared contracts (K1-K3): [plan.md](plan.md). Tick a box only with evidence from an actual run. Raw logs go under the ignored `TestResults/bulk-release/`.

**Standard gates**
- *Server:* `cargo fmt -- --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked`, `cargo test --locked`, all with `--manifest-path Server/Cargo.toml`.
- *Admin:* `npm --prefix Admin run` `typecheck`, `lint`, `test -- --run`, `build`, `test:agent-contract`, `test:capture`, `test:e2e`.
- *Unity:* clean recompile and the full `Example.AssetExplorer.Editor.Tests` assembly in `NexusWorkbench`.

## Coordinator

- [x] **S01 Save the work.** Five commits pushed to `origin/feature/dependency-aware-imports-v1` on 2026-12-23. Imported Aegis assets stay on disk and out of Git.

## Lane A: Server and Admin

### A1 Archive, duplicate lookup and paged catalog (server)
- [x] K1 works as specified, including an interrupted delete recovered after restart, and refusal to delete scanned files or paths outside `uploads/`.
- [x] The migration is additive and is tested on a populated schema-10 database; assets, annotations and history survive.
- [x] K2 works, with limits and role checks tested.
- [x] K3 works: a library larger than one page returns every available asset exactly once across pages, and each page is under 5 MiB.
- [x] `openapi.json`, generated types and the Admin client schema match the server. Server and Admin gates pass.

A1 evidence (2026-12-23, logs in `TestResults/bulk-release/a1/`): fmt, clippy and build exit 0; `cargo test --locked` 119 passed, 0 failed (lifecycle and migration tests in `Server/tests/lifecycle.rs` and `migration.rs`, paging in `provider.rs` and `tests/provider.rs`). Admin typecheck, lint and build exit 0; unit 15, agent contract 1, capture 8 and e2e 46 passed. `npm test` needs a built server and `Admin/dist`, so build both first on a clean checkout.

### A2 Bulk add from folder (dashboard)
- [x] **Add folder** reads a chosen folder with subfolders and shows a review table before any upload.
- [x] OBJ groups follow `mtllib` and texture references with relative paths preserved. Missing or escaping references are shown as problems.
- [x] FBX and `.blend` groups show suggested textures with the reason, and need confirmation. Leftover images and audio become their own assets. Unsupported and oversized files are listed as skipped, with reasons.
- [x] The user can change a group's textures, exclude groups, and see duplicates (K2), which are excluded by default but can be included.
- [x] Uploads run two at a time, retry when the server is busy, show progress per group, can be cancelled, and can retry only failures without creating duplicates.
- [x] Grouping has unit tests; e2e covers a mixed nested folder, a duplicate, a failure with retry, and a cancel. Gates pass.

Viewer follow-up (2026-12-23): the GitHub capture timeout was confirmed to come from the always-on Canvas frame loop. The idle viewer on `crate.obj` made 180 draw calls in 3 s (59.94 fps) before and 0 draw calls in 3 s after `frameloop="demand"` with invalidation on view change, orbit and resize; the capture test took 8.2 s before and 6.7 s after locally (`test:capture` 8/8). Commit `e567e73` also adds an idle-draw e2e regression and `Admin/scripts/measure-idle-frames.ts`. Logs are under `TestResults/bulk-release/a2/viewer-fix-*.log`.

A2 evidence (2026-12-23, logs and screenshots in `TestResults/bulk-release/a2/`): Server gates ran unchanged: fmt, clippy and build exit 0; `cargo test --locked` 119 passed, 0 failed (Server source unchanged). Admin typecheck, lint and build exit 0; unit **37 passed** (15 existing + 22 new grouping/duplicate/queue tests), agent-contract **1 passed**, capture **8 passed**, e2e **56 passed / 0 failed** (46 baseline + idle viewer + 9 add-folder tests: mixed nested folder with stored relative companions, archived/repeat duplicates and include, 503 retry, failed-group retry, uncertain retry, two-at-a-time cancel, FBX confirmation and companion manifest, 2000-file bounded table, keyboard/close warning). Review-table screenshots `review-table-desktop.png` and `review-table-narrow.png` were inspected for layout and contrast. Upload timeout check: 149 MiB asset 6.47 s, 64-file 127 MiB group 5.93 s, so 60 s is reasonable. `Server/` was not modified.

### A3 Archive UI and thumbnail grid (dashboard)
- [x] Archive, restore and an archived view work. Delete appears only for archived uploads and needs confirmation that names the asset.
- [x] The library has grid and list views, remembers the choice, and shows a placeholder when there is no thumbnail.
- [x] Keyboard use, focus and narrow screens work in both views. Gates pass.

A3 evidence (2026-12-23, logs and screenshots in `TestResults/bulk-release/a3/`): Server gates reran unchanged: fmt, clippy and build exit 0; `cargo test --locked` 119 passed, 0 failed (Server source unchanged). Admin typecheck, lint and build exit 0; unit **51 passed** (44 after the separate sole-model suggestion commit plus 7 thumbnail/lifecycle tests), agent-contract **1 passed**, capture **8 passed**, e2e **69 passed / 0 failed** (56 A2 baseline + sole-model Aegis browser test + 12 archive/grid tests: archive/restore with archived time and disabled capture, archived search/type/paging over 54 archived assets, cancel/confirm permanent delete with name/irrecoverable warning and Cancel focus, scanned-asset refusal, unsaved draft protection, grid default/list localStorage persistence and unavailable storage, placeholder/failed thumbnails with 3 attempts, lazy thumbnails at most 6 concurrent and offscreen deferral, keyboard selection/visible focus/live announcement, lifecycle error codes with 503 key reuse and 409 rotation, and screenshots). Screenshots `grid-desktop.png`, `grid-narrow.png`, `list-desktop.png`, `list-narrow.png`, `archived-desktop.png`, `archived-narrow.png`, `delete-dialog-desktop.png`, `delete-dialog-narrow.png` were inspected for clipping, contrast and layout. Viewer request assertions now ignore grid thumbnail fetches (marked `X-Asset-Nexus-Thumbnail`); all prior viewer tests still pass.

### A4 Bulk tag, capture and archive (dashboard)
- [x] Assets can be selected across pages, with a visible count and clear.
- [x] Bulk tagging adds or removes tags without changing descriptions or other tags. Version conflicts are reported per asset and never overwritten.
- [x] Bulk capture respects the 32-job queue by waiting, skips unsupported types with a reason, and can be cancelled. Bulk archive works.
- [x] Every bulk action ends with succeeded, skipped and failed counts, and can retry failures. Gates pass.

A4 evidence (2026-12-23, logs and screenshots in `TestResults/bulk-release/a4/`): Review fixes committed separately in `df47483` (failed delete keeps the draft dirty, empty last page clamps to the last existing page, thumbnails contain on neutral background, red high-contrast delete confirmation). Server gates reran unchanged: fmt, clippy and build exit 0; `cargo test --locked` 119 passed, 0 failed. Admin typecheck, lint and build exit 0; unit **71 passed** (51 A3/Step-1 baseline + 20 new selection, bulk runner, tag, capture and lifecycle tests), agent-contract **1 passed**, capture **8 passed**, e2e **81 passed / 0 failed** (69 A3 baseline + 3 Step 1 browser regressions + 9 bulk-action tests). Bulk browser coverage: selection across pages/search/type/grid-list plus scope clearing, add/remove tags preserving descriptions/other tags and refreshing the open asset, second-client version conflict failure with no overwrite and retry-failed recompute, archive then restore, controlled capture fixture with full-queue wait and skipped unsupported type/never early success, capture cancel offering only this run's job IDs, panel/leave/sign-out warnings during a run, keyboard-only tag action, and desktop/narrow screenshots `selection-*.png`, `tag-panel-*.png`, `running-*.png`, `results-*.png` inspected for clipping/contrast. Capture queue-full/worker cases used labelled controlled route fixtures; no live capture worker or provider checks beyond the existing deterministic worker e2e tests.

### A5 AI auto-tagging tool
- [ ] A command-line tool, run explicitly, picks assets without tags, gets captures, asks a model for tags and a description, and submits suggestions with an `agent` token.
- [ ] It states the provider, model and number of images before sending, needs an explicit consent flag, and supports a dry run and an asset limit.
- [ ] The key comes only from the environment and is never logged. Model output is validated before submission. Reruns do not create duplicate suggestions.
- [ ] Tests use a fake model and cover refusal, malformed output, rate limits and retry. Any live run is recorded as done or not done.

## Lane B: Unity and release

### B1 Continuous integration
- [x] A GitHub Actions workflow runs the Server and Admin gates on Windows for pushes and pull requests, with locked dependencies, pinned toolchains and read-only permissions. (`.github/workflows/ci.yml`; actionlint clean and its commands pass in a fresh clone, logs in `TestResults/bulk-release/b1/`.)
- [x] Unity tests are documented as a local gate, with what is needed to add them to CI. (`Docs/Testing.md`, Continuous integration.)
- [x] A real run on GitHub is green (the coordinator pushes; failures come back to this task). (Run 51270259985 on 2026-12-23: Server and Admin jobs passed, including 8 capture and 56 end-to-end tests.)

### B2 Paged catalog and batch import (Unity)
- [x] `HostedJsonProvider` follows K3, with tests for multiple pages, foreign or looping links, the page limit, a failing page, cancellation, refresh, and unchanged IDs. (`HostedPaginationTests` 11/11 and `Hosted*` 33/33, `TestResults/bulk-release/b2/hosted-pagination.xml`, `hosted-affected.xml`; red run `red-pagination-failing.xml`.)
- [x] Several assets can be selected. The batch view lists each asset's variant, files, size and any block reason before import, up to 50 assets. (`BatchImportTests` 8 + `BatchImportWindowTests` 12 = 20/20 in `review-batch.xml`; live Light/Dark/narrow batch-view screenshots inspected in `TestResults/bulk-release/b2/batch-*.png`; broader list/compact and keyboard-only B3 checks remain.)
- [x] Batch import runs one asset at a time through the shared importer, continues past failures, can be cancelled between and during staging, and ends with a result per asset. Provenance and unique output match single import. (`BatchImport` shared-path tests in `review-batch.xml` 20/20 and full assembly `review-full-editmode.xml` 316/316.)
- [x] Selecting one asset behaves as before. Selection survives search, sort and view changes where the assets are still listed. Unity gates pass. (`CatalogRefreshTests` 10/10 in `review-catalog.xml`, `review-batch.xml` 20/20; clean full assembly `review-full-editmode.xml` 316/316, 0 failed/skipped; earlier `.meta` race run recorded as `review-full-meta-race.xml`.)

### B3 Window, Poly Haven and CLI checks
- [x] Light and Dark themes, list and compact views, and the batch view have screenshots that were inspected for contrast, clipping and layout. (28 screenshots `TestResults/bulk-release/b3/b3-*.png`, re-captured and re-inspected after review fixes in `visual-dark-v2.json`, `visual-light-v2.json`; B2 batch view plus list/compact/details/annotations/provider-settings/multi-selection at normal and narrow widths; fixed compact-row rebuild, fixed high-contrast selection palette/focus border verified ≥4.5:1 in both themes, wrapping toolbar and narrow description wrapping.)
- [x] Search, select, choose variant, import and cancel work with the keyboard only, with visible focus. (Real OS key events in live Editor `keyb-01..15.png`, annotation focus/save `keyb-13..15.png` refreshed; fixed pending-search cancel on import start, focus transfers around import/cancel/batch removal, multiline annotation Tab handling (real Tab moves focus, synthetic tab character consumed), and detail-pane auto-scroll for focused annotation fields; window activation/focus and state inspection used `script eval`; `KeyboardFixture.cs`/`KeyboardInspect.cs`.)
- [x] Live Poly Haven list, detail, variants and one small authorized import into a disposable folder are recorded with the date. (2026-12-23: 2405 assets/522 models, `polyhaven:Barrel_01` 304 variants, `fbx/1k/fbx` 5 files/4,024,268 bytes, remote gate then opt-in import with 1 provenance record; `TestResults/bulk-release/b3/polyhaven-live-result.json`.)
- [x] CLI refusals are run for remote-disabled, unresolved dependency and unprepared bundle imports. (`cli-refusals-result.json`: remote-disabled, unresolved hosted legacy dependency, unprepared local bundle missing MTL and hosted bundle missing companion all exit 6 with clear messages and unchanged imports/catalog/staging; sample compiled under Pipeline 1.0.0 with no constructor mismatch and was removed/recompiled clean.)
- [x] Defects found are fixed with tests, or listed as open. (Fixed with regressions: pending-search cancellation on import start, compact view rebuild, selection visibility/contrast and wrapping toolbar, description wrapping, readable sizes/singular wording, import/cancel/removal focus transitions, multiline annotation Tab navigation and detail-pane focus scroll; no product defect remained open. Real Server paged catalog check also passed: 520 assets/3 pages, archive absent after Refresh, 3-asset batch import with provenance. Review-fix focused runs: `ExplorerWindowTests` 9/9, `SelectedAssetImportTests` 18/18, `BatchImportWindowTests` 14/14, `BundleWindowLifecycleTests` 9/9; final clean full suite **326/326** in `final-full-editmode.xml`, transient `.meta` race `final-full-editmode-meta-race.xml` 323/326, earlier pre-review clean `final-full-editmode-prefix.xml` 323/323.)

### B4 Unity 6000.0 minimum version — DROPPED (user decision 2026-12-23)
- [ ] **Dropped, not tested:** the Unity 6000.0 matrix was cancelled by the user on 2026-12-23 and the package minimum was raised to Unity **6000.6** (tested on 6000.6.0f1; older versions are not supported and were not tested). Installation of Unity 6000.0 was stopped; do not tick this as passed.
- [ ] **Dropped, not tested:** no Unity 6000.0 incompatibility work is planned; the minimum-version gate is closed by the 2026-12-23 user decision, not by execution evidence.

## Finish

### F1 End-to-end check and documentation
- [ ] On a disposable server: bulk add a nested folder, tag and capture several assets, archive one, then batch import the rest in Unity through a paged catalog. The archived asset is absent.
- [ ] READMEs, CurrentState, DeliveryPlan, Testing and requirements match what was built and tested. Broken links to the removed `tasks/rust-admin/` files are fixed.

### F2 Release decisions
- [ ] **R1 (user):** public name and package ID, code license, supported platforms.
- [ ] The decisions are applied with a migration that keeps existing settings, annotations and provenance.
