# Spec: asset-capture — V1

Status: proposed detailed contract, 2026-11-15. Module: `asset-capture`, approved in the [capability map](CAPABILITY-MAP.md). Depends on [asset-library](SPEC-asset-library.md); inherits its common security, error, retry, style and storage contracts.

## Objective

Give humans and AI clients a shared visual representation of supported assets, with saved screenshots that identify the asset revision, render settings, and missing resources. The automatic path must work without a person keeping an admin tab open. It must fail honestly when rendering is unavailable.

## Viewer and capture contract

Use a reusable React Three Fiber/Three.js viewer under `Admin/src/viewer/`, also mounted at `/capture/{jobId}` for a local Playwright Chromium worker. Interactive admin viewing uses the same scene implementation. Images: PNG/JPEG initially; models: OBJ/FBX under the loaders' documented limitations. TGA and audio remain discoverable but return 422 UNSUPPORTED_CAPTURE for this visual workflow. No semantic tag generation is performed by this module.

Default model preset `model-v1`: front, right, back, and isometric views; fit bounds, fixed neutral lighting/background, fixed renderer version, 1024×1024 pixels, DPR 1, static first pose. Image preset `image-v1`: one image fitted within the same viewport with preserved aspect ratio. Capture only the viewer, after explicit load/scene readiness; never capture a loading screen as a success. Include renderer/browser versions, camera transforms, preset version, asset revision, warnings, timestamps and screenshot SHA-256 in evidence. No cross-GPU pixel identity guarantee.

Block requests outside indexed asset resources. Use neutral material when OBJ materials are absent; flag `materialsIncomplete`. FBX missing/unsupported resources produce a warning or controlled failure. Never execute scripts or follow external URLs, absolute filesystem references, data URLs supplied as resource locations, or unregistered companion paths. Preview capability is independent of safe Unity model import.

## HTTP and worker boundary

| Route | Behavior |
|---|---|
| `POST /api/v1/assets/{id}/captures` | Admin/agent, `{assetRevision, preset}`; return 202 capture job with status URL. Revision required; unknown preset rejected |
| `GET /api/v1/captures/{jobId}` | Admin/agent sees queued/running/succeeded/failed/canceled plus artifacts/warnings. Do not return images before success |
| `GET /api/v1/captures/{jobId}/images/{view}.png` | Authorized evidence bytes; at most 2 MiB, image/png, matching HEAD response |
| `POST /api/v1/captures/{jobId}/cancel` | Admin or requesting agent; terminate only that pending/running job; canceled jobs cannot later succeed |
| `POST /api/v1/worker/claims` | Capture-worker token claims one queued job with bounded lease and scoped asset-read access |
| `POST /api/v1/worker/jobs/{id}/heartbeat` | Assigned worker renews lease; other workers denied |
| `POST /api/v1/worker/jobs/{id}/artifacts/{view}` | Assigned worker streams one PNG, max 2 MiB; validate signature, dimensions, expected view and job revision |
| `POST /api/v1/worker/jobs/{id}/complete` | Assigned worker finalizes success with all expected evidence or sanitized failure; no arbitrary file paths in payload |

All POST routes inherit idempotency keys. Use 30-second leases renewed every 10 seconds, maximum 60-second job wall time, two active jobs, and a queue of 32; full queue returns 503 BUSY. Requests fail with 503 WORKER_UNAVAILABLE when no worker heartbeat or capture bundle is available. After restart/lease expiry, mark abandoned jobs failed with WORKER_LOST; a new request may retry with a new key. A duplicate original request returns the original failed job rather than silently rerunning it.

Workers use an isolated browser context per job, a fixed server origin, a capture-scoped credential, and request interception to block arbitrary network access. Use direct process arguments, never shell-assembled asset commands. The `/capture` page requires worker assignment before showing protected resources. Agent tokens cannot complete jobs or upload replacement evidence.

## Persistence and resource limits

Persist capture job/status, evidence manifest, worker lease, and artifact paths under the service state. Stage artifacts privately and publish the manifest only when all expected views validate. Recheck asset revision at completion; changed assets fail with REVISION_CONFLICT. Retain completed evidence referenced by suggestions/history; do not automatically delete it in V1. Startup cleans only known incomplete artifacts and preserves completed evidence. Store at most 2 MiB per PNG and 8 MiB per four-view job; reject excess rather than silently altering evidence.

Before decoding, images must fit a maximum of 4096 pixels per dimension and 16 million pixels. Abort models above one million triangles and time out oversized/invalid scenes; these are V1 limits, not statements about all Three.js formats. Decoding may allocate before model budgets can be measured: worker process failure must isolate the Rust service and become a failed job. No claim of hard process memory isolation without execution evidence.

## Technology, structure, and code style

Rust job/storage/routes in `Server/src/capture.rs`; viewer and typed manifest in `Admin/src/viewer/`; worker in `Admin/worker/`; controlled fixtures/tests in `Admin/tests/capture/` and Rust integration tests. Follow [frontend conventions](SPEC-admin-panel.md) for TypeScript. A manifest example shape is `{assetId, assetRevision, preset, views: [{name, camera, sha256}], warnings}`. Browser builds/runtime are pinned during implementation; no cloud rendering dependency.

## Commands

Proposed after implementation, from workspace root:

```powershell
npm --prefix Admin ci --ignore-scripts
npm --prefix Admin run build
npm --prefix Admin exec -- playwright install chromium
npm --prefix Admin run test -- --run
npm --prefix Admin run test:capture
npm --prefix Admin run capture-worker -- --server http://127.0.0.1:8787 --token-file .local/capture-worker-token.txt
```

Create the capture-worker token using the library CLI with `--role capture-worker`. Review package lifecycle scripts before selectively enabling any needed build tooling; do not enable arbitrary install scripts. The worker needs Node and installed Chromium at runtime; the static panel does not need a Node HTTP server. Absence of the worker does not disable discovery or manual annotations.

## Testing strategy and success criteria

Test PNG/JPEG, controlled OBJ/FBX, missing textures, invalid bytes, unsupported audio/TGA, timeouts, blank/loading captures, external texture attempts, duplicate jobs, lease loss/restart, worker/agent scope, cancel/complete races, stale revision, excessive pixels/triangles and artifact publication failures. Browser checks verify expected views, actual nonblank content, readiness, recorded cameras and warning visibility. Fixture expectations use tolerances/structural evidence rather than cross-device pixel hashes.

Done means a local authorized agent obtains saved evidence for a fixture without an open admin tab, images match their manifest and revision, failed/unsupported cases create no false success, and a crashed renderer leaves the server usable. Report exact browser/renderer versions and test counts.

## Boundaries and deferred scope

Always capture actual local fixture rendering with recorded settings. Ask before remote rendering or new resource-loading policies. Never infer licenses, silently fetch remote companions, or claim a placeholder is the asset. Defer animations/pose selection, material assembly, audio analysis, Unity-native capture and GPU-independent rendering. Open questions: none blocking review; machine browser/GPU support requires execution.

Sources accessed 2026-11-15: [Playwright screenshots](https://playwright.dev/docs/screenshots); renderer/loaders and framework sources are in [frontend research](Docs/Research-07-AdminFrontend.md).
