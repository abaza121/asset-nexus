# Implementation plan: dependency-aware imports V1

Source spec: [SPEC-dependency-aware-imports.md](../SPEC-dependency-aware-imports.md).

Date: 2026-11-15. Status: planning requested by the user; implementation not started. The source spec remains proposed, and this plan is ready for review. Task state lives only in [todo.md](todo.md); the ordered index below is not a second checklist.

## Overview

Deliver both confirmed workflows: declared Poly Haven/hosted companion files and local OBJ → MTL → texture discovery. One normalized plan feeds the existing shared import service, preserves bundle-relative references, stages immutable bytes, imports into a unique folder, verifies basic material bindings and records per-file provenance. Keep existing standalone behavior, identifiers, curation and remote opt-in. The approved implementation scope must retain the spec's 64-file/150 MiB aggregate bundle budget and model-directory source boundary unless explicitly revised.

No `tasks/plan.md` or `tasks/todo.md` existed at inspection. The unrelated server/admin/AI specifications are preserved. Git currently reports untracked project folders; inspect again before implementation, take a focused restore snapshot, and do not stage or commit the whole workspace incidentally.

## Architecture decisions

1. **Test material binding first.** A small native-import probe must prove OBJ and FBX diffuse texture binding in Unity 6000.6.0f1/URP. File copying alone cannot satisfy DI-03. Use a self-authored fixture and inspect actual material texture references, shader support and same-basename isolation. If native configuration cannot meet the spec, present the evidence before adding a material-conversion scope or weakening acceptance.
2. **One explicit import plan.** Add dependency metadata, primary relative path, resolution errors and checksum fields without removing existing serialized members. Produce a frozen file set for the selected variant; UI and service must agree on that exact set. `HasDependencies = false` still does not prove absence. Preserve `StageAsync`/`CompleteImport` compatibility for standalone callers; add a prepared-plan entry point/overload as needed rather than creating separate importers.
3. **Fail closed during incremental work.** Internal bundle helpers can be tested before exposure. Keep unresolved imports blocked. Do not enable a user-facing bundle route before its complete file list, authorization, staging, binding, provenance and rollback path are connected. In particular, standalone legacy calls must not silently expand local OBJ imports into an undisplayed companion batch.
4. **Separate source resolution from file policy.** Provider adapters normalize declarations. A bounded OBJ/MTL resolver follows references on a worker. One path/type/count policy validates every resulting plan; it owns Windows alias/collision rules and source/destination link checks. Native Unity calls remain on the Editor thread.
5. **Snapshot first, publish second.** Stage every bundle member, including local originals, into an owned directory outside Assets. Count actual bytes, verify supported provider checksums and compute SHA-256. A remote OBJ/MTL may only reference declared staged files; never fetch an undeclared URL found in asset text.
6. **Bundle-scoped completion.** Reserve a new unique folder, publish the entire layout, import companions before the primary and restrict bindings to this bundle. Ownership tracking includes generated materials/metadata. Avoid global filename-based texture/material searches. Retain current standalone output paths.
7. **Store seam and handled-failure rollback.** Inject the provenance location and narrow I/O failure points for disposable tests. Validate prior records before mutation, atomically append compatible JSON, and roll back only unchanged job-owned files. Preserve the original error and identify residuals when cleanup is refused/fails. Do not promise atomicity across process crashes or arbitrary user AssetPostprocessor effects.
8. **No new product dependencies.** Use current Editor-only C#, UI Toolkit, Newtonsoft and Test Framework. Local FBX inference, archives/new primary formats, PBR conversion, cross-pipeline parity, crash resume and server/admin work remain deferred. The optional Pipeline sample remains optional; repairing its known attribute mismatch is a separate D6 task.

Proposed source filenames in the task list are implementation seams, not additional public APIs that must exist if a smaller design meets the same contracts. Each task targets at most five intentionally edited files; generated `.meta` files are recorded separately and their GUIDs preserved.

## Dependency graph and order

