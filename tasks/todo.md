# Task Checklist: `.blend` Model Support and Correct Unity Export

Source: [plan.md](plan.md). Track task completion and verification evidence here. All tasks are unchecked; no implementation or verification has been executed for this plan yet.

## Phase 1: Blender Toolchain & `.blend` Planning

### Task B01: Blender toolchain locator, settings/UI, and safe process execution

**Description:** Add a configurable Blender executable setting and a version-aware toolchain/process runner that Asset Explorer can use for read-only inspection and conversion. Auto-detect Blender when no explicit path is configured, parse `--version`, reject unsupported versions with actionable text, and launch Blender with safe arguments, isolated user directories, bounded output, timeout, and cancellation.

**Acceptance criteria:**
- [x] `ExplorerSettings` adds a backward-compatible optional `BlenderExecutablePath` (blank = auto-detect); Provider settings exposes the path and detected-version/block status without changing existing settings/remote-import behavior.
- [x] `BlenderToolchain` resolves configured or auto-detected Blender, parses `--version`, accepts the documented supported range (initially 4.2+ through tested 5.x; exact executed versions recorded), and returns an actionable block reason when missing or unsupported.
- [x] Process execution uses `ArgumentList` (no shell string), isolated temp config/scripts/data dirs, `--background --factory-startup --disable-autoexec`, bounded stdout/stderr, timeout, and cancellation that kills the process tree; tests cover missing/unsupported versions, path/argument safety, timeout/cancel, and output caps.

**Verification:**
- [x] Tests pass: focused Unity EditMode filter `BlenderToolchainTests` (run with the documented `unity command --project-path NexusWorkbench test run --mode editor --filter ... --async-tests true` sequence and poll status).
- [x] Build succeeds: Unity `script recompile` clean for `NexusWorkbench`; base package compiles without `com.unity.pipeline`.
- [x] Manual check: settings persistence/detected-version/block status verified in a disposable Editor session via script eval (`TestResults/b01-manual-blender-settings.json`; literal GUI field click not performed); settings restored.

**Dependencies:** None

**Files likely touched:**
- `Package/Editor/Import/BlenderToolchain.cs` (new)
- `Package/Editor/Core/ExplorerSettings.cs`
- `Package/Editor/UI/AssetExplorerWindow.cs`
- `Package/Tests/Editor/BlenderToolchainTests.cs` (new)

**Estimated scope:** Medium (4 files)

---

### Task B02: Accept `.blend` in Unity catalog/planning and block unprepared/raw `.blend` imports

**Description:** Surface local `.blend` models through `LocalFolderProvider` and allow `.blend` primaries plus image companions in `ImportPlan`, while keeping existing OBJ/FBX declaration rules. Ensure prepared `.blend` imports report the Blender toolchain prerequisite before downloads/staging and ensure the legacy unprepared path cannot copy raw `.blend` bytes into `Assets/`.

**Acceptance criteria:**
- [x] `LocalFolderProvider` indexes `.blend` as a model with an `original` variant; hosted manifests declaring `.blend` downloads parse with structured image companions; existing provider metadata/IDs remain unchanged.
- [x] `ImportPlan.Create` accepts `.blend` primary with zero or image companions (`png/jpg/jpeg/tga`), rejects `.mtl` companions for `.blend`, and preserves 64-file/150 MiB/safe-path/duplicate/MD5 rules and existing OBJ/FBX behavior.
- [x] `AssetImportService.GetPreparedImportBlockReason` reports missing/unsupported Blender for `.blend` before staging/download; remote import gating still blocks remote `.blend` until enabled; legacy `StageAsync`/`GetImportBlockReason` rejects `.blend` so raw `.blend` bytes can never be published into `Assets/`.

**Verification:**
- [x] Tests pass: focused Unity EditMode filters `BlendImportPlanTests`, `ImportPlanTests`, `HostedDependencyTests`, and `SelectedAssetImportTests`.
- [x] Build succeeds: Unity batch/filtered EditMode compile clean.
- [x] Manual check: source review confirms no path allows raw `.blend` publication through legacy `StageAsync`/`CompleteImport` (documented in evidence).

**Dependencies:** B01

**Files likely touched:**
- `Package/Editor/Providers/LocalFolderProvider.cs`
- `Package/Editor/Import/ImportPlan.cs`
- `Package/Editor/Import/AssetImportService.cs`
- `Package/Tests/Editor/BlendImportPlanTests.cs` (new)

