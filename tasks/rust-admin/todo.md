# Task checklist: local Rust provider, admin panel and AI annotation

Date: 2026-11-15. Status: not started. Source: [implementation plan](plan.md) and its six source specifications. All completion boxes are unchecked. Commands/paths are planned until the corresponding bootstrap tasks create them.

Track work here only; plan.md is a navigation index. A task is complete only when its acceptance criteria and applicable project-wide quality/runtime/documentation checks have evidence. Record actual commands, nonzero counts, platform skips and manual outcomes before marking it done. Every third task is followed by a checkpoint.

## Task T01: Establish the Rust executable

- [ ] Complete T01

**Module:** `asset-library`

**Description:** Create the standalone Cargo package and a runnable help/version/serve command boundary without Unity or Pipeline dependencies. Record the actual compiler and dependency versions before feature work.

**Acceptance criteria:**
- [ ] The package builds with a committed lockfile and documented minimum Rust version verified against selected dependencies.
- [ ] CLI help exposes the planned serve/token interfaces; invalid root/state arguments fail without mutating assets.
- [ ] Build output and local state are excluded from source distribution; no generated Unity source is changed.

**Verification:**
- [ ] Focused check: cargo build --manifest-path Server/Cargo.toml --locked; cargo run --manifest-path Server/Cargo.toml --locked -- --help
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Record rustc/cargo versions and exercise invalid arguments against temporary paths.

**Dependencies:** None.

**Files likely touched:**
- `Server/Cargo.toml`
- `Server/Cargo.lock`
- `Server/src/main.rs`
- `Server/src/lib.rs`
- `.gitignore` (cover workspace-local state/tokens plus Rust/frontend build outputs before feature work)

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T02: Initialize durable local access

- [ ] Complete T02

**Module:** `asset-library`

**Description:** Deliver state initialization and the operator's token create/revoke CLI as a complete local workflow, including schema version handling and Windows token-file permissions.

**Acceptance criteria:**
- [ ] Library identity and token digests survive restart; raw secrets are emitted only to a new owner-only requested file.
- [ ] Revocation works; a second serving instance using the same state is refused without blocking deliberate token administration.
- [ ] Corrupt/newer schemas and linked or root-contained state directories fail visibly without resetting existing data.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test state
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Inspect the token file ACL on Windows, revoke a disposable token, and preserve pre-existing files on failure.

**Dependencies:** T01.

**Files likely touched:**
- `Server/src/main.rs`
- `Server/src/storage.rs`
- `Server/src/lib.rs`
- `Server/migrations/0001_state.sql`
- `Server/tests/state.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T03: Enforce the loopback API boundary

- [ ] Complete T03

**Module:** `asset-library`

**Description:** Start an authenticated empty-library API through the real listener so role, Host, Origin and consistent error handling are proven before exposing writes.

**Acceptance criteria:**
- [ ] Only IPv4 loopback is bound; unauthenticated, revoked, wrong-role, foreign/null-Origin and invalid-Host API requests fail with the specified status.
- [ ] Native clients without Origin can authenticate; public resource/UI exceptions do not grant mutation or worker authority.
- [ ] Malformed payloads, unknown fields, unknown routes and unsupported methods use the common error shape and limits without leaking secrets or paths.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test authorization
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Use an ephemeral listener and real HTTP requests to check reachable/bound addresses and redacted error bodies.

**Dependencies:** T02.

**Files likely touched:**
- `Server/src/http.rs`
- `Server/src/auth.rs`
- `Server/src/errors.rs`
- `Server/src/lib.rs`
- `Server/tests/authorization.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C01: Local service boundary

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Create state/token → serve an authenticated empty library with correct role/Host/Origin behavior.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T04: Discover persistent asset identities

- [ ] Complete T04

**Module:** `asset-library`

**Description:** Make a startup scan discover fixtures through authenticated list/detail routes, with stable IDs, revisions and consistent generations rather than a separate database-only phase.

**Acceptance criteria:**
- [ ] Supported files are paginated/filterable with deterministic ordering; unavailable paths retain records and history identities.
- [ ] Same-path edits change revision, moved root plus state preserves IDs, duplicate bytes at separate paths stay distinct, and renames create new records.
- [ ] Entry/depth limits, unreadable directories, linked roots/junctions, hidden files and conflicting aliases follow the spec; failed scans do not publish partial generations.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test library
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: List a disposable mixed-format tree, restart, modify one file and compare IDs/revisions.

**Dependencies:** T03.

**Files likely touched:**
- `Server/src/library.rs`
- `Server/src/storage.rs`
- `Server/src/http.rs`
- `Server/migrations/0002_assets.sql`
- `Server/tests/library.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T05: Serve indexed asset bytes

- [ ] Complete T05

**Module:** `asset-library`

**Description:** Expose indexed resource URLs with extension preservation, safe file opening and bounded streaming; these URLs become the single source for Unity and the browser viewer.

**Acceptance criteria:**
- [ ] GET/HEAD serve exact ordinary-file bytes and matching headers only for valid ID/extension pairs; unavailable/stale files fail honestly.
- [ ] Traversal, encoded separators, drive/UNC/ADS paths and symlink/junction escapes cannot address outside-root files.
- [ ] The 150 MiB counted streaming cap and 16-response concurrency limit hold, including growing sources and failures after headers.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test files
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Download a known fixture and compare SHA-256; exercise an outside-root link and a mid-stream failure.

**Dependencies:** T04.

**Files likely touched:**
- `Server/src/files.rs`
- `Server/src/http.rs`
- `Server/src/lib.rs`
- `Server/tests/files.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T06: Persist mutation retry receipts

