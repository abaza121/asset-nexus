# Spec: asset-library — V1

Status: proposed detailed contract, 2026-11-15. Module and dependency boundary approved in the [capability map](CAPABILITY-MAP.md); implementation remains pending.

## Objective

Provide the Rust service's authoritative asset registry, safe local file delivery, explicit folder rescans, and deliberate file additions. Preserve asset identity and revisions for capture and annotation consumers. This specification also owns common HTTP, authorization, persistence, and command conventions inherited by the other five modules.

## Confirmed scope and proposed defaults

Automatic discovery, loopback hosting, asset addition/administration, and reviewed AI annotation are confirmed. The following detailed defaults are proposed: one root and one SQLite state directory per service; only explicit rescans after startup; persisted random asset IDs; no rename, move, destructive deletion, or overwrite operations in V1. SQLite does not replace Unity's project-local JSON. The [earlier provider draft](SPEC-rust-provider-server.md) was never implemented; its path-hash IDs and read-only service assumptions do not govern this contract.

## Data and identity contract

| Record | Required fields / behavior |
|---|---|
| Library | Persisted UUID `libraryId`, monotonically increasing `generation`, schema version |
| Asset | UUID `id`, slash-normalized root-relative path, original display filename, inferred type, extension, size, content SHA-256 `revision`, availability, discovered/updated UTC timestamps |
| Rescan | UUID, queued/running/succeeded/failed/canceled status, counts, generic error code; publish a new generation only after a complete successful scan |
| Token | Random 256-bit secret shown only through an explicitly requested local token file; store its digest, role, label, revoked state in SQLite |
| Mutation receipt | Principal, route, idempotency key, canonical request hash, state, stored outcome; unique constraint on the principal/route/key |

At a given relative path, content edits retain the asset ID and change its revision. A missing path retains an unavailable registry record and its history; its same-path return retains the ID. A rename is a new asset in V1. Identical bytes at different paths are distinct assets. Moving the root together with its state preserves identity. Reusing an unrelated root with existing state is an explicit operator configuration responsibility; do not infer content-based merges or aliases.

Compare paths using platform filesystem semantics and reject conflicting canonical aliases. Relative paths may appear in authenticated library responses; do not export absolute paths, state paths, or token material. No Unity provider/global ID algorithm changes.

## HTTP contract

All API fields use camelCase. JSON mutations are limited to 64 KiB. Text is data and rendered as plain text. Unknown fields on mutation requests are rejected with 422.

| Route | Input and output |
|---|---|
| `GET /api/v1/assets` | `q` (at most 256 characters), `type` (model/image/audio), `page` (default 1), `pageSize` (default 50, 1–100). Return `{items, page, pageSize, totalItems, generation}` ordered by normalized relative path then ID; ordering changes across rescans are signaled by generation |
| `GET /api/v1/assets/{id}` | Asset record or 404; unavailable records remain inspectable but expose no current bytes |
| `POST /api/v1/assets` | Admin only, multipart with exactly one `file` part; return 201 asset record after publication. Never accept a client destination path |
| `POST /api/v1/rescans` | Admin only, empty JSON object, required idempotency key; return 202 `{id, status, statusUrl}` |
| `GET /api/v1/rescans/{id}` | Admin reads scan status/counts; errors do not reveal raw OS paths |
| `GET`/`HEAD /files/{id}.{extension}` | Current indexed ordinary file only, correct extension required, streamed response. Public loopback resource for the unchanged Unity importer |

Resource read failures return 404 for unavailable resources, 409 for stale revisions detected before headers, and 500 for unexpected I/O. A failure after headers terminates the stream; never return an HTML success document as file bytes. Ignore conditional/range requests until explicitly implemented; full 200 responses are sufficient. HEAD has matching metadata and no body. Unsupported methods return 405 with Allow; unknown routes return 404.

## Common API authorization, errors, and retries

Bind only `127.0.0.1`, default port 8787. Accept only the configured `127.0.0.1:<port>` Host; reject forwarded host overrides. API requests require bearer tokens: `admin`, `agent`, or `capture-worker`. Tokens are local service access credentials, not credentials for hosted providers or AI vendors. Public routes are the static UI shell, hosted catalog, and allowed `/files` and `/previews` resources; do not add permissive CORS headers. Validate a supplied Origin against the service origin on API routes; reject cross-origin and `null` values. Native clients may omit Origin but still require a token. No cookie authentication, URL tokens, or tokens in browser persistent storage.

Role permissions: admin may add/rescan/read/review; agent may read assets/captures and submit draft suggestions; capture-worker may claim/complete capture jobs and read the exact resources for its assigned job. Workers cannot add assets, create annotations, or approve suggestions. No generic shell/file-operation endpoint. Tokens are revocable by the operator CLI; unknown/revoked tokens return 401 and insufficient scope returns 403.

Errors consistently use `{ "error": { "code": "REVISION_CONFLICT", "message": "Asset revision changed.", "requestId": "..." } }`. Stable categories: 400 BAD_REQUEST, 401 UNAUTHORIZED, 403 FORBIDDEN, 404 NOT_FOUND, 405 METHOD_NOT_ALLOWED, 409 REVISION_CONFLICT/IDEMPOTENCY_CONFLICT/IN_PROGRESS, 413 TOO_LARGE, 415 UNSUPPORTED_MEDIA_TYPE, 422 VALIDATION_ERROR, 429 RATE_LIMITED, 503 BUSY/WORKER_UNAVAILABLE, 500 INTERNAL_ERROR. Map framework extraction/fallback errors to this shape; do not expose SQL, stack traces, token values, or absolute paths.

