# Dependency-aware import tasks

Source: [V1 delta spec](../SPEC-dependency-aware-imports.md). Design/order: [plan.md](plan.md).

Status: T01–T16 are complete under the user's approval, with final execution and cleanup evidence recorded below. Earlier partial notes are chronological and superseded by completion records. The task list target is this file; no external tracker was designated.

For each task, **C** means the compile sequence in the plan. After every listed async test command, poll `unity command test status --format json` to a nonzero completed result. Test fixture names below are planned names, not tests that already exist. Run commands from `NexusWorkbench/`. Intentional file counts exclude Editor-generated metadata, which must still be retained/reported.

## Task T01: Prove native material binding

- [x] Complete T01 (native feasibility for the authored fixtures; production enforcement belongs to T07).

Partial evidence (2026-11-15): `unity command script run --file ../TestResults/ProbeMaterialBinding.cs --entry ProbeMaterialBinding.Run --format json` returned an OBJ renderer material using `Universal Render Pipeline/Lit` and the bundle's `diffuse.png`, with a same-named texture in an unrelated sibling directory. Unity 6000.6.0f1, URP 17.6.0, Pipeline 1.0.0; importer reported `ImportViaMaterialDescription` and `InPrefab`. The owned Assets probe directory was absent after cleanup. `unity command console status --format json` reported zero current errors and four warnings. Probe source: [ProbeMaterialBinding.cs](../TestResults/ProbeMaterialBinding.cs). No EditMode tests were run.

Additional partial evidence: generated the self-authored FBX using `& 'C:\Program Files\Blender Foundation\Blender 5.0\blender.exe' --background --factory-startup --python 'C:\Unity Projects\asset-nexus\TestResults\GenerateBindingFbx.py'` (exit 0). Re-running the probe returned FBX `ImportViaMaterialDescription`, `Universal Render Pipeline/Lit`, and the bundle `diffuse.png` with the sibling same-name texture present. See [fixture notes](../TestResults/fixtures/README.md). A rendered surface and robust isolation across import order/bundles remain unverified; T01 remains open.

Further probe run: the same command imported a second OBJ and FBX bundle with a different same-named texture, then force-reimported the first bundle. Both model types in both bundles referenced their own `diffuse.png`. An attempted `AssetPreview.GetAssetPreview` returned null and produced no image, so visual rendering remains unverified. This does not establish isolation for every import order or path layout. T01 remains open.

Visual follow-up: the same probe rendered both imported models using cameras and directional lights in disposable preview scenes. The inspected [OBJ render](../TestResults/obj-binding-render.png) shows a red triangle; the [FBX render](../TestResults/fbx-binding-render.png) shows a pale red triangle. Both materials reported supported URP/Lit shaders and referenced their respective bundle textures. Two competing bundles remained correctly bound after reimport. Initial camera cleanup generated `Releasing render texture that is set as Camera.targetTexture` errors; the helper now clears that target before disposal, and a subsequent run produced no new console errors since cursor 230. Prior console errors/warnings were preserved. The unique probe Assets directory was absent after cleanup. This demonstrates the tested layout, not a guarantee for arbitrary layouts; T07 must enforce bundle-scoped resolution and reject ambiguity.

Fresh pre-implementation baseline: `unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json`, followed by `unity command test status --format json`, completed with 14 passed, 0 failed, 0 skipped and 0 inconclusive. This is not final feature acceptance.

**Description:** Build an isolated, reviewable native-import probe for a self-authored OBJ/MTL/texture set and a minimal FBX with a texture reference. Establish a feasible bundle-local configuration in the current URP host before implementing publication.

**Acceptance criteria:**
- [x] Both authored models reference the intended imported diffuse texture with a supported basic material in the competing-bundle probe.
- [x] Importer configuration, Unity/pipeline versions and inspected visual results are recorded above and in the helper. T07 must constrain production binding to the owned bundle.
- [x] Fixtures have authorship/provenance notes; owned disposable Assets outputs and preview scenes were cleaned.

**Verification:** Read installed Pipeline script documentation, run `unity command script run --file ../TestResults/ProbeMaterialBinding.cs --entry ProbeMaterialBinding.Run --format json`, inspect Renderer/material/texture references and the rendered basic surface, then inspect `unity command console status --format json`. Do not replace existing tests or claim a successful check merely because file import returned.

**Dependencies:** None.

**Files likely touched:** `TestResults/ProbeMaterialBinding.cs`; `TestResults/fixtures/basic-textured.fbx`; `TestResults/fixtures/README.md` (OBJ/MTL/PNG generated into disposable storage by the helper).

**Estimated scope:** Medium, 3 authored files.

## Task T02: Define explicit plans and file-path policy

- [x] Complete T02 (plan contract; later stages must revalidate actual files and references).

Partial evidence (2026-11-15): Added additive file metadata and an unexposed immutable plan/path-policy foundation. The initial test-first compile failed on the missing contract types; after implementation `unity command script recompile` / `recompile_status` reported completed with no errors (the status also retained `compilationFailed: true` from the earlier failure). `unity command test run --mode editor --filter ImportPlanTests --async-tests true --format json`, followed by `unity command test status --format json`, completed 11 passed, 0 failed, 0 skipped, 0 inconclusive. This is partial coverage only: serialization, exhaustive path aliases, source/type policy and exact limits still require tests and review before T02 can be marked complete. Existing user-facing dependency rejection remains in place.

Follow-up: an identical primary/companion collision test failed (1/1 as expected), then passed after the collision fix. Fresh compile completed without errors and `compilationFailed: false`. Focused `ImportPlanTests`: 12 passed; `SelectedAssetImportTests`: 14 passed; both had 0 failed/skipped/inconclusive, using the async test command and status polling above. The plan remains unexposed and T02 remains incomplete.

