# Delivery plan

Updated 2026-12-23. This page lists what is done and what remains open. Commands and latest results are in [Testing](Testing.md); current limits are in [Current state](CurrentState.md). Older dated planning and evidence moved to [DeliveryPlan history](log-2026-12-23-delivery-plan-history.md).

## Done

- **Unity package baseline and explorer (D1, D5):** Editor-only package installed in `NexusWorkbench` via portable `file:../../Package`. Search, provider errors, sorting, filters, list/compact views, previews, variants, curation and collections work. Light/Dark themes, narrow layouts and keyboard-only journeys were verified.
- **Curation recovery (D3):** project-local annotations use schema versions, backup/recovery and corrupt-load handling.
- **Import V1 (D4):** reviewed single-file and prepared OBJ/FBX bundle imports, remote-off gate, limits, cancellation, unique outputs, per-file provenance and ownership-aware rollback. Batch import handles up to 50 assets through the same service. Optional CLI sample shares the same prepared path.
- **`.blend` support:** installed Blender 4.2–5.x converts a staged copy to FBX plus textures; original `.blend` stays unchanged. Provenance records conversion details and URP/Lit/Standard binding is supported. Server/Admin index and serve `.blend` with a neutral browser placeholder.
- **Optional Rust service and React Admin:** loopback-only catalog, uploads, companion bundles, annotations/history, human review, capture jobs/worker, archive/restore/delete, paged `/catalog.json`, grid/list library, bulk add folder, bulk tag/capture/archive and the opt-in AI auto-tag tool (local LM Studio model by default, live run on six sample assets).
- **CI (B1):** `.github/workflows/ci.yml` runs Server gates, Admin gates and two parallel Playwright browser shards. Shard partition is checked against `playwright test --list`.
- **Minimum Unity decision (B4):** package minimum is Unity `6000.6`, tested on `6000.6.0f1`. Older versions are unsupported and untested. The former Unity 6000.0 matrix was dropped by user decision, not passed by a test.
- **End-to-end journey (F1):** disposable Server handover library (206 active assets over two pages) loaded in the real Unity window; dashboard tags visible; three-asset batch import verified OBJ/FBX materials, textures and server SHA-256 provenance; archive/restore visible after Refresh; screenshot inspected; documentation and links updated.
- **Release decisions applied (F2, 2026-12-23):** package ID `com.sahara.asset-nexus`, name Asset Nexus, namespace/assemblies `Sahara.AssetNexus*`, menu `Window > Asset Nexus`, CLI group `asset_nexus`, MIT license, Windows-only first release tested on Windows 11. Existing project settings, annotations, collections and provenance paths stay unchanged; old-format data loads and saves after the rename.

## Open

- **AI auto-tag quality:** try the local model on a larger set of real assets. OBJ material rendering and colour fidelity are implemented (renderer `three-187-materials-v1`); missing materials are marked `materialsIncomplete` and excluded from colour tagging. The Anthropic provider has had no live run.
- **NFR-04 performance benchmark:** warm local search of 10,000 files and cancellation latency have not been measured; local scans and final import steps can still block.
- **Unity tests in CI:** optional; needs a licensed Unity runner, matching Editor and Blender installs.
- **`.meta` write error:** intermittent in asset-writing Unity tests. The probe showed errors only in the normal workspace folder (5 error lines in 3 runs) and none in a short-path temp copy (0 in 3 runs); cause unknown ([probe log](log-2026-12-23-meta-write-probe.md)). When it appears, rerun from a short-path copy outside the workspace.
- **Not performed:** literal Provider-settings GUI click, live visual `.blend` window inspection.
- **Deferred beyond V1:** rename/move identity migration, LAN/TLS/cloud or authenticated provider access, general PBR/FBX companion discovery, crash recovery, hard process-memory isolation, archive/executable import, folder watching and persistent local index.
- **Unity support:** no work is planned for Unity versions older than 6000.6.

## Scope control

Resolve reliability before adding providers, broader material conversion, a database or team sync. Add a persistent local index only if the responsiveness benchmark fails. The release identity, MIT license and Windows-only first platform are decided; publishing and distribution remain outside this plan.