All POST/PATCH mutations require `Idempotency-Key` (1–128 ASCII characters). Claim keys atomically with a unique constraint; include the principal, method, path, and complete canonical payload/file digest in the request hash. Same key/different input returns 409; an in-progress duplicate returns 409; a completed duplicate replays the original status/result. Uploaded bytes may stream to a temporary file before digest comparison but cannot publish twice. Retain receipts without automatic expiry in V1. Restart reconciliation resolves in-progress file/jobs from durable state; uncertainty is not permission to repeat a side effect. Updates also use the applicable revision/version precondition; a receipt replay precedes rechecking those preconditions.

## Filesystem, persistence, and budgets

Accept `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, `.ogg` case-insensitively. Skip hidden/dot entries, symlinks and Windows junctions/reparse points, unsupported files and assets above 150 MiB. Root must be an ordinary canonical directory. State must be separate from the served root. Never recurse through links; reject path aliases, traversal, drive/UNC/ADS forms and unexpected separators on resource requests. Resource routes look up opaque IDs rather than joining arbitrary URL paths onto the root. Recheck file containment/type before opening; owner-controlled roots are assumed, not protection against a hostile concurrent local filesystem writer.

Startup and explicit scans enumerate at most 100,000 entries to depth 64; exceedance or an unreadable ordinary directory fails the scan without replacing the prior published generation. Hash work is cancellable and runs away from async request threads. Unchanged revision evidence may be cached using size/mtime, but explicit rescan rehashes supported files; do not claim detection of hostile same-stat mutations between scans. Scan changes mark captures and reviewed annotations for older content revisions stale.

Uploads stream at most 150 MiB of file bytes; total multipart body limit is 150 MiB + 64 KiB. Use server-generated UUID filenames under a managed `uploads/` folder in the root and retain the original filename only as display data. Cap simultaneous uploads at 2 and file responses at 16; overload returns 503. Stream downloads with a counted 150 MiB cap even if a source grows. Do not buffer complete files in RAM.

SQLite schema migrations are versioned, foreign keys enabled, writes transactional, and startup fails visibly on corruption or a newer schema. Use a single service instance per state directory. Record upload intent before final file publication, then finalize registry state and receipt; files and SQLite are not one transaction. Recovery removes only known incomplete server-created temporary files or completes a provable pending publication; never erase unrelated files. Preserve database/history on recovery errors. Asset files must never be overwritten. All sensitive state stays out of public fixtures and source distribution.

## Technology, structure, and style

Rust/Axum 0.8/Tokio/Serde, SQLite via a maintained Rust binding, SHA-256 and UUID generation; resolve exact compatible versions and commit Cargo.lock during implementation. Source lives in `Server/src/{main,library,http,auth,storage}.rs`, migrations in `Server/migrations/`, disposable integration fixtures in `Server/tests/`. Module boundaries are logical, not required separate crates/services. Shared Rust style: rustfmt, snake_case internals, PascalCase types, explicit Result errors, no panics for untrusted data. Example wire style:

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AssetSummary {
    id: String,
    revision: String,
    size_bytes: u64,
}
```

## Commands

Proposed commands, run from the workspace root after implementation; they are not runnable yet:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
cargo fmt --manifest-path Server/Cargo.toml -- --check
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path Server/Cargo.toml --locked
cargo run --manifest-path Server/Cargo.toml --locked -- token create --state ".local/asset-nexus" --role admin --output-file ".local/admin-token.txt"
cargo run --manifest-path Server/Cargo.toml --locked -- serve --root "Package/Samples~/HostedCatalog" --state ".local/asset-nexus" --port 8787 --admin-dist "Admin/dist"
```

Token create initializes state when absent, writes an owner-only new file without overwrite, and prints only the destination/success. `token revoke --state <dir> --id <tokenId>` revokes an existing token. Static admin/capture assets are optional at server startup: absence leaves library/export usable and capture requests explicitly unavailable. Ctrl+C cancels scans, stops accepting requests, and drains for at most five seconds; pending publications/jobs remain recoverable.

## Testing strategy and success criteria

Use Rust unit/integration tests with disposable roots/state, ephemeral ports and fault injection. Verify same-path revision changes and moved-root identity, duplicate filenames/bytes, disappearance/reappearance, Unicode/case rules, interrupted publication/restart, duplicate mutation races, corrupt schema refusal, cancellation, scan budgets, all transfer boundaries, resource headers/bytes, role/Host/Origin enforcement, revoked tokens, linked-root/junction escapes and unsupported types. Report platform-dependent skips. No tests may target real Unity curation.

Done means the commands pass with recorded nonzero test counts, startup binds only IPv4 loopback, a deliberate supported upload survives restart and appears exactly once, failed scans preserve the last generation, and file/state escapes are rejected. Record live evidence separately from this proposed contract.

## Boundaries and deferred scope

Always preserve existing Unity IDs, URL policy, transfer limits and import opt-in. Ask before LAN/public binding, executable/archive handling, destructive operations or replacing Unity storage. Never run asset-supplied code or overwrite source assets. Defer watching, renames/moves, deduplication merges, authentication of Unity hosted reads and multi-process writers. Open questions: none requiring another product choice before review; exact dependency patches are an implementation compatibility check.

## Primary sources

Accessed 2026-11-15: [SQLite transactions](https://www.sqlite.org/transactional.html), [Axum multipart](https://docs.rs/axum/0.8.9/axum/extract/struct.Multipart.html), [Origin header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin). SQLite transactions protect database state, not an entire filesystem workflow. Axum's default multipart limit needs explicit route-specific configuration for the proposed upload policy.
