# Rust local asset service

Standalone loopback service for the Asset Nexus admin panel, reviewed metadata, captures, and the Unity hosted catalog contract.
It serves the built admin UI from `Admin/dist` and works with the optional browser capture worker.
No Unity package change, cloud account, AI vendor, or automatic Unity launch is required.

## Validated toolchain

- Rust `1.100.0` (declared `rust-version = "1.100"` in `Cargo.toml`, `edition = "2024"`), Cargo `1.100.0`.
- Dependencies are locked in `Cargo.lock`; use `--locked` for every Cargo command. Direct pins include Axum `0.8.9`, rusqlite `0.43.0`, and png `0.18.1`.
- Node `24.14.1` / npm `11.19.0` are needed only to build the admin bundle (see [Admin/README.md](../Admin/README.md)), run frontend tests, or run the optional capture worker. Rust does not need Node to serve the built UI.

## Build and checks

Run from the workspace root:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
cargo fmt --manifest-path Server/Cargo.toml -- --check
cargo clippy --manifest-path Server/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path Server/Cargo.toml --locked
```

The debug binary is `Server/target/debug/asset-nexus-server.exe` on Windows (no extension on other platforms).
`Server/target/` is ignored and never a source input.
Historical verification evidence is preserved in the [server/admin history log](../Docs/log-2026-12-23-server-admin-history.md).

## Fresh local setup

Choose two separate ordinary directories: an existing asset root to read, and a state directory for durable data.
The state directory is created on first use.
It must not be inside the root or contain the root.
Linked roots/junctions and a state path nested with the root are refused without creating or resetting anything.
Example disposable layout from the workspace root:

```powershell
$demo = Join-Path $env:TEMP ("asset-nexus-demo-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory "$demo\root", "$demo\tokens" | Out-Null
Copy-Item "Package\Samples~\HostedCatalog\previews\demo_crate.png" "$demo\root\picture.png"

$server = "Server\target\debug\asset-nexus-server.exe"
& $server token create --state "$demo\state" --role admin --output-file "$demo\tokens\admin.txt"
& $server token create --state "$demo\state" --role agent --output-file "$demo\tokens\agent.txt"
& $server token create --state "$demo\state" --role capture-worker --output-file "$demo\tokens\worker.txt"

# Build the UI once (Admin/README.md): npm --prefix Admin ci --ignore-scripts; npm --prefix Admin run build
& $server serve --root "$demo\root" --state "$demo\state" --port 8787 --admin-dist "Admin\dist"
```

`token create` prints a token ID and writes the raw 64-hex secret only to the new requested file.
On Windows that file receives an owner-only DACL (`OWNER RIGHTS`).
On Unix it is created mode `0600`.
Existing output files are refused rather than overwritten.
The state database stores only SHA-256 digests, never raw secrets.
Keep token files outside the asset root and out of source control.

Revoke a token by the ID printed at creation.
Revocation works while the service is running; the next request or worker claim with that secret fails:

```powershell
& $server token revoke --state "$demo\state" --id "<token-id>"
```

Stop the service with Ctrl+C.
It stops accepting requests and drains for at most five seconds.
Deleting the disposable demo directory removes all demo state and fixtures.
Never delete real state to "repair" a schema problem.

## Operator roles and URLs

Only `127.0.0.1` is bound (IPv4 loopback, default port `8787`).
Requests must carry the exact bound `Host`; forwarded headers are rejected.
`/api/...` and `/capture/...` require a current bearer token.
`GET /catalog.json`, `/files/...`, `/previews/...`, and `/admin/` static UI are read-only public local routes.
There is no LAN/TLS deployment, account system, or cloud dependency.

| Role | Use |
| --- | --- |
| `admin` | Operator UI/API: list/detail assets, multipart upload, archive/restore/delete, duplicate lookup, rescan, edit annotations/history, review suggestions, request/cancel captures, read evidence. |
| `agent` | External draft workflow: public reads, own suggestion submission/status, capture status/evidence. Cannot upload, archive, delete, look up duplicates, rescan, edit/review, read history, or use worker routes. Never lists archived assets. |
| `capture-worker` | Optional browser worker only: claim, heartbeat, read assigned job, upload artifact PNGs, complete. Cannot list assets or submit suggestions. |

Stable URLs for a workspace:

- Admin panel: `http://127.0.0.1:8787/admin/`. Deep links refresh to the app shell. Enter the admin token from `admin.txt`; it is held in memory only.
- Unity hosted catalog: `http://127.0.0.1:8787/catalog.json` (schema version 1). Add this URL in Unity provider settings.
- Catalog asset resources are relative URLs under the same origin. Keep the port, host and manifest path stable. Unity's hosted provider identity hashes the exact manifest URL. Changing origin/port changes provider and global IDs and disconnects existing curation links.

The service rescans the root at startup and on explicit **Rescan folder** requests.
It does not watch folders.
After adding or removing files, rescan or restart, then re-apply provider settings in Unity to discard its cached manifest.
Supported extensions are `.fbx`, `.obj`, `.blend`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, `.ogg` (case-insensitive).
Dot-prefixed entries, symlinks/junctions and unsupported files are skipped.
Scan budgets are 100,000 entries and depth 64.
A scan failure fails startup rather than publishing a partial catalog.
Files above 150 MiB are skipped and counted.

## Archive, delete, duplicates and the paged catalog

All routes below need an `admin` token.
The full shapes are in [openapi.json](openapi.json).

- **Archive.** `POST /api/v1/assets/{id}/archive` and `/restore` each take an `Idempotency-Key` and body `{}`. Both return the asset and succeed without change when already in that state. Archiving keeps files, annotations and history. An archived asset leaves `/catalog.json` and the default list. `GET /api/v1/assets?archived=only` shows it; `agent` tokens always get `archived=exclude`. A rescan never un-archives. New captures and suggestions return `409 ARCHIVED`. Rename and move are unchanged: a renamed or moved file is indexed as a new, unarchived asset.
- **Direct routes while archived.** `/files/{id}.{ext}`, companion routes, `/previews/...` and capture evidence keep serving an archived asset so it can be previewed before restore. These are public loopback routes; anyone on this computer who knows the ID can read the file. After permanent delete they return 404.
- **Permanent delete.** `DELETE /api/v1/assets/{id}` with an `Idempotency-Key` returns `{"id","deletedAt"}`. It works only on an archived uploaded asset (`409 NOT_ARCHIVED`, `409 NOT_DELETABLE`). It removes `uploads/{id}.{ext}` (including edits made in place) and recorded companions. It never removes a scanned file, another file added to a companion folder, or anything reached through a link or junction (`403`). Annotation history stays in the database, but the record is hidden from every route and pending captures are canceled. Delete cannot be undone.
- **Blocked delete.** Delete is recorded before the first file is removed. If a file is in use the request returns `503 BUSY`. The asset stays in the archived list with `available: false`; its file routes return 404 and restore returns `409 DELETE_PENDING`. Repeat the request or restart the server to finish it.
- **Duplicate lookup.** `POST /api/v1/assets/lookup` takes `{"revisions":["<sha256>"]}` with 1 to 200 lowercase SHA-256 values of primary files. It is a read and takes no `Idempotency-Key`. `matches` follows request order, omits values with no match, and includes archived assets (marked `archived`) but not assets whose file is missing.
- **Asset fields.** `archivedAt` is a timestamp or null. `origin` is `upload` or `scan`. `thumbnailUrl` is a root-relative public URL or null. It is the image itself for a PNG/JPEG within 2 MiB, 4096 pixels per side and 16 megapixels, or a model's successful capture preview. Listing reads image headers and file sizes only. File and preview routes verify content when requested.
- **Paged catalog.** `/catalog.json` lists available, unarchived assets in ID order. A response ends at about 4 MiB (never over 5 MiB) and then carries `"next": "catalog.json?after=<assetId>"`. The last page has no `next`. A library that fits in one response is served exactly as before. A client that ignores `next` sees only the first page.
- **Upgrading.** This version migrates the state database to schema 11 on first start. Older binaries refuse that state directory. Back it up first if you may need to go back.

## API defaults and limits

The full route and schema list is in [openapi.json](openapi.json), also served at `GET /api/v1/openapi.json`.
JSON mutation bodies are capped at 64 KiB.
The current state database schema is 11.

- **Library listing.** `GET /api/v1/assets` defaults `page=1` and `pageSize=50` (allowed 1–100). `q` is at most 256 characters and matches asset name, current reviewed description or current reviewed tags. `type` is `model`, `image` or `audio`. `archived` is `exclude` (default) or `only`; agents always get unarchived assets. Results are ordered by relative path case-insensitively, then ID.
- **Duplicate lookup.** `POST /api/v1/assets/lookup` is admin-only. It takes 1–200 unique lowercase SHA-256 revisions (repeats are ignored), returns matches in request order with unmatched values omitted, and includes archived assets but not unavailable/missing files.
- **Annotations and suggestions.** Tags are NFKC-normalized, whitespace-collapsed and case-insensitively deduplicated. At most 32 tags of 1–64 characters each, with no control characters. Descriptions are at most 4,000 characters with no control characters except newline and tab. Annotation PATCH and suggestion review are admin-only, require the current asset revision, expected annotation version and an `Idempotency-Key`, and return 409 on stale versions.
- **Suggestions.** Agents submit one suggestion with an agent token, 1–8 unique succeeded captures for the same revision, a model name of 1–128 characters without control characters, and optional confidence in 0–1. Model (`obj`/`fbx`) captures must carry the current material-aware renderer version (`three-187-materials-v1`); old captures such as `three-187` are rejected as outdated evidence (`422 VALIDATION_ERROR`), while image captures remain usable. Suggestion and annotation-history lists default to 50 items (maximum 100). Agents see only their own suggestions. Pending and rejected suggestions never publish to the catalog. `license` is always `unknown`.
- **Captures.** `POST /api/v1/assets/{id}/captures` accepts `model-v1` for `.obj`/`.fbx` and `image-v1` for `.png`/`.jpg`/`.jpeg`. `.blend`, `.tga` and audio return 422 `UNSUPPORTED_CAPTURE`. Archived assets return 409 `ARCHIVED`. A capture needs a live worker lease (30 s) and an available built UI, otherwise 503 `WORKER_UNAVAILABLE`.
- **Capture queue.** The queue holds 32 queued jobs and at most 2 active jobs. The heartbeat cadence is 10 s and the job deadline is 60 s.
- **Artifacts.** Each evidence PNG is capped at 2 MiB and all evidence per job at 8 MiB. Artifact upload/completion are idempotent and hash-verified. The dashboard viewer emits renderer version `three-187-materials-v1` (material-aware OBJ rendering and no tone-mapping hue shift). Cancellation is allowed for an admin or the requesting principal.
- **Rate limits.** Agent tokens may make 60 metadata requests and 6 capture-create requests per 60-second window per token. Over-limit requests return 429 with `Retry-After` seconds. Admin and capture-worker roles are not counted in that agent bucket.
- **Uploads.** `POST /api/v1/assets` is admin-only and multipart (`file` plus optional `companion` parts). At most two uploads run at once; a third receives 503 `BUSY`. One primary plus at most 63 companions (64 files total) is allowed. Aggregate primary plus companions is at most 150 MiB. Primary display name is at most 255 characters. Companion relative paths are canonical and at most 512 characters. Companion extensions are `png`/`jpg`/`jpeg`/`tga`/`mtl` for `.obj`/`.fbx`, and images only for `.blend`. Uploaded files live under `uploads/{id}.{ext}` and hidden `uploads/.companions/{id}/`. `GET /files/{id}/companions` lists the bundle. `/files/{id}/companions/{*path}` serves companion bytes with hash checks.
- **Catalog, files and previews.** `/catalog.json` uses `schemaVersion: 1`. It lists available, unarchived, non-deleted assets in ID order. Pages target 4 MiB and never exceed the 5 MiB cap. A relative `next: "catalog.json?after=<assetId>"` is absent on the last page. Original download URLs are `files/{id}.{ext}`. Companion URLs are `files/{id}/companions/{encoded-path}`. Model previews are `previews/{id}/{revision}.png` and are served from the latest succeeded capture with `Cache-Control: no-store` so a refreshed capture replaces the old bytes. The authenticated asset representation adds `?capture=<previewCaptureId>` to `thumbnailUrl` (the catalog projection keeps the capture-free URL) so clients reload only when the preview capture changes.
- **File responses.** File responses are capped at 16 concurrent streams (503 `BUSY` beyond) and support GET/HEAD. Companion and preview responses verify content hashes before serving.
- **Thumbnails.** Thumbnails appear only for PNG/JPEG files up to 2 MiB whose decoded dimensions are positive, at most 4096 per side and at most 16 megapixels, or for the latest succeeded `model-v1` capture preview. Old captures remain stored and readable as evidence/history; requesting a new capture for the same revision makes its preview the latest one, updates the asset API `thumbnailUrl` capture identity, and the preview route serves the new bytes. Model captures made with the older renderer are not accepted as new suggestion evidence.
- **Archived assets.** Archived assets leave the catalog and default list. Direct file/preview/companion/evidence routes remain readable until permanent delete.

## Admin UI and capture worker

Production serves `Admin/dist/` through `--admin-dist`; see [Admin/README.md](../Admin/README.md) to install, test and build it.
Without `--admin-dist` the catalog/API still work, but `/admin/` returns 404 and captures report `503 WORKER_UNAVAILABLE` ("capture bundle is unavailable").

The capture worker is a separate optional process using Node and Playwright Chromium:

```powershell
# Once on a machine that will run the worker/browser tests:
npm --prefix Admin exec -- playwright install chromium

# The server must have been started with --admin-dist Admin/dist.
npm --prefix Admin run capture-worker -- --server http://127.0.0.1:8787 --token-file "$demo\tokens\worker.txt"
```

Wait for `Capture worker ready.`; stop the worker with Ctrl+C or by closing its process.
If no worker is live (not started, stopped, or its token revoked), capture requests return `503 WORKER_UNAVAILABLE`.
Manual previews, annotations and human review remain usable.
The worker captures deterministic browser screenshots for the image or model preset and records renderer/browser versions.
It performs no model inference, no visual-tag generation and no external upload.

For a disposable F1 handover library and server set up by one command (nested uploaded bundles, tags, captures, one archived asset and a two-page catalog, with no tokens printed), see the [Admin README handover command](../Admin/README.md#disposable-unity-handover-library).
It uses only a temporary root/state and stops only the server/worker it started.

## Data, review, and recovery limits

- **State.** `--state` stores `catalog.sqlite3`, capture evidence under `captures/`, and `serve.lock`. Preserve this directory to keep library identity, tokens, uploads, annotations, suggestion history, retry receipts and evidence across restarts. Restart with the same root and state to preserve asset IDs and revisions. Only one serving instance may use a state directory at a time. Token administration remains available while serving.
- **Secrets.** Raw tokens exist only in the requested token files. Never place them in URLs, fixtures, logs or the asset root. HTTP errors and the catalog do not include filesystem paths, secrets or raw OS errors.
- **Licenses.** Catalog `license` remains `unknown`. Availability is not a license or permission claim. Review approval is a human curation state, not verified license.
- **Model dependencies.** Model downloads whose explicit OBJ/MTL/texture companions resolve beneath the indexed root carry structured `dependencies: [{path, url, sizeBytes}]` entries served through `/files/{id}/companions/{*path}`. Verified standalone geometry-only OBJ and `.blend` models without stored companions omit `dependencies` entirely. `.blend` self-containment is validated by Unity conversion, not by the server.
- **Uploaded companions.** `POST /api/v1/assets` may include optional `companion` parts for `.obj`/`.fbx`/`.blend` primaries (at most 64 files and 150 MiB aggregate; companion extensions `png/jpg/jpeg/tga/mtl` for OBJ/FBX and image-only `png/jpg/jpeg/tga` for `.blend`; canonical relative paths validated). Uploaded companions are stored under hidden `uploads/.companions/{id}/...`, recorded in `asset_companions`, listed by `GET /files/{id}/companions`, served through `/files/{id}/companions/{*path}`, and projected as structured `dependencies` for uploaded bundles with companions.
- **`.blend` originals.** Uploaded and scanned `.blend` originals remain unchanged (`uploads/{id}.blend` or the indexed root path) and are retrievable via `GET/HEAD /files/{id}.blend`. The server never parses, converts, replaces or renames them. It deletes only an uploaded one on explicit permanent delete. Edits flow through download/re-upload or rescan.
- **Scanned models.** Scanned models that do not resolve (FBX, ambiguous or missing OBJ companions, resolution errors) retain `dependencies: ["unverified-companions"]`. This keeps them blocked by the Unity import policy. No general PBR or FBX folder discovery is performed.
- **Reviewed publication.** Pending and rejected suggestion drafts never enter `/catalog.json`. Admin acceptance with final tags/description publishes reviewed metadata. The optional reference client `examples/annotate.ts` submits supplied deterministic tags for review plumbing and claims no AI inference.
- **Recovery limits.** SQLite migrations are forward-only. A newer schema or corrupt database fails visibly and is left intact for backup/manual recovery; there is no automatic reset or downgrade. Mutation retries use persisted idempotency receipts. Reuse the same idempotency key to reconcile an uncertain write and expect explicit conflicts on changed payloads. An interrupted permanent delete finishes at next start or on retry. There is no crash-forensic recovery beyond SQLite transactions and persisted evidence, no folder watching, no archive/executable import, no remote plugin loading, no LAN/public binding, and no automatic Unity launching.
- **Distribution.** `Server/target/`, local state and evidence are excluded from distribution. Source, migrations, `Cargo.lock` and the OpenAPI document contain no credentials, private root paths, generated Unity files or model inference claims.