Further T02 work: tests first exposed the incorrect standalone aggregate cap and acceptance of image primaries with companions (19 passed, 2 failed); both were corrected. Additional reserved-device aliases initially failed 3 of 10 path cases and were corrected. Final `script recompile` / `recompile_status` completed with no errors; `test run --mode editor --filter ImportPlanTests --async-tests true` plus `test status` reported 24 passed, 0 failed/skipped/inconclusive. Before the last reserved-name fix, `SelectedAssetImportTests` reported 14 passed, 0 failed/skipped/inconclusive. T02 remains open pending full contract review and remaining coverage, including metadata round trips and source/path consistency.

Further contract checks: three unsafe remote URL cases failed before reusing `CatalogClient.ValidateUrl`, then passed. Added a Newtonsoft JSON round-trip check for identity and dependency metadata and a plan metadata snapshot check. Following correction of the test's assembly lookup, `script recompile` / `recompile_status` completed with no errors and `test run --mode editor --filter ImportPlanTests --async-tests true` plus `test status` reported 29 passed, 0 failed/skipped/inconclusive. T02 remains open pending full contract review and any remaining coverage.

**Description:** Add compatible normalized file/dependency metadata and a frozen import plan. Centralize path, type, collision, count and declared-size validation; keep user-facing bundle imports blocked until the full journey is connected.

**Acceptance criteria:**
- [x] Additive metadata preserves identity; the frozen plan deduplicates identical companion declarations and rejects conflicting/case/file-directory paths. JSON and snapshot tests cover metadata preservation.
- [x] Canonical path/type/count/declared-size rules are centralized, with 64 files/150 MiB bundle defaults and unchanged standalone-local policy. Actual MTL references are resolved in T03 and must be revalidated on staged bytes in T04.
- [x] DTO mutation cannot enlarge the frozen file set; each member needs exactly one source, and unresolved declarations remain blocked. Legacy standalone calls also reject companion metadata when the old flag is false.

**Verification:** Run C, then `unity command test run --mode editor --filter ImportPlanTests --async-tests true --format json`; include serialization-compatibility and malicious-path cases.

**Dependencies:** None; T01 is executed first to expose feasibility risk.

**Files likely touched:** `Package/Editor/Core/Models.cs`; `Package/Editor/Import/ImportPlan.cs`; `Package/Editor/Import/ImportPathPolicy.cs`; `Package/Editor/Core/AssemblyInfo.cs` (only if internal test access is needed); `Package/Tests/Editor/ImportPlanTests.cs`.

**Estimated scope:** Medium, at most 5 files.

## Task T03: Resolve local OBJ references

- [x] Complete T03.

Partial execution evidence: test-first compile failed on the absent resolver, then the implementation compiled. The first live-host run stalled in synchronous NUnit async assertions; test awaits were corrected with `ConfigureAwait(false)`. User agreed to restart the affected workbench. A disposable batch host under `TestResults/DependencyTestsHost` verified independently without Pipeline; initial sandbox Package Manager IPC and UTF-8 BOM setup failures were corrected before tests ran. The first completed resolver run was 6 passed/1 failed (cancellation subtype assertion); expanded run was 36 passed/2 failed (numeric option validation and exact CRLF line limit), then both fixes passed. A real Windows junction case passed. Full authored suite with graphics enabled: **83 passed, 0 failed/skipped/inconclusive**, including 39 resolver cases, 29 plan cases and 15 standalone/window regressions. Evidence: [XML](../TestResults/dependency-foundation-guard.xml), [log](../TestResults/dependency-foundation-guard.log). The earlier `-nographics` run's UI failure was retained and resolved by running with graphics, without suppressions. Additional parser boundaries are still being checked; T03 remains open.

Additional numeric/multibyte run: 40 passed/2 failed, demonstrating acceptance of NaN/Infinity vector options. The resolver now rejects those values. Full authored isolated-host suite after the fix: **86 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/dependency-foundation-final.xml), [log](../TestResults/dependency-foundation-final.log)). Command: Unity 6000.6.0f1 `-batchmode -projectPath TestResults/DependencyTestsHost -runTests -testPlatform EditMode -assemblyNames Example.AssetExplorer.Editor.Tests -testResults TestResults/dependency-foundation-final.xml -logFile TestResults/dependency-foundation-final.log` (absolute paths used in execution; no `-quit`). This is foundation verification, not T16 feature acceptance. T03 still needs its final coverage/review; no bundle UI has been enabled.

T03 completion review: exact 2 MiB MTL acceptance, excessive referenced-file count, and cancellation during a large parsing workload were added. Fresh full suite: **89 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/dependency-resolver-boundaries.xml), [log](../TestResults/dependency-resolver-boundaries.log)), using the same batch command with those output filenames. This supersedes the earlier open status. Includes 45 resolver cases, 29 plan cases and 15 existing import/window cases. No Pipeline package is installed in this disposable host. Actual staged-byte/reference consistency remains T04; source-route TOCTOU and publication protections remain to be enforced at their use sites.

**Description:** Follow explicit OBJ material libraries and their MTL texture directives with bounded, cancelable parsing, producing the shared plan without scanning neighboring folders.

**Acceptance criteria:**
- [x] Resolve explicit multiple MTLs/shared textures, quoted paths, comments, slash styles and the specified directives/options; preserve layout and deduplicate references.
- [x] Contain normalized references under the model directory; reject missing/escaping/absolute/URL/reparse references and unsupported or ambiguous syntax. Actual Windows junction rejection executed.
- [x] Enforce byte/line/material limits and cancellation; geometry-only OBJ resolves to one file. No FBX inference added.