- [ ] Complete T06

**Module:** `asset-library`

**Description:** Prove the shared atomic mutation-receipt mechanism against disposable SQLite state before uploads, jobs or review depend on it.

**Acceptance criteria:**
- [ ] Unique principal/method/path/key claims admit exactly one effect under concurrent requests; keys are bounded and payload hashes are canonical.
- [ ] Completed duplicates replay status/result; changed payload and in-progress duplicates return explicit 409 responses.
- [ ] Restart preserves pending/completed receipts without expiring them or treating an unknown outcome as permission to repeat a mutation.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test receipts
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Inject a failure between claim and completion and inspect restart behavior; no side-effect endpoint is enabled with incomplete retry handling.

**Dependencies:** T04.

**Files likely touched:**
- `Server/src/receipts.rs`
- `Server/src/storage.rs`
- `Server/src/lib.rs`
- `Server/migrations/0003_receipts.sql`
- `Server/tests/receipts.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C02: Discoverable bytes

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Scan a fixture → preserve identity over restart → download exact bytes through safe indexed URLs.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T07: Establish the frontend toolchain

- [ ] Complete T07

**Module:** `asset-capture`

**Description:** Create the independent React/TypeScript/Vite package needed by the shared viewer. Resolve compatible React/Fiber versions and review install scripts before running dependencies.

**Acceptance criteria:**
- [ ] The lockfile pins the selected npm/dependency versions, TypeScript is strict, and the static production build loads locally.
- [ ] Dependency scripts are initially disabled and only inspected required tooling is enabled; Node/browser runtime expectations are recorded for later packaging.
- [ ] The entry point renders a real minimal viewer host; no placeholder feature, suppressed error or zero-test result is labeled completed functionality.

**Verification:**
- [ ] Focused check: npm --prefix Admin ci --ignore-scripts; npm --prefix Admin run typecheck; npm --prefix Admin run build
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Open the built host with the approved local browser tooling and record the resolved Node/npm/React/Fiber versions.

**Dependencies:** T05.

**Files likely touched:**
- `Admin/package.json`
- `Admin/package-lock.json`
- `Admin/tsconfig.json`
- `Admin/index.html`
- `Admin/src/main.tsx`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T08: Render a local model in the browser

- [ ] Complete T08

**Module:** `asset-capture`

**Description:** Deliver the first browser rendering journey against the real Rust file route, using the bundled OBJ and a same-origin loopback development proxy.

**Acceptance criteria:**
- [ ] The supported OBJ loads, fits camera bounds and produces visible geometry after an explicit scene-ready signal.
- [ ] Development proxy Host/Origin handling preserves the backend policy, and renderer network requests stay within allowed asset resources.
- [ ] A real Playwright screenshot shows the fixture rather than a loading state; renderer/browser/GPU capability is recorded before expanding the capture subsystem.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/viewer.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect the saved viewer screenshot, orbit the fixture and verify failed loads leave the page usable.

**Dependencies:** T07.

**Files likely touched:**
- `Admin/vite.config.ts`
- `Admin/src/main.tsx`
- `Admin/src/viewer/AssetViewer.tsx`
- `Admin/playwright.config.ts`
- `Admin/e2e/viewer.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T09: Bound supported preview rendering

- [ ] Complete T09

**Module:** `asset-capture`

**Description:** Extend the proven viewer to PNG/JPEG and controlled FBX fixtures, with versioned camera presets, warnings and resource limits.

**Acceptance criteria:**
- [ ] image-v1 and model-v1 use specified viewport, readiness, four model views, neutral lighting/material fallback and documented format limits.
- [ ] Pixel/dimension and triangle budgets reject excessive assets; unsupported audio/TGA and missing/invalid resources produce explicit states.
- [ ] External/absolute/unregistered companion resources are blocked, missing materials are recorded, and rendering never changes Unity import eligibility.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test -- --run tests/viewer-safety.test.ts; npm --prefix Admin run test:e2e -- e2e/viewer.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect all four model views and an FBX failure/warning; record GPU-dependent limitations rather than changing assertions to hide them.

**Dependencies:** T08.

**Files likely touched:**
- `Admin/src/viewer/AssetViewer.tsx`
- `Admin/src/viewer/loaders.ts`
- `Admin/src/viewer/presets.ts`
- `Admin/tests/viewer-safety.test.ts`
- `Admin/e2e/viewer.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C03: Browser feasibility

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Load an OBJ/image/FBX fixture → inspect actual fixed-view rendering and resource-limit failures.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T10: Publish a deliberate file addition

- [ ] Complete T10

**Module:** `asset-library`

**Description:** Add the single-file multipart endpoint using the existing registry and retry receipts so an operator can add a fixture and read it back through the viewer's resource URL.

**Acceptance criteria:**
- [ ] One supported uploaded file is streamed to a unique server-generated uploads path and returns one persistent asset record without replacing an existing file.
- [ ] 150 MiB file / 150 MiB + 64 KiB body limits, exactly one file part, unsupported-type rejection and two-upload concurrency are enforced.
- [ ] Duplicate requests replay the original asset; canceled/failed uploads expose no partial asset and do not interpret filenames as paths.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test uploads
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Upload duplicate display filenames, view both distinct assets and replay a timed-out request using its original key.

**Dependencies:** T06, T09.

**Files likely touched:**
- `Server/src/uploads.rs`
- `Server/src/http.rs`
- `Server/src/storage.rs`
- `Server/migrations/0004_uploads.sql`
- `Server/tests/uploads.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T11: Publish explicit rescan generations

