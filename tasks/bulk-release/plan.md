# Implementation plan: bulk add, library management and release readiness

Date: 2026-12-23. Status: approved by the user, in progress. Checkboxes and evidence live in [todo.md](todo.md). The completed `.blend` plan stays in [../plan.md](../plan.md).

## Scope

Requested by the user on 2026-12-23:

- **Bulk add from folder** in the admin dashboard.
- **Ideas 1-5:** remove/archive assets, thumbnail grid, bulk tagging and capture, multi-select import in Unity, AI auto-tagging with a real model.
- **Remaining work:** save the work to GitHub (done, S01), manual Unity window checks, live Poly Haven check, release decisions, CI. **B4 (Unity 6000.0 minimum-version test) was dropped by user decision on 2026-12-23:** the package minimum was raised to Unity 6000.6, tested on 6000.6.0f1; older versions are not supported and were not tested (not closed by a test).

Out of scope: license/source fields, rename/move identity migration, LAN access, archive extraction, server-side model conversion.

## Lanes

At most two workers run at once. A1 and B1 run on Claude Code with Sonnet 5.6 at high effort, including any fixes to those two tasks. From A2 and B2 onward, at the user's direction on 2026-12-23, workers run on Pi with `deploy/deepseek-ai/deepseek-v4.1-flash-1214` at high effort: one new worker per lane, in that lane's existing workspace. The coordinator reviews every result, merges, commits the Unity lane, and pushes.

| Lane | Owns | Workspace | Commits |
|---|---|---|---|
| A: catalog | `Server/`, `Admin/` | Own Git worktree and branch | Worker commits on its own branch |
| B: Unity and release | `Package/`, `NexusWorkbench/`, `.github/`, `Docs/`, root `README.md` | Main checkout | Coordinator commits after review |

Lane A keeps its own worktree so the two lanes do not collide. The user stopped using the live catalog server on 2026-12-23, so port 8787, `Server/target` and `Admin/dist` in the main checkout no longer need protecting. **The data in `D:\AssetNexus` is still the user's: do not change or delete it.** Nobody may touch Unity Editors open on other projects.

A lane does not edit the other lane's folders. It asks the coordinator instead.

## Decisions

1. **Bulk add uses the existing upload endpoint.** The browser groups files, the user reviews, and each group is one normal bundle upload with its own idempotency key. No new bulk endpoint and no server access to arbitrary folders.
2. **Texture matches for FBX and `.blend` are suggestions.** The user confirms them in the review table; they are never applied silently. OBJ matches come from the `.mtl` files the OBJ names. The server's scan policy is unchanged: scanned FBX stays `unverified-companions`.
3. **Archive is the normal way to remove; delete is a second step.** Archive is reversible, keeps annotations and history, and hides the asset from lists and `/catalog.json`. Permanent delete works only on an archived asset that was uploaded. The server never deletes a file the user placed in the library folder.
4. **Bulk tag, capture and archive run client-side over the existing per-asset endpoints**, with bounded concurrency and a result per asset. This keeps version conflicts, idempotency and queue limits as they are.
5. **The catalog is paged, and the 5 MiB limit stays.** Each response stays under it; Unity follows a `next` link.
6. **Unity batch import reuses `AssetImportService`** one asset at a time, after the user reviews the full list. The remote-import opt-in still applies. One failure does not stop or roll back the others.
7. **AI tagging is a separate opt-in tool that uses the agent API.** It sends captures to a model and submits suggestions; a person still reviews them. The server gains no model dependency, vendor key or outbound network call.

## Shared contracts

Both lanes build against these. Change them only through the coordinator.

### K1: archive, restore, delete (admin role)

- `POST /api/v1/assets/{id}/archive` and `/restore`: `Idempotency-Key` header, body `{}`; return the asset. Repeating either on an asset already in that state succeeds without a change.
- `DELETE /api/v1/assets/{id}`: `Idempotency-Key` header. `409 NOT_ARCHIVED` if not archived; `409 NOT_DELETABLE` if it came from a scan. Removes the stored file and its companions, keeps annotation history, and hides the record everywhere. An interrupted delete finishes or stays retryable after a restart.
- `GET /api/v1/assets?archived=exclude|only`, default `exclude`. Agents only ever get `exclude`.
- `Asset` gains `archivedAt` (string or null), `origin` (`upload` or `scan`) and `thumbnailUrl` (root-relative string or null).
- A rescan never un-archives an asset. Archived assets reject new captures and suggestions with `409 ARCHIVED`.

### K2: duplicate lookup (admin role)

`POST /api/v1/assets/lookup` with `{"revisions": ["<sha256>", ...]}`, 1-200 entries, returns `{"matches": [{"revision", "assets": [{"id", "name", "archived"}]}]}`. `revision` is the SHA-256 of the primary file.

### K3: paged catalog

- `/catalog.json` keeps its shape and may add a top-level `"next": "catalog.json?after=<assetId>"`. Entries are ordered by asset ID. Each response targets at most 4 MiB. No `next` means last page.
- Unity follows `next` only when it resolves to the same scheme, host, port and path as the manifest URL. It stops with an error on a repeated link or after 16 pages. If any page fails, the provider fails and nothing partial is cached. The first entry wins on a duplicate ID.
- Asset identity still comes from the original manifest URL, so existing annotations keep working. Catalogs without `next` behave exactly as today.

## Tasks and order

```mermaid
flowchart LR
  S01[S01 Save work] --> A1[A1 Archive, lookup, paged catalog]
  A1 --> A2[A2 Bulk add from folder]
  A2 --> A3[A3 Archive UI and thumbnail grid]
  A3 --> A4[A4 Bulk tag, capture, archive]
  A4 --> A5[A5 AI auto-tagging]
  S01 --> B1[B1 CI]
  B1 --> B2[B2 Paged catalog and batch import]
  B2 --> B3[B3 Window, Poly Haven, CLI checks]
  B3 -. B4 dropped 2026-12-23 .-> B4[Dropped: Unity 6000.0 matrix]
  B3 --> F1
  A5 --> F1[F1 End-to-end and docs]
  R1[R1 Release decisions: user] --> F2[F2 Apply release decisions]
  F1 --> F2
```

After each task the coordinator reads the diff and the evidence, sends fixes back to the same worker, then merges, pushes and starts the next task.

## Risks

| Risk | Handling |
|---|---|
| Wrong textures attached to a model in bulk add | Review table, visible reason for each match, nothing uploaded before confirmation |
| Permanent delete loses data | Archive first, uploads only, explicit confirmation, path checks, restart test |
| Schema change damages the user's live library | Additive migration tested on a database created at schema 10; workers never open the data in `D:\AssetNexus` |
| Large folders freeze the dashboard | Hash one file at a time, two uploads at once, bounded list rendering, cancel at any point |
| AI tagging sends images outside this computer | Off unless run explicitly; states what is sent and where; tests use a fake model |
| **Dropped 2026-12-23 by user decision:** Unity 6000.0 install/test was cancelled; package minimum raised to 6000.6 (tested 6000.6.0f1; older unsupported/not tested; install attempt stopped on elevation prompt) | No Unity 6000.0 work remains; not a tested pass |
| Unity tests cannot run in GitHub CI without a license secret | CI covers Rust and Admin; Unity stays a documented local gate until the user adds a license |

## Needs the user

- **R1:** public name and package ID, code license, supported platforms.
- **A5 live run:** an API key and permission to send captures to that provider. The tool is built and tested with a fake model without it.