**Verification:** Run C, then `unity command test run --mode editor --filter ObjDependencyResolverTests --async-tests true --format json`; test source-containment and cancellation with disposable files, including a capable Windows reparse-point run.

**Dependencies:** T02.

**Files likely touched:** `Package/Editor/Import/ObjDependencyResolver.cs`; `Package/Editor/Import/ImportPathPolicy.cs`; `Package/Tests/Editor/ObjDependencyResolverTests.cs`.

**Estimated scope:** Medium, 3 files.

## Checkpoint A: Native feasibility and resolution contracts

- [x] T01–T03 acceptance/evidence is recorded; the native basic-material route is viable in the tested layout.
- [x] Production compiles without Pipeline; standalone checks pass, and unresolved/unprepared bundles remain blocked.
- [x] Foundation review retains approved paths, parser subset, budgets and source boundary. Publication must revalidate the frozen set at staging/completion.

## Task T04: Stage a bounded immutable bundle

- [x] Complete T04.

Initial T04 slice: test-first batch compilation failed on the missing stager. The new unexposed helper snapshots local and remote files, counts actual bytes against the bundle/per-remote-file limits, hashes snapshots, verifies supplied MD5, reparses staged OBJ references against the frozen file set, and disposes owned staging. The resolver has an internal snapshot-root overload for nested declared bundle layouts; ordinary local discovery retains the model-directory boundary. Focused staging tests: **7 passed**, covering immutable local bytes, SHA-256/MD5, checksum-failure cleanup, changed references, pre-cancellation, controlled loopback nested layouts, redirect rejection, and actual local aggregate overflow with unknown sizes. See [focused XML](../TestResults/bundle-staging-remote.xml). Full authored regression suite: **96 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/dependency-staging-regressions.xml), [log](../TestResults/dependency-staging-regressions.log)), using the recorded graphics-enabled batch-host command with those output paths. T04 remains open: HTTP unknown/false-length boundaries, slow-transfer/read cancellation and partial-write cleanup/race cases need further coverage/review. No publication or bundle UI is enabled.

T04 recovery follow-up: actual close-delimited/chunked transfers test 150 MiB boundaries and aggregate overflow across remote files despite understated DTO sizes. Slow HTTP cancellation initially surfaced `WebException` (10 passed/1 failed); it is now normalized only when the token is canceled. A truncated Content-Length response initially succeeded (13 passed/1 failed); downloads now verify actual output length against a supplied HTTP length. A controlled second writer reproduced failed-create cleanup deleting an unowned file (1 failed); ownership receipts now prevent that deletion. Receipts are captured while each created file is exclusively open, including partial cancellation/failure output; changed bytes and links refuse cleanup. Full authored suite after fixes: **104 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/staging-recovery-regressions.xml), [log](../TestResults/staging-recovery-regressions.log)). The temporarily restored old cleanup guard used to demonstrate the failure was fully replaced with the checked ownership/hash guard. A subsequent local progress-triggered cancellation test is running; T04 is not marked complete until that result is reviewed.

T04 completion: local cancellation after measured nonzero byte progress passes and removes its partial snapshot while preserving the original. New immutable progress reports carry current file/count and actual transferred bytes. Fresh full authored suite: **105 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/staging-progress-regressions.xml), [log](../TestResults/staging-progress-regressions.log)). This supersedes the earlier open status. Staging remains unexposed pending publication/binding/UI; T06/T12 still require destination rollback and broader adversarial combinations.

**Description:** Snapshot local and remote plan members into a private owned staging directory, counting actual bytes and verifying integrity before any Assets mutation.

