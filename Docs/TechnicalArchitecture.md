# Asset Nexus technical architecture

Baseline: 2026-11-14. Inputs: [Requirements](requirements.md), [current state](CurrentState.md), and the existing implementation plans. Statements labelled target are proposed work; the source baseline is not runtime-certified.

Selected-asset import update: the window places variant/import controls before annotations and loads missing variants on selection. A details lifetime token cancels variant lookup, preview and staging when details are rebuilt or the window closes; an additional linked token implements **Cancel import**. Hashing runs on a worker with cancellation checks. Staged temporary files are disposable and released on canceled/failed jobs, including destination validation failures. Final copy/import/provenance remains synchronous on the Editor main thread, with unique paths and the existing single-file/remote policy. See the [implementation record](log-2026-11-14-selected-asset-import.md).

## Dependency import V1 update (2026-11-15)

The [implemented import contract](../Package/Documentation~/DependencyImports.md) supersedes the historical single-file paragraphs below for the window/prepared API. Providers normalize additive path/source/size/MD5 metadata. `PrepareAsync` freezes identity and an immutable `ImportPlan`; `ObjDependencyResolver` follows local explicit references. `BundleStager` snapshots and hashes all members outside Assets, enforces actual limits, then reparses staged references without expanding the reviewed set.

`BundleCommitter` preflights the store/snapshot and reserves unique owned paths. Companions import first. `BundleModelImportScope` supplies exact-path process-lifetime settings to native import workers. `BundleMaterialBinder` verifies actual material/texture objects. `ImportRecordStore` atomically publishes the appended per-file provenance. Receipts compensate handled failures while preserving changed/unowned paths and reporting residuals. The window owns linked cancellation, preparation versions and explicit authorization. This is not crash recovery. Legacy unprepared APIs/optional CLI remain standalone-only with their previous completion limitations.

Fresh deterministic tests cover both provider routes, native OBJ/FBX bindings, actual streaming boundaries, Windows junctions, store/copy/import failures and stale callbacks. See the [execution record](log-2026-11-15-dependency-imports.md). Baseline descriptions below are retained for historical context and do not override this update.

## Local Rust service and admin panel update (implemented 2026-11-15; evidence closed 2026-12-17)

The optional local workflow adds two source projects beside the Editor package: `Server/` (Rust 1.100 edition 2024, Axum 0.8.9, Tokio, rusqlite 0.43.0 with forward-only SQL migrations) and `Admin/` (React 19.3.1 / TypeScript 6.0.3 / Vite 8.3.8, TanStack Query, Three/Fiber viewer, optional Node 24.14.1 + Playwright 1.65.1 Chromium capture worker). Setup, build, token administration and serving are documented in [Server/README.md](../Server/README.md) and [Admin/README.md](../Admin/README.md).

Runtime shape: one loopback-only IPv4 process owns a chosen asset root and a separate state directory (`catalog.sqlite3`, `captures/`, `serve.lock`). It scans the root at startup and on explicit admin rescan, persists UUID asset identities, SHA-256 revisions and monotonic scan generations, and serves indexed `/files/...` bytes, `/previews/...`, `/catalog.json`, `/admin/` static UI and authenticated `/api/v1/...` plus scoped `/capture/...` routes. Shared domain modules own scan/identity, safe file streaming, idempotent mutation receipts, upload staging/recovery, rescan generations, capture jobs/leases/artifacts, human annotations/history, evidence-backed pending suggestions and transactional review, plus the reviewed-only hosted projection. Tokens are `admin`, `agent` or `capture-worker`, stored only as SHA-256 digests; Host must be exact and browser mutations require exact Origin. Public catalog/files/previews/UI are read-only; only admin can mutate annotations/review/upload/rescan, agents submit drafts against current capture evidence and cannot review, and worker scope secrets are short-lived assignment-bound digests.

`Admin/` serves the interactive shell with in-memory bearer tokens and scope-safe queries; the optional browser worker claims jobs, renders the shared viewer in an isolated same-origin context and uploads validated PNG evidence. Reviewed human tags/description project into the existing hosted schema (`schemaVersion` 1) consumed unchanged by Unity's `HostedJsonProvider`; `license` stays `unknown`. Resolved OBJ bundles project structured variant `dependencies: [{path, url, sizeBytes}]` served from `/files/{id}/companions/{*path}`; verified standalone geometry-only OBJ omits `dependencies`, and only unresolved models (FBX, ambiguous/missing companions or resolution errors) emit `dependencies: ["unverified-companions"]` and remain blocked as unresolved under the existing import policy. Pending/rejected drafts never enter the projection. `Server/openapi.json` (OpenAPI 3.1.0, API 1.0.0) and generated frontend types/check scripts keep contract names aligned.

