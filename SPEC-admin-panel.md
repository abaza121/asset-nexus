# Spec: admin-panel — V1

Status: proposed detailed contract, 2026-11-15. Module: `admin-panel`, approved in the [capability map](CAPABILITY-MAP.md). Depends on [asset-library](SPEC-asset-library.md), [asset-capture](SPEC-asset-capture.md), and [annotation-store](SPEC-annotation-store.md).

## Objective and approved stack

Build a local browser panel for adding/discovering assets, browsing/previewing them, editing catalog annotations and reviewing AI suggestions. React, TypeScript, Vite, shadcn/ui, TanStack Query and React Three Fiber/Three.js are approved. The Rust service owns persistence, policy, review transitions and HTTP authorization. The frontend does not directly write SQLite, source files or Unity project curation.

## User experience and contract

Serve the built frontend at `/admin/` on the configured loopback origin. Initial screen requests the locally created admin token; hold it only in memory, clear it on sign-out/reload/401, and never include it in a URL, log, localStorage or static bundle. Operator token creation is defined by the library CLI. Browser refresh/deep links under `/admin/` return the app shell; unknown `/api`, file and capture routes must retain their own error behavior.

Library view: searchable paginated grid/table, type filter, clear total/page scope, name/type/preview/availability and selection. Provide **Add asset** with one-file picker, supported formats/150 MiB policy, progress/cancel/error states; submit selected bytes through the bounded library API. Duplicate names create separate server-generated files. **Rescan folder** starts the explicit job and displays counts or actionable failure. Do not accept arbitrary local filesystem paths or remote URLs in the browser.

Asset detail: large image/model preview or honest unsupported/unavailable state; original display filename, type, file size, asset ID/revision and unknown license; separate reviewed catalog tags/description from AI suggestions and server history. Allow saving human tags/description with an annotation-version precondition. Display conflicts and refresh values; never silently overwrite unsaved edits. Missing preview must not prevent annotation.

Review view: pending/accepted/rejected filters, asset name/revision, proposed tags/description, agent/model attribution, self-reported confidence label, source captures with render warnings, and stale state. Support accept, edit-then-accept and reject. Accept sends the final replacement annotation and observed versions. Stale evidence or newer edits disable acceptance with an explanation and a recapture/refresh route. After successful review, invalidate library/detail/review queries, retaining selection where possible. Display the Unity refresh instruction for published metadata.

Captures: request the default image/model preset, show queued/running/failed/succeeded states, allow cancellation and view saved evidence/warnings. Without a worker, show manual preview/annotation as usable and an explicit capture-unavailable message. No fabricated screenshot, generated illustrative substitute, or automatic AI vendor upload.

## Lifecycle, accessibility, and layout

Cancel superseded reads and ignore stale callbacks after navigation/unmount; canceling a frontend write must not claim the server rolled back. Reconcile uncertain saves/uploads by replaying the same idempotency key and checking server state. Avoid writing private token data to query caches persisted across reloads. Preserve unsaved edits until deliberate discard/navigation confirmation.

At desktop widths, use library results and an asset-detail panel; below 900px, switch to a single-column detail route. Preserve usability at 360px without page-wide horizontal scrolling. All primary actions must be keyboard accessible with visible focus, meaningful labels, focus restoration after dialogs, text status alongside color, and normal-text contrast at least 4.5:1 in light/dark themes. Use accessible HTML controls around the viewer; model orbit interaction is not the sole way to obtain views. Large libraries fetch paginated metadata and lazy previews, not all full files.

## Structure and code style

`Admin/src/api/` owns typed clients/runtime boundary validation; `features/library/`, `features/annotations/`, `features/review/` own screens; `viewer/` is shared with capture; `components/ui/` contains adopted shadcn controls; tests live in `Admin/tests/` and `Admin/e2e/`. Use TypeScript strict mode, PascalCase React components, camelCase properties matching wire DTOs, named domain types and plain-text rendering. Example:

```typescript
type SaveAnnotation = {
  assetRevision: string;
  expectedVersion: number;
  tags: string[];
  description: string;
};
```

Use stable package versions compatible with the chosen React/Fiber major pairing and lock them at implementation. Generate/check client types from the Rust contract rather than hand-maintaining divergent field names. Node is needed for frontend development/build and the optional capture worker, not for serving the built UI. See [framework research](Docs/Research-07-AdminFrontend.md).

## Commands

Proposed after implementation, from workspace root:

```powershell
npm --prefix Admin ci --ignore-scripts
npm --prefix Admin run dev -- --host 127.0.0.1
npm --prefix Admin run typecheck
npm --prefix Admin run lint
npm --prefix Admin run test -- --run
npm --prefix Admin run build
npm --prefix Admin run test:e2e
```

Development uses same-origin `/api` and resource proxies to the loopback Rust service; configure the trusted proxy to supply its exact backend Origin/Host and restrict the dev server to loopback with exact allowed hosts. Production serves `Admin/dist/` through Rust. Review dependency scripts before allowing required build-tool scripts; no blanket lifecycle-script approval.

## Testing strategy and success criteria

Use component tests for actual behavior (validation, pending/review separation, conflicts, progress/uncertain saves) and Playwright end-to-end tests against disposable Rust state. Run keyboard, focus, light/dark, narrow/desktop and selection/unmount checks in a real browser. Include broken model/image, absent worker, oversized/unsupported upload, canceled upload followed by retry reconciliation, revoked token, stale AI evidence, concurrent edits, accepted/rejected suggestions and server restart persistence. Do not mock away the final review/publication journey.

Done means an operator can add a fixture, preview it, edit tags, capture it, inspect an external agent's draft and accept/reject it, with changes surviving restart and accepted tags visible to Unity after refresh. Pending AI tags never masquerade as published metadata. Record browser/test versions, counts and manual outcomes; automated accessibility scans alone do not establish conformance.

## Boundaries and deferred scope

Always use shared Rust rules and APIs. Ask before external hosting, automatic AI upload/publication, destructive asset actions or expanded import types. Never store tokens or render untrusted HTML. Defer drag-and-drop batches, bulk review, team accounts and multi-root dashboards. Open questions: none requiring another product choice before review; exact dependency patches and browser support need validation.