```mermaid
flowchart TD
    T01[T01 Native material probe] --> T07[T07 Bundle material binding]
    T02[T02 Plan and path contracts] --> T03[T03 Local reference resolution]
    T02 --> T05[T05 Provenance store]
    T02 --> T09[T09 Poly Haven declarations]
    T02 --> T10[T10 Hosted declarations]
    T03 --> T04[T04 Bounded snapshot staging]
    T04 --> T06[T06 Owned completion rollback]
    T05 --> T06
    T06 --> T07
    T07 --> T08[T08 Local selected import journey]
    T08 --> T11[T11 Remote lifecycle and feedback]
    T09 --> T11
    T10 --> T11
    T11 --> T12[T12 Cross-source safety checks]
    T06 --> T12
    T10 --> T13[T13 Hosted example]
    T12 --> T14[T14 Current policy docs]
    T13 --> T14
    T14 --> T15[T15 Evidence and historical notes]
    T15 --> T16[T16 Final acceptance]
```

Execute T01–T16 in order by default. The first complete new user journey lands at T08; providers then reuse that path. Foundations are small, tested steps, not an invitation to build every subsystem before connecting a user flow.

| Task | Outcome | Specification |
|---|---|---|
| T01 | Prove the native OBJ/FBX material route in the target host | DI-03/04 |
| T02 | Normalize explicit plans and reject unsafe/colliding paths | DI-01/06/08 |
| T03 | Resolve bounded local OBJ/MTL references | DI-02/06/07 |
| T04 | Stage a verified immutable bundle within actual byte budgets | DI-05/06/07 |
| T05 | Preflight and atomically append compatible provenance | DI-05/08 |
| T06 | Commit and roll back owned bundle outputs | DI-04/05/06 |
| T07 | Bind native materials only to this bundle's textures | DI-03/04 |
| T08 | Complete the local selected-asset import journey | DI-02/03/07/08 |
| T09 | Preserve Poly Haven include metadata without silent loss | DI-01/06 |
| T10 | Consume the additive hosted dependency contract | DI-01/03/06 |
| T11 | Verify remote feedback, frozen plans and stale-operation isolation | DI-03/07/08 |
| T12 | Close cross-source security and recovery cases | DI-04/05/06/07 |
| T13 | Supply a usable hosted dependency example | DI-01/03/08 |
| T14 | Align current usage, safety and testing documents | DI-08 |
| T15 | Record implementation evidence and mirrored historical notes | DI-01–08 |
| T16 | Run final deterministic and window acceptance journeys | DI-01–08 |

Checkpoints follow T03, T06, T09, T12 and T15, then final acceptance at T16. Their checklists are in `todo.md`. Checkpoints assess evidence; they do not create a second per-file import permission flow. Escalate actual scope changes, material-route failures and unmet safety contracts; continue already authorized work when checks pass.

## Verification protocol

During implementation, run from `NexusWorkbench/` and target the correct Editor. Before commands, read the installed Pipeline documentation for the exact command version and inspect Editor/Play Mode status. Do not close a user's Editor or start tests in Play Mode. For this Markdown planning turn, no Unity commands are run.

**C — compile:**

```powershell
unity command script recompile --format json
unity command script recompile_status --format json
```

Poll the second command until completed/up-to-date; tolerate a transient disconnect during domain reload and inspect real errors. A trigger response is not a pass.

Each task supplies a concrete focused test command. After starting any asynchronous test run:

```powershell
unity command test status --format json
```

Poll through completion, require a nonzero matching count, and record passed/failed/skipped/inconclusive counts. Write the regression first, observe the failure for the intended reason, then implement. Do not disable unresolved tests to pass a gate. A failed probe remains a finding, not an accepted product limitation without review.

At final acceptance run the authored assembly once on the final source:

```powershell
unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json
unity command test status --format json
unity command console status --format json
```