**Acceptance criteria:**
- [x] Snapshot local sources and record actual size/SHA-256; verify supplied MD5. Local/HTTP cancellation removes unchanged owned staging and preserves originals.
- [x] Count actual transferred bytes against remote/aggregate caps, including unknown lengths and understated metadata; reject truncated declared HTTP bodies and retain URL/no-redirect protections.
- [x] Reparse the snapshot against the frozen set without fetching references. Staging uses no AssetDatabase or Unity settings.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleStagingTests --async-tests true --format json`; use a controlled loopback server and actual counted streams for checksum, limit and cancellation cases.

**Dependencies:** T02, T03.

**Files likely touched:** `Package/Editor/Import/BundleStager.cs`; `Package/Editor/Core/CatalogClient.cs`; `Package/Tests/Editor/BundleStagingTests.cs`; `Package/Tests/Editor/LoopbackCatalogFixture.cs`; `Package/Tests/Editor/ImportFixtureFactory.cs`.

**Estimated scope:** Medium, 5 files.

## Task T05: Publish compatible provenance atomically

- [x] Complete T05.

T05 evidence: test-first compilation failed on the absent store/additive record fields. New `ImportRecordStore` preflights an existing array without mutation, preserves unknown fields, writes a same-directory temporary file, flushes it, then uses `File.Replace` (existing) or non-overwriting `File.Move` (new). No delete-then-write fallback exists. It rejects corrupt stores and detected concurrent edits; temporary ownership/hash receipts preserve changed files and report residuals. Tests cover first publication, older records, four corrupt shapes, injected pre-publication and partial-write failures, actual Windows replacement failure under a locked destination, and altered temporary bytes. Focused recovery: 10 passed; after the narrow write hook was added, fresh full authored suite: **116 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/provenance-regressions.xml), [log](../TestResults/provenance-regressions.log)), using the graphics-enabled disposable-host batch command. Fixtures target only GUID-named temporary directories; real workbench provenance was not used. The store is not connected to existing completion until T06/T08 coordinate preflight, publication and rollback.

**Description:** Introduce the narrow provenance-store seam needed to preflight old data and append one bundle record without damaging earlier records.

**Acceptance criteria:**
- [x] Preserve existing array records/unknown fields and add compatible job/file provenance fields.
- [x] Reject corrupt data before publication; preserve prior bytes on temporary-write/replacement failure. Unsupported atomic replacement propagates failure without a destructive fallback.
- [x] Execute failure cases only on disposable store paths with narrow I/O hooks and actual filesystem replacement failure.

**Verification:** Run C, then `unity command test run --mode editor --filter ImportRecordStoreTests --async-tests true --format json`; verify byte-preserving failure behavior on the actual filesystem.

**Dependencies:** T02.

**Files likely touched:** `Package/Editor/Import/ImportRecordStore.cs`; `Package/Editor/Import/AssetImportService.cs` (additive record fields/store seam); `Package/Tests/Editor/ImportRecordStoreTests.cs`.

**Estimated scope:** Medium, 3 files.

## Task T06: Commit owned bundles with rollback

- [x] Complete T06.

T06 in progress: an internal main-thread committer and test-only hooks now preflight provenance/staged hashes, reserve a unique folder, copy all members before primary import, append one per-file record and roll back unchanged receipt-owned files/metadata. Test-first compilation failed on the absent helper, then the initial six real AssetDatabase cases passed. A Windows link-swap test exposed explicit refresh importing linked residual files (8 passed/1 failed); rollback now defers refresh whenever cleanup leaves residuals. Nine recovery cases then passed, including sharing-violation cleanup and staged mutation before publication. A second-writer metadata test reproduced deletion of unowned metadata (1 failed); output metadata collisions are now rejected before copy/import. Full regressions are running. No bundle route is exposed and T06 remains open.

T06 completion: metadata collision and unexpected-output tests both reproduced ownership bugs and passed after hardening. Receipt verification refuses unexpected entries before provenance; rollback preserves them and reports residual paths with the original failure. Full authored suite on the resulting source: **127 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/bundle-commit-final.xml), [log](../TestResults/bundle-commit-final.log)), using the recorded graphics-enabled batch-host command. Includes 11 actual AssetDatabase publication/recovery cases, real Windows junction swapping and sharing-violation cleanup. Repeat jobs have distinct folders and loadable primary models; prior records remain. No model-binding completeness is claimed yet: T07 owns native configuration/texture verification. Copied files and native generated `.meta` outputs are receipted; unexpected outputs are rejected/preserved rather than silently claimed. This supersedes the earlier open status.

**Description:** Publish a fully staged set to a unique owned folder and coordinate import/provenance failure cleanup. Keep this helper internal to the tested path until review/binding/UI are connected.

**Acceptance criteria:**
- [x] Preflight before mutation, reserve unique folders, copy the complete layout before primary import, and preserve earlier outputs on repeat jobs.
- [x] Execute copy/import/record failure recovery against actual disposable AssetDatabase outputs and prior provenance.
- [x] Execute link-swap, changed-file, metadata-collision, unexpected-output and cleanup-sharing-failure cases. Preserve unowned/changed residuals and retain the original failure; skip explicit refresh when residuals remain.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleCommitTests --async-tests true --format json`; verify real filesystem/AssetDatabase outcomes and disposable provenance, not only mock call counts.

**Dependencies:** T04, T05.

**Files likely touched:** `Package/Editor/Import/BundleCommitter.cs`; `Package/Editor/Import/ImportPathPolicy.cs`; `Package/Editor/Import/ImportRecordStore.cs`; `Package/Tests/Editor/BundleCommitTests.cs`.

**Estimated scope:** Medium, 4 files.

## Checkpoint B: Staging and handled-failure recovery

- [x] T04–T06 evidence covers snapshots, counted byte limits, atomic provenance and owned rollback.
- [x] Bundle route remains unexposed; authored standalone/window regressions pass in the full suite.
- [x] Windows link tests executed. Residual cleanup is refused/reported for changed/linked/locked/unexpected output; crash recovery and arbitrary AssetPostprocessor effects remain outside V1 guarantees.

## Task T07: Bind native materials within each bundle

- [x] Complete T07.

T07 evidence: four tests initially failed: the native default was `RecursiveUp`, and ambiguous/unresolved bindings were accepted. Exact-path, process-lifetime-scoped descriptors outside Assets now configure native import to `Local`, `InPrefab`, `ImportViaMaterialDescription` before import, including in separate import workers. The descriptors are removed after import; actual renderer material/texture paths and shader support are verified before provenance. Ambiguous texture basenames and unresolved diffuse binding fail and roll back. Focused cases: 4 passed; full isolated-host suite: **131 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/material-scope-regressions.xml)). Actual URP workbench binding/visual run: **4 passed** ([XML](../TestResults/material-binding-urp.xml), [log](../TestResults/material-binding-urp.log)). Inspected [OBJ surface](../TestResults/bundle-obj-verified.png) is red and [FBX surface](../TestResults/bundle-fbx-verified.png) pale red; pixel checks also reject black/green/error-magenta output. Fixtures use the self-authored FBX and generated PNG; all disposable imported outputs/preview scenes were removed. This is basic diffuse support, not PBR parity.

**Description:** Implement the native importer configuration established by T01, apply it within bundle completion, and validate actual basic material/texture references before reporting success.