**Estimated scope:** Medium (4 files)

---

### Checkpoint C01: Toolchain & `.blend` Planning
- [x] `BlenderToolchainTests`, `BlendImportPlanTests`, `ImportPlanTests`, `HostedDependencyTests`, and `SelectedAssetImportTests` pass with zero failures/skips.
- [x] Base package compiles without `com.unity.pipeline`; `BlenderToolchain` resolves the configured installed Blender and records exact executable path/version.
- [x] No `.blend` path can publish raw bytes to `Assets/`; record evidence paths and test counts.

---

## Phase 2: Local `.blend` Discovery, Conversion & Unity Import

### Task B03: Local `.blend` explicit reference discovery

**Description:** Add a read-only Blender inspect helper and C# resolver so local `.blend` files with no declared dependencies resolve only their explicit external image references beneath the `.blend` directory. Packed/self-contained files produce a single-file plan; external linked libraries, missing/escaping/symlink references, unsupported references, and bound violations fail with actionable errors.

**Acceptance criteria:**
- [x] Inspect helper runs read-only through `BlenderToolchain` security flags, reports packed images, external image references, and linked libraries as JSON, and never modifies `.blend` or executes embedded scripts.
- [x] Local `.blend` `PrepareAsync` discovers only explicit external images under the `.blend` directory (canonical root-contained, non-reparse, allowed image extensions, 64-file/150 MiB bounds); packed/self-contained `.blend` yields a single-file plan; missing/escaping/symlink/external-library/unsupported references fail with clear messages.
- [x] Hosted/declared `.blend` preparation never scans local directories and uses declared dependencies only; local discovery preserves relative layout for staging.

**Verification:**
- [x] Tests pass: focused Unity EditMode filter `BlendDependencyResolverTests` (fake-runner/path-policy cases).
- [x] Build succeeds: Unity EditMode compile clean.
- [x] Manual check: real-Blender fixture inspection executed with configured Blender version recorded for packed and external-image fixtures; evidence paths and outputs recorded (no silent skip).

**Dependencies:** B02

**Files likely touched:**
- `Package/Editor/Import/BlendDependencyResolver.cs` (new)
- `Package/Editor/Import/Blender/blend_inspect.py` (new)
- `Package/Editor/Import/AssetImportService.cs`
- `Package/Tests/Editor/BlendDependencyResolverTests.cs` (new)
- `Package/Tests/Editor/Fixtures/blender/` fixtures + README

**Estimated scope:** Medium (4 source files + fixtures)

---

### Task B04: Versioned `.blend` → Unity FBX export script and fixture

**Description:** Add the pinned Blender export helper and Unity-oriented FBX export profile. It converts staged `.blend` geometry/materials to a controlled FBX layout, extracts packed or declared external images to safe output names, rewrites texture references, and writes a conversion manifest for deterministic Unity binding.

**Acceptance criteria:**
- [x] `blend_export.py` opens staged `.blend` read-only (security flags/isolated dirs), exports model meshes/armatures/empties without cameras/lights using a versioned Unity FBX profile (axes/units/scale, applied modifiers, UVs/normals, materials), and writes a controlled `conversion.json` manifest with Blender/profile/script version hashes, material role mapping, and output inventory.
- [x] Packed images are extracted and declared external images matched by safe normalized relative path/basename in the staged layout; missing/ambiguous/escaping references, external linked libraries, and unsupported data fail cleanly; outputs use deterministic unique safe basenames and bounded sizes/counts.
- [x] Committed `.blend` fixtures (packed-textured and external-image cases) validate expected manifest/output inventory with real Blender; raw `.blend` is never emitted as an import output; fixture generation steps and hashes are documented.

**Verification:**
- [x] Tests pass: focused Unity EditMode filter `BlenderExportFixtureTests`; unit-level profile/output checks pass.
- [x] Build succeeds: Unity EditMode compile clean.
- [x] Manual check: real-Blender fixture export executed with Blender version/executable/script SHA-256 recorded; inspect manifest, output files, and absence of extra/symlink files (evidence recorded, no silent skip).

**Dependencies:** B01

**Files likely touched:**
- `Package/Editor/Import/Blender/blend_export.py` (new)
- `Package/Editor/Import/BlenderToolchain.cs`
- `Package/Tests/Editor/BlenderExportFixtureTests.cs` (new)
- `Package/Tests/Editor/Fixtures/blender/` `.blend` fixtures + README

**Estimated scope:** Medium (3 source files + fixtures)

---