- [ ] Complete T11

**Module:** `asset-library`

**Description:** Expose queued explicit rescan/status routes over the same discovery pipeline, preserving the last complete generation through failure or cancellation.

**Acceptance criteria:**
- [ ] A changed root is rescanned by an authorized admin; published generation changes only after the scan fully succeeds.
- [ ] Duplicate rescan requests refer to the same durable job, cancellation/shutdown is bounded, and agents/workers cannot trigger scans.
- [ ] Missing/changed assets expose correct availability/revision and downstream staleness without partial publication after scan-limit or permission errors.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test rescans
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Change the disposable root, poll status, induce a failure, then verify the prior generation is still readable.

**Dependencies:** T10.

**Files likely touched:**
- `Server/src/rescans.rs`
- `Server/src/library.rs`
- `Server/src/http.rs`
- `Server/migrations/0005_rescans.sql`
- `Server/tests/rescans.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T12: Recover interrupted library mutations

- [ ] Complete T12

**Module:** `asset-library`

**Description:** Exercise and finish the durable recovery path around filesystem publication, registry commit and receipts, before later annotation work relies on reliable restarts.

**Acceptance criteria:**
- [ ] Crashes before/after file publication and database commit resolve each known upload to one provable outcome, never a duplicate publication.
- [ ] Recovery removes only recorded server-owned incomplete temporaries and preserves unrelated files, existing asset data and receipts on uncertain/corrupt state.
- [ ] Restart and shutdown fault tests establish database/filesystem consistency limits; remaining uncertainty is visible rather than silently retried.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test upload_recovery; cargo test --manifest-path Server/Cargo.toml --locked --test rescans
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Kill/restart a disposable instance at controlled publication faults and verify bytes, registry records and replay outcomes.

**Dependencies:** T11.

**Files likely touched:**
- `Server/src/uploads.rs`
- `Server/src/receipts.rs`
- `Server/src/storage.rs`
- `Server/tests/upload_recovery.rs`
- `Server/tests/rescans.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C04: Recoverable asset addition

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Upload/rescan → interrupt publication → replay/restart without duplicating assets or replacing the previous generation.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T13: Request durable capture jobs

- [ ] Complete T13

**Module:** `asset-capture`

**Description:** Implement revision-bound capture creation/status/cancel as a real API path, persisting jobs while refusing unsupported presets or absent workers.

**Acceptance criteria:**
- [ ] Admin/agent requests are revision-bound, idempotent and status-addressable; unsupported assets/presets cannot create false capture success.
- [ ] Two active jobs, queue 32 and explicit worker/bundle-unavailable responses match the capture contract.
- [ ] Cancellation is requester/admin scoped and terminal; a later worker cannot turn a canceled job into success.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test capture_jobs
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Request a job with no worker, stale content and an unsupported format, then inspect the distinct errors.

**Dependencies:** T09, T12.

**Files likely touched:**
- `Server/src/capture.rs`
- `Server/src/http.rs`
- `Server/src/lib.rs`
- `Server/migrations/0006_captures.sql`
- `Server/tests/capture_jobs.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T14: Lease capture work safely

- [ ] Complete T14

**Module:** `asset-capture`

**Description:** Add scoped worker claim/heartbeat operations and durable assignment so the renderer can act only on its current job.

**Acceptance criteria:**
- [ ] Only capture-worker tokens can claim/heartbeat assigned jobs and read the resources authorized for those jobs.
- [ ] Thirty-second leases, ten-second heartbeat cadence and sixty-second total job deadline are enforced using controllable test time.
- [ ] Expired/restarted workers fail their jobs with WORKER_LOST; duplicate claims and stale completions cannot steal or repeat work.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test capture_leases
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Terminate an assigned worker and confirm an explicit failed job while unrelated API reads remain available.

**Dependencies:** T13.

**Files likely touched:**
- `Server/src/capture.rs`
- `Server/src/auth.rs`
- `Server/src/http.rs`
- `Server/tests/capture_leases.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T15: Serve the isolated capture page

- [ ] Complete T15

**Module:** `asset-capture`

**Description:** Serve the shared viewer in a production-built capture route authorized by the worker's current assignment, without requiring a live admin tab.

**Acceptance criteria:**
- [ ] The built capture page renders the exact assigned asset revision using the same viewer/presets as interactive preview.
- [ ] Static/app routing never masks API/resource errors, and missing capture bundles leave library reads usable.
- [ ] Worker credentials are scoped, kept out of URLs/logs and cleared with the browser context; agents cannot use the worker completion path.

**Verification:**
- [ ] Focused check: npm --prefix Admin run build; npm --prefix Admin run test:e2e -- e2e/capture-page.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Close all interactive tabs and load the assigned capture route through an isolated worker context.

**Dependencies:** T14.

