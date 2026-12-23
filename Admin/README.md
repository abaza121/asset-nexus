# Admin panel and optional capture worker

React/Vite frontend for the local Asset Nexus service, plus the optional Playwright capture worker and contract/e2e scripts. The Rust service serves the built bundle from `Admin/dist`; Node is build/test/worker tooling, not a runtime requirement for browsing the UI.

## Validated toolchain and locked install

- Node `>=24.14.1` (validated `v24.14.1`), npm `11.19.0`.
- All direct dependency versions are pinned in `package.json` and resolved in `package-lock.json`. `.npmrc` sets `ignore-scripts=true` and `save-exact=true`; do not blanket-enable dependency lifecycle scripts. Install with the lockfile and scripts disabled:

```powershell
npm --prefix Admin ci --ignore-scripts
```

This works from the workspace root on a clean checkout without `node_modules/`. `node_modules/` and build/test outputs are ignored and must not be committed or shipped.

## Build and checks

From the workspace root:

```powershell
npm --prefix Admin run typecheck
npm --prefix Admin run lint
npm --prefix Admin run test -- --run
npm --prefix Admin run build
npm --prefix Admin run test:agent-contract
```

`build` runs `tsc --noEmit && vite build` and writes `Admin/dist/index.html` plus hashed JS/CSS files under `Admin/dist/assets/`. Vite may print upstream module-directive warnings from Radix UI packages; they are not suppressed and the build still completes. `test:agent-contract` checks local OpenAPI schema references/examples and generated TypeScript type parity without network access or cloud schema hosting.

## Local operation

The production path is: build `Admin/dist/`, then start Rust with `--admin-dist Admin/dist` and open the printed origin, e.g. `http://127.0.0.1:8787/admin/`. Use the admin token created by the Rust CLI (see [Server/README.md](../Server/README.md)); the token is held only in memory and cleared on sign-out, reload, or 401. It is never placed in a URL, log, or static bundle.

Development uses the same-origin Vite proxy to a Rust service on `127.0.0.1:8787` (loopback only with exact allowed hosts, proxy supplies the backend Origin):

```powershell
# Terminal 1: Rust service on 127.0.0.1:8787, e.g. with --admin-dist Admin/dist
npm --prefix Admin run dev
```

The `dev` script binds Vite to `127.0.0.1`; open the Vite loopback URL it prints.

### Optional browser worker

The capture worker needs Node plus Playwright Chromium. Install Chromium explicitly once (this is the controlled browser dependency download, not an npm lifecycle script):

```powershell
npm --prefix Admin exec -- playwright install chromium
```

Then, with the Rust service running on the exact loopback origin and started with `--admin-dist Admin/dist`, start the worker in another terminal using the `capture-worker` token file:

```powershell
npm --prefix Admin run capture-worker -- --server http://127.0.0.1:8787 --token-file "<absolute-path-to-capture-worker-token>"
```

Pass an absolute token-file path because npm runs the script with `Admin/` as its working directory. Wait for `Capture worker ready.` and stop the worker with Ctrl+C (or close its terminal). The worker accepts only the exact IPv4 loopback origin, claims jobs with its operator-created token, uses a short-lived per-job browser scope so the operator token never enters the page or URL, renders real PNG screenshots with the built UI, and uploads evidence plus renderer/browser version metadata. No model inference, visual-tag generation, or external upload occurs.

Without a running worker, capture requests return `503 WORKER_UNAVAILABLE` and the UI shows capture as unavailable; manual previews, annotations, and human review remain usable. Revoked worker tokens cannot claim or read jobs. Worker evidence is written under the server's state directory, never into the asset root or Unity project.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm --prefix Admin run dev` | Loopback Vite dev server proxying `/api`, `/files`, `/previews`, `/capture` to `127.0.0.1:8787`. |
| `npm --prefix Admin run typecheck` | Strict TypeScript check (`tsc --noEmit`). |
| `npm --prefix Admin run lint` | ESLint over sources/tests. |
| `npm --prefix Admin run test -- --run` | Unit/component tests (Vitest). |
| `npm --prefix Admin run build` | Typecheck + production bundle in `Admin/dist/`. |
| `npm --prefix Admin run test:agent-contract` | OpenAPI reference/example and generated-type drift check. |
| `npm --prefix Admin run test:e2e` | Playwright suites against disposable real Rust state/processes; needs the built server binary, built `Admin/dist/`, and the workspace sample fixtures referenced read-only by `e2e/fixture.ts`. Run from the workspace root. |
| `npm --prefix Admin run capture-worker -- --server ORIGIN --token-file PATH` | Optional browser screenshot worker. |