### Task B05: Conversion orchestration and staged output validation

**Description:** Implement `BlenderModelConverter` to run the export script against a staged `.blend` bundle in an owned temporary job outside `Assets/`, validate the manifest/output inventory, and return a derived model bundle description containing generated FBX/textures plus conversion metadata. Failures/cancellation/timeout clean the job without touching `Assets/`.

**Acceptance criteria:**
- [x] `ConvertAsync` creates an owned temp job under `Library/AssetExplorer/Blender/`, passes the staged `.blend` and declared companion layout to the export script through `BlenderToolchain`, validates manifest/version fields, canonical output paths, at least one model, allowed file types (`.fbx` + image companions), no symlinks/extra files, 64-file/150 MiB actual bounds, and source `.blend` SHA-256 match.
- [x] Result contains generated FBX as derived primary, extracted textures as derived companions, and conversion metadata (source relative path/SHA-256, Blender version, exporter profile/script SHA-256, output mapping); original `.blend` is excluded from derived import outputs.
- [x] Fake process-runner tests cover success synthesis, malformed manifest, extra/escaping/symlink outputs, oversized output, nonzero exit, timeout, cancellation, staging immutability, and temp cleanup; real Blender path is exercised by fixture/checkpoint.

**Verification:**
- [x] Tests pass: focused Unity EditMode filter `BlenderModelConverterTests`.
- [x] Build succeeds: Unity EditMode compile clean.
- [x] Manual check: inspect conversion job cleanup/temp directory and confirm no `Assets/` mutation on failure paths.

**Dependencies:** B03, B04

**Files likely touched:**
- `Package/Editor/Import/BlenderModelConverter.cs` (new)
- `Package/Editor/Import/BlenderToolchain.cs`
- `Package/Tests/Editor/BlenderModelConverterTests.cs` (new)

**Estimated scope:** Medium (3 files)

---

### Task B06: Integrate conversion into prepared import, commit, provenance, and rollback

**Description:** Connect `AssetImportService.StagePreparedAsync` to the converter for `.blend` plans so staging returns a validated derived bundle (FBX + textures) that `BundleCommitter` publishes through the existing unique-folder, binding, provenance, and rollback path. Add the additive conversion provenance record and ensure window/CLI share the flow and raw `.blend` never enters `Assets/`.

**Acceptance criteria:**
- [x] `StagePreparedAsync` for `.blend` stages reviewed sources, enforces the remote gate and Blender block reason, runs conversion after staging, reports conversion progress/cancellation, and returns the derived bundle; conversion operates only on staged copies and never modifies/deletes the original source `.blend`; `CompleteImport` publishes only converted outputs with unique output folders, existing budget/path checks, and rollback/cleanup diagnostics preserving original failures.
- [x] Provenance stays backward compatible and adds an optional conversion record (source format/relative path/SHA-256, Blender version, exporter profile/script SHA-256, output mapping); existing OBJ/FBX record shapes/tests remain unchanged; per-output relative path/asset path/size/SHA-256/MD5 are recorded.
- [x] Window and optional CLI prepared imports consume the same conversion path without new Pipeline dependency; repeated imports create unique folders; failure/cancellation leaves no owned `Assets/` outputs or raw `.blend`; converted FBX/textures import into the project with base-color material validation passing.

**Verification:**
- [x] Tests pass: focused Unity EditMode filters `BlendImportWorkflowTests`, `BundleCommitTests`, `HostedFbxBundleTests`, `ImportRecordStoreTests`, and `SelectedAssetImportTests`.
- [x] Build succeeds: Unity EditMode compile clean; optional CLI sample compiles in Pipeline workbench; base package compiles without Pipeline.
- [x] Manual check: imported a `.blend` fixture twice through the shared prepared API, inspected unique folders/output files/provenance JSON, and confirmed no `.blend` exists under `Assets/` (`TestResults/blender-b06-packed-workflow-evidence.json`; literal window click not performed).

**Dependencies:** B02, B03, B05

**Files likely touched:**
- `Package/Editor/Import/AssetImportService.cs`
- `Package/Editor/Import/BundleStager.cs`
- `Package/Editor/Import/BundleCommitter.cs`
- `Package/Tests/Editor/BlendImportWorkflowTests.cs` (new)

**Estimated scope:** Medium/Large (4 files)

---

### Task B07: Material/texture map binding and URP render/orientation verification

