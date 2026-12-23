# Admin panel and optional capture worker

React/Vite frontend for the local Asset Nexus service.
It also contains the optional Playwright capture worker and the contract/e2e scripts.
The Rust service serves the built bundle from `Admin/dist`.
Node is build/test/worker tooling, not a runtime requirement for browsing the UI.

## Validated toolchain and locked install

- Node `>=24.14.1` (validated `v24.14.1`), npm `11.19.0`.
- Direct dependency versions are pinned in `package.json` and resolved in `package-lock.json`.
- `.npmrc` sets `ignore-scripts=true` and `save-exact=true`. Do not blanket-enable lifecycle scripts.
- Install with the lockfile and scripts disabled:

```powershell
npm --prefix Admin ci --ignore-scripts
```

This works from the workspace root on a clean checkout without `node_modules/`.
`node_modules/` and build/test outputs are ignored and must not be committed or shipped.

## Build and checks

Unit, agent-contract, capture and browser tests start the debug server with the built UI.
On a clean checkout, install dependencies, build the server and UI, and install Chromium before running tests:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
npm --prefix Admin ci --ignore-scripts
npm --prefix Admin exec -- playwright install chromium
npm --prefix Admin run typecheck
npm --prefix Admin run lint
npm --prefix Admin run build
npm --prefix Admin run test -- --run
npm --prefix Admin run test:agent-contract
npm --prefix Admin run test:capture
npm --prefix Admin run test:e2e
```

`build` runs `tsc --noEmit && vite build`.
It writes `Admin/dist/index.html` and hashed JS/CSS files under `Admin/dist/assets/`.
Vite may print upstream module-directive warnings from Radix UI packages; they are not suppressed and the build completes.
`test:agent-contract` checks local OpenAPI schema references/examples and generated TypeScript type parity without network or cloud schema hosting.
Playwright empties its output folder (`Admin/test-results/` by default) at the start of a run.
Parallel part runs must use separate `--output` folders.
The browser suite includes the F1 journey test in `e2e/add-folder.spec.ts`.
Historical verification evidence is preserved in the [server/admin history log](../Docs/log-2026-12-23-server-admin-history.md).

## Local operation

Production path: build `Admin/dist/`, then start Rust with `--admin-dist Admin/dist` and open the printed origin (for example `http://127.0.0.1:8787/admin/`).
Use the admin token created by the Rust CLI (see [Server/README.md](../Server/README.md)).
The token is held in memory only and cleared on sign-out, reload, or 401.
It is never placed in a URL, log, or static bundle.

Development uses the same-origin Vite proxy to a Rust service on `127.0.0.1:8787`.
The proxy is loopback only with exact allowed hosts and supplies the backend Origin:

```powershell
# Terminal 1: Rust service on 127.0.0.1:8787, e.g. with --admin-dist Admin/dist
npm --prefix Admin run dev
```

The `dev` script binds Vite to `127.0.0.1`; open the loopback URL it prints.

### Disposable Unity handover library

`Admin/scripts/unity-handover.ts` creates a disposable library for the F1 Unity half.
It uses the nested upload fixtures, tagged assets, captures, an archived asset and a multi-page catalog.
It never touches a real library or `D:\AssetNexus`.
Install Admin dependencies, build the debug server and `Admin/dist`, install Chromium, then run from the workspace root:

```powershell
node --import ./Admin/node_modules/tsx/dist/loader.mjs Admin/scripts/unity-handover.ts
```

The command reuses `Admin/e2e/fixture.ts`, `Admin/e2e/agent-fixture.ts` and `Admin/scripts/library-fixture.ts`.
It creates a new temporary root/state and writes 200 generated tiny long-named `.wav` filler files with long Unicode metadata (32 tags up to 64 characters and a 4,000-character description, within server limits).
The real 4 MiB catalog page target then still produces more than one page.
It uploads the nested OBJ/MTL/texture and FBX/texture bundles plus two images through the server API.
The duplicate image and unsupported text file are excluded.
It tags four assets `journey, handover`, captures three assets with a temporary capture worker, and archives `swatch.png`.
It prints labelled lines for `Catalog URL`, `State folder`, `Expected active asset count` (currently 206), `Archived asset` (`swatch.png`), `Admin token file` (path only; token contents are never printed), `Library root` and `Journey assets`.
It stays running until Ctrl+C.
Stopping it terminates only the server/worker it started and removes only its own temporary directory.

### Optional browser worker

The capture worker needs Node plus Playwright Chromium.
Install Chromium explicitly once; this is the controlled browser download, not an npm lifecycle script:

```powershell
npm --prefix Admin exec -- playwright install chromium
```

With the Rust service running on the exact loopback origin and started with `--admin-dist Admin/dist`, start the worker in another terminal using the `capture-worker` token file:

```powershell
npm --prefix Admin run capture-worker -- --server http://127.0.0.1:8787 --token-file "<absolute-path-to-capture-worker-token>"
```

Pass an absolute token-file path because npm runs the script with `Admin/` as its working directory.
Wait for `Capture worker ready.` and stop the worker with Ctrl+C or by closing its terminal.
The worker accepts only the exact IPv4 loopback origin and claims jobs with its operator-created token.
It uses a short-lived per-job browser scope so the operator token never enters the page or URL.
It renders real PNG screenshots with the built UI and uploads evidence plus renderer/browser version metadata.
It performs no model inference, visual-tag generation, or external upload.
Without a running worker, capture requests return `503 WORKER_UNAVAILABLE` and the UI shows capture as unavailable.
Manual previews, annotations and human review remain usable.
Revoked worker tokens cannot claim or read jobs.
Worker evidence is written under the server state directory, never into the asset root or Unity project.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm --prefix Admin run dev` | Loopback Vite dev server proxying `/api`, `/files`, `/previews`, `/capture` to `127.0.0.1:8787`. |
| `npm --prefix Admin run typecheck` | Strict TypeScript check (`tsc --noEmit`). |
| `npm --prefix Admin run lint` | ESLint over sources/tests. |
| `npm --prefix Admin run test -- --run` | Unit/component tests (Vitest). |
| `npm --prefix Admin run build` | Typecheck + production bundle in `Admin/dist/`. |
| `npm --prefix Admin run test:agent-contract` | OpenAPI reference/example and generated-type drift check. |
| `npm --prefix Admin run test:capture` | Capture controls/page/worker Playwright suites. |
| `npm --prefix Admin run test:e2e` | Playwright suites against disposable real Rust state/processes. Needs the built server binary, built `Admin/dist/`, and the workspace sample fixtures read by `e2e/fixture.ts`. Run from the workspace root. |
| `npm --prefix Admin run capture-worker -- --server ORIGIN --token-file PATH` | Optional browser screenshot worker. |
| `npm --prefix Admin run auto-tag -- [options]` | Opt-in command-line auto-tagging tool (help: `--help`). |

`Admin/test-results/`, `playwright-report/`, `dist/`, `.auto-tag/`, and `node_modules/` are local evidence/build outputs ignored by `Admin/.gitignore`.

## Review, licenses, AI and recovery limits

- **Human review is mandatory.** The Review screen lists pending agent drafts ("AI suggestions"). Pending and rejected drafts never enter the Unity catalog. Accepting publishes the human-reviewed replacement, with optional edited tags/description. Rejecting leaves existing metadata unchanged. Conflicts preserve newer human edits, and stale evidence cannot be accepted. Publication is separate from Unity's manifest cache refresh.
- **Review edit safety.** The first opening of a suggestion waits for fresh asset and annotation data. Background refetches keep the form mounted with its values and disable only Accept and Reject while fetching. An untouched form follows fresh annotation/suggestion data. An edited form keeps its text.
- **Newer review data.** A newer annotation version or asset revision blocks Accept and says why. Unsaved edits stay visible.
- **Refresh review.** Refresh review asks only when there are unsaved edits. After confirmation it reloads the suggestion, asset and annotation, then rebuilds the form from the fresh values.
- **Unknown licenses.** Assets keep `license: "unknown"` unless an explicit contract changes it. Local availability and reviewed tags are not license verification.
- **AI is opt-in outside the server and dashboard.** The server and built dashboard bundle configure or call no cloud account, model key, or inference service. External agents may submit drafts through the local authenticated API. The reference `Server/examples/annotate.ts` submits supplied tags only for review plumbing and performs no model inference. The capture worker produces screenshots, not captions. Only the separately invoked `Admin/tools/auto-tag.ts` CLI can call Anthropic, through the SDK's own credential resolution, and only with `--consent-send-images`.
- **AI live runs.** Live model runs are not done. Tests use a fake model or a local fake HTTP endpoint.
- **Uploaded model companions.** Add asset keeps the primary file input and adds an optional flat multi-file companion picker for `.obj`/`.fbx`/`.blend` primaries. Companion extensions are `png/jpg/jpeg/tga` for all three, plus `mtl` only for `.obj`, with count and aggregate size checked. Retained intent survives cancel/retry with the same idempotency key.
- **Companion upload and preview.** Upload sends one `file` plus `companion` multipart parts. The viewer fetches only declared same-origin `/files/{id}/companions` entries. It maps FBX texture references by path/basename, then falls back deterministically to unique role-matched uploaded images (base color/normal/roughness/metallic). OBJ browser preview remains the neutral fallback.
- **`.blend` assets.** `.blend` shows an explicit neutral placeholder with no client-side parsing or external fetch. The original-file download is `/files/{id}.blend`. Browser capture is disabled with an explicit message, and the server rejects capture with `422 UNSUPPORTED_CAPTURE`. Original `.blend` bytes stay unchanged on the server for download/edit/re-upload or rescan. Capture workers allowlist only the job asset's companion paths.
- **Recovery limits.** Frontend uncertain writes reconcile with the same idempotency key against server receipts. Lost capture workers time out and jobs fail without fabricated images. There is no automatic Unity launch, executable/script import, or offline model inference. See [Server/README.md](../Server/README.md) for state backup, schema and service recovery limits.
- **Distribution inputs.** Source, lockfile, built `Admin/dist` (hashed bundle only), and test fixtures contain no operator credentials, private root paths, generated Unity files, or model inference claims. E2E fixtures read workspace sample assets read-only. Never copy real tokens or state into fixtures.

## Bulk add from folder

- **Add folder** sits next to **Add asset**. It reads a chosen folder and subfolders through `<input webkitdirectory>` and shows a paginated review table (25 groups per page) before upload.
- Grouping is a pure module without React.
- OBJ groups parse `mtllib` and MTL texture directives with the server's token rules. Quoted names with spaces, backslashes and texture options such as `-s 1 1 1 -clamp on`, `-bm`, `-o` are supported. Companion paths stay relative to the OBJ. Missing, escaping, absolute, skipped or ambiguous references are blocking problems.
- FBX and `.blend` groups suggest textures by model-name prefix or a `textures` folder beside a folder's only model. Each suggestion records a reason. Matches that could belong to two models stay unassigned with a note. Upload requires per-group confirmation or **Confirm all suggested textures**.
- Images used as companions are not separate assets. Remaining images and audio become their own groups.
- Hidden files/folders, empty files, files over 150 MiB and unsupported files are listed as skipped with reasons.
- The 63-companion, 150 MiB aggregate, 512-character and no-`..` companion rules are checked before upload.
- Duplicate detection hashes asset files with up to 4 bounded concurrent readers under a 16 MiB in-flight byte budget. Files larger than the budget run alone. Results keep input order. Progress is throttled to about 10 updates per second plus a final value, with prompt cancel.
- Duplicate detection then calls `POST /api/v1/assets/lookup` with at most 200 hashes per request. Library matches (including archived assets) and repeats inside the folder are excluded by default with a visible reason, and can be included.
- Uploads use the existing upload call, at most two at a time. One idempotency key per group is reused for 503 and uncertain-outcome retries with a growing delay (400 ms doubling to 8 s, five attempts). Per-group and overall progress are text. Queue cancel, a final added/failed/cancelled/skipped summary with retry for failures only, and a library refresh are provided. Closing while uploads run asks for confirmation. Upload companion parts send the relative path as the multipart file name, and the primary part sends its basename explicitly because Chromium serializes directory-input files using `webkitRelativePath`.
- Upload timeout is 60 seconds.
- The asset viewer draws on demand (`frameloop="demand"`). It redraws only on view change, orbit or resize.

### Sole-model texture suggestions

- When a folder directly contains exactly one FBX or `.blend` model, bulk add also suggests images directly beside it whose names contain a whole-word texture role: `base color`/`basecolor`/`base_color`/`BaseColor`, `albedo`, `diffuse`, `normal`, `roughness`, `metallic`, `metalness`, `smoothness`, `gloss`, `specular`, `occlusion`, `ao`, `height`, `displacement`, `opacity`, `alpha`, `emission`, `emissive`.
- It also suggests images under `textures`, `texture`, `tex`, `maps`, `materials` or `<model name>.fbm` folders, each with its own reason.
- Names without a role word, such as `preview.png`, are not suggested unless another rule (model-name prefix or named folder) applies. Ambiguous ownership leaves an image unassigned. Images referenced by an OBJ are never taken by a suggestion.
- An FBX or `.blend` group with no textures but unassigned images in its folder tree gets a note naming them.
- Upload retries treat `409 IN_PROGRESS` like a busy outcome with the same key and growing delay. Other 409 codes remain failures.

## Archive, restore, delete and grid

- **Archive asset** has no confirmation and explains that the asset is hidden from the library and Unity while tags and history are kept.
- Archived assets show their archived time and offer **Restore asset**. Uploaded archived assets also offer **Delete permanently**.
- Delete opens a confirmation dialog. It names the asset, says stored files are removed and cannot be recovered, starts focus on **Cancel**, and uses a high-contrast red confirmation button.
- A failed delete keeps the unsaved draft and dirty flag until delete succeeds. Emptying the last page returns to the last existing page.
- Thumbnails render in an absolutely positioned box matching the 4:3 container with `object-fit: contain` on the neutral background, so whole images and models stay visible.
- Archived scanned assets explain that they cannot be deleted here and must be removed from the folder and rescanned.
- Lifecycle actions keep one idempotency key per intent. They reuse it for 503/network/in-progress retries and rotate it after a definitive refusal. Clear text is shown for `ARCHIVED`, `NOT_ARCHIVED`, `NOT_DELETABLE`, `DELETE_PENDING` and `503 BUSY`.
- After delete the selection clears and focus moves to the next card or results region. Opening a scope/view or selecting another asset prompts before discarding an unsaved annotation draft. Deleting also asks before discarding one.
- Capture is disabled for archived assets with an explanation.
- The results panel switches between **Active** and **Archived** (`archived=only`), with search, type filter and paging in both.
- **Grid** is the default view. **List** remains available. The choice is stored in localStorage only when the user toggles it; if storage throws, the in-memory choice works.
- Grid cards show a type placeholder when `thumbnailUrl` is null or fails to load. Thumbnails load through IntersectionObserver near the viewport with a global limit of 6 concurrent requests (server limit 16). They retry at most 3 attempts with 400 ms then 800 ms delays and abort queued/in-flight loads when cards unmount or pages change.
- Both views keep `data-asset-id`, `aria-pressed`, keyboard focus styles, a live selection announcement, existing deep links and small-screen return-focus behaviour.
- The grid marks thumbnail fetches with `X-Asset-Nexus-Thumbnail: 1`, so viewer request assertions can distinguish grid thumbnail traffic from viewer asset traffic.

## Bulk selection, tagging, capture and archive

- Each grid card has a separate corner selection checkbox (36px target, labelled `Select <name>`, keyboard operable with visible focus, no repeated visible "Select" text). Each list row has the same labelled checkbox. Selection does not open the detail panel; cards still open on their own button.
- Bulk action buttons appear only when at least one asset is selected, without moving focus. Unchecking the last card keeps focus on its checkbox, and Clear remains focusable when empty.
- Selection survives paging, search, type filter and the grid/list switch. It shows a live count, **Select this page** and **Clear**, and is capped at 500 assets with an explicit message. Switching **Active**/**Archived** clears selection and announces it.
- Shared bulk actions run client-side over the existing per-asset endpoints with concurrency 2 through one tested UI-independent runner (`bulkRunner.ts`).
- Cancel stops queued and in-flight work. Every asset gets a state and reason. Transient/uncertain outcomes retry at most 3 attempts with growing delay and the same per-action/asset idempotency key. Keys rotate after success or definitive refusal and stay across retry-failed for uncertain outcomes. Results report succeeded, skipped, failed and cancelled counts. **Retry failed** runs only failed assets and re-reads fresh state.
- **Add tags** / **Remove tags** preview the normalized tags and asset count before starting. They use the server's NFKC/whitespace/control/case-insensitive rules and keep descriptions and unrelated tags exactly. They skip unchanged assets, >32-tag results, stale annotations and assets with an in-browser unsaved draft, with reasons. `409 REVISION_CONFLICT` is a failed asset; it is never overwritten or auto-retried.
- **Capture assets** skips unsupported formats, archived, unavailable and session-known already-running jobs with reasons. It waits on a full 32-job queue with a fresh key and delay. It polls every job to its real terminal result and never treats 202 as success. Failed jobs report their code and worker hint.
- No browser timeout turns a queued/running job or full-queue wait into failure. After 15 seconds without progress it shows a visible worker-may-not-be-running hint on the item and panel and keeps waiting. The hint clears when the job or another job in the run moves.
- Cancel stops reads, waits and unsent work immediately. Once a PATCH, archive, restore or capture create is sent, the runner waits for its answer and records the real result while showing `Cancelling…`. A capture create returning a job during cancel becomes a cancelled item whose reason says the job was created and can be cancelled below; the created job is tracked. The panel then offers to cancel only queued/running jobs created by that run. Closing the panel or leaving the page can abandon the wait.
- After a changing request was sent and an uncertain retry's fresh read finds the change already in place (tags, archived or restored), the asset counts as succeeded with an "already in place/archived/restored on retry" reason. If only an earlier read failed and no change was sent, the asset stays skipped.
- **Archive assets** (Active) and **Restore assets** (Archived) reuse the existing endpoints and messages. There is no bulk permanent delete.
- Closing the panel, clicking Review/Sign out, or unloading the page during a run warns first. Results stay visible until **Dismiss results**. Lists and the open asset are invalidated afterwards.
- Capture already-running detection covers jobs created by this dashboard session because the server exposes no per-asset capture list endpoint.

## Opt-in AI auto-tagging tool

- Command: `npm --prefix Admin run auto-tag -- --server ORIGIN --token-file PATH [--limit N] [--asset ID]... [--model NAME] [--state-file PATH] [--dry-run] [--consent-send-images]`.
- It lives under `Admin/tools/` and is the only importer of `@anthropic-ai/sdk` `1.25.0` (exact devDependency). The dashboard bundle contains no Anthropic SDK code.
- It selects available, unarchived `obj`, `fbx`, `png`, `jpg` and `jpeg` assets with no reviewed tags and no pending suggestion from this agent for the current revision.
- It pages the library or inspects repeated `--asset` ids. It prints selected/skipped assets with reasons and stops inspecting once `--limit` assets are selected, printing how many assets were not inspected. Limit defaults to 10 (maximum 100).
- Before sending it prints provider (Anthropic API), the claimed destination (default `https://api.anthropic.com`, or `ANTHROPIC_BASE_URL` when set), requested model (default `claude-opus-5-6`), asset count, maximum image count, that screenshots leave this computer, the Claude Opus 5.6 30-day retention notice only for that model (other models say retention rules were not checked), and that only rendered screenshots are sent (no asset names, paths, ids or other identifying information).
- `--dry-run` prints selection and summary, creates no captures, writes no state and constructs no model client. Without `--consent-send-images`, a non-dry run exits non-zero after the summary and sends nothing. Consent is never stored.
- The model name comes from `--model`/default, is passed to the adapter and is requested in the API body. The answering `response.model` is recorded.
- Before capture, state write or request, the tool creates the client and waits for the SDK's lazy credential-profile resolution. If `checkCredentials` is false it fails with the sign-in/API-key message. It compares resolved `client.baseURL`, including a profile-adopted base URL, with the printed destination. On mismatch it stops and prints both destinations without creating captures or sending.
- Credential-profile resolution is tested with a made-up temporary configuration folder, never the real profile, and sends no request.
- For each asset, one at a time, it creates or reuses a capture through the shared `Server/examples/agent-client.ts` (also used by `annotate.ts`). It polls every 3 seconds for up to 720 polls (about 36 minutes, covering the 60-second job deadline and the 32-job queue plus active jobs). A 429 while polling is a wait/retry, not a failed asset.
- It downloads and verifies each evidence PNG (2 MiB/streamed SHA-256). It asks the model with base64 images before the fixed prompt.
- Model output validation uses the server tag rules (`normalizeTagList` NFKC/whitespace/control/case rules, 1-32 tags, 4,000-character/control-checked description, confidence 0..1). It submits one agent suggestion with the capture id and the model named in the response.
- Requests use `client.beta.messages.parse` with `output_config.format` from `betaZodOutputFormat` (safe parse wrapper keeps stop_reason observable), `max_tokens: 16000`, `output_config.effort: "low"`, `betas: ["server-side-fallback-2026-07-01"]` and `fallbacks: "default"`. No temperature/top_p/top_k/thinking/tool_choice/tools are sent. The API response decides whether the chosen model accepts low effort/fallback.
- Refusal, `max_tokens`, `schema_enforcement_failed` (retried once), malformed/cut-off output and validation failures fail only that asset.
- SDK typed 400 (including missing credit or an organization without required data retention), 404, authentication, permission, billing, connection failure after SDK retries and residual rate-limit errors are fatal and stop the run with a rerun hint where relevant. API errors show status, API error type and message, never headers or credentials. 5xx server errors show the API type/message and stop the run after two consecutive ones. There is no second retry loop beyond the SDK.
- State file defaults to `Admin/.auto-tag/state.json`, Git-ignored in its own folder so Playwright's `test-results/` cleanup cannot delete it. It is atomic, records the server origin and refuses a missing or mismatched origin with a clear message. It records per asset/revision the idempotency keys, capture id, validated result, answering model and suggestion id, never tokens or image data.
- Reruns reuse a succeeded capture or stored validated result without paying for the model again. They resubmit with the same suggestion key after lost answers, skip existing pending/suggested state, and report revision/annotation-version changes before starting fresh on the next run.
