# Capability map: local asset library, admin panel, and AI annotation

Status: module boundaries and frontend stack approved by the user on 2026-11-15 ("yes sounds good"). Detailed module specifications are proposed for review; implementation had not started at that planning date (see the implementation status update below).

Date: 2026-11-14.

Implementation status update (2026-12-17): the local service, admin panel, capture worker, agent API and Unity hosted-provider integration are implemented and verified on this machine; see the [implementation record](Docs/log-2026-11-15-rust-admin-implementation.md), the [current bulk-release checklist](tasks/bulk-release/todo.md), [Server README](Server/README.md) and [Admin README](Admin/README.md), with verification reports under local `TestResults/rust-admin/` and `TestResults/bulk-release/`. Module ids and module specifications below remain the approved boundaries.

Release identity update (2026-12-23): package `com.sahara.asset-nexus` (Asset Nexus), namespace `Sahara.AssetNexus`, MIT license, Windows-only first release tested on Windows 11, existing storage paths kept; see the [release migration record](Docs/log-2026-12-23-f2-release-decisions-and-migration.md). AI auto-tagging has run live only with a local LM Studio model on six sample assets. Deferred/not claimed: live cloud AI, asset rename/move identity migration, LAN/TLS/remote access, hard process-memory isolation, archive/script import, Unity CI execution and publishing.

## Confirmed intent

- A Rust server scans local asset folders and is accessible through the Asset Nexus window in Unity.
- The service is reachable only on this computer through loopback HTTP.
- An admin panel allows adding/managing assets and annotating them. Interpret the user's phrase "we can assets" as adding/managing assets; exact ingest operations remain to be specified.
- An AI can connect, obtain screenshots of assets, and submit tags/annotations.
- The user explicitly chose to save AI output as suggestions for review before those tags become searchable catalog metadata.

The request now contains independently testable capabilities. This map replaces the single-capability framing in the [earlier unapproved proposal](SPEC-rust-provider-server.md); that document remains useful as inspected client-compatibility context. Detailed module specs follow review of these boundaries.

## Modules and dependency direction

| Module id | Responsibility | Depends on |
|---|---|---|
| asset-library | Folder discovery, asset identity/revisions, bounded file addition, explicit rescan, paginated library reads, safe file delivery | — |
| asset-capture | Reusable image/model viewer, fixed-camera captures, capture status/artifacts linked to asset revision, explicit unsupported-format failures | asset-library |
| annotation-store | Durable human annotations and AI suggestions, review/accept/reject, attribution/evidence/history, conflict detection | asset-library, asset-capture |
| provider-export | Existing hosted JSON projection using reviewed catalog tags and permitted preview/download URLs, consumed by the current Unity adapter | asset-library, asset-capture, annotation-store |
| admin-panel | Add assets, browse/search/filter, preview, edit annotations, inspect capture jobs, review AI suggestions | asset-library, asset-capture, annotation-store |
| agent-api | Documented HTTP contract for listing assets, requesting/reading captures, and submitting AI suggestions with evidence and retry protection | asset-library, asset-capture, annotation-store |

Build order: **asset-library → asset-capture → annotation-store → provider-export, admin-panel, agent-api**. These are logical boundaries; the Rust modules can share one process and one database. The capture worker is an optional companion process, not a required split of the catalog backend into multiple services.

The module specifications are [asset library](SPEC-asset-library.md), [asset capture](SPEC-asset-capture.md), [annotation store](SPEC-annotation-store.md), [provider export](SPEC-provider-export.md), [admin panel](SPEC-admin-panel.md), and [agent API](SPEC-agent-api.md). Each is proposed for review and inherits the approved scope above.

## Frontend recommendation

Approved stack: **React + TypeScript + Vite**, **shadcn/ui** for controls, **TanStack Query** for server state, and **Three.js through React Three Fiber** for model previews. Keep the frontend in `Admin/` and Rust in `Server/`; production Rust serves the frontend's static build on the same loopback origin. See [frontend research](Docs/Research-07-AdminFrontend.md) for primary sources and trade-offs. Dependencies have not been installed or tested.

Use a shared viewer in the interactive panel and a capture-only page. A local browser worker can capture that viewer for an AI client even when no admin tab is open. A Playwright worker adds a Node/browser runtime dependency; a static admin build alone does not. Define packaging and browser availability in the capture module spec.

## Proposed data and workflow boundaries

1. Add a supported file to the managed root through the admin panel or discover it through a deliberate rescan. No arbitrary filesystem writes, silent overwrites, archive extraction, or executable imports.
2. Render a supported image/model using approved asset resources. For models, capture several named views after load completion with a fixed camera, lighting, and background; record the render configuration and missing materials. Never load arbitrary external texture URLs. Audio has no visual semantic tagging route in this first workflow.
3. An authorized local AI client reads the captures and submits suggested tags/description linked to the asset revision, capture IDs, agent/model identity, and time. Confidence, if supplied, is a model estimate, not verified accuracy.
4. Store suggestions separately from human edits. The panel lets a reviewer accept, edit, or reject them. Retries must not duplicate suggestions; outdated suggestions must not overwrite newer edits. Visual evidence cannot establish licenses, provenance, or dependency completeness.
5. Publish reviewed catalog tags/descriptions to the hosted JSON projection. Existing Unity project-local favorites, collections, private comments, and review states stay in AnnotationStore; this is not two-way curation sync. Unity's current five-minute cache still needs a documented refresh action.

Propose SQLite for the server's annotations, revisions, suggestion status, and history: durable transactions and conflicting human/agent writes now have a concrete use. This does not replace Unity project JSON or require a database service. Exact schema, migration/recovery, storage location, and identity policy belong in module specs. Stable identity must be resolved before rename/move features; the earlier relative-path-hash proposal does not preserve IDs across renames.

Keep catalog reads compatible with the existing Unity URL policy and 5/2/150 MiB limits. Protect writable admin/agent routes with local session/token authorization, Host/Origin checks, and bounded request bodies; loopback binding alone does not authorize a browser page to mutate the library. Agent access should allow captures and draft suggestions without approval or deletion privileges. No AI vendor is required, and no cloud upload is implied; a local connector can use a local model, or a separately configured external model within an explicitly chosen scope.

## Review boundary

Confirmed choices above do not need reconfirmation. The user approved the module split and React stack on 2026-11-15. File uploads, persistence, mutable catalog projection, and generated captures intentionally replace the corresponding read-only/deferred assumptions in the earlier provider proposal. Detailed module specifications are the next review artifact. No application code, dependencies, or asset data are changed by this map.

Planning was subsequently requested explicitly. The user selected a separate destination for the Rust/admin plan and checklist because the default task files contained unfinished dependency-import work; those original task files are no longer present. The historical authorization is recorded in the [planning record](Docs/log-2026-11-15-rust-admin-planning.md), the delivered Rust/admin work in the [implementation record](Docs/log-2026-11-15-rust-admin-implementation.md), and the current bulk-release plan and checklist are [tasks/bulk-release/plan.md](tasks/bulk-release/plan.md) and [tasks/bulk-release/todo.md](tasks/bulk-release/todo.md); the 2026-11-15 sentence about implementation remaining pending review is historical.

Status update (2026-12-17): implementation and local verification have since been completed for T01-T39 and checkpoints C01-C13; the planning sentences above describe the 2026-11-15 review state and are preserved as historical context, not the current completion status. See the [execution record](Docs/log-2026-11-15-rust-admin-implementation.md).