**Acceptance criteria:**
- [x] Actual OBJ/FBX diffuse texture paths match the owned bundle with a competing same-name texture present.
- [x] Companions are imported first; native settings are applied in the Unity model import callback before import, with exact-path worker-readable scope. Native outputs/metadata are receipted; unexpected generated output fails.
- [x] Ambiguous/unresolved bindings roll back; actual URP surfaces were rendered, tested and inspected. No material-conversion package was added.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleMaterialBindingTests --async-tests true --format json`; inspect actual texture object paths and the basic rendered surface in the host.

**Dependencies:** T01, T06.

**Files likely touched:** `Package/Editor/Import/BundleMaterialBinder.cs`; `Package/Editor/Import/BundleCommitter.cs`; `Package/Tests/Editor/BundleMaterialBindingTests.cs`; `Package/Tests/Editor/ImportFixtureFactory.cs`; `Package/Tests/Editor/Fixtures/basic-textured.fbx` (reuse the self-authored fixture).

**Estimated scope:** Medium, 5 files.

## Task T08: Deliver the local selected-asset journey

- [x] Complete T08.

T08 evidence: test-first backend compile failed on missing prepared APIs; three service workflow tests then passed (frozen identity/set, repeated bound imports, standalone path compatibility, changed-reference rejection). The window review regression reproduced immediate enable without review. The integrated run was 132 passed/3 failed: two legacy tests assumed immediate local readiness and one exposed missing local declaration validation. Preparation now checks local existence/links/containment on a worker; readiness tests retain their assertions after waiting for the resolved state. Full authored isolated-host run: **135 passed, 0 failed/skipped/inconclusive** ([XML](../TestResults/local-window-ready-regressions.xml), [log](../TestResults/local-window-ready-regressions.log)).

Actual workbench window journey: `unity command script run --file ../TestResults/LocalBundleWindowSmoke.cs --entry LocalBundleWindowSmoke.Run --format json` returned passed=true, importedFiles=6, provenanceRecords=2, textureBindings=true, keyboardSubmit=true, darkTheme=true. It searched/selected a local fixture, reviewed three resolved paths/sizes, submitted two imports with keyboard events, verified distinct outputs, selection, diffuse texture paths and every provenance hash using a private store/destination, and cleaned its fixtures/outputs while restoring prior selection. Computer-use inspection confirmed the visible dark-theme file list and feedback. `LocalBundleWindowSmoke.Close` closed the check window afterward. Console status reported zero current errors and six native no-normal warnings. Main-thread auto-tick was temporarily enabled at 16 ms, nonpersistent; final Editor state cleanup remains T16. Curation, settings and real provenance were not used as failure fixtures.

**Description:** Connect prepare/review/stage/complete through the shared service and existing window so a selected local OBJ can be deliberately imported with its complete companion set.

**Acceptance criteria:**
- [x] Asynchronous preparation displays the frozen file set/count/sizes; import uses that set and reports file/byte progress and final count/path.
- [x] Shared service and real window journey verify bindings, per-file provenance, repeated folders and standalone naming/signature compatibility.
- [x] Linked cancellation/version guards prevent stale preparation/lookup updates and check cancellation before completion. Legacy calls still reject companion metadata; delayed remote and broader lifecycle cases remain T11/T12.

**Verification:** Run C, then `unity command test run --mode editor --filter LocalBundleWorkflowTests --async-tests true --format json` and `unity command test run --mode editor --filter SelectedAssetImportTests --async-tests true --format json` (poll each before starting the next). Manually search/select/import the local fixture twice and inspect the imported model and records.

**Dependencies:** T03, T04, T05, T06, T07.

**Files likely touched:** `Package/Editor/Import/AssetImportService.cs`; `Package/Editor/UI/AssetExplorerWindow.cs`; `Package/Tests/Editor/SelectedAssetImportTests.cs`; `Package/Tests/Editor/LocalBundleWorkflowTests.cs`.

**Estimated scope:** Medium, 4 files.

## Task T09: Normalize Poly Haven companion declarations

- [x] Complete T09.

T09 evidence: test-first compile failed on the absent parse seam. The adapter now preserves primary/include relative paths, URLs, sizes and optional MD5; object includes normalize through the shared metadata/path policy. Malformed/null/legacy includes, invalid primary URLs, checksum/size declarations, unsafe URLs/paths and unsupported companions remain unresolved per variant without exposing include members as standalone variants. Valid siblings remain usable and IDs are unchanged. `script recompile` / `recompile_status` completed without errors; `test run --mode editor --filter PolyHavenDependencyTests --async-tests true --format json` plus completed `test status` reported **11 passed**, zero failures/skips/inconclusive. No live Poly Haven compatibility was claimed. Full provider checkpoint: **157 passed** in the actual URP workbench ([JSON](../TestResults/provider-regressions.json)).

**Description:** Retain primary and include-file paths/URLs/sizes/MD5 values using the documented object contract, feeding the already tested shared plan.

**Acceptance criteria:**
- [x] A controlled include fixture preserves all members and primary checksum/size without changing provider/asset/variant identity or doing Unity work in the adapter.
- [x] Malformed/unrecognized include shapes or entries preserve an unresolved reason for that variant; valid sibling variants remain inspectable.
- [x] Unsupported primary or companion formats remain blocked; omitted checksum/size stays unknown. No dependency metadata is inferred from live uptime.

**Verification:** Run C, then `unity command test run --mode editor --filter PolyHavenDependencyTests --async-tests true --format json`; use a small pure parse seam/controlled fixture so deterministic tests never require the public endpoint.

**Dependencies:** T02; T08 precedes it in the default delivery order.

**Files likely touched:** `Package/Editor/Providers/PolyHavenProvider.cs`; `Package/Tests/Editor/PolyHavenDependencyTests.cs`; `Package/Tests/Editor/Fixtures/polyhaven-includes.json`.

**Estimated scope:** Medium, 3 files.

## Checkpoint C: First full user journey

- [x] T07–T09 evidence includes local search → review → import → material binding → provenance, plus deterministic Poly Haven normalization.
- [x] Two local imports have distinct owned folders and correct texture references; no private fixture paths or user curation are published.
- [x] Native material and standalone compatibility issues are resolved before extending the hosted journey.

## Task T10: Consume structured hosted dependencies

- [x] Complete T10.

T10 evidence: six initial hosted tests failed on discarded path/dependency metadata, then passed after normalization. The adapter resolves each URL against the manifest and preserves the explicit output layout, sizes and MD5 through the shared plan. Legacy strings/null/malformed/partial sets and collisions retain an unresolved error; older dependency-free entries still work. Focused `HostedDependencyTests`: **11 passed**, zero failures/skips/inconclusive, including actual loopback adapter/service import, remote-disabled policy, redirect rejection and missing-member recovery. Full authored URP suite: **157 passed**, zero failures/skips/inconclusive ([JSON](../TestResults/provider-regressions.json)), via the plan's assembly filter and completed status polling.

Real hosted window: `LocalBundleWindowSmoke.HostedRun` passed with hosted=true, importedFiles=6, provenanceRecords=2, textureBindings=true, keyboardSubmit=true, darkTheme=true. It verified remote-disabled feedback, unknown sizes and metadata-only requests before authorization; then two keyboard imports used exactly six member requests and distinct bound outputs with matching hashes. The helper used a controlled loopback fixture/private store/destination, restored the remote setting in memory without persistence, restored selection and removed owned outputs/fixtures. Computer-use inspection confirmed the hosted list/count/unknown-size feedback. The check window was closed afterward. Full theme/lifetime/failure combinations remain T11/T16.

**Description:** Parse the additive primary `path` and structured `dependencies` contract, resolve URLs against the manifest, and reuse the shared import plan/staging/completion route.

**Acceptance criteria:**
- [x] Hosted OBJ/MTL/texture data normalizes correct URLs/layout and optional checksums; old dependency-free catalog entries remain compatible.
- [x] Legacy strings, null/malformed declarations, duplicate collisions and partially valid dependency sets stay unresolved and blocked rather than becoming standalone.
- [x] A loopback-hosted fixture imports with verified binding and provenance; remote-disabled, redirect and missing-member cases fail without partial assets.

**Verification:** Run C, then `unity command test run --mode editor --filter HostedDependencyTests --async-tests true --format json`; exercise the real adapter through the controlled HTTP fixture and shared import service.

**Dependencies:** T02, T04, T08.

**Files likely touched:** `Package/Editor/Providers/HostedJsonProvider.cs`; `Package/Tests/Editor/HostedDependencyTests.cs`; `Package/Tests/Editor/LoopbackCatalogFixture.cs`; `Package/Tests/Editor/Fixtures/hosted-dependencies.json`.

**Estimated scope:** Medium, 4 files.

## Task T11: Verify feedback and remote lifetimes

- [x] Complete T11.

T11 verified: `BundleWindowLifecycleTests` completed **8 passed**, zero failures/skips/inconclusive ([JSON](../TestResults/bundle-window-lifetimes.json)). Includes delayed download cancel/reselection/close, late lookup and local parsing lifetimes, and actual local/hosted missing-companion failure followed by explicit keyboard retry. Local and hosted smoke helpers each imported twice with correct texture paths/hashes/focus in **Dark and Light**. Computer-use inspection covered normal 1000×700 and narrow 650×500-requested layouts in both themes (Unity constrained the effective narrow height). File-set feedback wraps and import/cancel/refresh controls remain visible; long synthetic destination/status text can clip in a single-line label, while the detailed result wraps. The original Dark skin/font and maximized main window were restored. Theme checks are usability observations, not a WCAG contrast or display-scaling certification.

**Description:** Complete the window behavior for both provider routes and stress operation lifetimes using delayed deterministic responses.

**Acceptance criteria:**
- [x] Selection/variant refresh shows the exact frozen file set, unknown sizes and progress; remote model/material downloads begin only after the explicit import action.
- [x] Delayed lookup/download/local parsing followed by rapid reselection, close, refresh or cancellation cannot update stale controls, enlarge a job or complete an unauthorized import.
- [x] Keyboard activation/focus, blocked reasons, final primary selection and residual-cleanup errors remain usable in normal/narrow layouts and both themes.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleWindowLifecycleTests --async-tests true --format json`; perform both theme/keyboard/selection journeys with the real window and record each outcome.

