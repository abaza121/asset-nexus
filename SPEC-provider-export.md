# Spec: provider-export — V1

Status: proposed detailed contract, 2026-11-15. Module: `provider-export`, approved in the [capability map](CAPABILITY-MAP.md). Depends on [asset-library](SPEC-asset-library.md), [asset-capture](SPEC-asset-capture.md), and [annotation-store](SPEC-annotation-store.md); inherits common Rust/server contracts.

## Objective

Expose the local library through the existing Unity HostedJsonProvider without introducing a second provider/import implementation. Publish current, reviewed catalog metadata and permitted thumbnails while preserving current Unity security and identity behavior.

## Hosted contract

`GET`/`HEAD /catalog.json` returns hosted schema version 1 with `name`, persisted `catalogId` from libraryId, and `assets`. Sort entries by ID for deterministic output. Include available, supported assets only. Each entry has persisted asset `id`, display `name`, inferred `type`, license `unknown`, reviewed current-revision tags/description or empty defaults, optional relative thumbnail URL, and exactly one original download. Source URL and unavailable metadata are omitted. AI pending/rejected/stale suggestions and private server history are never projected.

Download shape: `{id: "original", format: "png", url: "files/<id>.png", sizeBytes: 123}` with the actual allowed extension. Retain the extension in the URL because the existing importer derives its extension from that path. Models use `dependencies: ["unverified-companions"]` to mark unresolved companion requirements and remain import-blocked; this is an uncertainty marker, not a discovered dependency filename. Do not imply that preview success establishes a standalone model.

Use a supported PNG/JPEG source as its own thumbnail only if at most 2 MiB and within the capture module's image dimension budget. For models, use the first succeeded current-revision model-v1 isometric view, re-encoded/validated within 2 MiB, or omit the thumbnail. `/previews/{assetId}/{revision}.png` serves generated previews; source thumbnails retain their actual PNG/JPEG extension. Unknown/missing previews return 404; never substitute HTML or silently reuse an older revision. Serving generated previews does not expose the protected capture manifest or review history.

License is always `unknown` in V1 because no human license-evidence workflow is defined. Visual AI suggestions cannot change license, provenance, dependency flags or source facts.

## Consistency and limits

Project the catalog from a consistent SQLite read snapshot and available-file metadata. Store annotation and capture revision keys; later file/capture changes may make a URL return a controlled stale/unavailable response rather than serving different evidence as current. Serialize at most 5 MiB. If exceeded, return 503 CATALOG_TOO_LARGE with an actionable message; do not silently truncate, paginate the existing manifest, or raise Unity's limit. HTTP responses have appropriate content type, counted streaming caps and no redirects or CORS allowance.

Existing global identity remains `hosted-<hash-of-exact-manifest-URL>:<asset-id>`. Persisted asset IDs and libraryId do not make Unity provider IDs independent of URL. Document keeping host/port/path stable; changing the URL needs deliberate migration of project curation if continuity is required. V1 does not perform that migration.

Metadata changes appear after Unity's existing five-minute cache expires or after **Apply provider settings** reconstructs the service. The Search button alone does not promise a refresh. Preserve remote imports off by default; loopback imports still require the existing gate and deliberate selection.

## Technology, structure, and style

Rust projection/routes in `Server/src/provider.rs` with Serde DTOs preserving the existing JSON shape. Use consistent read snapshots, not a second asset database or AI-specific catalog. Contract fixtures live in `Server/tests/provider.rs` and meaningful hosted provider tests in `Package/Tests/Editor/`; preserve all existing `.meta` GUIDs. No Unity production change is anticipated solely for hosting this format.

## Commands

After implementation, from workspace root:

```powershell
cargo test --manifest-path Server/Cargo.toml --locked provider
cargo test --manifest-path Server/Cargo.toml --locked
Invoke-RestMethod -Uri 'http://127.0.0.1:8787/catalog.json'
```

For Unity, use the [documented batch EditMode invocation](Docs/Testing.md) with explicit output files, a nonzero discovered test count and no `-quit`; do not run concurrently with an already open host against the same project. Existing selected-import evidence is recorded [separately](Docs/log-2026-11-14-selected-asset-import.md), not proof of this new server's compatibility.

## Testing strategy and success criteria

Test JSON fields against the current HostedJsonProvider, relative URL resolution, punctuation/Unicode names, matching byte size, unknown licenses, reviewed tags only, stale annotations/captures excluded, missing preview fallback, 5 MiB boundary, forbidden files, HEAD semantics, and two catalogs sharing an asset ID with distinct provider IDs. Never test against a public API for deterministic coverage.

Unity smoke: configure the loopback manifest; search and inspect a known image/model; see a current image/model thumbnail; confirm remote-disabled rejection and dependency-marked model rejection; deliberately import a disposable PNG twice and verify distinct paths plus matching provenance hashes. Accept a suggestion in admin, reapply settings, then confirm accepted tags are searchable and pending tags are absent. Exercise selection changes and closing the window during requests; no stale callbacks or unintended imports. Record test counts, exact Editor versions, output paths and limitations.

Done means that journey passes using the unchanged shared provider/import services, both transfer budgets and identity semantics remain intact, and private server/Unity annotations are not leaked into the manifest.

## Boundaries and deferred scope

Always retain URL validation, no redirects, allowlisted extensions, remote-off default, dependency rejection, unique output paths and provenance. Ask before changing client IDs/schema, byte limits, authenticated hosted reads or dependency import. Never infer a verified license. Defer pagination/new Unity provider adapters, curation synchronization and automatic refresh. Open questions: none blocking review; current Unity validation is an execution gate, not an assumed result.
