# Current state: 2026-11-14

This is a filesystem and source inspection, not a successful Unity build or runtime assessment. This documentation task edited Markdown only. Concurrent workspace activity changed host manifests, generated package metadata, and removed a bootstrap helper; those changes were preserved and the final state is described below.

**Subsequent implementation:** selected-asset import controls and EditMode tests were added later on 2026-11-14. The historical inventory below remains the documentation baseline; use the [selected-asset import record](log-2026-11-14-selected-asset-import.md) for new compilation, test and smoke evidence.

## Dependency import delivery (2026-11-15)

The approved T01–T16 follow-up is tracked in [tasks/todo.md](../tasks/todo.md), with fresh [execution evidence](log-2026-11-15-dependency-imports.md) and the [current import contract](../Package/Documentation~/DependencyImports.md). It implements local OBJ discovery and declared hosted/Poly Haven bundles, native material checks, per-file provenance and handled rollback. Final import acceptance passed **175/175** in the URP workbench and **175/175** in a disposable host without Pipeline, zero failures/skips/inconclusive ([final results](../TestResults/dependency-import-results.json)). Historical baseline statements remain dated observations. This does not complete all D2 provider/schema work, D3 curation recovery, D5 performance/accessibility measurements, D6 CLI discovery or D7 release/minimum-version gates. No server/admin implementation is included.

## Workspace map

```text
asset-nexus/
  Docs/                         Project foundation and original implementation plan
  Package/                      Distributable Editor-only UPM package
    package.json
    Editor/
      Core/                     Models, registry, HTTP, settings, annotations
      Providers/                LocalFolder, PolyHaven, HostedJson
      Import/                   Staging, copying, provenance
      UI/                       AssetExplorerWindow (programmatic UI Toolkit)
    Samples~/
      HostedCatalog/            catalog.json, PNG, 245-byte demo OBJ
      UnityCLI/Editor/           Optional grouped command adapter
    Documentation~/             Original package implementation plan
  NexusWorkbench/               Unity host project, not the package root
    Assets/                     URP sample scene/settings/tutorial
    Packages/                   Project manifest and lockfile
    ProjectSettings/            Unity settings, ProjectVersion.txt
    Library/, Temp/, Logs/      Generated local artifacts; not source of truth
    UserSettings/               Machine/user-specific settings
```

Root README and AGENTS.md are added by this documentation session. No prior AGENTS.md or root `log-*.md` was found. No `.git` directory was detected at the workspace root; `git status --short` reported that it was not a Git repository.

## Configuration evidence

| Evidence | Observation |
|---|---|
| [Package manifest](../Package/package.json) | `com.example.asset-explorer`, display `Asset Explorer MVP`, version `0.1.0`, Unity `6000.0`, Newtonsoft `3.2.1` |
| [Assembly](../Package/Editor/Example.AssetExplorer.Editor.asmdef) | `Example.AssetExplorer.Editor`, Editor only, references `Unity.Newtonsoft.Json` |
| [Host version](../NexusWorkbench/ProjectSettings/ProjectVersion.txt) | `6000.6.0f1` |
| [Host manifest](../NexusWorkbench/Packages/manifest.json) | Pipeline `1.0.0`, Test Framework `1.8.0`, URP `17.6.0`; explorer references `file:C:/Unity Projects/asset-nexus/Package` |
| [Host lockfile](../NexusWorkbench/Packages/packages-lock.json) | Newtonsoft `3.2.2`; explorer is a local dependency |

The sibling Package directory was initially unreferenced, then became installed by an absolute-path manifest entry during the session. Use the root [quick start](../README.md) when beginning implementation or moving machines. A manifest entry and generated metadata do not prove this package compiled.

Package initially had no `.meta` files; 18 were present on final reinspection. Preserve their GUIDs. Static comparison of the optional CLI sample against cached Pipeline 1.0.0 also found a likely attribute-constructor mismatch; [CLI research](Research-06-UnityCLI.md) records the conflict with published examples. No compiler diagnostic is claimed.

