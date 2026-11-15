# Spec delta: Rust folder provider server — V1

Status: unapproved earlier provider-only proposal; expanded initiative scope is now in the [capability map](CAPABILITY-MAP.md). No server implementation or runtime verification is claimed.

The user subsequently requested an asset administration panel and AI screenshot-based annotation, with suggestions reviewed before publication. Read this document as the earlier provider boundary proposal, not the complete current scope. Its exclusions of administration, uploads, persistent annotations, and generated previews are replaced by the proposed expanded scope in the map. Module specs will replace these overlapping details after the map is reviewed.

Date: 2026-11-14.

## Objective and confirmed intent

Introduce an optional Rust process that scans a local asset folder and exposes its assets to the existing Unity Asset Explorer. The user confirmed automatic folder scanning and access from this computer only through loopback HTTP. This extends [requirements](Docs/requirements.md), especially FR-01/02/03/05/06/07, and the [architecture](Docs/TechnicalArchitecture.md). The Unity package remains usable without running the server.

Treat this as one provider-serving capability: scanning and HTTP delivery produce the existing hosted catalog contract for its existing consumer. No new Unity adapter, account system, or catalog management application is proposed.

## Observed current behavior

- [HostedJsonProvider](Package/Editor/Providers/HostedJsonProvider.cs) already reads the [hosted schema](Package/Samples~/HostedCatalog/catalog.json), resolves relative URLs, searches metadata locally, and caches it for five minutes.
- [CatalogClient](Package/Editor/Core/CatalogClient.cs) permits loopback HTTP, disables redirects, and caps JSON/thumbnail/asset transfers at 5/2/150 MiB.
- [CatalogService](Package/Editor/Core/CatalogService.cs) constructs providers from semicolon/newline-separated Hosted URLs. Applying settings rebuilds the service.
- Hosted provider identity hashes the exact manifest URL. A changed hostname, port, or manifest path changes provider identity even if generated asset IDs stay the same.
- [AssetImportService](Package/Editor/Import/AssetImportService.cs) derives the import extension from the download URL path, retains the remote import gate, and rejects dependency-marked variants.
- `Server/` exists and was empty on inspection. The baseline documentation predates the currently present selected-import tests; this task has not run them.

## Proposed user journey

1. Run the Rust executable with an explicit asset root. It scans the root once before listening and reports a file count and catalog URL.
2. Enter `http://127.0.0.1:8787/catalog.json` in Asset Explorer's **Provider settings > Hosted URLs**, then click **Apply provider settings**.
3. Search and inspect the generated provider, and preview supported images without importing files.
4. Deliberately enable remote imports and import an eligible standalone image/audio variant through the existing import service. Loopback downloads still count as remote imports.
5. Restart the server after adding, removing, or renaming files; reapply provider settings to discard the Unity provider cache. Ordinary Search may retain cached metadata for five minutes.

## Server contract

| Interface | Required behavior |
|---|---|
| `--root <directory>` | Required; canonicalize an existing readable directory; scan only this root |
| `--port <number>` | Default 8787; bind exactly `127.0.0.1`; report an occupied port as an actionable startup failure |
| `--name <text>` | Optional display name; default `Local Rust Assets` |
| `GET /catalog.json` | HTTP 200, `application/json`, hosted schema version 1; complete deterministic startup snapshot |
| `GET /files/<asset-id>.<extension>` | Stream only the indexed asset with the matching ID and extension; retain an allowlisted extension in the URL for Unity import compatibility |
| `GET /previews/<asset-id>.<extension>` | Serve indexed PNG/JPEG images up to 2 MiB as their own previews; omit other previews |
| `HEAD` on successful resources | Same relevant headers and status, empty body |
| Other paths/methods | 404 for unknown resources, 405 for unsupported methods; no directory listings, redirects, uploads, or remote fetches |

The catalog envelope contains `schemaVersion: 1`, `name`, `catalogId`, and `assets`. Each generated entry has a unique `id`, filename-derived `name`, inferred `type`, `license: "unknown"`, empty tags, and one download with `id: "original"`, `format`, relative `url`, and measured `sizeBytes`. Omit unavailable source pages, thumbnails, and metadata. Do not infer ownership or permission from local availability.

Generate asset IDs as lowercase SHA-256 hex of the UTF-8 root-relative path with `/` separators, preserving filename case. Sort by that relative path. No absolute root path enters the ID or catalog. Moving a root with unchanged relative paths preserves asset IDs; renaming a file changes its ID. Existing Unity provider/global ID construction remains unchanged. Keep the configured manifest URL stable to preserve curation links.