**Dependencies:** T08, T09, T10.

**Files likely touched:** `Package/Editor/UI/AssetExplorerWindow.cs`; `Package/Editor/Import/AssetImportService.cs`; `Package/Tests/Editor/BundleWindowLifecycleTests.cs`; `Package/Tests/Editor/LoopbackCatalogFixture.cs`.

**Estimated scope:** Medium, 4 files.

## Task T12: Close cross-source security and recovery cases

- [x] Complete T12.

T12 verified: additional `DependencyImportSafetyTests` reproduced duplicate provider JSON-key replacement and original-error masking (3 of 7 failed), then passed after strict JSON loading and aggregate failure preservation. A further corrupt-provenance duplicate-key regression failed, then passed after the store adopted strict loading. Final focused cases: **8 passed** ([JSON](../TestResults/safety-final.json)). A temporary MD5-guard mutation was caught by **2 failed / 2 tests** ([mutation evidence](../TestResults/safety-mutation-detected.json)); the stager was restored byte-for-byte (SHA-256 `8dfa3e0a2aa0c611511158fe40e27e9fa63d99dbffa62558362ca136f1304c16`) and rerun green. Earlier staging/resolver/commit/store suites supply actual 150 MiB, 64-file, 2 MiB MTL, 64 KiB UTF-8/CRLF, HTTP length, checksum, Windows junction, late mutation, copy/import/store/lock and unknown-output cases. No boundary was reduced or test skipped. Final aggregate suite evidence is T16.