**Description:** Extend post-import binding for converted `.blend` bundles so manifest-declared base-color, normal, and metallic/smoothness (and supported occlusion) maps bind to the imported model's URP/Lit or built-in Standard material using only reviewed bundle textures and appropriate texture importer settings. Verify geometry orientation/scale and rendered surface.

**Acceptance criteria:**
- [x] `BundleMaterialBinder` validates/assigns conversion-manifest maps onto imported materials from only bundle textures, configures needed exact-path texture importer settings (normal-map type/color space) through the existing scope mechanism, verifies actual `Texture2D` asset paths and supported shaders, and fails closed/rolls back on missing/ambiguous/unsupported maps.
- [x] Existing OBJ/FBX behavior including the FBX unique-diffuse fallback remains unchanged; no whole-project texture search or global material-conversion package is added.
- [x] URP fixture test proves converted `.blend` geometry has expected Unity orientation/scale (known fixture dimensions/units) and the rendered surface uses the bound texture; evidence recorded.

**Verification:**
- [x] Tests pass: focused Unity EditMode filters `BlendMaterialBindingTests` and `BundleMaterialBindingTests`.
- [x] Build succeeds: Unity EditMode compile clean.
- [x] Manual check: inspect the imported model/material/texture assets and rendered verification image; confirm no external material/texture path is referenced.

**Dependencies:** B06

**Files likely touched:**
- `Package/Editor/Import/BundleMaterialBinder.cs`
- `Package/Editor/Import/BundleModelImportScope.cs`
- `Package/Editor/Import/BlenderModelConverter.cs`
- `Package/Tests/Editor/BlendMaterialBindingTests.cs` (new)

**Estimated scope:** Medium (4 files)

---

### Checkpoint C02: Local `.blend` End-to-End Import
- [x] Real-Blender fixture (`Package/Tests/Editor/Fixtures/blender/basic-textured.blend`) converted and imported through the prepared API into URP workbench with correct orientation/scale, base/normal/metallic-smoothness binding, unique folders, provenance, and no raw `.blend` under `Assets/`.
- [x] Cancellation/timeout/failure/rollback/repeat tests pass; full `Example.AssetExplorer.Editor.Tests` assembly passes with zero failures/skips and nonzero test count (record counts/evidence).
- [x] Base package compiles without Pipeline; verification record includes Blender executable/version, exporter script SHA-256, fixture hashes, and cleanup/residual notes.

---

## Phase 3: Rust Server & Admin Support

### Task B08: Rust server `.blend` scan, upload, companion storage, and catalog policy

**Description:** Recognize `.blend` as a model in the Rust library, accept `.blend` primary uploads with image-only companions, preserve the original uploaded `.blend` as the canonical editable file at `uploads/{id}.blend` (downloadable via `/files/{id}.blend`; scanned originals stay untouched at their library path; no server operation converts/deletes/replaces the `.blend`), preserve idempotency/recovery/size/path protections, and project `/catalog.json` dependencies consistently: structured for uploaded `.blend` bundles with stored companions; omitted for `.blend` without companions because Unity conversion validates self-containment; unchanged `unverified-companions` for unresolved scanned FBX/ambiguous OBJ.

**Acceptance criteria:**
- [x] `library::asset_type` recognizes `.blend` as `model`; scan/rescan indexes it and `/files/{id}.blend` serves exact original bytes; original `.blend` bytes/path remain unchanged across scans/uploads/imports (no server conversion or deletion); upload accepts `.blend` primary with image companions (`png/jpg/jpeg/tga`), rejects `.mtl`/other companions for `.blend`, and preserves 64-file/150 MiB/relative-path/idempotency/recovery behavior.
- [x] `/catalog.json` emits structured dependency URLs/sizes for uploaded `.blend` bundles with companions and omits dependencies for scanned/uploaded `.blend` without companions; scanned FBX stays `["unverified-companions"]` and scanned OBJ resolution is unchanged; companion manifest/byte GET/HEAD routes serve uploaded `.blend` companions safely with traversal/unlisted rejection.
- [x] Tests cover scan/type, upload accept/reject, catalog projection, companion exact-byte GET/HEAD, traversal rejection, and unchanged OBJ/FBX policies; Rust gates pass.

**Verification:**
- [x] Tests pass: `cargo test --manifest-path Server/Cargo.toml --locked` (new/updated `.blend` cases in `upload_bundles.rs`/`provider_dependencies.rs`).
- [x] Build succeeds: `cargo fmt --manifest-path Server/Cargo.toml -- --check`, `cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings`, `cargo build --manifest-path Server/Cargo.toml --locked`.
- [x] Manual check: loopback live server check that scanned `.blend` appears in `/catalog.json` and uploaded `.blend` bundle companions serve exact bytes (record evidence, clean disposable root/state).

