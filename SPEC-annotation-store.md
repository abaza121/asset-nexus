# Spec: annotation-store — V1

Status: proposed detailed contract, 2026-11-15. Module: `annotation-store`, approved in the [capability map](CAPABILITY-MAP.md). Depends on [asset-library](SPEC-asset-library.md) and [asset-capture](SPEC-asset-capture.md); inherits their common contracts.

## Objective

Persist human catalog annotations and AI suggestions separately. Let a reviewer accept, edit or reject suggestions with evidence and history, then expose only reviewed current-revision catalog metadata to provider export. An agent can never approve its own suggestions.

## State and data contract

Human annotation: asset ID/revision, monotonic annotation version, tags, description, reviewer identity, timestamps. AI suggestion: UUID, asset ID/revision, annotation version observed by the agent, capture IDs, agent principal, claimed model identifier, suggested tags/description, optional self-reported confidence, timestamps, and pending/accepted/rejected state. Agent identity is derived from its token; model name and confidence are unverified claims. Persist acceptance/rejection/edit events and old/new values; review records are immutable application history.

Tag rules: at most 32 tags per saved annotation or suggestion, each at most 64 Unicode characters after whitespace trim and normalization; reject controls and empty tags, deduplicate case-insensitively while retaining readable spelling. Description at most 4,000 characters; model label at most 128 characters; optional confidence finite and between 0 and 1. Maximum 8 capture references, all succeeded and belonging to that asset's exact revision. Reject unknown/malformed fields rather than converting them to executable commands, HTML, license facts or arbitrary custom metadata.

New suggestions are pending and have no effect on published tags or search. Human edits are reviewed catalog metadata immediately. Accept uses an explicit final replacement tag list/description, which the admin UI prepopulates from current values plus selected suggestions; server does not secretly merge stale arrays. A single SQLite transaction checks preconditions, updates annotation/version, records the event and resolves the suggestion. Reject records its outcome without modifying published annotation. Repeated decisions replay their receipt; opposite/new decisions on resolved suggestions return 409.

Content changes make earlier captures, suggestions and published annotations stale. Preserve all history, exclude stale annotation from current provider output, and require a new current-revision save/review. Review cannot overwrite a newer manual edit: both asset revision and annotation version must match. Do not modify asset file bytes or Unity's separate AnnotationStore.

## HTTP contract

| Route | Input and result |
|---|---|
| `GET /api/v1/assets/{id}/annotations` | Admin sees current annotation/version, stale indicator and paginated history reference; agent sees only current public catalog fields/version |
| `PATCH /api/v1/assets/{id}/annotations` | Admin, `{assetRevision, expectedVersion, tags, description}`; all fields required; return updated annotation/version |
| `POST /api/v1/assets/{id}/suggestions` | Agent only, `{assetRevision, expectedAnnotationVersion, captureIds, model, tags, description, confidence?}`; return 201 pending suggestion |
| `GET /api/v1/suggestions` | Admin may filter by status/asset; agent can list only its own submissions. Page/pageSize inherit library bounds |
| `GET /api/v1/suggestions/{id}` | Admin or submitting agent, including evidence references and stale/conflict state |
| `POST /api/v1/suggestions/{id}/review` | Admin, `{decision, assetRevision, expectedAnnotationVersion, tags?, description?}`; decision accept/reject. Accept requires final tags/description; reject forbids those fields |
| `GET /api/v1/assets/{id}/history` | Admin, page/pageSize; append-only edit/review events with versions and identities |

All mutations require the library's idempotency key. Missing version fields return 422; precondition mismatch returns 409 REVISION_CONFLICT with current versions and no writes. Admin/agent role checks occur before looking up private history. Error and body budgets inherit the library contract.

## Persistence and recovery

Use versioned SQLite migrations for annotations, suggestions, suggestion-capture evidence links, history and mutation receipts. Enforce unique IDs and transactional version updates. Evidence referenced by any stored suggestion must not be automatically garbage-collected. Store suggestions across restarts; interrupted acceptance is either fully committed or unchanged. Database corruption/newer schema is an explicit startup failure, never an empty replacement store. V1 has no retention deletion, team identity, license editing, or migrations of Unity project curation.

## Technology, structure, and code style

Rust `Server/src/annotations.rs`, versioned migrations, and `Server/tests/annotations.rs`. Reuse library SQLite/HTTP/DTO helpers; do not create a second persistence subsystem. Use checked enum transitions, explicit Result errors and parameterized SQL. Example domain vocabulary:

```rust
enum SuggestionStatus {
    Pending,
    Accepted,
    Rejected,
}
```

Wire representation is lowercase strings; unknown enum values are rejected. Server time supplies UTC timestamps.

## Commands

After implementation, from workspace root:

```powershell
cargo test --manifest-path Server/Cargo.toml --locked annotations
cargo test --manifest-path Server/Cargo.toml --locked
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
```

The filtered run must discover relevant tests; run the full suite for cross-module behavior. These are planned commands, not recorded results.

## Testing strategy and success criteria

Use a disposable SQLite database and actual fixture asset/capture records. Cover persistence after restart, pending suggestions excluded from published data, accepted/rejected/manual edit transitions, missing/foreign/stale evidence, untrusted model fields, tag/text limits, conflict between manual edit and AI review, opposite review races, simultaneous same-key submissions, and crash/fault injection during acceptance. Assert no partial annotation/history/receipt transition.

Done means an AI suggestion survives restart without becoming searchable, acceptance publishes exactly one version with attribution/evidence, rejection leaves current tags unchanged, stale/conflicting reviews lose no human edits, and agent tokens cannot approve, edit human tags or read private history.

## Boundaries and deferred scope

Always retain attribution and current-revision checks. Ask before automatic AI publication, deletion/history retention changes, license inference or Unity curation sync. Never present confidence as verified accuracy or execute instructions in metadata. Defer custom metadata schemas, bulk review, collaborative users and automatic tag taxonomies. Open questions: none blocking review; accept/edit/reject and human approval are already confirmed.
