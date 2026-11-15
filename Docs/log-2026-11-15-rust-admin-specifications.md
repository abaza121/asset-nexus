# Rust/admin module specification session: 2026-11-15

## Approval and authorized progress

The user replied "yes sounds good" to the request to approve the module split and React stack. Recorded those choices as approved in the [capability map](../CAPABILITY-MAP.md). Loopback hosting, folder scanning, the admin panel, external AI access and review-before-publication remain confirmed. This approval advances scope decomposition to detailed specification; it does not fabricate approval of subsequently drafted contracts.

## Artifacts and proposed details

Created six specs, indexed by the approved stable module IDs: [asset-library](../SPEC-asset-library.md), [asset-capture](../SPEC-asset-capture.md), [annotation-store](../SPEC-annotation-store.md), [provider-export](../SPEC-provider-export.md), [admin-panel](../SPEC-admin-panel.md), and [agent-api](../SPEC-agent-api.md). Updated the documentation index and added the optional-service scope to requirements without rewriting earlier session evidence or historical plans.

Proposed persisted UUID asset identity with content revisions rather than the earlier unimplemented path-hash design; same-path edits retain history, and renames remain out of V1. Other concrete defaults include bounded single-file uploads, explicit rescans, SQLite-backed mutation receipts/history, scoped local tokens, protected worker jobs, recorded multi-view captures, conflict-checked human review and export of current reviewed metadata only. These exact interfaces/defaults are proposed for review, not claimed user-selected details or implemented behavior.

No AI vendor integration or paid account is required. The agent contract can be verified with a deterministic annotation-output stub, which must never be reported as real model inference. A capture worker adds Node/Chromium runtime dependencies; the deployed static UI alone needs neither a Node server nor a cloud service. Rendering compatibility and dependency versions require actual implementation checks.

## Evidence and checks

Read current-state, requirements, architecture, delivery/testing plans, approved map, current provider/DTO source, frontend research and the selected-import implementation record. The latter records **14 passing Unity tests** and a focused host smoke on 2026-11-14; that is prior recorded evidence, not new execution in this session and not validation of the Rust/admin work.

Consulted primary documentation on SQLite transactions, Axum multipart body limits, Playwright screenshot capture and HTTP Origin behavior; accessed 2026-11-15 and linked where used. Inspected the still-empty Server directory and existing source/doc artifacts. No Git write operation, dependency installation, server/frontend creation, asset mutation, browser execution, Rust build or Unity run was performed.

Save-time checks validate all six required spec sections/module IDs, Markdown link targets, the map's dependency order and historical implementation-plan alignment. Proposed commands name future files and scripts explicitly as not yet executable; no passing runtime test count is claimed for these modules. Planning and implementation await detailed-spec review under the specification skill's explicit gate.