**Files likely touched:**
- `Server/src/http.rs`
- `Server/src/capture.rs`
- `Admin/src/main.tsx`
- `Admin/src/viewer/CapturePage.tsx`
- `Admin/e2e/capture-page.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C05: Capture control

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Request/claim/heartbeat/cancel → render the assigned revision on an isolated production capture page.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T16: Capture revision-bound visual evidence

- [ ] Complete T16

**Module:** `asset-capture`

**Description:** Run the local Playwright Chromium worker from claim through actual canvas screenshots and evidence submission, using fixed cameras and explicit readiness.

**Acceptance criteria:**
- [ ] One image view or four named model views produce actual nonblank PNGs with camera/preset/browser/renderer metadata and screenshot hashes.
- [ ] Each isolated job context blocks unapproved network access; workers never execute asset-supplied commands or capture unrelated admin content.
- [ ] Renderer/browser absence, load errors and deadline expiry become controlled job failures; an output stub is never reported as rendering.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test -- --run tests/worker.test.ts; npm --prefix Admin run test:e2e -- e2e/capture-worker.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect a saved image and four model screenshots, comparing scene warnings and recorded camera transforms.

**Dependencies:** T15.

**Files likely touched:**
- `Admin/worker/capture-worker.ts`
- `Admin/src/viewer/CapturePage.tsx`
- `Admin/tests/worker.test.ts`
- `Admin/e2e/capture-worker.spec.ts`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T17: Publish validated capture artifacts

- [ ] Complete T17

**Module:** `asset-capture`

**Description:** Complete the worker-to-server evidence path with private staging, signature/dimension validation and atomic manifest publication.

**Acceptance criteria:**
- [ ] Only an assigned worker uploads the expected bounded PNG views; max 2 MiB per view / 8 MiB model job, valid dimensions and headers are checked.
- [ ] Success publishes only after all expected artifacts and the final asset revision validate; partial evidence remains private.
- [ ] Authorized evidence GET/HEAD returns matching bytes/hashes, while agent tokens cannot replace evidence or submit worker completions.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test capture_artifacts; npm --prefix Admin run test:e2e -- e2e/capture-worker.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Compare saved PNG hashes with the succeeded manifest and attempt incomplete/foreign-view completion.

**Dependencies:** T16.

**Files likely touched:**
- `Server/src/capture.rs`
- `Server/src/artifacts.rs`
- `Server/src/http.rs`
- `Server/tests/capture_artifacts.rs`
- `Admin/e2e/capture-worker.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T18: Recover failed renderer lifecycles

- [ ] Complete T18

**Module:** `asset-capture`

**Description:** Verify cancellation, stale revisions, browser crashes and service restarts across the complete capture workflow, preserving completed evidence for later review.

**Acceptance criteria:**
- [ ] Restart/lease loss/cancel/complete races resolve to documented terminal states without fabricated success or silent rerun under the same receipt.
- [ ] Changed content invalidates completion; crashed or excessive scenes leave the Rust service responsive and no stale evidence published.
- [ ] Cleanup touches only recorded incomplete artifacts; succeeded evidence/manifests survive restart and remain available for annotation references.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test capture_recovery; npm --prefix Admin run test:e2e -- e2e/capture-worker.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Kill Chromium and the service during a disposable job, restart, and verify job status plus unrelated library reads.

**Dependencies:** T17.

**Files likely touched:**
- `Server/src/capture.rs`
- `Server/src/artifacts.rs`
- `Admin/worker/capture-worker.ts`
- `Server/tests/capture_recovery.rs`
- `Admin/e2e/capture-worker.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C06: Saved visual evidence

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Capture actual views → validate/publish evidence → recover renderer/service failures without fabricated success.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T19: Save versioned human catalog tags

- [ ] Complete T19

**Module:** `annotation-store`

**Description:** Deliver current-annotation read/edit and paginated history for human catalog metadata, separate from source files and Unity project curation.

**Acceptance criteria:**
- [ ] Admin can save validated tags/description with asset revision and annotation version; initial annotations have a defined version-zero read result.
- [ ] Persistence, history/attribution and version changes occur transactionally, and content edits make prior annotations stale without deleting history.
- [ ] Agents receive only current public fields/version and cannot edit tags or read private history; tag/text/control/unknown-field budgets are enforced.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test annotations
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Save a human annotation, restart, edit the source content and inspect current versus stale history.

**Dependencies:** T18.

**Files likely touched:**
- `Server/src/annotations.rs`
- `Server/src/http.rs`
- `Server/src/lib.rs`
- `Server/migrations/0007_annotations.sql`
- `Server/tests/annotations.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T20: Browse the library through admin

- [ ] Complete T20

**Module:** `admin-panel`

**Description:** Turn the existing viewer host into the authenticated admin library journey with paginated search/filtering and selected-asset preview through the real Rust service.

**Acceptance criteria:**
- [ ] The admin shell supports deep links and in-memory bearer entry/sign-out; reload/revocation clears authorization without persistent token storage.
- [ ] Library results expose correct totals, generation, selection, empty/error/unavailable states and lazy previews through the shared viewer.
- [ ] Generated or checked API types and runtime boundary validation follow Rust DTOs; no source/data writes happen directly from frontend code.

**Verification:**
- [ ] Focused check: npm --prefix Admin run typecheck; npm --prefix Admin run test:e2e -- e2e/library.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Browse by keyboard, reload a detail link, revoke a disposable token and verify static fallbacks never mask API/resource errors.

**Dependencies:** T19.

**Files likely touched:**
- `Admin/src/main.tsx`
- `Admin/src/api/client.ts`
- `Admin/src/features/library/LibraryPage.tsx`
- `Admin/src/components/ui/library-controls.tsx`
- `Admin/e2e/library.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T21: Edit catalog annotations in admin

- [ ] Complete T21

**Module:** `admin-panel`

**Description:** Expose reviewed catalog metadata/history separately from asset facts and AI drafts, with safe save/conflict/unsaved-edit behavior.

**Acceptance criteria:**
- [ ] Operators can inspect unknown license and current metadata, save validated human tags/description and inspect versioned history after restart.
- [ ] Revision/version conflicts retain unsaved values and offer an explicit refresh/reconcile path rather than silent overwrites.
- [ ] Superseded reads/unmounts cannot update the wrong selection; deliberate discard and focus restoration are keyboard usable.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/annotations.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Edit the same asset through two clients, navigate during a slow read and verify both conflict feedback and retained edits.

**Dependencies:** T20, T19.

**Files likely touched:**
- `Admin/src/api/client.ts`
- `Admin/src/features/annotations/AnnotationEditor.tsx`
- `Admin/src/features/library/LibraryPage.tsx`
- `Admin/src/components/ui/annotation-controls.tsx`
- `Admin/e2e/annotations.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C07: Human administration

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Browse the local library → preview → edit current tags → observe conflicts and persisted history.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T22: Add assets from the admin panel

