# Rust local asset service

Standalone loopback service for the Asset Nexus admin panel, reviewed metadata, captures, and the Unity hosted catalog contract. It serves the built admin UI from `Admin/dist` and, when separately started, works with the optional browser capture worker. No Unity package change, cloud account, AI vendor, or automatic Unity launch is required.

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

The debug binary is `Server/target/debug/asset-nexus-server.exe` on Windows (no extension on other platforms). `Server/target/` is ignored and never a source input.

## Fresh local setup

Choose two separate ordinary directories: an existing asset root to read, and a state directory for durable data. The state directory is created on first use and must not be inside the root (nor contain the root). Linked roots/junctions as well as a state path nested with the root are refused without creating or resetting anything. Example disposable layout from the workspace root:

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

`token create` prints a token ID and writes the raw 64-hex secret only to the newly created requested file. On Windows that file receives an owner-only DACL (`OWNER RIGHTS`); on Unix it is created mode `0600`. Existing output files are refused rather than overwritten. The state database stores only SHA-256 digests, never raw secrets. Keep token files outside the asset root and out of source control.

Revoke a token by the ID printed at creation (works while the service is running; the next request or worker claim with that secret fails):

```powershell
& $server token revoke --state "$demo\state" --id "<token-id>"
```

Stop the service with Ctrl+C. It stops accepting requests and drains for at most five seconds. Deleting the disposable demo directory removes all demo state and fixtures; never delete real state to "repair" a schema problem.

## Operator roles and URLs

Only `127.0.0.1` is bound (IPv4 loopback, default port `8787`). Requests must carry the exact bound `Host`; forwarded headers are rejected. `/api/...` and `/capture/...` require a current bearer token; `GET /catalog.json`, `/files/...`, `/previews/...`, and `/admin/` static UI are read-only public local routes. There is no LAN/TLS deployment, account system, or cloud dependency.

| Role | Use |
| --- | --- |
| `admin` | Operator UI/API: list/detail assets, multipart upload, archive/restore/delete, duplicate lookup, rescan, edit annotations/history, review suggestions, request/cancel captures, read evidence. |
| `agent` | External draft workflow: public reads, own suggestion submission/status, capture status/evidence. Cannot upload, archive, delete, look up duplicates, rescan, edit/review, read history, or use worker routes. Never lists archived assets. |
| `capture-worker` | Optional browser worker only: claim, heartbeat, read assigned job, upload artifact PNGs, complete. Cannot list assets or submit suggestions. |

Stable URLs for a workspace:

- Admin panel: `http://127.0.0.1:8787/admin/` (deep links refresh to the app shell; enter the admin token from `admin.txt` in the UI; it is held in memory only).
- Unity hosted catalog: `http://127.0.0.1:8787/catalog.json` (schema version 1; add this URL in Unity's provider settings).
- Asset resources in the catalog are relative URLs under the same origin. Keep the port, host, and manifest path stable: Unity's hosted provider identity hashes the exact manifest URL, so changing the origin/port changes the provider and global IDs and disconnects existing curation links.

The service rescans the root at startup and on explicit **Rescan folder** requests; it does not watch folders. After adding or removing files, rescan or restart, then re-apply provider settings in Unity to discard its cached manifest. Supported extensions are `.fbx`, `.obj`, `.blend`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, `.ogg` (case-insensitive); dot-prefixed entries, symlinks/junctions, and unsupported files are skipped. Scan budgets are 100,000 entries and depth 64; a failure fails startup rather than publishing a partial catalog. Files above 150 MiB are skipped and counted.

## Archive, delete, duplicates and the paged catalog

All routes below need an `admin` token. The full shapes are in [openapi.json](openapi.json).

**Archive** is the normal way to remove an asset: `POST /api/v1/assets/{id}/archive` and `/restore`, each with an `Idempotency-Key` and the body `{}`. Both return the asset and succeed without a change when it is already in that state. Archiving keeps the files, annotations and history. An archived asset leaves `/catalog.json` and the default list; `GET /api/v1/assets?archived=only` shows it, and `agent` tokens always get `archived=exclude`. A rescan never un-archives. New captures and suggestions for it are refused with `409 ARCHIVED`. Rename and move are unchanged: a renamed or moved file is indexed as a new, unarchived asset.

**Direct routes stay readable while archived.** `/files/{id}.{ext}`, its companion routes, `/previews/...` and capture evidence keep serving an archived asset so it can be previewed before a restore. They are public loopback routes, so anyone on this computer who knows the ID can still read the file. After a permanent delete they return 404.

**Permanent delete** is `DELETE /api/v1/assets/{id}` with an `Idempotency-Key`; it returns `{"id","deletedAt"}`. It works only on an archived asset that was uploaded (`409 NOT_ARCHIVED`, `409 NOT_DELETABLE`). It removes `uploads/{id}.{ext}` (including edits made to that file in place) and the companions recorded for it. It never removes a scanned file, another file you added to a companion folder, or anything reached through a link or junction (`403`). Annotation history stays in the database, but the record is hidden from every route, and pending captures are canceled. A delete cannot be undone.

The delete is recorded before the first file is removed. If a file is in use the request returns `503 BUSY` and the asset stays in the archived list with `available: false`: its file routes return 404 and restore is refused with `409 DELETE_PENDING`. Repeat the request, or restart the server, to finish it.

**Duplicate lookup** is `POST /api/v1/assets/lookup` with `{"revisions":["<sha256>"]}`, 1 to 200 lowercase SHA-256 values of primary files. It is a read, so it takes no `Idempotency-Key`. `matches` follows the request order, omits values with no match, and includes archived assets (marked `archived`) but not assets whose file is missing.

**Asset fields.** `archivedAt` is a timestamp or null. `origin` is `upload` or `scan`. `thumbnailUrl` is a root-relative public URL or null: the image itself for a PNG/JPEG within 2 MiB, 4096 pixels per side and 16 megapixels, or a model's successful capture preview. Listing reads image headers and file sizes only; the file and preview routes verify content when the image is requested.

**Paged catalog.** `/catalog.json` lists available, unarchived assets in ID order. A response ends at about 4 MiB (never over 5 MiB) and then carries `"next": "catalog.json?after=<assetId>"`; the last page has no `next`. A library that fits in one response is served exactly as before. A client that ignores `next` sees only the first page.

**Upgrading.** This version migrates the state database to schema 11 on first start. Older binaries then refuse that state directory, so back it up first if you may need to go back.

## API defaults and limits

The full route and schema list is in [openapi.json](openapi.json) (also served at `GET /api/v1/openapi.json`). JSON mutation bodies are capped at 64 KiB. The current state database schema is 11.

- **Library listing:** `GET /api/v1/assets` defaults `page=1` and `pageSize=50` (allowed 1–100); `q` is at most 256 characters and matches asset name, current reviewed description or current reviewed tags; `type` is `model`, `image` or `audio`; `archived` is `exclude` (default) or `only`, and agents always get unarchived assets. Results are ordered by relative path case-insensitively, then ID. Duplicate lookup `POST /api/v1/assets/lookup` is admin-only, takes 1–200 unique lowercase SHA-256 revisions (repeats are ignored), returns matches in request order with unmatched values omitted, and includes archived assets but not unavailable/missing files.
- **Annotations and suggestions:** tags are NFKC-normalized, whitespace-collapsed and case-insensitively deduplicated; at most 32 tags of 1–64 characters each with no control characters. Descriptions are at most 4,000 characters with no control characters except newline and tab. Annotation PATCH and suggestion review are admin-only, require the current asset revision, expected annotation version and an `Idempotency-Key`, and return 409 on stale versions. Agents submit one suggestion with an agent token, 1–8 unique succeeded captures for the same revision, a model name of 1–128 characters without control characters, and optional confidence in 0–1. Suggestion and annotation-history lists default to 50 items (maximum 100); agents see only their own suggestions. Pending and rejected suggestions never publish to the catalog; `license` is always `unknown`.
- **Captures and artifacts:** `POST /api/v1/assets/{id}/captures` accepts `model-v1` for `.obj`/`.fbx` and `image-v1` for `.png`/`.jpg`/`.jpeg`; `.blend`, `.tga` and audio return 422 `UNSUPPORTED_CAPTURE`; archived assets return 409 `ARCHIVED`. A capture needs a live worker lease (30 s) and an available built UI, otherwise 503 `WORKER_UNAVAILABLE`; the queue holds 32 queued jobs and at most 2 active jobs, with a 10 s heartbeat cadence and a 60 s job deadline. Each evidence PNG is capped at 2 MiB and all evidence per job at 8 MiB. Artifact upload/completion are idempotent and hash-verified; cancellation is allowed for an admin or the requesting principal.
- **Rate limits:** Agent tokens may make 60 metadata requests and 6 capture-create requests per 60-second window per token; over-limit requests return 429 with `Retry-After` seconds. The admin and capture-worker roles are not counted in that agent bucket.
- **Uploads:** `POST /api/v1/assets` is admin-only and multipart (`file` plus optional `companion` parts). At most two uploads run at once; a third receives 503 `BUSY`. One primary plus at most 63 companions (64 files total) is allowed, with aggregate primary plus companions at most 150 MiB, primary display name at most 255 characters, companion relative paths canonical and at most 512 characters, and companion extensions `png`/`jpg`/`jpeg`/`tga`/`mtl` for `.obj`/`.fbx` and images only for `.blend`. Uploaded files live under `uploads/{id}.{ext}` and hidden `uploads/.companions/{id}/`. `GET /files/{id}/companions` lists the bundle; `/files/{id}/companions/{*path}` serves companion bytes with hash checks.
- **Catalog, files and previews:** `/catalog.json` uses `schemaVersion: 1`, lists available, unarchived, non-deleted assets in ID order, and pages at a 4 MiB target (never over the 5 MiB cap) with a relative `next: "catalog.json?after=<assetId>"` link absent on the last page. Original download URLs are `files/{id}.{ext}`, companion URLs are `files/{id}/companions/{encoded-path}`, and model previews are `previews/{id}/{revision}.png`. File responses are capped at 16 concurrent streams (503 `BUSY` beyond) and support GET/HEAD; companion and preview responses verify content hashes before serving. Thumbnails appear only for PNG/JPEG files up to 2 MiB whose decoded dimensions are positive, at most 4096 per side and at most 16 megapixels, or for a succeeded `model-v1` capture preview. Archived assets leave the catalog and default list but direct file/preview/companion/evidence routes remain readable until permanent delete.

## Admin UI and capture worker

Production serves `Admin/dist/` through `--admin-dist`; see [Admin/README.md](../Admin/README.md) to install, test, and build it. Without `--admin-dist` the catalog/API still work, but `/admin/` returns 404 and captures report `503 WORKER_UNAVAILABLE` ("capture bundle is unavailable").

The capture worker is a separate optional process using Node and Playwright Chromium:

```powershell
# Once on a machine that will run the worker/browser tests:
npm --prefix Admin exec -- playwright install chromium

# The server must have been started with --admin-dist Admin/dist.
npm --prefix Admin run capture-worker -- --server http://127.0.0.1:8787 --token-file "$demo\tokens\worker.txt"
```

Wait for `Capture worker ready.`; stop the worker with Ctrl+C or by closing its process. If no worker is live (not started, stopped, or its token revoked), capture requests return `503 WORKER_UNAVAILABLE`; manual previews, annotations, and human review remain usable. The worker captures deterministic browser screenshots for the image or model preset and records renderer/browser versions. It performs no model inference, no visual-tag generation, and no external upload.

For a disposable F1 handover library and server set up by one command (nested uploaded bundles, tags, captures, one archived asset and a two-page catalog, with no tokens printed), see the [Admin README handover command](../Admin/README.md#disposable-unity-handover-library). It uses only a temporary root/state and stops only the server/worker it started.

## Data, review, and recovery limits

- **State:** `--state` stores `catalog.sqlite3`, capture evidence under `captures/`, and `serve.lock`. Preserve this directory to keep library identity, tokens, uploads, annotations, suggestion history, retry receipts, and evidence across restarts. Restart with the same root and state to preserve asset IDs and revisions. Only one serving instance may use a state directory at a time; token administration remains available while serving.
- **Secrets:** raw tokens exist only in the requested token files; never place them in URLs, fixtures, logs, or the asset root. HTTP errors and the catalog do not include filesystem paths, secrets, or raw OS errors.
- **Reviewed metadata:** catalog `license` remains `unknown`; availability is not a license or permission claim, and review approval is a human curation state rather than a verified license. Model downloads whose explicit OBJ/MTL/texture companions resolve beneath the indexed root carry structured `dependencies: [{path, url, sizeBytes}]` entries served through `/files/{id}/companions/{*path}`; verified standalone geometry-only OBJ and `.blend` models without stored companions omit `dependencies` entirely (`.blend` self-containment is validated by Unity conversion, not by the server). Admin uploads (`POST /api/v1/assets`) may include optional `companion` parts for `.obj/.fbx/.blend` primaries (at most 64 files / 150 MiB aggregate; companion extensions `png/jpg/jpeg/tga/mtl` for OBJ/FBX and image-only `png/jpg/jpeg/tga` for `.blend`; validated canonical relative paths); uploaded companions are stored under hidden `uploads/.companions/{id}/...`, recorded in `asset_companions`, exposed through `GET /files/{id}/companions` and served through `/files/{id}/companions/{*path}`, and uploaded bundles with companions project structured `dependencies`. Uploaded and scanned `.blend` originals remain unchanged (`uploads/{id}.blend` or the indexed root path) and are retrievable via `GET/HEAD /files/{id}.blend`; the server never parses, converts, replaces or renames them, deletes only an uploaded one on an explicit permanent delete, and edits flow through download/re-upload or rescan. Scanned models that do not resolve (FBX, ambiguous or missing OBJ companions, resolution errors) retain `dependencies: ["unverified-companions"]`, which keeps them blocked by the Unity import policy; no general PBR or FBX folder discovery is performed. Pending/rejected suggestion drafts never enter `/catalog.json`; admin acceptance with final tags/description publishes reviewed metadata. The optional reference client `examples/annotate.ts` submits supplied deterministic tags for review plumbing and claims no AI inference.
- **Recovery limits:** SQLite migrations are forward-only; a newer schema or corrupt database fails visibly and is left intact for backup/manual recovery (no automatic reset or downgrade). Mutation retries use persisted idempotency receipts; reuse the same idempotency key to reconcile an uncertain write and expect explicit conflicts on changed payloads. An interrupted permanent delete is finished at the next start or on retry. There is no crash-forensic recovery beyond SQLite transactions and persisted evidence, no folder watching, no archive/executable import, no remote plugin loading, no LAN/public binding, and no automatic Unity launching.

## Verification evidence

Archive, delete, duplicate lookup, asset thumbnails and the paged catalog were verified on 2026-12-23: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked` exit 0; `cargo test --locked` **119 passed / 0 failed / 0 ignored** (including a schema-10 upgrade of a populated database, interrupted and blocked deletes, junction refusal and a two-page 1,300-asset catalog). Admin typecheck, lint and build exit 0; 15 unit, 1 agent-contract, 8 capture and 46 e2e tests passed against disposable state. Logs are under `TestResults/bulk-release/a1/`. No live library was upgraded. Unity following `next` is implemented and recorded by the Unity lane in the B2 evidence under `TestResults/bulk-release/b2/` (not re-run by this lane).

F1a dashboard/server journey and handover (2026-12-23): Server gates passed (`cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked` exit 0; `cargo test --locked` **119 passed / 0 failed / 0 ignored**); Admin unit **112**, agent-contract **1**, capture **8** and browser tests **89** passed (two concurrent parts, wall 129 s), including a disposable real-server browser journey that bulk-adds nested OBJ/FBX/image uploads, tags/captures/archives, follows `/catalog.json` `next` across two real 4 MiB-target pages (206 active assets, 200 generated filler files with long metadata) checking every active ID before and after restart, all 6 real active originals and 4 companions before and after, plus a spread sample of 100 filler files before restart, and a one-command Unity handover library (206 active assets, `swatch.png` archived). Evidence and logs are under `TestResults/bulk-release/f1a/`; Unity following `next` and batch import are recorded separately in `TestResults/bulk-release/b2/`.

Uploaded companion bundle routes, storage, catalog projection and contract sync were verified on 2026-12-18: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked` exit 0; `cargo test --locked` **102 passed / 0 failed / 0 ignored** (including `.blend` scan/upload/catalog/companion/original-retention/recovery cases); `npm --prefix Admin run test:agent-contract` 1/1. `.blend` Rust/Admin C03 logs and live check evidence are under `TestResults/c03-server-admin-blend/`. The live local demo server re-check confirmed structured companions for an uploaded Aegis FBX bundle and retained `["unverified-companions"]` for scanned FBX entries. Earlier `TestResults/rust-admin/t37-verification-report.md` records the packaging/startup verification commands, counts, and logs. `Server/.gitignore` and the workspace `.gitignore` exclude `target/`, local state, and evidence from distribution. Source, migrations, `Cargo.lock`, and the OpenAPI document contain no credentials, private root paths, generated Unity files, or model inference claims.