Evidence and limits: see the [implementation record](log-2026-11-15-rust-admin-implementation.md) and task checklist (tasks/rust-admin/todo.md), with local reports under `TestResults/rust-admin/`. Deferred/not claimed: live cloud AI inference (a local LM Studio model was run on 2026-12-23), rename/move identity migration, LAN/TLS/cloud/authenticated hosted reads, general PBR or FBX companion discovery, archive/script import, folder watching, hard process-memory isolation and Unity release/minimum-version gates. The historical package-only architecture below remains the baseline description; the three Unity components still retain project-local curation and provenance separate from server state.

## System boundary and technology

The product is an **Editor-only UPM package** in `Package/`. `NexusWorkbench/` is the Unity host for development and verification. External boundaries are the local filesystem, public provider HTTP services, static catalogs, and Unity's AssetDatabase. There is no required application server, cloud storage, account system, telemetry backend, or standalone player.

Release identity (2026-12-23): package `com.sahara.asset-nexus` (Asset Nexus), namespace `Sahara.AssetNexus`, editor assembly `Sahara.AssetNexus.Editor`, test assembly `Sahara.AssetNexus.Editor.Tests`, MIT license, Windows-only first release tested on Windows 11. Stored project paths (`ProjectSettings/AssetExplorerSettings.asset`, `ProjectSettings/AssetExplorer/`, `Library/AssetExplorer/`) and provider IDs are intentionally unchanged. See the [release and migration record](log-2026-12-23-f2-release-decisions-and-migration.md).

Keep C#, UI Toolkit, `HttpClient`, Newtonsoft JSON, and project-local JSON for this scope. These choices already exist and keep setup small. SQLite, parallel catalog aggregation, authenticated adapters, and a persistent index are future options requiring measured need and migration design.

The manifest declares Unity 6000.6 and Newtonsoft 3.2.1. The workbench records Unity 6000.6.0f1, Pipeline 1.0.0, Test Framework 1.8.0, and resolves Newtonsoft 3.2.2. The package minimum is **6000.6**, tested on **6000.6.0f1**; older versions are not supported and were not tested. The former 6000.0 minimum-version matrix (B4) was closed by user decision on 2026-12-23, not by a test. The host references the package with portable `file:../../Package`. See [packaging research](Research-01-UnityPackaging.md).

## Components and ownership

| Component / source | Responsibility | Boundary |
|---|---|---|
| [Models](../Package/Editor/Core/Models.cs) | Normalized asset, variant, query, annotation, collection DTOs and provider interface | No provider-specific payload in UI contracts |
| [CatalogService](../Package/Editor/Core/CatalogService.cs) | Construct registry, search, inspect, report provider errors | Calls providers sequentially; no AssetDatabase use |
| [CatalogClient](../Package/Editor/Core/CatalogClient.cs) | HTTP URL policy, streaming caps, download | No Unity object creation; no automatic redirects |
| [Providers](../Package/Editor/Providers/) | Translate local/API/manifest data to DTOs | Do not call UI or AssetDatabase |
| [ExplorerSettings](../Package/Editor/Core/ExplorerSettings.cs) | Project-local ScriptableSingleton configuration | Read/write on Editor thread |
| [AnnotationStore](../Package/Editor/Core/AnnotationStore.cs) | User curation independent of provider data | Single writer assumed; migrations/recovery missing |
| [AssetImportService](../Package/Editor/Import/AssetImportService.cs) | Validate variant, stage/hash, copy/import, provenance | Final Unity operations on Editor main thread |
| [AssetExplorerWindow](../Package/Editor/UI/AssetExplorerWindow.cs) | Search/results/details, annotation controls, previews, import action | Own UI lifetime and Unity Texture2D objects |
| [Optional CLI sample](../Package/Samples~/UnityCLI/Editor/AssetExplorerCliCommands.cs) | Command-to-service adapter, JSON serialization | Pipeline dependency isolated in imported sample |

## Data flow