- [ ] Complete T22

**Module:** `admin-panel`

**Description:** Connect a one-file picker with progress/cancel/retry to the already verified upload path and display the resulting asset in the library.

**Acceptance criteria:**
- [ ] Allowed files upload with visible policy/progress and a unique output; unsupported/oversized files get actionable errors without arbitrary path/URL inputs.
- [ ] Canceling a request is labeled an uncertain server outcome when appropriate; retries reuse the intent key and reconcile to one saved asset.
- [ ] Successful additions update library queries and selection; failures preserve current navigation and never overwrite an existing filename.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/add-asset.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Interrupt an upload, retry the same intent, then add a second file with the same display name and inspect both.

**Dependencies:** T20, T10.

**Files likely touched:**
- `Admin/src/api/client.ts`
- `Admin/src/features/library/AddAssetDialog.tsx`
- `Admin/src/features/library/LibraryPage.tsx`
- `Admin/src/components/ui/add-asset-controls.tsx`
- `Admin/e2e/add-asset.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T23: Store evidence-backed AI suggestions

- [ ] Complete T23

**Module:** `annotation-store`

**Description:** Let an authorized agent submit one persistent pending suggestion using real revision-bound capture evidence, with readable own-submission statuses.

**Acceptance criteria:**
- [ ] Suggestion actor derives from the token; model/confidence remain labeled unverified claims and all supplied fields satisfy the documented schema.
- [ ] Only matching succeeded evidence is accepted; stale/foreign/missing captures and invalid versions are rejected without side effects.
- [ ] Pending suggestions survive restart, remain separate from human annotations and are deduplicated under concurrent receipt replay.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test suggestions
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Submit a deterministic sample draft referencing T17 evidence and verify only its owner/admin can inspect it.

**Dependencies:** T19.

**Files likely touched:**
- `Server/src/annotations.rs`
- `Server/src/http.rs`
- `Server/migrations/0008_suggestions.sql`
- `Server/tests/suggestions.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T24: Resolve suggestions without lost edits

- [ ] Complete T24

**Module:** `annotation-store`

**Description:** Implement accept/edit-then-accept/reject transitions with explicit final annotation payloads, transaction history and conflict protection.

**Acceptance criteria:**
- [ ] Admin acceptance publishes exactly the supplied current final tags/description and one audit event; rejection leaves reviewed fields unchanged.
- [ ] Wrong asset revision/annotation version, opposite resolved decisions and agent self-approval fail without losing newer human edits.
- [ ] Review/receipt/history updates are one transaction; duplicate and crash-race tests yield one outcome with no partial acceptance.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test reviews; cargo test --manifest-path Server/Cargo.toml --locked --test annotation_recovery
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Race a human save against review, then restart and compare annotation versions, suggestion state and history.

**Dependencies:** T23.

**Files likely touched:**
- `Server/src/annotations.rs`
- `Server/src/http.rs`
- `Server/tests/reviews.rs`
- `Server/tests/annotation_recovery.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C08: Pending AI review

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Add an asset through admin → submit an evidence-backed draft → accept/reject only through an authorized reviewer.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T25: Review AI drafts in admin

- [ ] Complete T25

**Module:** `admin-panel`

**Description:** Deliver the human review queue with evidence, attribution and accept/edit/reject actions using the tested annotation transitions.

**Acceptance criteria:**
- [ ] Pending/accepted/rejected filters and evidence display clearly separate model claims/confidence from reviewed metadata.
- [ ] Accept, edit-then-accept and reject submit explicit versions/final fields; stale evidence or newer human edits block approval with a recovery action.
- [ ] Successful decisions invalidate the correct queries and retain focus/selection; no user or agent bypass of review is introduced.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/review.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Review deterministic drafts with real capture evidence and verify rejection leaves tags unchanged while acceptance changes only the selected asset.

**Dependencies:** T21, T24.

**Files likely touched:**
- `Admin/src/api/client.ts`
- `Admin/src/features/review/ReviewPage.tsx`
- `Admin/src/main.tsx`
- `Admin/src/components/ui/review-controls.tsx`
- `Admin/e2e/review.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T26: Control capture jobs from admin

- [ ] Complete T26

**Module:** `admin-panel`

**Description:** Expose request/poll/cancel/evidence states and the unavailable-worker fallback through the current asset detail journey.

**Acceptance criteria:**
- [ ] Supported selected assets can request/view/cancel real captures with clear queued/running/failed/succeeded status and render warnings.
- [ ] Worker absence, unsupported formats and stale revisions leave manual preview/annotation usable without invented evidence.
- [ ] Explicit rescan controls display counts/failures and reconcile refreshed revisions; polling stops on terminal state or unmount.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/capture-controls.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Stop the worker, request an unsupported format, cancel a job and rescan changed content from the panel.

**Dependencies:** T25.

**Files likely touched:**
- `Admin/src/api/client.ts`
- `Admin/src/features/library/CaptureControls.tsx`
- `Admin/src/features/library/LibraryPage.tsx`
- `Admin/src/components/ui/capture-controls.tsx`
- `Admin/e2e/capture-controls.spec.ts`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T27: Export reviewed assets to Unity

