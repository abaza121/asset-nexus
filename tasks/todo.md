# Dependency-aware import tasks

Source: [V1 delta spec](../SPEC-dependency-aware-imports.md). Design/order: [plan.md](plan.md).

Status: implementation is in progress under the user's approval of T01–T16. Partial execution evidence is recorded below; unchecked tasks are not complete. The task list target is this file; no external tracker was designated.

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

- [ ] Complete T07.

**Description:** Implement the native importer configuration established by T01, apply it within bundle completion, and validate actual basic material/texture references before reporting success.

**Acceptance criteria:**
- [ ] OBJ and explicit FBX fixtures bind the correct imported diffuse texture; same-basename files in another bundle or project folder cannot be selected accidentally.
- [ ] Companions import before the model; native settings/remaps/material operations stay on the main thread and generated assets enter the ownership receipt.
- [ ] Ambiguous/unresolved binding fails through T06 rollback. The URP basic fixture renders without silently adding a PBR conversion package or accepting unsupported shaders.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleMaterialBindingTests --async-tests true --format json`; inspect actual texture object paths and the basic rendered surface in the host.

**Dependencies:** T01, T06.

**Files likely touched:** `Package/Editor/Import/BundleMaterialBinder.cs`; `Package/Editor/Import/BundleCommitter.cs`; `Package/Tests/Editor/BundleMaterialBindingTests.cs`; `Package/Tests/Editor/ImportFixtureFactory.cs`; `Package/Tests/Editor/Fixtures/basic-textured.fbx` (reuse the self-authored fixture).

**Estimated scope:** Medium, 5 files.

## Task T08: Deliver the local selected-asset journey

- [ ] Complete T08.

**Description:** Connect prepare/review/stage/complete through the shared service and existing window so a selected local OBJ can be deliberately imported with its complete companion set.

**Acceptance criteria:**
- [ ] Selection asynchronously displays the resolved paths/count/known-or-unknown sizes before enabling import; one click authorizes the frozen set and reports staging progress, primary output and imported count.
- [ ] Successful local import includes the expected material binding and one compatible per-file provenance record; repeat import uses another folder and keeps standalone path/signature behavior.
- [ ] Selection/window cancellation prevents late completion; legacy/unprepared calls cannot silently expand a batch. Unresolved flags stay blocked and the existing rejection/lifetime tests retain their protection.

**Verification:** Run C, then `unity command test run --mode editor --filter LocalBundleWorkflowTests --async-tests true --format json` and `unity command test run --mode editor --filter SelectedAssetImportTests --async-tests true --format json` (poll each before starting the next). Manually search/select/import the local fixture twice and inspect the imported model and records.

**Dependencies:** T03, T04, T05, T06, T07.

**Files likely touched:** `Package/Editor/Import/AssetImportService.cs`; `Package/Editor/UI/AssetExplorerWindow.cs`; `Package/Tests/Editor/SelectedAssetImportTests.cs`; `Package/Tests/Editor/LocalBundleWorkflowTests.cs`.

**Estimated scope:** Medium, 4 files.

## Task T09: Normalize Poly Haven companion declarations

- [ ] Complete T09.

**Description:** Retain primary and include-file paths/URLs/sizes/MD5 values using the documented object contract, feeding the already tested shared plan.

**Acceptance criteria:**
- [ ] A controlled include fixture preserves all members and primary checksum/size without changing provider/asset/variant identity or doing Unity work in the adapter.
- [ ] Malformed/unrecognized include shapes or entries preserve an unresolved reason for that variant; valid sibling variants remain inspectable.
- [ ] Unsupported primary or companion formats remain blocked; omitted checksum/size stays unknown. No dependency metadata is inferred from live uptime.

**Verification:** Run C, then `unity command test run --mode editor --filter PolyHavenDependencyTests --async-tests true --format json`; use a small pure parse seam/controlled fixture so deterministic tests never require the public endpoint.

**Dependencies:** T02; T08 precedes it in the default delivery order.

**Files likely touched:** `Package/Editor/Providers/PolyHavenProvider.cs`; `Package/Tests/Editor/PolyHavenDependencyTests.cs`; `Package/Tests/Editor/Fixtures/polyhaven-includes.json`.

**Estimated scope:** Medium, 3 files.

## Checkpoint C: First full user journey

- [ ] T07–T09 evidence includes local search → review → import → material binding → provenance, plus deterministic Poly Haven normalization.
- [ ] Two local imports have distinct owned folders and correct texture references; no private fixture paths or user curation are published.
- [ ] Native material and standalone compatibility issues are resolved before extending the hosted journey.

## Task T10: Consume structured hosted dependencies

- [ ] Complete T10.

**Description:** Parse the additive primary `path` and structured `dependencies` contract, resolve URLs against the manifest, and reuse the shared import plan/staging/completion route.

**Acceptance criteria:**
- [ ] Hosted OBJ/MTL/texture data normalizes correct URLs/layout and optional checksums; old dependency-free catalog entries remain compatible.
- [ ] Legacy strings, null/malformed declarations, duplicate collisions and partially valid dependency sets stay unresolved and blocked rather than becoming standalone.
- [ ] A loopback-hosted fixture imports with verified binding and provenance; remote-disabled, redirect and missing-member cases fail without partial assets.

**Verification:** Run C, then `unity command test run --mode editor --filter HostedDependencyTests --async-tests true --format json`; exercise the real adapter through the controlled HTTP fixture and shared import service.

**Dependencies:** T02, T04, T08.

**Files likely touched:** `Package/Editor/Providers/HostedJsonProvider.cs`; `Package/Tests/Editor/HostedDependencyTests.cs`; `Package/Tests/Editor/LoopbackCatalogFixture.cs`; `Package/Tests/Editor/Fixtures/hosted-dependencies.json`.

**Estimated scope:** Medium, 4 files.

## Task T11: Verify feedback and remote lifetimes

- [ ] Complete T11.

**Description:** Complete the window behavior for both provider routes and stress operation lifetimes using delayed deterministic responses.

**Acceptance criteria:**
- [ ] Selection/variant refresh shows the exact frozen file set, unknown sizes and progress; remote model/material downloads begin only after the explicit import action.
- [ ] Delayed lookup/download/local parsing followed by rapid reselection, close, refresh or cancellation cannot update stale controls, enlarge a job or complete an unauthorized import.
- [ ] Keyboard activation/focus, blocked reasons, final primary selection and residual-cleanup errors remain usable in normal/narrow layouts and both themes.

**Verification:** Run C, then `unity command test run --mode editor --filter BundleWindowLifecycleTests --async-tests true --format json`; perform both theme/keyboard/selection journeys with the real window and record each outcome.

**Dependencies:** T08, T09, T10.

**Files likely touched:** `Package/Editor/UI/AssetExplorerWindow.cs`; `Package/Editor/Import/AssetImportService.cs`; `Package/Tests/Editor/BundleWindowLifecycleTests.cs`; `Package/Tests/Editor/LoopbackCatalogFixture.cs`.

**Estimated scope:** Medium, 4 files.

## Task T12: Close cross-source security and recovery cases

- [ ] Complete T12.

**Description:** Exercise combinations of the already implemented contracts across local and hosted inputs. This supplements the failure tests written with each earlier slice; it does not defer their first coverage until the end.

**Acceptance criteria:**
- [ ] Boundary cases cover exact count/aggregate/per-file/MTL/line limits, false/absent lengths, supplied checksum mismatch and path/link/case aliases with the same policy for both sources.
- [ ] Corrupt prior records, late source mutation, copy/import/store failures and cleanup failures preserve unrelated files/records and never report a successful partial job.
- [ ] A temporary review mutation of an import safety condition is caught by a focused test, then fully restored; standalone and base-assembly isolation checks remain green.

**Verification:** Run C, then `unity command test run --mode editor --filter DependencyImportSafetyTests --async-tests true --format json`; use real boundaries where possible. Rerun affected tests after any fix/restoration and record environment gaps explicitly.

**Dependencies:** T06, T11.

**Files likely touched:** `Package/Tests/Editor/DependencyImportSafetyTests.cs`; `Package/Editor/Import/ImportPathPolicy.cs`; `Package/Editor/Import/BundleStager.cs`; `Package/Editor/Import/BundleCommitter.cs`; `Package/Editor/Import/ImportRecordStore.cs` (only minimal fixes demonstrated by failures).

**Estimated scope:** Medium, at most 5 files.

## Checkpoint D: Both sources and failure behavior

- [ ] T10–T12 prove hosted/provider normalization and the local/hosted user journeys with material and provenance evidence.
- [ ] Aggregate limits, ownership-aware rollback, authorization and stale-callback cases pass; no new scripts/formats/services/whole-project texture searches were enabled.
- [ ] All unresolved failures and missing platform/theme checks are identified before documentation can describe the feature as implemented.

## Task T13: Add a hosted dependency example

- [ ] Complete T13.

**Description:** Supply a self-contained, self-authored example catalog with an OBJ material and texture, leaving the original standalone sample intact.

**Acceptance criteria:**
- [ ] Relative catalog URLs and bundle paths match the structured contract; the model references its MTL and that MTL references its texture.
- [ ] Sample documentation explains serving/configuring the example, remote opt-in, unique output folders, supported material scope and per-file provenance without exposing private paths.
- [ ] The sample imports twice through the actual hosted route with correct texture binding and no overwrite; fixture rights/authorship are documented.

**Verification:** Validate JSON/paths, serve the directory through the controlled loopback fixture and run `unity command test run --mode editor --filter HostedDependencyTests --async-tests true --format json` if the sample changes its tested inputs; perform the sample window journey once on its final content.

**Dependencies:** T10.

**Files likely touched:** `Package/Samples~/HostedCatalog/Dependencies/catalog.json`; `Package/Samples~/HostedCatalog/Dependencies/README.md`; `Package/Samples~/HostedCatalog/Dependencies/crate.obj`; `Package/Samples~/HostedCatalog/Dependencies/materials/crate.mtl`; `Package/Samples~/HostedCatalog/Dependencies/textures/base_color.png`.

**Estimated scope:** Medium, 5 files.

## Task T14: Align current safety and usage documents

- [ ] Complete T14.

**Description:** Describe verified behavior and the intentional boundary change from blanket dependency rejection to supported resolved bundles.

**Acceptance criteria:**
- [ ] AGENTS, requirements and architecture agree on the new supported cases while preserving unresolved rejection, budgets, local-root limits, explicit authorization and curation separation.
- [ ] Package instructions cover both sources, cancellation, materials, provenance and handled-failure limits; tests/documentation distinguish implemented outcomes from deferred PBR/crash/FBX inference work.
- [ ] Existing optional CLI limitations remain honest; do not claim sample discovery/compilation or live provider compatibility without corresponding execution.

**Verification:** Check relative links, identifiers, policy numbers and claims against final source/test evidence. Markdown-only edits do not trigger an extra Unity run.

**Dependencies:** T12, T13.

**Files likely touched:** `AGENTS.md`; `Docs/requirements.md`; `Docs/TechnicalArchitecture.md`; `Docs/Testing.md`; `Package/README.md`.

**Estimated scope:** Medium, 5 files.

## Task T15: Record evidence and mirrored plan notes

- [ ] Complete T15.

**Description:** Preserve the historical plans while adding aligned implementation-status notes and updating the current-state/delivery/session handoff with evidence actually obtained.

**Acceptance criteria:**
- [ ] Both historical implementation-plan copies stay identical; new status text links current behavior and does not turn old estimates into commitments.
- [ ] Current state and delivery progress distinguish completed DI gates from remaining D2/D3/D4/D6/release work, with exact test/runtime counts and artifact locations.
- [ ] The session record separates intentional edits, Editor/bootstrap side effects, fixture cleanup, unresolved limits and checks not run.

**Verification:** Check Markdown links and claims; compare the two historical files' SHA-256 after any mirrored edit. Record missing runtime evidence explicitly rather than filling it with the old 14-test result.

**Dependencies:** T14.

**Files likely touched:** `Docs/AssetExplorerImplementationPlan.md`; `Package/Documentation~/ImplementationPlan.md`; `Docs/CurrentState.md`; `Docs/DeliveryPlan.md`; `Docs/log-2026-11-15-dependency-aware-imports.md`.

**Estimated scope:** Medium, 5 files.

## Checkpoint E: Documentation matches implementation

- [ ] T13–T15 samples and usage instructions match the tested contract; mirrored historical notes match and links resolve.
- [ ] Current policy, acceptance results, limits and optional CLI status are consistent; no release-readiness claim exceeds evidence.
- [ ] Remaining feature acceptance work is listed for T16; no implementation task is checked complete on the basis of documentation alone.

## Task T16: Run final feature acceptance

- [ ] Complete T16.

**Description:** Run final compilation, the complete authored assembly and the actual local/hosted window journeys on the final source, then publish a concise evidence-backed handoff.

**Acceptance criteria:**
- [ ] DI-01–DI-08 are mapped to passing evidence; the final authored suite has a nonzero count, zero failures and no unexplained skips, and current Console/compiler state is checked without clearing unrelated logs.
- [ ] Local OBJ and hosted/Poly-style declared fixtures each demonstrate reviewed-set import, real material binding, distinct repeat folders, provenance and failure/cancellation cleanup. Record both themes, keyboard and narrow-layout/lifetime checks actually executed.
- [ ] User settings/curation/unrelated assets are preserved, owned fixtures/windows are cleaned, auto-tick/Editor state is reported, and the spec is marked implemented only if its required work is satisfied.

**Verification:** Run C, then `unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json`, poll status and inspect `unity command console status --format json`. Execute a reviewable smoke helper, inspect binding objects/screenshots/records, validate changed Markdown links and record exact versions/results. Live Poly Haven is optional additional evidence; minimum-version and optional CLI discovery remain separate gates.

**Dependencies:** T01–T15.

**Files likely touched:** `TestResults/DependencyImportSmoke.cs`; `TestResults/dependency-import-results.json`; `Docs/log-2026-11-15-dependency-aware-imports.md`; `SPEC-dependency-aware-imports.md`; this task list (status/evidence links only). Other screenshots/logs are generated verification artifacts, not source fixes.

**Estimated scope:** Medium, at most 5 intentionally edited files.

## Final checkpoint

- [ ] Every task is complete with evidence, or an explicitly reviewed scope change accounts for it; no unmet safety/material requirement is silently dropped.
- [ ] Final integration, compatibility, docs, owned rollback and runtime verification satisfy the feature's completion standard.
- [ ] Present changes, actual counts/results, limits and artifact links for user review. No merge/deployment or unrelated work is included.