## Observed features and limits

| Area | Source behavior | Limit / next verification |
|---|---|---|
| Discovery | Registry always adds local and Poly Haven, plus each configured hosted URL | Sequential provider searches; no disable toggle for Poly Haven beyond selecting a different provider |
| Local | Recursive extension-filtered scan; ID hashes absolute slash-normalized path | No index, symlink policy, rename tracking, or portable identity; lookup rescans up to 100,000 results |
| Poly Haven | `/assets` local filtering, 20-minute instance cache, `/info/` and `/files/` lookup | CLI recreates service per invocation; dependencies flagged, not resolved; HDRI/EXR formats not importable |
| Hosted | Relative URLs, 5-minute instance cache, URL-hashed provider ID | `schemaVersion` and `catalogId` not enforced; duplicate asset IDs not rejected; invalid IDs skipped |
| UI | Provider dropdown, text search, 53px virtualized rows, selected preview/details | No card grid, pagination, sorting, or catalog-wide curation index |
| Curation | Favorite and collection dropdown; explicit save, comments, metadata, review state | Only filters up to 250 fetched assets, divided across providers; provider tags/custom source metadata not fully surfaced in details |
| Preview | AssetPreview for files inside project Assets; PNG/JPEG bytes or remote thumbnail | Not a general 3D viewer; no decoded dimension limit; cleanup exists on selection/disable, lifecycle races need testing |
| Import | Nine allowed extensions, remote gate, streamed staging, hash, unique Assets path | No dependency inference for local OBJ/FBX; no transaction or rollback; local sources have no remote-size cap |
| CLI | Search (30 total), inspect, import sample; uses shared services | Main-thread synchronous waiting can stall Editor; no imported sample found under host Assets |
| Tests | Host has Test Framework dependency | No project-authored test files or test assembly were found outside generated/vendor directories |

## Storage and trust details

Paths below are relative to the active Unity project, normally NexusWorkbench after setup:

- `ProjectSettings/AssetExplorerSettings.asset`: local root, hosted URLs, remote import permission; defaults to false for remote imports.
- `ProjectSettings/AssetExplorer/annotations.json`: user annotations and collections, separate from provider metadata.
- `ProjectSettings/AssetExplorer/imports.json`: append-after-import provenance list.
- `Library/AssetExplorer/Staging/`: temporary remote asset bytes.
- `Assets/ImportedCatalog/`: default uniquely named imported files.

JSON/thumbnail/asset transfers are capped at 5/2/150 MiB; `HttpClient.Timeout` is configured at 50 seconds, but whole-body streaming deadline behavior has not been verified. Redirects are disabled; HTTPS or loopback HTTP is allowed; URL credentials are rejected. HTTPS private hosts remain possible, and manifests can reference other hosts. The remote-import setting does not prevent metadata or thumbnail requests.

Annotation writes use temp/delete/move without schema versions or backup recovery. A malformed annotation file logs a warning and loads an empty in-memory document; a later save can replace valuable data. Provenance writes are direct and occur after asset creation. These are backlog items, not guarantees of safe recovery.

The initially inspected host `Assets/Editor/HubForceResolve.cs` scheduled Package Manager resolution and then self-deletion; it was absent on final reinspection. That is consistent with its bootstrap behavior, though this task did not trigger or observe its execution. Do not recreate it as a product component.

## Documentation drift and readiness

The two original implementation plans were byte-identical. Git history is unavailable here, so historical ordering cannot be established. Current facts in this document come from direct source/configuration comparison. The old plans' hour estimates are not revalidated and should not be used as a new delivery commitment.

Release readiness is **unverified scaffold**: the local dependency is now configured, but compilation, external API compatibility, curation restart behavior, importer failures, and CLI discovery still require execution evidence. The next action is the remaining compilation/smoke portion of D1 in [Delivery plan](DeliveryPlan.md).
