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
- [ ] **Add folder** reads a chosen folder with subfolders and shows a review table before any upload.
- [ ] OBJ groups follow `mtllib` and texture references with relative paths preserved. Missing or escaping references are shown as problems.
- [ ] FBX and `.blend` groups show suggested textures with the reason, and need confirmation. Leftover images and audio become their own assets. Unsupported and oversized files are listed as skipped, with reasons.
- [ ] The user can change a group's textures, exclude groups, and see duplicates (K2), which are excluded by default but can be included.
- [ ] Uploads run two at a time, retry when the server is busy, show progress per group, can be cancelled, and can retry only failures without creating duplicates.
- [ ] Grouping has unit tests; e2e covers a mixed nested folder, a duplicate, a failure with retry, and a cancel. Gates pass.

### A3 Archive UI and thumbnail grid (dashboard)
- [ ] Archive, restore and an archived view work. Delete appears only for archived uploads and needs confirmation that names the asset.
- [ ] The library has grid and list views, remembers the choice, and shows a placeholder when there is no thumbnail.
- [ ] Keyboard use, focus and narrow screens work in both views. Gates pass.

### A4 Bulk tag, capture and archive (dashboard)
- [ ] Assets can be selected across pages, with a visible count and clear.
- [ ] Bulk tagging adds or removes tags without changing descriptions or other tags. Version conflicts are reported per asset and never overwritten.
- [ ] Bulk capture respects the 32-job queue by waiting, skips unsupported types with a reason, and can be cancelled. Bulk archive works.
- [ ] Every bulk action ends with succeeded, skipped and failed counts, and can retry failures. Gates pass.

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
- [ ] Light and Dark themes, list and compact views, and the batch view have screenshots that were inspected for contrast, clipping and layout.
- [ ] Search, select, choose variant, import and cancel work with the keyboard only, with visible focus.
- [ ] Live Poly Haven list, detail, variants and one small authorized import into a disposable folder are recorded with the date.
- [ ] CLI refusals are run for remote-disabled, unresolved dependency and unprepared bundle imports.
- [ ] Defects found are fixed with tests, or listed as open.

### B4 Unity 6000.0 minimum version
- [ ] The latest Unity 6000.0 release is installed (Editor only) and the package compiles in a disposable host with the test suite run and counted.
- [ ] Incompatibilities are fixed without breaking 6000.6, or the declared minimum is changed to a version that was tested, with the coordinator's agreement.

## Finish

### F1 End-to-end check and documentation
- [ ] On a disposable server: bulk add a nested folder, tag and capture several assets, archive one, then batch import the rest in Unity through a paged catalog. The archived asset is absent.
- [ ] READMEs, CurrentState, DeliveryPlan, Testing and requirements match what was built and tested. Broken links to the removed `tasks/rust-admin/` files are fixed.

### F2 Release decisions
- [ ] **R1 (user):** public name and package ID, code license, supported platforms.
- [ ] The decisions are applied with a migration that keeps existing settings, annotations and provenance.