**Description:** Exercise combinations of the already implemented contracts across local and hosted inputs. This supplements the failure tests written with each earlier slice; it does not defer their first coverage until the end.

**Acceptance criteria:**
- [x] Boundary cases cover exact count/aggregate/per-file/MTL/line limits, false/absent lengths, supplied checksum mismatch and path/link/case aliases with the same policy for both sources.
- [x] Corrupt prior records, late source mutation, copy/import/store failures and cleanup failures preserve unrelated files/records and never report a successful partial job.
- [x] A temporary review mutation of an import safety condition is caught by a focused test, then fully restored; standalone and base-assembly isolation checks remain green.

**Verification:** Run C, then `unity command test run --mode editor --filter DependencyImportSafetyTests --async-tests true --format json`; use real boundaries where possible. Rerun affected tests after any fix/restoration and record environment gaps explicitly.

**Dependencies:** T06, T11.

**Files likely touched:** `Package/Tests/Editor/DependencyImportSafetyTests.cs`; `Package/Editor/Import/ImportPathPolicy.cs`; `Package/Editor/Import/BundleStager.cs`; `Package/Editor/Import/BundleCommitter.cs`; `Package/Editor/Import/ImportRecordStore.cs` (only minimal fixes demonstrated by failures).

**Estimated scope:** Medium, at most 5 files.

## Checkpoint D: Both sources and failure behavior

- [x] T10–T12 prove hosted/provider normalization and the local/hosted user journeys with material and provenance evidence.
- [x] Aggregate limits, ownership-aware rollback, authorization and stale-callback cases pass; no new scripts/formats/services/whole-project texture searches were enabled.
- [x] All unresolved failures and missing platform/theme checks are identified before documentation can describe the feature as implemented.

## Task T13: Add a hosted dependency example

- [x] Complete T13.

T13 verified: the new self-authored CC0 [dependency sample](../Package/Samples~/HostedCatalog/Dependencies/README.md) preserves the old standalone catalog. It declares an OBJ, nested MTL and generated PNG with relative URLs, paths, sizes and MD5. `HostedDependencyTests`: **12 passed**, zero failures/skips/inconclusive ([JSON](../TestResults/hosted-sample-tests.json)); its distributed-sample case imports final on-disk content twice and asserts each native texture path. `SampleBundleWindowSmoke.HostedRun` also returned importedFiles=6, provenanceRecords=2, textureBindings=true and keyboardSubmit=true; the visible real window showed all three sample members / 497 known bytes and was inspected in Dark. Its outputs/fixtures were removed and check window closed.

**Description:** Supply a self-contained, self-authored example catalog with an OBJ material and texture, leaving the original standalone sample intact.

**Acceptance criteria:**
- [x] Relative catalog URLs and bundle paths match the structured contract; the model references its MTL and that MTL references its texture.
- [x] Sample documentation explains serving/configuring the example, remote opt-in, unique output folders, supported material scope and per-file provenance without exposing private paths.
- [x] The sample imports twice through the actual hosted route with correct texture binding and no overwrite; fixture rights/authorship are documented.

**Verification:** Validate JSON/paths, serve the directory through the controlled loopback fixture and run `unity command test run --mode editor --filter HostedDependencyTests --async-tests true --format json` if the sample changes its tested inputs; perform the sample window journey once on its final content.

**Dependencies:** T10.

**Files likely touched:** `Package/Samples~/HostedCatalog/Dependencies/catalog.json`; `Package/Samples~/HostedCatalog/Dependencies/README.md`; `Package/Samples~/HostedCatalog/Dependencies/crate.obj`; `Package/Samples~/HostedCatalog/Dependencies/materials/crate.mtl`; `Package/Samples~/HostedCatalog/Dependencies/textures/base_color.png`.

**Estimated scope:** Medium, 5 files.

## Task T14: Align current safety and usage documents

- [x] Complete T14.

T14 verified: AGENTS, requirements, architecture, testing and package instructions now point to the [implemented V1 contract](../Package/Documentation~/DependencyImports.md), with supported sources, parser/budgets, cancellation, material scope, per-file provenance and handled rollback limits. The legacy standalone API/optional CLI limitations, live Poly Haven/minimum-version gaps and broader unmeasured requirements remain explicit. Relative-link and mirrored-plan checks are recorded in [documentation evidence](../TestResults/dependency-doc-check.json).

**Description:** Describe verified behavior and the intentional boundary change from blanket dependency rejection to supported resolved bundles.

**Acceptance criteria:**
- [x] AGENTS, requirements and architecture agree on the new supported cases while preserving unresolved rejection, budgets, local-root limits, explicit authorization and curation separation.
- [x] Package instructions cover both sources, cancellation, materials, provenance and handled-failure limits; tests/documentation distinguish implemented outcomes from deferred PBR/crash/FBX inference work.
- [x] Existing optional CLI limitations remain honest; do not claim sample discovery/compilation or live provider compatibility without corresponding execution.

**Verification:** Check relative links, identifiers, policy numbers and claims against final source/test evidence. Markdown-only edits do not trigger an extra Unity run.

**Dependencies:** T12, T13.

**Files likely touched:** `AGENTS.md`; `Docs/requirements.md`; `Docs/TechnicalArchitecture.md`; `Docs/Testing.md`; `Package/README.md`.

**Estimated scope:** Medium, 5 files.

## Task T15: Record evidence and mirrored plan notes

- [x] Complete T15.