Use the closed-Editor alternative in [Testing](../Docs/Testing.md) only when appropriate; omit `-quit`. The old 14-test result is historical evidence, not this feature's baseline or outcome. Test count will grow; preserve/rework the old unresolved-dependency rejection checks instead of deleting their protection.

Use actual files/loopback HTTP streams for boundary tests, disposable provenance paths and self-authored fixtures. A narrow injection seam can select budgets/failure points, but assert production defaults and exercise actual counted-byte boundaries; declared Content-Length alone is not evidence. Keep tests independent of live Poly Haven. A symlink case unavailable in the current environment is a recorded gap requiring a capable run, not a silently passing test.

For UI/runtime checks, inspect actual Renderer → Material → Texture references and shader support, repeat import into a distinct folder, and inspect per-file records/hashes. Verify normal and narrow window sizes, both Editor themes, keyboard focus, rapid selection, window close and cancellation during delayed work. Report which checks actually ran; do not turn unverified checks into a pass.

Store local logs/screenshots/results under `TestResults/`; keep credentials/private source paths out of shared fixtures. Record intentional source changes separately from generated Editor side effects, cleanup residuals and any auto-tick setting used. No merge, publish, deployment or unrelated Git initialization is part of this plan.

## Risks and mitigations

| Risk | Impact | Mitigation / earliest evidence |
|---|---|---|
| Native importer binds by name or creates an unsupported material | High | T01 proves OBJ/FBX binding and URP result before the production route; T07 checks actual references and rejects ambiguity. |
| Windows aliases, symlinks or a link swap escape a root | High | T02/T03/T06 validate containment and ownership at use, refuse reparse paths, and test swapped/aliased targets. Never delete merely because a string starts with the destination. |
| Local file changes between review and staging change the authorized set | High | Freeze reviewed identity/layout, stage copies, parse/compare the snapshot, and refuse any newly discovered required member. Never silently enlarge a job. |
| A bundle partly imports or corrupt provenance replaces prior data | High | T05/T06 preflight records, use atomic append, retain ownership/hash receipts and verify copy/import/store failures against disposable data. |
| False size metadata bypasses budgets | High | T04 counts streamed bytes across the whole job; T12 covers exact limit boundaries and lying/absent lengths. |
| Broad OBJ/MTL syntax becomes a parser project | Medium | Implement exactly the specified directive/option subset; reject ambiguity with actionable feedback. No inferred exporter-path repair. |
| Adapter parsing drops malformed companion entries | High | T09/T10 retain unresolved reasons per variant; tests ensure malformed/legacy arrays cannot become standalone. |
| Existing CLI/standalone callers silently expand imports | High | Keep compatible signatures and explicit prepared-plan authorization; legacy unresolved calls remain blocked. Optional sample compilation/discovery is separately identified, not assumed. |
| Concurrent workspace work is overwritten | High | Reinspect status and files before edits; preserve unrelated server specs, settings, scenes and metadata. Treat this task list as the active import plan only. |

## Questions to resolve with evidence

- T01 must establish the exact Unity 6000.6 native material configuration for the OBJ and self-authored FBX fixtures; no source/API claim substitutes for that run.
- Confirm during T02 how to represent unknown versus unresolved dependencies without breaking existing serialized fields; document the additive contract before adapter integration.
- T05 must verify atomic replacement semantics on the actual filesystem and define an explicit failure when unsupported. Do not fall back to delete-then-write.
- If a filesystem or native importer cannot satisfy the path/binding/rollback acceptance, preserve that failure and seek a narrow spec adjustment. Budgets, formats and source boundary are not silently relaxed.

The user has already chosen both source workflows. No new source-priority interview, provider service, material package or capability-map approval is needed to review this implementation plan.

## Completion standard

A task is complete only after its acceptance, relevant focused checks and applicable standing quality checks pass. The feature is complete only when DI-01–DI-08, integration, compatibility, user-facing docs and final runtime evidence are satisfied. This plan does not claim package release readiness, minimum-version compatibility, crash recovery or optional CLI discovery.