- [ ] Complete T27

**Module:** `provider-export`

**Description:** Expose the hosted schema projection of available assets and current reviewed annotations over the existing public loopback catalog route.

**Acceptance criteria:**
- [ ] Schema version 1, stable asset IDs, unknown licenses, allowed extensions and conservative model dependency markers match the existing provider/importer contract.
- [ ] Pending/rejected/stale suggestions, stale annotations, tokens and private server/Unity history never enter the projection.
- [ ] A consistent sorted manifest enforces the 5 MiB cap, returns explicit oversized errors and preserves correct JSON/HEAD/resource semantics.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test provider
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Read the live manifest before/after acceptance and compare it with the current hosted JSON fixture shape.

**Dependencies:** T24.

**Files likely touched:**
- `Server/src/provider.rs`
- `Server/src/http.rs`
- `Server/src/lib.rs`
- `Server/tests/provider.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C09: Reviewed publication

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Review in the panel → control captures/rescans → inspect reviewed-only hosted JSON.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T28: Expose current catalog previews

- [ ] Complete T28

**Module:** `provider-export`

**Description:** Make current bounded image/model thumbnails available through public projection URLs without exposing protected capture manifests or history.

**Acceptance criteria:**
- [ ] Eligible PNG/JPEG sources and the current model isometric capture resolve to correct thumbnail bytes within 2 MiB and image dimension budgets.
- [ ] Missing/stale/unsupported previews are omitted or return 404; no HTML fallback, external fetch, old-revision substitution or redirect occurs.
- [ ] Thumbnail publication cannot change model import policy or infer license/material completeness, and private evidence metadata remains protected.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test provider_previews
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Open a current preview, change content and rescan, then confirm the old projection is not presented as current evidence.

**Dependencies:** T27.

**Files likely touched:**
- `Server/src/provider.rs`
- `Server/src/artifacts.rs`
- `Server/src/http.rs`
- `Server/tests/provider_previews.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T29: Prove the existing Unity provider contract

- [ ] Complete T29

**Module:** `provider-export`

**Description:** Add meaningful controlled hosted-provider EditMode fixtures for the Rust projection and run the affected existing suite, preserving package production behavior and metadata.

**Acceptance criteria:**
- [ ] Tests verify relative URLs, preserved extension, same-ID/two-catalog identity, unknown values, reviewed tags and model dependency rejection.
- [ ] The existing shared Unity provider/import services consume fixtures without changes to IDs, limits, optional Pipeline isolation or remote-off policy.
- [ ] Actual nonzero discovered/passed/failed/skipped counts are recorded with output locations; previous selected-import evidence is not reused as a new pass.

**Verification:**
- [ ] Focused check: From NexusWorkbench: unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json; poll unity command test status --format json
- [ ] Build/check: Record Unity recompilation status and current Console diagnostics; preserve existing package assembly boundaries.
- [ ] Runtime/manual evidence: Use the existing running-Editor workflow or the documented batch alternative, never both against the same project; preserve generated test .meta GUIDs.

**Dependencies:** T28.

**Files likely touched:**
- `Package/Tests/Editor/HostedProviderServerTests.cs`
- `Package/Tests/Editor/Fixtures/rust-catalog.json`
- `Docs/Testing.md`

**Estimated scope:** Medium: 3 likely files. Split before exceeding five source/config/lockfile edits.

## Task T30: Verify agent permission isolation

- [ ] Complete T30

**Module:** `agent-api`

**Description:** Complete agent-facing role filtering and rate controls over existing library/capture/suggestion routes, without introducing duplicate business logic.

**Acceptance criteria:**
- [ ] Agents can read current public fields/evidence and own draft statuses but cannot review, mutate human annotations, upload/rescan, read private history/other drafts or complete worker jobs.
- [ ] Per-principal metadata/capture-request limits return 429 with Retry-After while queue/body budgets remain enforced.
- [ ] Token revocation, missing/foreign captures, spoofed model/actor claims and timed-out receipt replay follow the shared permission/schema rules.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test agent_api
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Run the published role matrix with separate disposable admin/agent/worker credentials and inspect all denied paths.

**Dependencies:** T24, T18.

**Files likely touched:**
- `Server/src/agent.rs`
- `Server/src/auth.rs`
- `Server/src/http.rs`
- `Server/src/lib.rs`
- `Server/tests/agent_api.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C10: Consumer compatibility

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Read current thumbnails in Unity fixtures → verify the agent permission/rate matrix over real routes.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T31: Publish the checked API contract

- [ ] Complete T31

**Module:** `agent-api`

**Description:** Generate or check one versioned OpenAPI/schema source against actual Rust routes and the frontend types, exposing the authenticated agent schema endpoint.

**Acceptance criteria:**
- [ ] The contract documents all shipped operations, roles, request/response schemas, retry semantics, limits and common errors without divergent field names.
- [ ] Committed examples validate and generated/checked frontend types match Rust; unknown/request field and response privacy tests cover the actual routes.
- [ ] Authenticated schema reads work without exposing credentials/absolute paths; failed contract checks cannot be bypassed by manual type suppressions.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test openapi; npm --prefix Admin run test:agent-contract
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect a concrete successful capture/suggestion exchange against the served schema and record the schema version.

**Dependencies:** T30, T20.

**Files likely touched:**
- `Server/src/agent.rs`
- `Server/openapi.json`
- `Admin/src/api/generated.ts`
- `Admin/scripts/check-contract.ts`
- `Server/tests/openapi.rs`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T32: Connect an external annotation client

- [ ] Complete T32

**Module:** `agent-api`

**Description:** Provide a real HTTP reference client that requests captures, reads evidence and submits supplied draft output with retry handling; deterministic output stands in for vision inference only in tests.

**Acceptance criteria:**
- [ ] The client completes list → capture → evidence → pending draft without browser UI automation or private filesystem access.
- [ ] The same request intent survives client/server timeout/restart and creates one suggestion tied to exact revision/capture IDs.
- [ ] The example labels supplied/stub tags honestly, uses no vendor credentials/outbound model call and offers no automatic approval/import path.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:agent-contract; cargo test --manifest-path Server/Cargo.toml --locked --test agent_api
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Run the client as a separate local process and read its draft in admin; distinguish the HTTP connection from unexecuted model inference.

**Dependencies:** T31.

**Files likely touched:**
- `Server/examples/annotate.ts`
- `Admin/scripts/agent-fixture.ts`
- `Admin/tests/agent-contract.test.ts`
- `Server/tests/agent_api.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T33: Verify publication after human review