Scan `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, and `.ogg`, case-insensitively. Infer model/image/audio types. For FBX and OBJ, publish `dependencies: ["unverified-companions"]`: this is an explicit uncertainty marker, not a discovered filename, and intentionally blocks their import in the current client. Folder scanning alone cannot establish a complete model/material dependency graph. Images and audio are eligible for the existing single-file import policy; omit `dependencies` for them without claiming broader dependency verification.

Application errors use JSON `{ "error": { "code": "NOT_FOUND", "message": "Resource not found." } }`, with stable codes for bad requests, not found, method not allowed, and read failures. Do not expose filesystem paths or raw OS errors over HTTP. Startup diagnostics may identify configuration problems without printing asset contents or credentials.

This retains a full manifest because the current client consumes one and performs its own filtering. Pagination, server search, and a separate REST asset API require a future client contract and are deferred.

## Filesystem and resource boundaries

- Skip dot-prefixed entries, symlinks, Windows junctions/reparse points, and unsupported extensions. Reject a linked root. Never recursively follow links.
- Index explicit opaque resource names rather than mapping arbitrary request paths onto the filesystem. Reject traversal, alternate separators, encoded path tricks, drive/UNC/ADS paths, and unknown IDs. Validate indexed files remain ordinary files within the configured root before opening.
- Assume the root is owner-controlled; concurrent hostile filesystem mutation is outside this V1 trust model. Rechecking containment is not a claim of race-free isolation against another local writer.
- Limit traversal to 100,000 encountered entries, depth 64, and serialized catalog size 5 MiB. Fail startup clearly if a budget is exceeded or an ordinary directory cannot be enumerated; never silently truncate a catalog. Skip oversized asset files above 150 MiB and report an aggregate skipped count.
- Stream asset responses with a 150 MiB byte cap and previews with a 2 MiB cap, including when files grow after startup. Avoid buffering complete asset files. Bound simultaneous file responses to 16; overload returns 503 with code `BUSY`.
- A removed, replaced, or size-changed indexed file fails its request instead of serving mismatched catalog metadata. Restart rescans it. No checksum integrity claim is made for concurrent same-size edits.
- The process reads the asset root and writes no asset, Unity project, annotation, or provenance data. Ctrl+C stops accepting requests and shuts down with a bounded drain period of five seconds.

## Technology, structure, and style

Put the standalone Cargo package in `Server/`, outside the UPM package and Unity host. Proposed implementation files: `src/main.rs` for CLI/startup, `src/catalog.rs` for scanning/DTOs, `src/http.rs` for resource serving, and `tests/` for disposable-fixture integration checks. Add `Server/README.md`, a Cargo lockfile, and a local ignore rule for `target/` during implementation.

Use Rust with Axum 0.8, Tokio, Serde/serde_json, and SHA-256 support; resolve compatible versions and record them in the lockfile during implementation. Axum's official documentation describes routing and Tokio integration, and its supplied-listener API supports the proposed loopback listener. Sources accessed 2026-11-14: [Axum](https://docs.rs/axum/0.8.9/axum/), [serve](https://docs.rs/axum/0.8.9/axum/fn.serve.html). Dependency resolution and compilation remain unverified.

Use rustfmt defaults, snake_case functions/fields, PascalCase types, explicit recoverable errors, and Serde renames for the existing camelCase wire fields. Example wire DTO style:

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    schema_version: u32,
    name: String,
    catalog_id: String,
    assets: Vec<CatalogAsset>,
}
```

## Proposed commands and verification

These commands define the intended interface; `Server/Cargo.toml` does not exist yet, so they are not currently runnable. Run from the workspace root after implementation:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
cargo fmt --manifest-path Server/Cargo.toml -- --check
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path Server/Cargo.toml --locked
cargo run --manifest-path Server/Cargo.toml --locked -- --root "Package/Samples~/HostedCatalog" --port 8787 --name "Local Rust Assets"
Invoke-RestMethod -Uri 'http://127.0.0.1:8787/catalog.json'
```

Use Rust unit/integration tests with temporary roots and ephemeral loopback ports. Test repeat scans and moved-root identity, mixed-case extensions, Unicode/spaces, unsupported/hidden files, duplicate basenames in different folders, unknown licenses, model uncertainty flags, preview omission, scan budgets, permissions, all byte-limit boundaries, resource headers and actual bytes, cancellation/shutdown, stale files, path attacks, overload, and symlink/junction escapes where platform support permits. Report skipped platform cases explicitly. Deterministic tests must not depend on a public provider.

Success also requires Unity execution evidence: add/run relevant hosted-provider EditMode fixtures through the existing test assembly, then browse the Rust server, preview a PNG/JPEG, verify remote-disabled import rejection, deliberately import a disposable PNG twice, and verify unique paths plus provenance hashes. Verify a dependency-marked model remains blocked. Follow [Testing](Docs/Testing.md) for the batch invocation, nonzero discovered test count, logs, and result XML; do not use a zero-test run as validation. No UI change is planned, but exercise selection and window closure during HTTP work. Preserve pre-existing tests, settings, and `.meta` GUIDs.

## Success criteria and scope boundaries

V1 is done when all proposed automated checks pass with recorded counts, the process listens only on IPv4 loopback, assets from the explicit root are discoverable through the existing hosted provider, the Unity smoke journey above has recorded evidence, and server setup/restart/identity/import limits are documented. Record any unavailable Unity verification as a remaining limitation rather than completion evidence.

Always preserve client URL validation, disabled redirects, remote imports off by default, existing transfer limits, unique destination paths, and provenance. Always propagate cancellation for new asynchronous work. Keep all Unity work on its existing main-thread boundaries.

Ask before expanding to LAN/public binding, authentication, uploads, dependency resolution, or changing existing global IDs or client security policy. These are scope changes, not prerequisites for implementing this proposal after review.

Never edit generated Unity files, scan a directory without an explicit root, import scripts/archives, or overwrite curation/provenance as part of server setup.

Deferred: LAN/TLS deployment, folder watching/live refresh, editable metadata/license sidecars, model companion resolution, thumbnail generation, database/index persistence, server-side pagination/search, and automatic server launching from Unity. Existing D1 compilation verification remains necessary for the Unity acceptance gate; adding the Rust server does not close older delivery gates.

## Review points

Automatic scanning and loopback-only access are confirmed. Startup snapshots, root-relative path IDs, conservative model import blocking, and the listed resource budgets are proposed implementation choices for review.