**Dependencies:** None

**Files likely touched:**
- `Server/src/library.rs`
- `Server/src/dependencies.rs`
- `Server/src/uploads.rs`
- `Server/tests/upload_bundles.rs`
- `Server/tests/provider_dependencies.rs`

**Estimated scope:** Medium (5 files)

---

### Task B09: OpenAPI contract sync and Admin Add asset `.blend` upload UI/e2e

**Description:** Update the upload API contract for `.blend` primaries/image-only companions, regenerate Admin types, and extend the Add asset dialog to accept `.blend` with aligned companion validation (images for OBJ/FBX/BLEND; MTL only for OBJ) while preserving existing intent/clear/retry/idempotency behavior.

**Acceptance criteria:**
- [x] `Server/openapi.json` upload description/schema documents `.blend` support and image-only companions; regenerated `Admin/src/api/generated.ts` stays in sync (`test:agent-contract` passes).
- [x] Add asset dialog primary input accepts `.blend`; companion picker allows `png/jpg/jpeg/tga` for OBJ/FBX/BLEND and `.mtl` only for OBJ, with aligned extension/count/aggregate-size errors and updated explanatory copy; existing behavior retained.
- [x] Playwright e2e uploads a `.blend` + image companion bundle, sees it listed/catalog structured dependencies, can retrieve the original `.blend` bytes (Admin original-file/download affordance using `/files/{id}.blend`), rejects invalid `.blend` companion selection, and existing single-file/OBJ/FBX tests still pass.

**Verification:**
- [x] Tests pass: `npm --prefix Admin run test -- --run`, `npm --prefix Admin run test:agent-contract`, `npm --prefix Admin run test:e2e`.
- [x] Build succeeds: `npm --prefix Admin run typecheck`, `npm --prefix Admin run lint`, `npm --prefix Admin run build`; Rust contract tests remain passing.
- [x] Manual check: upload a `.blend` bundle through the served dashboard and inspect the library item/catalog output in a disposable service.

**Dependencies:** B08

**Files likely touched:**
- `Server/openapi.json`
- `Admin/src/api/generated.ts`
- `Admin/src/features/library/AddAssetDialog.tsx`
- `Admin/e2e/add-asset.spec.ts`

**Estimated scope:** Medium (4 files)

---

### Task B10: Admin viewer `.blend` placeholder and capture safety

**Description:** Show an explicit non-3D placeholder for `.blend` assets in the browser viewer and ensure capture/viewer paths reject or disable `.blend` safely without client-side `.blend` parsing, external requests, crashes, or stale state.

**Acceptance criteria:**
- [x] Selecting a `.blend` asset shows a clear neutral placeholder explaining browser preview is unavailable and Unity import converts it; no `.blend` parser execution and no arbitrary/external requests; existing OBJ/FBX viewer/companion behavior remains unchanged.
- [x] Capture/viewer handling for `.blend` fails or disables cleanly with a deterministic message/outcome (no hang/crash/leak); safety tests assert only job-asset URLs are requested for model jobs.
- [x] E2E covers `.blend` selection/placeholder and existing viewer/safety tests remain passing.

**Verification:**
- [x] Tests pass: `npm --prefix Admin run test -- --run`, `npm --prefix Admin run test:capture`, `npm --prefix Admin run test:e2e`.
- [x] Build succeeds: `npm --prefix Admin run typecheck`, `npm --prefix Admin run lint`, `npm --prefix Admin run build`.
- [x] Manual check: select the uploaded `.blend` bundle in the demo dashboard and verify placeholder plus clean capture outcome (record evidence).

**Dependencies:** B09

**Files likely touched:**
- `Admin/src/viewer/loaders.ts`
- `Admin/src/viewer/AssetViewer.tsx`
- `Admin/tests/viewer-safety.test.ts`
- `Admin/e2e/viewer.spec.ts`

**Estimated scope:** Small/Medium (4 files)

---

### Checkpoint C03: Server/Admin `.blend` Support
- [x] Rust gates (`fmt`, `clippy`, `build`, `test`) pass with `.blend` tests and recorded counts.
- [x] Admin gates (`typecheck`, `lint`, `build`, `test -- --run`, `test:agent-contract`, `test:capture`, `test:e2e`) pass with recorded counts.
- [x] Disposable live server/dashboard check uploads a `.blend` bundle, shows placeholder, and verifies `/catalog.json` structured companions; cleanup recorded.