- [ ] Complete T33

**Module:** `agent-api`

**Description:** Exercise one complete realistic journey across the real service, browser worker, reference client, admin review and hosted catalog.

**Acceptance criteria:**
- [ ] A fixture's pending draft remains absent from catalog search fields, acceptance publishes one current reviewed annotation, and rejection leaves prior data intact.
- [ ] Restart preserves asset identity, evidence, draft/review history and receipts; stale content invalidates old evidence/publication until reviewed again.
- [ ] Real screenshots and deterministic supplied tags are labeled separately; test coverage neither mocks away review nor claims paid-model compatibility.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/publication.spec.ts; npm --prefix Admin run test:agent-contract
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect the before/after catalog and review UI, then restart both service and client and repeat status reads.

**Dependencies:** T32, T27, T25.

**Files likely touched:**
- `Admin/e2e/publication.spec.ts`
- `Admin/scripts/agent-fixture.ts`
- `Server/tests/provider.rs`
- `Server/tests/reviews.rs`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C11: External annotation journey

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Read the checked schema → connect the reference HTTP client → review its draft and inspect published metadata.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T34: Verify admin accessibility and lifetimes

- [ ] Complete T34

**Module:** `admin-panel`

**Description:** Verify the complete panel in real browsers across keyboard/focus, themes, width and asynchronous selection lifetimes; make only focused fixes within this slice.

**Acceptance criteria:**
- [ ] Core paths work at 360px and desktop, below/above 900px layout transition, light/dark themes and 4.5:1 normal-text contrast with visible focus.
- [ ] Keyboard operation, dialog focus restoration and non-orbit alternatives work; missing media never blocks annotation/review navigation.
- [ ] Slow requests, revoked tokens, unmounts and unsaved-edit navigation do not show stale asset data, lose edits or retain secrets persistently.

**Verification:**
- [ ] Focused check: npm --prefix Admin run test:e2e -- e2e/accessibility.spec.ts e2e/lifetimes.spec.ts
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Perform real keyboard/zoom/theme checks and inspect screenshots; split any broader component fixes before exceeding five source files.

**Dependencies:** T33.

**Files likely touched:**
- `Admin/e2e/accessibility.spec.ts`
- `Admin/e2e/lifetimes.spec.ts`
- `Admin/src/styles.css`
- `Admin/src/components/ui/library-controls.tsx`
- `Admin/src/components/ui/review-controls.tsx`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T35: Verify recovery under integrated load

- [ ] Complete T35

**Module:** `asset-library`

**Description:** Run combined API/worker/UI fault scenarios so isolated unit successes are not mistaken for durable operational correctness.

**Acceptance criteria:**
- [ ] Concurrent uploads/scans/captures/reviews enforce their caps, produce bounded overload responses and preserve prior published data through restart/faults.
- [ ] Corrupt schema, stale/foreign artifacts, canceled jobs, linked paths and interrupted receipt transitions never silently discard or republish protected data.
- [ ] Logs/errors redact credentials/private paths and local fixtures are cleaned without changing user assets, tokens, Unity curation or historical evidence.

**Verification:**
- [ ] Focused check: cargo test --manifest-path Server/Cargo.toml --locked --test system_recovery; cargo test --manifest-path Server/Cargo.toml --locked --test resource_limits; npm --prefix Admin run test:e2e -- e2e/recovery.spec.ts
- [ ] Build/check: cargo build --manifest-path Server/Cargo.toml --locked.
- [ ] Runtime/manual evidence: Record measured resource behavior and fault outcomes; do not infer hard process-memory isolation from a decoded-scene budget.

**Dependencies:** T34.

**Files likely touched:**
- `Server/tests/system_recovery.rs`
- `Server/tests/resource_limits.rs`
- `Admin/e2e/recovery.spec.ts`
- `Docs/Testing.md`

**Estimated scope:** Medium: 4 likely files. Split before exceeding five source/config/lockfile edits.

## Task T36: Validate the Unity server smoke journey

- [ ] Complete T36

**Module:** `provider-export`

**Description:** Run the live loopback provider through the existing Unity window using disposable PNG/model fixtures, including publication refresh and deliberate imports.

**Acceptance criteria:**
- [ ] Search/detail/preview work through current HostedJsonProvider; pending versus accepted tags change as documented after Apply provider settings.
- [ ] Remote-disabled and unresolved-model imports remain rejected; deliberate PNG import twice produces unique assets and matching provenance with no identity-policy change.
- [ ] Selection/window-close races preserve lifecycle guards; exact Editor/test counts/manual results/cleanup are recorded without claiming unrelated minimum-version or CLI compatibility.

