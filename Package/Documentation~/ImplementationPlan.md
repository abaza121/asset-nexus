# Asset Explorer: implementation specification

Version: **MVP 0.1**, baseline Unity **6.0+**, Editor-only UPM. This file describes current implementation and the steps toward a release-quality asset curation tool.

## Vision and non-goals

One catalog and annotation layer serves humans through UI Toolkit and AI agents through Unity CLI. Providers include local folders, Poly Haven and self-hosted JSON manifests; additional providers conform to `IAssetCatalogProvider`. Metadata and annotations survive before and after download, with stable IDs, inspectable licenses and import provenance.

**Non-goals for v0.1:** cloud collaboration; embeddings/vision ranking; archives; executable files; automatically assembling PBR materials; arbitrary remote plugins; direct Unity Asset Store scraping; uploading private files to third parties.

## Data flow

```mermaid
flowchart TB
  E[Editor Window] --> S[CatalogService]
  C[CLI Adapter] --> S
  S --> L[LocalFolderProvider]
  S --> P[PolyHavenProvider]
  S --> H[HostedJsonProvider instances]
  E --> A[AnnotationStore]
  C --> A
  E --> I[AssetImportService]
  C --> I
  I --> D[Library/AssetExplorer/Staging]
  D --> AB[Unity AssetDatabase]
  I --> PR[ProjectSettings/AssetExplorer/imports.json]
  A --> AR[ProjectSettings/AssetExplorer/annotations.json]
```

**Threading rule:** Provider HTTP I/O may run on background threads, but `EditorWindow`, `AssetDatabase`, `Texture2D` creation and the final import step must execute on the Editor's main thread. The CLI adapter uses synchronous stage-then-complete, with `MainThreadRequired=true`.

## Stable identifiers

`CatalogAsset.GlobalId = ProviderId + ":" + AssetId`.

- Local: `local:<first20-hex-of-SHA256(normalized-path)>`; moving a file changes identity. For long-term stability, use custom `.assetexplorer-id` sidecars or content hashes.
- Poly Haven: `polyhaven:<official-slug>`.
- Hosted: `hosted-<12-hex-of-SHA256(manifest-URL)>:<asset-id>`. Multiple hosted catalogs are supported and namespaced.
- Treat the provider's catalog ID as presentation metadata, **not** as authority for the canonical identity unless provider ID collisions are handled.

## Provider API

`IAssetCatalogProvider` currently exposes:

```csharp
string Id { get; }
string DisplayName { get; }
Task<IReadOnlyList<CatalogAsset>> SearchAsync(AssetSearchQuery query, CancellationToken ct);
Task<CatalogAsset> GetAssetAsync(string id, CancellationToken ct);
Task<IReadOnlyList<AssetVariant>> GetVariantsAsync(string id, CancellationToken ct);
```

Later add a capabilities record (`Search`, `Download`, `Auth`, `MutateAnnotations`, `SupportsServerFilter`, `SupportsPagination`) and pagination cursors. A provider must not directly interact with `AssetDatabase` or UI Toolkit.

A `CatalogAsset` contains providerId, assetId, name, description, type, source URL, thumbnail URL, license, source tags, normalized metadata and asset variants. `AssetVariant` stores format, size, location and whether dependencies are required. Unknown values must remain unknown; AI cannot equate `unknown` with zero/false.

### Hosted catalog v1 schema

Static hosting means an HTTPS server hosts a JSON manifest, preview images, and downloadable files. No backend service is required. Manifest fields:

```json
{
  "schemaVersion": 1,
  "name": "Studio Catalog",
  "catalogId": "studio",
  "assets": [
    {
      "id": "crate-1",
      "name": "Crate",
      "description": "A low-poly crate",
      "type": "model",
      "license": "CC0-1.0",
      "tags": ["prop", "crate"],
      "thumbnail": "previews/crate.png",
      "sourceUrl": "https://example.com/assets/crate-1",
      "metadata": {"triangles": "12"},
      "downloads": [
        {"id": "obj-original", "format": "obj", "url": "files/crate.obj", "sizeBytes": 245}
      ]
    }
  ]
}
```