```mermaid
flowchart TD
  UI[UI Toolkit window] --> C[CatalogService]
  CLI[Optional CLI sample] --> C
  C --> L[LocalFolderProvider]
  C --> P[PolyHavenProvider]
  C --> H[HostedJsonProvider instances]
  P --> HTTP[CatalogClient]
  H --> HTTP
  UI --> A[AnnotationStore]
  CLI --> A
  A --> AJ[ProjectSettings annotations.json]
  UI --> I[AssetImportService]
  CLI --> I
  I --> S[Local source or Library staging]
  S --> F[CompleteImport on Editor thread]
  F --> DB[Assets imported file and AssetDatabase]
  F --> PJ[ProjectSettings imports.json]
```

Discovery normalizes metadata without importing asset files. Selected thumbnails may trigger their own HTTP requests. Curation references global IDs before or after import. Import chooses one explicit variant, stages/hash-checks bytes locally, then copies to a unique path and calls AssetDatabase before writing provenance. Prepared imports compute SHA-256 for every snapshot and verify supplied provider MD5 before publication; the legacy route computes only its primary SHA-256.

## Existing interfaces and identity

`IAssetCatalogProvider` has `Id`, `DisplayName`, `SearchAsync(AssetSearchQuery, CancellationToken)`, `GetAssetAsync(string, CancellationToken)`, and `GetVariantsAsync(string, CancellationToken)`. Searches return `IReadOnlyList<CatalogAsset>`; the other methods return an asset or variants. `CatalogService.SearchWithDiagnosticsAsync` adds a provider-ID-to-error map beside successful assets. `AssetSearchQuery` contains text and a limit, not cursors or filter expressions.

`GlobalId = ProviderId + ":" + AssetId`. Current provider identities:

- `local`: first 20 hex characters of SHA-256 of the absolute path with slash normalization. Moves, clone locations, and path spelling can affect identity.
- `polyhaven`: provider slug used as asset ID.
- `hosted-<12 hex>`: SHA-256 prefix of exact manifest URL, followed by manifest asset ID. URL changes can orphan annotations; `catalogId` does not determine identity.

Do not silently change these algorithms or truncate/parse IDs differently in UI and CLI. A portable identity scheme needs aliases/migration of annotations, collections, and provenance; see [identity research](Research-05-IdentityAndPersistence.md). Do not treat a false dependency flag as independent evidence that companion files do not exist.

## Hosted schema contract

Use the existing [sample manifest](../Package/Samples~/HostedCatalog/catalog.json) as the concrete starting fixture. Fields include `schemaVersion`, `name`, `catalogId`, and `assets`; each asset has an ID and optional details/tags/metadata/downloads. Variant `dependencies` now requires structured file objects when supplied; null/string/partial declarations remain blocked. Duplicate JSON properties are rejected. Relative URLs resolve against the manifest URL, including its directory.

Current parser enforces the assets array and URL policy, skips blank/colon-containing asset IDs, and reads optional values. It does **not** validate schema version, uniqueness, field/collection budgets, schema-wide field budgets or asset-ID uniqueness. Prepared import plans validate dependency paths/types/counts, and staged actual-byte limits do not trust declared sizes. Target: explicit version validation and useful per-entry diagnostics, preserving a documented policy for partial catalogs. Do not invent a server API when a static manifest suffices.

## Storage and consistency

| Active project path | Scope | Existing write behavior |
|---|---|---|
| `ProjectSettings/AssetExplorerSettings.asset` | Provider settings and remote import gate | Unity serialized singleton save |
| `ProjectSettings/AssetExplorer/annotations.json` | Annotations and named collections | Temp file, delete prior file, move temp |
| `ProjectSettings/AssetExplorer/imports.json` | Provenance records | Prepared route: validated append/atomic replace; legacy route: direct rewrite |
| `Library/AssetExplorer/Staging/` | Snapshot bytes | Prepared route: owned GUID job directory with per-file receipts; legacy remote route: GUID filename |
| `Assets/ImportedCatalog/` | Imported project files | Generate unique path, copy without overwrite, AssetDatabase import |

Assume one Editor/writer per project. Target: schema versions, validated load, backup-preserving replacement, explicit corrupt-file recovery, and failure reporting. Prepared imports now compensate handled copy/import/store failures using ownership/hash receipts, with explicit residual reports; provenance publication itself is atomic. Annotations and legacy unprepared completion retain their earlier limitations. Crash recovery and unattended imports remain outside V1.