**Verification:**
- [ ] Focused check: Run the documented existing Editor test command from NexusWorkbench, or the Docs/Testing.md batch alternative with explicit XML/log files and no -quit; inspect nonzero test results
- [ ] Build/check: Record Unity recompilation status and current Console diagnostics; preserve existing package assembly boundaries.
- [ ] Runtime/manual evidence: Perform the full provider-export smoke and restore disposable assets/settings/provenance; preserve concurrent dependency-import changes and rerun relevant regressions if they have landed.

**Dependencies:** T35, T29.

**Files likely touched:**
- `Package/Tests/Editor/HostedProviderServerTests.cs`
- `Docs/Testing.md`
- `Docs/log-rust-provider-unity-validation.md`

**Estimated scope:** Medium: 3 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C12: Runtime acceptance

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Verify keyboard/theme/lifetime behavior → exercise integrated faults → complete the live Unity smoke.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.

## Task T37: Package reproducible local operation

- [ ] Complete T37

**Module:** `admin-panel`

**Description:** Document and package the actual validated local workflow: state/root choices, dependency versions, token creation/revocation, static build serving and optional browser worker.

**Acceptance criteria:**
- [ ] A fresh operator can start the service/admin/worker, add a fixture and connect Unity using exact validated commands and stable URL guidance.
- [ ] Documentation distinguishes Node build tooling, worker Node/Chromium runtime, absent-worker behavior, unknown licenses, recovery limits and reviewed AI drafts.
- [ ] State, tokens, build outputs and local evidence are excluded; no cloud account, AI vendor, executable import or automatic Unity launch becomes required.

**Verification:**
- [ ] Focused check: Follow both READMEs from a fresh disposable state with locked installs/builds and the documented token/serve/worker commands
- [ ] Build/check: npm --prefix Admin run typecheck; npm --prefix Admin run build (plus cargo build --manifest-path Server/Cargo.toml --locked when Rust changes).
- [ ] Runtime/manual evidence: Inspect the distributable inputs and confirm no credentials, private root paths, generated Unity files or model inference claims enter public fixtures.

**Dependencies:** T36.

**Files likely touched:**
- `Server/README.md`
- `Admin/README.md`
- `README.md`
- `Server/.gitignore`
- `Admin/.gitignore`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Task T38: Run the final regression gates

- [ ] Complete T38

**Module:** `agent-api`

**Description:** Execute the exact cross-module quality gates once after packaging, record actual counts/artifacts and resolve any failures in separately sized fixes before completion.

**Acceptance criteria:**
- [ ] Locked Rust build/tests/fmt/clippy plus frontend typecheck/lint/build/tests/capture/agent/e2e suites pass with relevant nonzero discovered counts.
- [ ] Unity regression/smoke evidence remains current for the final source and all platform skips, unexecuted model checks and environment limits are explicit.
- [ ] Security/dependency/script-policy review, migration recovery and unchanged project identity/import protections are recorded without lowering the agreed bar.

**Verification:**
- [ ] Focused check: Run all applicable gates in tasks/rust-admin/plan.md, including capture and agent contract scripts, then validate result/log files and exact versions
- [ ] Build/check: All final locked build, formatting, lint and typecheck gates listed in plan.md.
- [ ] Runtime/manual evidence: Review end-to-end evidence and verify the service/worker cleanup leaves no unintended processes or fixture writes.

**Dependencies:** T37.

**Files likely touched:**
- `Docs/log-rust-admin-final-validation.md`
- `Docs/Testing.md`

**Estimated scope:** Small: 2 likely files. Split before exceeding five source/config/lockfile edits.

## Task T39: Close documentation against implementation

- [ ] Complete T39

**Module:** `provider-export`

**Description:** Update status and architecture only from final evidence, link operating guidance and record remaining deferred work while preserving historical plans and unrelated sessions.

**Acceptance criteria:**
- [ ] Module states, API/architecture/runtime dependencies and links describe the actual shipped local workflow and reference exact validation evidence.
- [ ] Only achieved tasks/checkpoints are marked complete; deferred model inference, rename/move, LAN, dependency resolution and other delivery gates remain explicit.
- [ ] No historical session result, user curation, package GUID or unrelated dependency-import plan is rewritten or claimed complete.

**Verification:**
- [ ] Focused check: Validate modified Markdown links, spec/task traceability, historical-plan alignment and evidence-backed status claims
- [ ] Build/check: Markdown artifact/link/claim checks only; do not rerun runtime suites solely for prose.
- [ ] Runtime/manual evidence: Review the final task list and handoff record with the user before any merge/publication; this task does not itself deploy or publish.

**Dependencies:** T38.

**Files likely touched:**
- `CAPABILITY-MAP.md`
- `Docs/CurrentState.md`
- `Docs/TechnicalArchitecture.md`
- `Docs/DeliveryPlan.md`
- `Docs/README.md`

**Estimated scope:** Medium: 5 likely files. Split before exceeding five source/config/lockfile edits.

## Checkpoint C13: Reproducible handoff

- [ ] All introduced relevant suites pass with nonzero test counts and explicit platform skips; applicable builds/lint/typechecks remain clean.
- [ ] Journey verified: Follow clean local setup → execute final regression gates → update docs only from actual evidence.
- [ ] Record redacted commands/versions/results/artifact locations and share reviewable evidence; unresolved failures block dependent tasks, with no weakened checks or scope expansion.