Relative image/file URLs resolve relative to the manifest URL. One manifest per URL; configure multiple HTTPS URLs separated by newline/semicolon. This implementation treats manifests as public (no provider authentication yet). As a future extension, use standard query and detail endpoints while preserving the normalized DTO contract.

## Annotation store

Source tags belong to providers. User tags, comments, favorites, review status and custom metadata are stored independently at `ProjectSettings/AssetExplorer/annotations.json`. Collections reference global IDs. `ReviewStatus` choices: `unreviewed`, `shortlisted`, `approved`, `rejected`. Import provenance is separate at `ProjectSettings/AssetExplorer/imports.json`, and records URL, license, selected variant, output path, content hash and timestamp.

Longer term: use per-project overrides of a globally shared SQLite database, transaction-safe migrations and optimistic merge/locking for team use.

## UI design

Implemented: `Window > Asset Explorer`, provider dropdown, query text box, a virtualized `ListView`, selected preview, tags, review status, custom key/value metadata, comments, favorites, collection assignment, list of download variants, import button and provider settings foldout.

UX next: responsive virtualized *thumbnail-card grid*, filter chips, collection sidebar, sortable metadata columns, save-on-change, async progress and cancellation, pagination, error toasts and skeletons, list/grid toggle. AssetPreview is used for imported local Unity assets and PNG/JPG file previews; Poly Haven thumbnails are requested as PNG rather than the API's default webp.

## Staging and import

1. Inspect the exact `providerId:assetId` and download variant.
2. Check consent: remote imports off by default.
3. Reject unsupported extensions, dependency bundles and archive files.
4. Enforce `https://` (or loopback HTTP), no credentials in URLs, no automatic redirects and max 150 MiB per transfer.
5. Download to `Library/AssetExplorer/Staging` (or read a local source), compute SHA-256.
6. **On Editor main thread**, write to a generated unique path under `Assets/ImportedCatalog/`, then call `AssetDatabase.ImportAsset`.
7. Append provenance record; never overwrite existing assets.

Future importer: resolve Poly Haven includes/dependencies, preserve relative texture references, verify provider hashes, support texture-map material construction for Built-in/URP/HDRP and model scale/LOD options, incremental retry, disk cache and rollback on partially failed import.

**Security threat model:** remote manifests are untrusted; never execute code or import arbitrary scripts; validate URLs and destination paths; use bounded streaming; do not follow redirects without revalidating destinations; do not support archives before a traversal-safe extraction layer exists. Importing 3D/media formats can still exercise native asset importers, so require explicit permission and document the risk.

## Unity CLI contract

Opt-in example source lives under `Samples~/UnityCLI/Editor`. It uses `Unity.Pipeline.Commands` and `CliCommand(group: "asset_explorer", ...)`, tested against documentation for `com.unity.pipeline` **0.9.0-exp.1+**. It must only be imported after `unity pipeline install`.

```shell
unity command asset_explorer search --query "crate"
unity command asset_explorer inspect --id "polyhaven:dirty_football"
unity command asset_explorer import_asset --id "hosted-<url-hash>:demo-crate-01" --variant obj-original
```

AI contract: `search` returns JSON containing assets and `providerErrors`; `inspect` gives detailed asset and user annotations; `import_asset` returns importedPath, assetId, variantId, SHA-256. An agent should first search, inspect candidates, verify license and constraints, request import approval, then import. Limit count and transfer bytes, and explicitly communicate missing metadata.

For future AI confidence scoring, rank by known matching tags/description, verified triangle/resolution metadata, license suitability, format support, and import completeness. Don't invent values or treat unspecified constraints as satisfied.

## Development milestones and acceptance tests