T15 verified: historical implementation plans received identical follow-up notes; SHA-256 `ec367d58d324796985d11da26229333cafb1a7f647e71750edf3b58d274b0228` matches both copies. Current-state/delivery/index/root instructions distinguish the focused DI work from unfinished broader D2/D3/D5/D6/release work and untouched server/admin scope. The [implementation session record](../Docs/log-2026-11-15-dependency-imports.md) records commands, red/green failures, runtime evidence, ownership/cleanup and limits; the original planning record remains historical. Final counts and cleanup are recorded below after T16.

**Description:** Preserve the historical plans while adding aligned implementation-status notes and updating the current-state/delivery/session handoff with evidence actually obtained.

**Acceptance criteria:**
- [x] Both historical implementation-plan copies stay identical; new status text links current behavior and does not turn old estimates into commitments.
- [x] Current state and delivery progress distinguish completed DI gates from remaining D2/D3/D4/D6/release work, with exact test/runtime counts and artifact locations.
- [x] The session record separates intentional edits, Editor/bootstrap side effects, fixture cleanup, unresolved limits and checks not run.

**Verification:** Check Markdown links and claims; compare the two historical files' SHA-256 after any mirrored edit. Record missing runtime evidence explicitly rather than filling it with the old 14-test result.

**Dependencies:** T14.

**Files likely touched:** `Docs/AssetExplorerImplementationPlan.md`; `Package/Documentation~/ImplementationPlan.md`; `Docs/CurrentState.md`; `Docs/DeliveryPlan.md`; `Docs/log-2026-11-15-dependency-aware-imports.md`.

**Estimated scope:** Medium, 5 files.

## Checkpoint E: Documentation matches implementation

- [x] T13–T15 samples and usage instructions match the tested contract; mirrored historical notes match and links resolve.
- [x] Current policy, acceptance results, limits and optional CLI status are consistent; no release-readiness claim exceeds evidence.
- [x] Remaining feature acceptance work is listed for T16; no implementation task is checked complete on the basis of documentation alone.

## Task T16: Run final feature acceptance

- [x] Complete T16.

T16 complete: final authored suites each passed **175/175**, zero failed/skipped/inconclusive: URP workbench **84.65 s** ([JSON](../TestResults/dependency-import-final-workbench.json)); disposable host without Pipeline **74.298 s** ([XML](../TestResults/dependency-import-final-isolated.xml), [log](../TestResults/dependency-import-final-isolated.log)). The source and portable FBX fixture are final. Compile status is up_to_date / failed=false / errors=[]; current Console has zero errors and 71 retained native/fixture warnings, including one worker warning during disposable cleanup; historical captured errors were not cleared. Four final local/hosted Dark/Light window runs each verified two imports, six files, two records, texture bindings, hashes and focused keyboard submission. Final authored lifecycle tests include failure/retry, cancellation and stale work; sample and declared Poly-style FBX repeat imports also pass. The [session acceptance map](../Docs/log-2026-11-15-dependency-imports.md) maps DI-01–DI-08 and records normal/narrow visual observations, limits and exact commands. [Final aggregate evidence](../TestResults/dependency-import-results.json).

Owned Assets fixtures, staging, descriptors, check windows, Preferences, disposable host and temporary checkout copies were cleaned. Original Dark/Inter appearance and maximized stopped Editor were restored; auto-tick disabled nonpersistently. Protected project settings/provenance hashes and annotation absence are unchanged across final window checks. Existing normal Asset Explorer window and concurrent server/admin work were left alone. Existing `.meta` GUIDs are preserved. [Cleanup inspection](../TestResults/dependency-cleanup-editor.json), [protected files](../TestResults/dependency-protected-after.json). The sample's checkout-level CRLF failure was reproduced and fixed with scoped attributes; all three checked-out members now match their declared size/MD5. No tests were skipped and no acceptance criteria weakened.

**Description:** Run final compilation, the complete authored assembly and the actual local/hosted window journeys on the final source, then publish a concise evidence-backed handoff.

**Acceptance criteria:**
- [x] DI-01–DI-08 are mapped to passing evidence; the final authored suite has a nonzero count, zero failures and no unexplained skips, and current Console/compiler state is checked without clearing unrelated logs.
- [x] Local OBJ and hosted/Poly-style declared fixtures each demonstrate reviewed-set import, real material binding, distinct repeat folders, provenance and failure/cancellation cleanup. Record both themes, keyboard and narrow-layout/lifetime checks actually executed.
- [x] User settings/curation/unrelated assets are preserved, owned fixtures/windows are cleaned, auto-tick/Editor state is reported, and the spec is marked implemented only if its required work is satisfied.

**Verification:** Run C, then `unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json`, poll status and inspect `unity command console status --format json`. Execute a reviewable smoke helper, inspect binding objects/screenshots/records, validate changed Markdown links and record exact versions/results. Live Poly Haven is optional additional evidence; minimum-version and optional CLI discovery remain separate gates.

**Dependencies:** T01–T15.

**Files likely touched:** `TestResults/DependencyImportSmoke.cs`; `TestResults/dependency-import-results.json`; `Docs/log-2026-11-15-dependency-aware-imports.md`; `SPEC-dependency-aware-imports.md`; this task list (status/evidence links only). Other screenshots/logs are generated verification artifacts, not source fixes.

**Estimated scope:** Medium, at most 5 intentionally edited files.

## Final checkpoint

- [x] Every task is complete with evidence, or an explicitly reviewed scope change accounts for it; no unmet safety/material requirement is silently dropped.
- [x] Final integration, compatibility, docs, owned rollback and runtime verification satisfy the feature's completion standard.
- [x] Present changes, actual counts/results, limits and artifact links for user review. No merge/deployment or unrelated work is included.