`Admin/test-results/`, `playwright-report/`, `dist/`, and `node_modules/` are local evidence/build outputs and are ignored by `Admin/.gitignore`.

## Review, licenses, and recovery expectations

- **Human review is mandatory:** the Review screen lists pending agent drafts ("AI suggestions"). Pending or rejected drafts never enter the Unity catalog; accepting (optionally with edited tags/description) publishes the human-reviewed replacement, and rejecting leaves existing metadata unchanged. Review conflicts preserve newer human edits and stale evidence cannot be accepted. Reviewed metadata publication is separate from Unity's manifest cache refresh.
- **Unknown licenses:** assets keep `license: "unknown"` unless a future explicit contract changes it; local availability and reviewed tags are not license verification.
- **No AI vendor required:** no cloud account, model key, or inference service is configured or called. External agents may submit drafts through the local authenticated API; the reference `Server/examples/annotate.ts` submits supplied tags only for review plumbing and performs no model inference. The capture worker produces screenshots, not semantic captions.
- **Uploaded model companions:** the Add asset dialog keeps the primary file input and adds an optional flat multi-file companion picker for `.obj`/`.fbx`/`.blend` primaries (validated extensions `png/jpg/jpeg/tga` for all three, plus `mtl` only for `.obj`, count and aggregate size, with retained intent across cancel/retry and the same idempotency key). Upload sends one `file` plus `companion` multipart parts; the viewer fetches only declared same-origin `/files/{id}/companions` entries, maps FBX texture references by path/basename, and falls back deterministically to unique role-matched uploaded images (base color/normal/roughness/metallic); OBJ browser preview remains the neutral fallback. `.blend` assets show an explicit neutral placeholder (no client-side `.blend` parsing or external fetch), offer the original-file download from `/files/{id}.blend`, and disable browser capture with an explicit message; the server rejects `.blend` capture requests with `422 UNSUPPORTED_CAPTURE`. Original `.blend` bytes stay unchanged on the server for later download/edit/re-upload or rescan; capture workers allowlist only the job asset's companion paths. Verified 2026-12-18: typecheck/lint/build exit 0, 15 unit tests, 1 agent-contract, 8 capture, 46 Playwright e2e (including `.blend` upload/catalog and placeholder/download/capture-disabled cases). Bulk add from folder was verified on 2026-12-23: typecheck, lint and build exit 0; 37 unit tests (22 new for grouping, duplicates and upload queue), 1 agent-contract, 8 capture and 56 Playwright e2e tests passed, including the mixed nested folder, archived/repeat duplicates and include, 503 busy retry, failed-group retry with the same key, uncertain retry, two-at-a-time queue cancel, FBX confirmation with stored relative companion path, 2000-file paged review table, keyboard/close warning and an idle viewer draw regression; logs and review-table screenshots are under `TestResults/bulk-release/a2/`. Step 1 sole-model suggestions and A3 archive/grid were verified on 2026-12-23: typecheck, lint and build exit 0; 51 unit tests (7 more for sole-model suggestions and upload `IN_PROGRESS`, 7 for thumbnail loading and lifecycle errors/keys), 1 agent-contract, 8 capture and 69 Playwright e2e tests passed, including the Aegis role-layout upload, archive/restore, archived search/type/paging, cancel/confirm delete, scanned-asset refusal, draft protection, grid/list persistence and unavailable storage, placeholder/failed thumbnail retries, lazy thumbnail concurrency, keyboard selection, lifecycle error codes and key reuse, and screenshot capture; logs and screenshots are under `TestResults/bulk-release/a3/` (server gates reran unchanged: 119 passed).
- **Bulk add from folder:** **Add folder** (next to **Add asset**) reads a chosen folder and its subfolders through an `<input webkitdirectory>` and shows a paginated review table (25 groups per page) before anything uploads. Grouping is a pure module without React: OBJ groups parse `mtllib` and MTL texture directives with the server's token rules (quoted names with spaces, backslashes, texture options such as `-s 1 1 1 -clamp on`, `-bm`, `-o`), keep companion paths relative to the OBJ, and show missing, escaping, absolute, skipped or ambiguous references as blocking problems. FBX and `.blend` groups suggest textures by model-name prefix or a `textures` folder beside a folder's only model, record a reason per suggestion, leave matches that could belong to two models unassigned with a note, and require explicit per-group confirmation or **Confirm all suggested textures** before upload. Images used as companions are not separate assets; remaining images and audio become their own groups. Hidden files/folders, empty files, files over 150 MiB and unsupported files are listed as skipped with reasons; the 63-companion, 150 MiB aggregate, 512-character and no-`..` companion rules are checked before upload. Duplicate detection hashes all asset files one at a time with progress and cancel, then calls `POST /api/v1/assets/lookup` with at most 200 hashes per request; library matches (including archived assets) and repeats inside the folder are excluded by default with a visible reason and can be included. Uploads use the existing upload call, at most two at a time, one idempotency key per group reused for 503 and uncertain-outcome retries with a growing delay (400 ms doubling to 8 s, five attempts), per-group and overall progress in text, queue cancel, a final added/failed/cancelled/skipped summary with retry for failures only, and a library refresh; closing while uploads run asks for confirmation. Upload companion parts send the relative path as the multipart file name (and the primary part sends its basename explicitly, because Chromium serializes directory-input files using `webkitRelativePath`); a browser test asserts `textures/wood.png` arrives intact and is served from `/files/{id}/companions/textures/wood.png`. The existing 60-second upload timeout was measured at 6.47 s for a 149 MiB single asset and 5.93 s for a 64-file 127 MiB bundle on this Windows machine, leaving roughly 9x headroom. The asset viewer draws on demand (`frameloop="demand"`; redraws only on view change, orbit or resize), so an open dashboard makes zero draw calls while idle instead of 60 fps.
- **Sole-model texture suggestions:** When a folder directly contains exactly one FBX or `.blend` model, bulk add also suggests images directly beside it whose names contain a whole-word texture role (`base color`/`basecolor`/`base_color`/`BaseColor`, `albedo`, `diffuse`, `normal`, `roughness`, `metallic`, `metalness`, `smoothness`, `gloss`, `specular`, `occlusion`, `ao`, `height`, `displacement`, `opacity`, `alpha`, `emission`, `emissive`) and images under `textures`, `texture`, `tex`, `maps`, `materials` or `<model name>.fbm` folders, each with its own reason. Names without a role word, such as `preview.png`, are not suggested unless another rule (model-name prefix or named folder) applies; ambiguous ownership still leaves an image unassigned, and images referenced by an OBJ are never taken by a suggestion. An FBX or `.blend` group with no textures but unassigned images in its folder tree gets a note naming them. Upload retries treat `409 IN_PROGRESS` like a busy outcome with the same key and growing delay; other 409 codes remain failures.
- **Archive, restore, permanent delete and grid:** Asset details offer **Archive asset** (no confirmation; explains that the asset is hidden from the library and from Unity while tags and history are kept) and, for archived assets, the archived time, **Restore asset**, and for uploaded assets **Delete permanently**. Delete opens a confirmation dialog that names the asset, says its stored files are removed and cannot be recovered, and starts focus on **Cancel**; archived scanned assets explain that they cannot be deleted here and must be removed from the folder and rescanned. Lifecycle actions keep one idempotency key per intent, reuse it for 503/network/in-progress retries, rotate it after a definitive refusal, and show clear text for `ARCHIVED`, `NOT_ARCHIVED`, `NOT_DELETABLE`, `DELETE_PENDING` and `503 BUSY`. After delete the selection clears and focus moves to the next card or the results region; opening a scope/view or selecting another asset still prompts before discarding an unsaved annotation draft, and deleting also asks before discarding one. Capture is disabled for archived assets with an explanation. The results panel switches between **Active** and **Archived** (`archived=only`) with search, type filter and paging in both. **Grid** is the default view, **List** remains available, and the choice is stored in localStorage only when the user toggles it; if storage throws, the in-memory choice still works. Grid cards show a type placeholder when `thumbnailUrl` is null or fails to load; thumbnails load through IntersectionObserver near the viewport, use a global limit of 6 concurrent requests (server limit 16), retry at most 3 attempts total with 400 ms then 800 ms delays, and abort queued/in-flight loads when cards unmount or pages change. Both views keep `data-asset-id`, `aria-pressed`, keyboard focus styles, a live selection announcement and the existing deep links and small-screen return-focus behaviour. The library grid also marks its thumbnail fetches with `X-Asset-Nexus-Thumbnail: 1` so viewer request assertions can distinguish grid thumbnail traffic from viewer asset traffic.
- **Recovery limits:** frontend uncertain writes reconcile with the same idempotency key against server receipts; lost capture workers time out and jobs fail without fabricated images. There is no automatic Unity launch, no executable/script import, and no offline model inference. See [Server/README.md](../Server/README.md) for state backup, schema, and service recovery limits.
- **Distribution inputs:** source, lockfile, built `Admin/dist` (hashed bundle only), and test fixtures contain no operator credentials, private root paths, generated Unity files, or model inference claims. E2E fixture paths point only to workspace sample assets read-only; never copy real tokens or state into fixtures.
