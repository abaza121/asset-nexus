# Implementation Plan: local Rust asset provider, admin panel and AI annotation

Date: 2026-11-15. Status: planning complete; implementation not started. The user explicitly invoked the planning-and-task-breakdown skill after receiving the module specifications. This authorizes creating this plan from those contracts; their draft status is preserved, and no new implementation approval or execution evidence is inferred.

Source scope: [approved capability map](../../CAPABILITY-MAP.md). Source specs: [asset-library](../../SPEC-asset-library.md), [asset-capture](../../SPEC-asset-capture.md), [annotation-store](../../SPEC-annotation-store.md), [provider-export](../../SPEC-provider-export.md), [admin-panel](../../SPEC-admin-panel.md), [agent-api](../../SPEC-agent-api.md). Task list target: [tasks/rust-admin/todo.md](todo.md); no external tracker is designated.

## Overview

Build an optional loopback-only Rust service that discovers/adds assets, serves their bytes and current reviewed metadata to Unity's existing hosted provider, and supplies a local React admin panel plus a provider-neutral screenshot/suggestion API. AI output stays pending until human review. Unity project-local favorites, collections, comments and provenance remain separate. Deliver narrow working journeys through API, rendering and UI rather than independent all-schema/all-endpoint/all-UI phases.

## Observed baseline and scope protection

- Default tasks/plan.md and tasks/todo.md appeared during drafting with unfinished dependency-import work. The user explicitly selected tasks/rust-admin/plan.md and tasks/rust-admin/todo.md as this initiative's destination. Preserve the default files and their task states; this initiative is tracked only in its selected subdirectory.
- Server/ is empty and Admin/ does not exist. All Rust/npm commands below describe future implementation gates, not checks that ran during planning.
- The existing package includes CatalogService, HostedJsonProvider, CatalogClient, AnnotationStore, AssetImportService and authored import tests. A [prior selected-import session](../../Docs/log-2026-11-14-selected-asset-import.md) records 14 passing tests and a focused Unity smoke; those results were not rerun here and do not validate this service.
- [Current state](../../Docs/CurrentState.md), [requirements](../../Docs/requirements.md), [architecture](../../Docs/TechnicalArchitecture.md), [delivery plan](../../Docs/DeliveryPlan.md) and [testing guidance](../../Docs/Testing.md) remain the project context. This initiative does not close their broader D2–D7 reliability/release gates.
- A separate [dependency-aware import proposal](../../SPEC-dependency-aware-imports.md) is present. Do not implement it, change its status, or absorb its scope here. Reinspect current provider/DTO/import sources before the Unity slices if concurrent work lands. Preserve this server's unresolved-model marker and current client protections unless a separately authorized integration change is required.
- Root .git exists; no Git operation was needed for planning. Before later branching/committing, inspect current state and preserve unrelated files; no clean-tree/history claim is made.

## Architecture decisions

1. **One Rust backend, one local state store.** Axum/Tokio and SQLite hold identity, revisions, jobs, annotations/history and atomic mutation receipts. Browser/agent/Unity use shared domain logic. Database commits do not make filesystem writes transactional: publication intents and restart reconciliation are separate requirements.
2. **Stable asset identity, revision-bound evidence.** Persist UUIDs by root-relative registry entry. Same-path content changes get a new SHA-256 revision; renames are new assets in V1. Never alter Unity's URL-derived provider identity or GlobalId construction.
3. **Static React administration.** Keep Admin/ separate from Server/ and Package/. Rust serves the production build on the same loopback origin. Vite dev proxy behavior is explicit and restricted. React/Fiber major compatibility and install scripts are validated before dependencies execute.
4. **One viewer for people and captures.** Test browser rendering early. The optional Node/Chromium worker reuses that scene in an isolated capture page with recorded cameras, warnings and revisions; it does not provide AI inference itself.
5. **Review is a domain boundary.** Agents can create drafts and read evidence; only admins can edit human catalog metadata or review drafts. Version checks protect newer edits. Only accepted/current metadata enters hosted JSON.
6. **Public compatibility reads, protected mutations.** Existing Unity metadata/files/previews remain public on loopback. API tokens, exact Host/Origin handling and per-role access protect administration, worker execution and suggestions. Keep credentials out of URLs/logs/browser persistent storage.
7. **Existing budgets stay intact.** JSON 5 MiB, thumbnails 2 MiB, remote asset streams 150 MiB. Preserve all specified scan, decode, concurrency, job, rate and request-body budgets. No script/archive support, external texture fetches, unattended Unity import, license inference or automatic cloud image upload.