## Threading, cancellation, and performance

Only pure HTTP/DTO work should run off-thread. UI Toolkit, Texture2D operations, settings singleton access, AssetPreview, and AssetDatabase belong on the Editor thread. `StageAsync` reads Unity settings before remote I/O, so invoke its entry point on the Editor thread; `CompleteImport` must return there after awaiting. AnnotationStore path resolution currently assumes the active project is the process working directory.

Local scans return already-completed Tasks and can block the caller. Prepared snapshot/hash work runs on workers; final copying is synchronous. Sequential provider searches can delay local results behind network calls. The window cancels superseded searches, and details-lifetime tokens now cancel variant lookup, preview and prepared staging. CLI methods synchronously wait on shared services on the main thread. Measure stalls and lifecycle races before adding concurrency.

Preserve current limits: 250 UI results, 30 CLI results, per-provider allocation of the requested total, JSON/thumbnail/remote asset limits of 5/2/150 MiB. They are guardrails, not complete memory or latency budgets. Target: fixture-driven background local indexing, bounded preview decode/cache, explicit body-read deadline and cancellation, then pagination/capabilities only when needed. The quantitative responsiveness target is NFR-04; no benchmark is claimed.

## Security and privacy

Current controls include HTTPS or loopback HTTP, rejection of embedded credentials, disabled automatic redirects, bounded remote streaming, filename sanitization, Assets-subfolder containment checks, a unique output path, default remote imports off, and rejection of unresolved dependencies and unsupported extensions. Import supports `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, and `.ogg`; browsing also finds `.prefab` and `.mat` locally.

These controls do not certify asset content. Catalogs can request permitted URLs on different or private hosts, unprepared legacy local paths retain older link limitations; prepared paths reject reparse routes, image dimensions are unbounded, and native media importers process downloaded bytes. Source links also need an explicit navigation policy. Proposed hardening in [security research](Research-03-HostedCatalogSecurity.md) precedes broad use with untrusted catalogs.

There is no explorer analytics/upload pipeline in inspected source. Providers still see HTTP requests, and annotation/provenance files can contain private paths, comments, or URLs. Configure VCS/export policy accordingly; future shared diagnostics must redact these values. Do not store authentication secrets in public manifests or ProjectSettings when private providers are later introduced.

## Testing, deployment, and observability

See [Testing](Testing.md) for install, EditMode, integration, and manual acceptance gates. An authored import suite has run in both the URP workbench and a disposable host without Pipeline; the linked execution record gives counts/results. Release identity and MIT licensing are decided; publishing and distribution have not been performed. Hosted sample publication is separate and optional.

Diagnostics currently use status text, `ProviderErrors`, warnings, and provenance. Target: concise operation/provider IDs, durations, result/byte counts, and actionable error categories without a central telemetry service. Avoid replacing useful failures with empty result sets. A release record should state exact versions, commands, discovered/test counts, failures, and hardware for measurements.

## Traceability and staged delivery

| Requirement | Owning component | Verification / delivery |
|---|---|---|
| FR-01, FR-05, FR-08 | Registry, providers, HTTP, window | Multi-source and partial-failure fixtures; D1-D2 |
| FR-02, FR-03 | DTOs, providers, details/preview | Missing-field and selection/lifetime checks; D2, D5 |
| FR-04, FR-10, NFR-05 | Store, identity, curation filter | Restart/corrupt-write/limited-result checks; D3 |
| FR-06, FR-07, NFR-03 | Staging, importer, URL policy | Transfer/containment/no-overwrite/provenance failure tests; D4 |
| FR-09 | Sample and Pipeline integration | Separate base/sample compilation and discovery; D6 |
| NFR-01, NFR-02 | Package and host manifests, asmdef | Clean host and minimum-version install; D1, D7 |
| NFR-04, NFR-06 | Local provider and UI lifecycle | Recorded responsiveness and keyboard/theme checks; D5 |
| NFR-07 | HTTP, stores, diagnostic surfaces | Inspect outgoing behavior and redact export/log values; D2-D4, D7 |

The [delivery plan](DeliveryPlan.md) starts with verifying current wiring and compilation, then contract tests, persistence, importer hardening, UX/performance, optional CLI, and release evidence. The dependency-import follow-up supplies focused D2/D4/D5 evidence without declaring the broader delivery plan complete.