| Milestone | Deliverable | Acceptance test | Estimated engineering effort |
|---|---|---|---|
| M1 | UPM, models, local provider, UI Toolkit browser | Local FBX/PNG appears in search; click shows details | 8–12h |
| M2 | Poly Haven and hosted manifest providers | Search from 3 sources; two custom manifests coexist; errors distinguish provider failures | 8–12h |
| M3 | Annotations, collections, favorites | Add to collection and annotate a remote-only ID; restart Editor; data persists | 6–9h |
| M4 | Preview, stage, safe import, provenance | Import demo OBJ to unique path twice, no overwrite; provenance present; unsafe URL rejected | 12–18h |
| M5 | Optional grouped Unity CLI commands | `search`, `inspect`, `import_asset` callable by agent; machine-readable output | 6–9h |
| M6 | Reliability and test suite | Play-mode unaffected; Editor tests pass; cancellation and error handling stable | 10–15h |

Total planning effort **50–75 hours** (estimates only, not benchmarked). The current starter is a functional first slice, **not** the entire polish/hardening milestone.

## Smoke-test checklist for a clean Unity 6 project

1. Add the package from disk, resolve Newtonsoft, no assembly errors.
2. Launch `Window > Asset Explorer`; default Assets directory populates results.
3. Add a PNG in Assets and search by name; select it and check preview.
4. Save tags, add a comment, favorite, assign collection. Close/reopen Editor and verify JSON and UI.
5. Publish `Samples~/HostedCatalog/` as a static HTTPS folder and configure its `catalog.json` URL; search `demo` and inspect `obj-original`.
6. Enable remote imports, import demo crate; check `Assets/ImportedCatalog` model and `ProjectSettings/AssetExplorer/imports.json`.
7. Import again; ensure unique filename and separate provenance entry.
8. Search Poly Haven, select an asset, load variants. Verify that the browser identifies dependencies and refuses unsupported bundle imports rather than importing silently without textures.
9. Install Unity CLI / Pipeline; import the optional CLI sample. Discover group, search, inspect, and import hosted demo.
10. Disable remote imports; verify CLI import is blocked. Try `http://example.org` manifest, invalid asset path, oversized file, and unsupported extension; verify rejection.
11. Test a provider outage and confirm `providerErrors` accurately reports it rather than saying no assets exist.
12. Restart Editor and run again. Check Unity console for exceptions, cache growth, and frame responsiveness.

## Known limitations / engineering backlog

- **No actual Unity compilation test was possible here.** Editor and Pipeline-specific versions must be verified in a clean project; adjust signatures if newer experimental CLI versions changed.
- **Local catalog scan** is synchronous on the calling thread and bounded by result count, not index size; add a persistent index, background scan and symlink handling for large disk trees.
- **Poly Haven search** currently downloads/caches `/assets` then filters locally; upgrade to `/search` with pagination, ranking and retry/backoff as appropriate. Its API requires provider credit and a distinctive User-Agent.
- **Dependency-aware models/materials** are deliberately blocked. Requires recursive downloads, file reference rewriting, rendering pipeline material setup and version choice.
- **Preview cache** is scoped to the Editor window; add LRU and disk cache for performant card grids.
- **Remote transfer** does not resume and does not fully validate content type or provider file hashes yet. Only trusted sources should be enabled in this first version.
- **Annotations** are flat JSON: no schema version/migration or conflict detection yet. Avoid simultaneous writes from multiple Editor processes.
- **Provider capabilities/auth** and true multi-page server-side search aren't yet in contract. Add structured capability metadata and credentials in a secure store before private enterprise providers.
- **Import** currently lacks transactions or rollback if the final post-copy metadata write fails. Add importer job state and idempotency keys before unattended automation.


## Dependency-import follow-up (2026-11-15)

This plan is preserved historical context; its estimates are not new commitments. Dependency-aware imports V1 were separately approved and implemented using one prepared import service for local OBJ discovery and declared hosted/Poly Haven files. The package documentation `DependencyImports.md` records current usage/safety and links the approved delta and execution record. In a workspace checkout, `tasks/todo.md` and `Docs/log-2026-11-15-dependency-imports.md` are authoritative for commands, actual counts/results, failure recovery and remaining compatibility/release limits. Broader curation, performance, optional CLI and release gates remain separate. No server/admin or publication work is included.