## Dependency graph

```mermaid
flowchart TD
    L["asset-library: identity, safe resources, retries"] --> C["asset-capture: viewer, worker, evidence"]
    L --> A["annotation-store: human edits and reviewed suggestions"]
    C --> A
    A --> P["provider-export: current reviewed catalog"]
    C --> P
    L --> P
    A --> U["admin-panel"]
    C --> U
    L --> U
    A --> G["agent-api"]
    C --> G
    L --> G
```

This is the approved logical module dependency direction. The task graph below refines it into partial working slices: the viewer is implemented while capture is built; admin browsing/editing is connected when those concrete interfaces exist, before finishing later review/export/client work. It does not add reverse module dependencies or require every API to be finished before any UI is usable.

## Task List

The authoritative task completion state is [todo.md](todo.md). This is an ordered navigation index, not a second completion checklist.

| Phase / checkpoint | Tasks | Reviewable outcome |
|---|---|---|
| 1. Local service boundary | [T01](todo.md#task-t01-establish-the-rust-executable), [T02](todo.md#task-t02-initialize-durable-local-access), [T03](todo.md#task-t03-enforce-the-loopback-api-boundary) | Create state/token → serve an authenticated empty library with correct role/Host/Origin behavior. |
| 2. Discoverable bytes | [T04](todo.md#task-t04-discover-persistent-asset-identities), [T05](todo.md#task-t05-serve-indexed-asset-bytes), [T06](todo.md#task-t06-persist-mutation-retry-receipts) | Scan a fixture → preserve identity over restart → download exact bytes through safe indexed URLs. |
| 3. Browser feasibility | [T07](todo.md#task-t07-establish-the-frontend-toolchain), [T08](todo.md#task-t08-render-a-local-model-in-the-browser), [T09](todo.md#task-t09-bound-supported-preview-rendering) | Load an OBJ/image/FBX fixture → inspect actual fixed-view rendering and resource-limit failures. |
| 4. Recoverable asset addition | [T10](todo.md#task-t10-publish-a-deliberate-file-addition), [T11](todo.md#task-t11-publish-explicit-rescan-generations), [T12](todo.md#task-t12-recover-interrupted-library-mutations) | Upload/rescan → interrupt publication → replay/restart without duplicating assets or replacing the previous generation. |
| 5. Capture control | [T13](todo.md#task-t13-request-durable-capture-jobs), [T14](todo.md#task-t14-lease-capture-work-safely), [T15](todo.md#task-t15-serve-the-isolated-capture-page) | Request/claim/heartbeat/cancel → render the assigned revision on an isolated production capture page. |
| 6. Saved visual evidence | [T16](todo.md#task-t16-capture-revision-bound-visual-evidence), [T17](todo.md#task-t17-publish-validated-capture-artifacts), [T18](todo.md#task-t18-recover-failed-renderer-lifecycles) | Capture actual views → validate/publish evidence → recover renderer/service failures without fabricated success. |
| 7. Human administration | [T19](todo.md#task-t19-save-versioned-human-catalog-tags), [T20](todo.md#task-t20-browse-the-library-through-admin), [T21](todo.md#task-t21-edit-catalog-annotations-in-admin) | Browse the local library → preview → edit current tags → observe conflicts and persisted history. |
| 8. Pending AI review | [T22](todo.md#task-t22-add-assets-from-the-admin-panel), [T23](todo.md#task-t23-store-evidence-backed-ai-suggestions), [T24](todo.md#task-t24-resolve-suggestions-without-lost-edits) | Add an asset through admin → submit an evidence-backed draft → accept/reject only through an authorized reviewer. |
| 9. Reviewed publication | [T25](todo.md#task-t25-review-ai-drafts-in-admin), [T26](todo.md#task-t26-control-capture-jobs-from-admin), [T27](todo.md#task-t27-export-reviewed-assets-to-unity) | Review in the panel → control captures/rescans → inspect reviewed-only hosted JSON. |
| 10. Consumer compatibility | [T28](todo.md#task-t28-expose-current-catalog-previews), [T29](todo.md#task-t29-prove-the-existing-unity-provider-contract), [T30](todo.md#task-t30-verify-agent-permission-isolation) | Read current thumbnails in Unity fixtures → verify the agent permission/rate matrix over real routes. |
| 11. External annotation journey | [T31](todo.md#task-t31-publish-the-checked-api-contract), [T32](todo.md#task-t32-connect-an-external-annotation-client), [T33](todo.md#task-t33-verify-publication-after-human-review) | Read the checked schema → connect the reference HTTP client → review its draft and inspect published metadata. |
| 12. Runtime acceptance | [T34](todo.md#task-t34-verify-admin-accessibility-and-lifetimes), [T35](todo.md#task-t35-verify-recovery-under-integrated-load), [T36](todo.md#task-t36-validate-the-unity-server-smoke-journey) | Verify keyboard/theme/lifetime behavior → exercise integrated faults → complete the live Unity smoke. |
| 13. Reproducible handoff | [T37](todo.md#task-t37-package-reproducible-local-operation), [T38](todo.md#task-t38-run-the-final-regression-gates), [T39](todo.md#task-t39-close-documentation-against-implementation) | Follow clean local setup → execute final regression gates → update docs only from actual evidence. |

All 39 tasks have explicit dependencies, at most three acceptance criteria and at most five named likely files. They are session-sized estimates, not time or delivery promises. If real implementation requires a sixth source/config/lockfile, split the task before editing; do not hide changes in broad directory paths. Generated .meta files must be preserved and reported as generated side effects; tracking/evidence updates do not excuse unrelated product edits.

## Verification strategy

Every behavior slice starts with a meaningful failing regression/integration test and makes that path pass. Bootstrap-only config work uses real build/runtime checks. Do not add tests that simply mirror implementation or weaken checks to pass. A filtered command must discover the intended nonzero tests; complete stdout, results, failures and skips form the evidence.

Focused Rust integration-test target names and frontend scripts in todo.md are planned interfaces introduced by their owning slice. Do not run absent targets, create permanently skipped tests, or treat missing/zero suites as green. Early checkpoints run only implemented relevant suites; the final checkpoint runs all required gates.

Use disposable root/state directories, ephemeral ports, controlled clocks/faults and fixtures. Use actual browser renders for screenshot evidence. A deterministic supplied-tag client tests AI plumbing only; it cannot validate visual model accuracy or live model compatibility. Real model selection/inference can be a separately configured smoke and is not required for deterministic tests.

Common gates, once their projects/scripts exist:

```powershell
cargo fmt --manifest-path Server/Cargo.toml -- --check
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
cargo build --manifest-path Server/Cargo.toml --locked
cargo test --manifest-path Server/Cargo.toml --locked
npm --prefix Admin run typecheck
npm --prefix Admin run lint
npm --prefix Admin run build
npm --prefix Admin run test -- --run
npm --prefix Admin run test:capture
npm --prefix Admin run test:agent-contract
npm --prefix Admin run test:e2e
```

Initial lockfiles must first be generated with script execution disabled and the selected dependency graph inspected; locked/frozen installs apply thereafter. Install Chromium explicitly with the validated Playwright version for worker/browser checks. Only inspected necessary lifecycle scripts may be enabled. Keep exact versions and any bootstrap allowance in the local-operating documentation.

For existing open-host Unity tests, run from NexusWorkbench/:

```powershell
unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json
unity command test status --format json
```

Poll to completion with nonzero discovered counts. Alternatively follow [Testing.md](../../Docs/Testing.md)'s batch command with explicit XML/log outputs, no -quit, and no other Editor using that project. Before operating Unity, read the applicable Unity skill and check current instance/version. UI changes require actual theme/keyboard/lifecycle checks; Unity minimum-version, optional CLI and public-provider compatibility are separate claims.

The final smoke is: add fixture → render/capture → external HTTP client submits pending draft → human accepts/edits/rejects → hosted JSON updates → Unity refresh/search/preview → remote-disabled/model rejection → deliberately import disposable PNG twice → verify unique outputs/provenance → restore fixture state.

## Checkpoints and execution policy

A checkpoint follows every three tasks. It verifies the introduced tests, build, the specified user/API journey and inspectable evidence; failed checks block dependent work, not unrelated branches of the graph. Preserve partial progress and diagnose failures without suppressions, skipping meaningful tests, or silently lowering budgets.

The overall plan is reviewable before implementation. Once the user authorizes the unchanged plan, routine reversible work and verification inside that scope do not need repetitive permission prompts. Checkpoints share evidence for review. Seek input for an unresolved scope/contract change, a new destructive operation, or a requirement that cannot be met safely as specified; identify the actual conflict. Do not invent approval gates for each upload or test fixture when the defined batch is already authorized.

At each completed slice record source changes, exact commands/versions/counts, runtime/manual results, artifact locations and limitations. Use redacted request/operation IDs, durations/counts and actionable categories for new service diagnostics; no analytics backend or logging of secrets/private contents.

## Parallelization opportunities

No agents are spawned by this planning task. If parallel implementation is later explicitly authorized, T06 retry receipts and T07–T09 viewer feasibility can follow the common T04/T05 interface boundary independently; uploads wait for their stated prerequisites. After T24, provider projection, agent restrictions and admin review UI can progress in separate owned files once contracts are frozen. Follow actual task dependencies, not a blanket phase barrier.

Database migrations, shared HTTP wiring, Cargo/npm manifests/lockfiles, generated contract types and shared viewer lifecycle changes require sequential coordination. One process/state fixture per test run prevents test writers colliding. Unity source/test changes must coordinate with concurrent dependency-aware import work. No task changes the approved module IDs.

## Risks and mitigations

| Risk | Impact | Mitigation / early gate |
|---|---|---|
| Windows junction/alias/ADS escapes or permissive token ACLs | High | Real platform fixtures and owner-only token checks at T02–T05 before upload; do not silently fall back to insecure storage |
| Browser/FBX/GPU availability or missing materials | High | Actual OBJ/image/FBX rendering at T08–T09; explicit warnings/unavailable states; worker loss recovery T18 |
| Filesystem publication diverges from SQLite | High | Atomic receipts T06, durable intent T10, injected publication/restart faults T12 |
| AI review overwrites newer edits or drafts leak into catalog | High | Revision/version preconditions, transaction/race tests T19–T24, reviewed-only export T27 and integrated journey T33 |
| Worker scopes or external references allow unintended reads/network | High | Assigned leases, resource interception and permission matrix T14–T18/T30; no arbitrary URL/command execution |
| API schemas/frontend/generated types drift | Medium | Typed validated reads from T20; full schema/example/type parity checks T31; no second provider/import logic |
| Public manifest grows above 5 MiB | Medium | Explicit CATALOG_TOO_LARGE at T27; do not truncate or raise client limits |
| Unbounded retained receipts/evidence/history consume disk | Medium | Surface state size in operations guidance; no undocumented TTL/deletion. A retention change needs an explicit design after V1 |
| Same-size/stat source changes or malicious concurrent filesystem writer | Medium | Explicit rescan rehash; documented owner-controlled-root trust model. Do not claim race-free native media isolation |
| Missing Unity instance/runtime or concurrent import change | Medium | Controlled contract fixtures and separate T29/T36; preserve other work and continue independent server/admin tasks |
| Supplied annotation stub mistaken for AI vision validation | Medium | Label deterministic test data; actual screenshot hashes and model inference are different evidence |
| Task expands beyond a focused session or five likely files | Medium | Split before editing and update dependencies; no broad cleanup or suppressed failing tests |

## Contract clarifications for implementation

The planned annotation read uses version 0 for an asset with no saved annotation so first edits/suggestions have a defined precondition (T19). Claim/heartbeat requests use fresh idempotency keys per logical operation; retries retain the same key (T14/T16). Document precise empty-claim/lease and completion response DTOs in the checked schema before connecting clients (T14/T31). These clarify otherwise implicit boundary cases without changing the selected workflow.

No new product choice blocks planning. Compiler/Node/browser versions, SQLite binding/contract-generation tool, platform-specific ACL handling and exact dependency patches are implementation compatibility decisions verified in their first affected task. A genuine incompatibility is reported with evidence and a concrete alternative before changing approved stack or behavior.

## Completion and deferred work

Completion requires achieved task criteria plus tests/runtime behavior, no regression, accessible UI, redacted diagnostics, documented migration/recovery and a reviewable final result. Required failures/skips/unavailable environments remain explicit; no old test result proves new behavior. No publication, merge, cloud deployment or change to shared import identity is authorized by producing this plan.

Deferred scope remains LAN/TLS hosting, built-in AI/vendor credentials, automatic AI publication, rename/move/delete/history retention, dependency-aware model assembly, archives/scripts, semantic search, team sync, authenticated Unity hosted reads, and automatic Unity server startup. The separate dependency-import proposal remains separate even if another session implements it.