---

## Phase 4: Verification & Documentation Closure

### Task B11: Live `.blend` verification, documentation, and evidence closure

**Description:** Execute end-to-end verification of local and hosted/Rust-served `.blend` imports through Asset Explorer with real Blender, clean disposable artifacts, and update project documentation with exact capability, limits, and executed evidence.

**Acceptance criteria:**
- [x] Live verification: local packed-textured `.blend` and hosted/Rust-served `.blend` bundle import through the prepared Asset Explorer path with recorded Blender executable/version, exporter script SHA-256, fixture hashes, orientation/scale, URP material/texture binding, unique folders, provenance, and no raw `.blend` in `Assets/`; disposable settings/assets/server state cleaned or residuals noted.
- [x] Documentation accurately records `.blend` support, Blender requirement/supported versions, export profile/texture policy, provenance, security/native-process limits, browser/capture limitation, and explicit unverified scope (rig/animation parity, other OS/Blender versions, Unity `6000.0` matrix); no private paths/credentials or unverified success claims.
- [x] Links, required artifacts, names, and claims checked; existing open gates remain explicitly open.

**Verification:**
- [x] Tests pass: full `Example.AssetExplorer.Editor.Tests` **282/282** (`TestResults/c02-full-editmode-clean2.json`; pipeline-free **282/282** `TestResults/c02-pipeline-free.xml`); Rust/Admin gates cited from `TestResults/c03-server-admin-blend/report.md` (Rust 102 passed; Admin 15 unit, 1 contract, 8 capture, 46 e2e).
- [x] Build succeeds: Unity workbench compile clean; base package compiles without Pipeline; docs links/claims check recorded.
- [x] Manual check: live local + hosted `.blend` imports verified in `NexusWorkbench` with geometry/bounds, material/texture, provenance, source-retention and cleanup evidence (`TestResults/b11-live-blend/report.md`, `TestResults/blend-verified.png`; literal UI-window click not performed).

**Dependencies:** B01–B10 (C02, C03)

**Files likely touched:**
- `Package/Documentation~/DependencyImports.md`
- `Docs/CurrentState.md`
- `Docs/Testing.md`
- `Package/README.md`
- `Docs/DeliveryPlan.md`

**Estimated scope:** Medium (5 documentation files)

---

### Checkpoint C04: Final Acceptance & Handoff
- [x] All acceptance criteria above checked with executed evidence; no skipped/zero-test claims.
- [x] Full Unity EditMode assembly, Rust gates, and Admin gates pass with recorded counts/results; live local/hosted `.blend` import verified and cleaned.
- [x] Remaining limitations/open questions and handoff state recorded; ready for user review.

---

## Completion Evidence (2026-12-18)

- Unity/Blender lane B01–B07: `TestResults/worker-a-blender-report.md`; real Blender 5.2.3 LTS (primary) and 5.0.0 (secondary); `blend_export.py` SHA-256 `4dfee4402f02e7e63c0a78f4c727f0fd4ab3f863eeeb40fb216a72dba401af3c`.
- Server/Admin lane B08–B10/C03: `TestResults/c03-server-admin-blend/report.md`; Rust gates pass (102 tests), Admin gates pass (15 unit, 1 contract, 8 capture, 46 e2e), disposable live dashboard/server check recorded.
- Live verification B11/C04: `TestResults/b11-live-blend/report.md`; **42/42 checks passed** using disposable loopback Rust server + live `NexusWorkbench` prepared imports; local and hosted `.blend` imports verified with original source `.blend` bytes unchanged/retained server-side, no raw `.blend` in `Assets/`, URP material/texture bindings, provenance conversion records, clean stop/removal/settings restoration. Documentation links/evidence check `TestResults/doc-check-b11.json` passed (63 links, 21 evidence paths).
- Remaining open gates (not claimed): Windows-only real-Blender evidence (Blender 4.2–4.x, other OS, Blender 6.x, Unity `6000.0` matrix unverified); rig/skinned-mesh/animation parity and optional occlusion-map fixture unverified; literal UI-window/Provider-settings-click checks not performed (shared prepared API used); pre-existing manual Explorer theme/keyboard/view-mode checks, live Poly Haven compatibility, CLI rejection-path toggles, naming/licensing decisions, and transient `.meta` race remain open.

