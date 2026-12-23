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
- **Uploaded model companions:** the Add asset dialog keeps the primary file input and adds an optional flat multi-file companion picker for `.obj`/`.fbx`/`.blend` primaries (validated extensions `png/jpg/jpeg/tga` for all three, plus `mtl` only for `.obj`, count and aggregate size, with retained intent across cancel/retry and the same idempotency key). Upload sends one `file` plus `companion` multipart parts; the viewer fetches only declared same-origin `/files/{id}/companions` entries, maps FBX texture references by path/basename, and falls back deterministically to unique role-matched uploaded images (base color/normal/roughness/metallic); OBJ browser preview remains the neutral fallback. `.blend` assets show an explicit neutral placeholder (no client-side `.blend` parsing or external fetch), offer the original-file download from `/files/{id}.blend`, and disable browser capture with an explicit message; the server rejects `.blend` capture requests with `422 UNSUPPORTED_CAPTURE`. Original `.blend` bytes stay unchanged on the server for later download/edit/re-upload or rescan; capture workers allowlist only the job asset's companion paths. Verified 2026-12-18: typecheck/lint/build exit 0, 15 unit tests, 1 agent-contract, 8 capture, 46 Playwright e2e (including `.blend` upload/catalog and placeholder/download/capture-disabled cases).
- **Recovery limits:** frontend uncertain writes reconcile with the same idempotency key against server receipts; lost capture workers time out and jobs fail without fabricated images. There is no automatic Unity launch, no executable/script import, and no offline model inference. See [Server/README.md](../Server/README.md) for state backup, schema, and service recovery limits.
- **Distribution inputs:** source, lockfile, built `Admin/dist` (hashed bundle only), and test fixtures contain no operator credentials, private root paths, generated Unity files, or model inference claims. E2E fixture paths point only to workspace sample assets read-only; never copy real tokens or state into fixtures.
