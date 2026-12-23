# Spec delta: dependency-aware Unity imports — V1

Status: implemented and verified on 2026-11-15 under the user's approval. T01-T16 and DI-01-DI-08 have final execution evidence; see [task results](tasks/todo.md) and [implementation record](Docs/log-2026-11-15-dependency-imports.md). Recorded compatibility and material-scope limits remain in force.

Date: 2026-11-15.

## Objective and confirmed scope

Import the selected model together with its required companion files through the existing Asset Nexus window in Unity. The user explicitly chose **both** workflows for the first version:

1. Declared companion files from Poly Haven and hosted JSON catalogs.
2. Local OBJ → MTL → texture discovery.

This is one import capability with different dependency sources and one shared import service, UI consumer, safety policy and provenance format. It is independent of the unapproved Rust/admin/AI [capability map](CAPABILITY-MAP.md); it does not implement that initiative.

This delta extends [FR-06/07](Docs/requirements.md), the [technical architecture](Docs/TechnicalArchitecture.md), and the [selected-asset import implementation](Docs/log-2026-11-14-selected-asset-import.md). Those documents supply unchanged setup, style and identity conventions. The existing dependency rejection is replaced only for supported, fully resolved import plans.

## Pre-implementation baseline

- [AssetVariant](Package/Editor/Core/Models.cs) exposes only `HasDependencies`, with no companion locations or paths.
- [PolyHavenProvider](Package/Editor/Providers/PolyHavenProvider.cs) detects `include` but discards its contents. [HostedJsonProvider](Package/Editor/Providers/HostedJsonProvider.cs) similarly detects a nonempty dependency array without normalizing files.
- [LocalFolderProvider](Package/Editor/Providers/LocalFolderProvider.cs) offers a single original variant; it does not inspect OBJ/MTL references.
- [AssetImportService](Package/Editor/Import/AssetImportService.cs) rejects all dependency-marked variants, stages/hashes one allowed file and completes a uniquely named copy on the Editor thread. Provenance failure can currently leave the copied asset.
- [AssetExplorerWindow](Package/Editor/UI/AssetExplorerWindow.cs) already supports variant discovery, policy feedback, cancelable staging and selecting/pinging the imported result. The previous session recorded 14 passing EditMode tests; that result has not been rerun for this proposal.

## Proposed user journey

1. Select a supported variant. Details list the primary file and known required companions, their relative paths, file count and declared sizes. Unknown sizes stay unknown.
2. Local OBJ analysis reads only the chosen model and referenced MTL files, asynchronously with selection/window cancellation. It discovers referenced textures without a recursive folder scan. Remote selection uses provider metadata and does not download model or material files yet.
3. Missing, unsupported, malformed or unresolved dependencies show an actionable reason. A bare `HasDependencies = true` never becomes an eligible import without a resolved file list.
4. Click **Import into project** once to authorize the displayed set. Remote files still require the existing enabled remote-import setting; loopback catalogs count as remote. The chosen variant and plan are frozen for the job.
5. Stage and validate the complete set, including reference consistency for supported OBJ/MTL files. Show current file/count progress and allow cancellation. A missing required file fails the entire job.
6. Complete into one unique folder such as `Assets/ImportedCatalog/Crate/`, preserving filenames and relative directories. Select/ping the primary model, report the imported file count and record every file's provenance.
7. Importing the same variant again creates another unique folder. Existing assets, source files, annotations, settings and earlier import records remain unchanged.

Existing dependency-free imports retain their current standalone output paths and public `StageAsync`/`CompleteImport` call shape. Internal types can grow additively; optional CLI code must use the same service behavior.

## Dependency contracts

### Normalized import data

Extend the normalized variant with additive dependency-file metadata. Each file needs a bundle-relative output path, exactly one local path or download URL, optional declared size and optional supported provider checksum. Preserve the existing variant fields and `ProviderId:AssetId` identity.

The import plan identifies the primary relative path and all required files. Declared dependencies are a flat file set; this version does not resolve references to other catalog assets or variants. A repeated reference to the same source and output path is deduplicated. Conflicting sources for one path, case-insensitive collisions, file/directory collisions and a companion colliding with the primary are errors.

Keep source-byte SHA-256 and optional provider checksums distinct. Verify a supplied supported checksum before final import; missing checksums remain unknown. Checksum success does not authenticate a provider or establish license rights.

### Poly Haven

Normalize the documented `include` object: its keys are relative bundle paths and its values supply file URL, size and MD5 when present. Retain the primary file metadata too. Normalize supported OBJ/FBX variants with allowed texture companions; unsupported primary formats remain blocked even if their dependency lists are readable.

Do not guess the meaning of undocumented `include` shapes or silently discard malformed entries. Mark that variant unresolved with a reason; other valid variants remain usable. Provider normalization must not call Unity object, UI or AssetDatabase APIs.

### Hosted catalogs

Use an additive structured form within a download entry. `path` identifies the primary path inside its import folder; `dependencies` declares all companions:

```json
{
  "id": "obj-original",
  "format": "obj",
  "url": "files/crate/crate.obj",
  "path": "crate.obj",
  "dependencies": [
    { "path": "materials/crate.mtl", "url": "files/crate/materials/crate.mtl" },
    { "path": "textures/base_color.png", "url": "files/crate/textures/base_color.png" }
  ]
}
```

As with current downloads, each relative URL resolves against the manifest URL. `path` controls layout, not URL construction. Optional `sizeBytes` and `md5` describe the corresponding source file. Existing dependency-free entries remain compatible; this does not enforce unrelated catalog-wide schema rules.

Legacy nonempty dependency arrays containing only strings remain unresolved and blocked, because their path/location contract was never implemented. Null, malformed or partly valid declarations must not become dependency-free through parsing failure. Update the hosted sample documentation with the supported shape and an OBJ/MTL/texture fixture.

### Local OBJ discovery

The directory containing the selected OBJ is the V1 source boundary. Follow its explicit `mtllib` statements, then texture references in those MTLs. Preserve the primary name and directory layout; do not copy unrelated neighboring files, source `.meta` files or every file in the source folder.

Resolve texture paths relative to their MTL. Normalize `..` in source references only when the resolved path remains under the model directory. Absolute paths, drive-relative paths, UNC paths, URLs and references escaping that boundary fail. Reject symlink/reparse-point routes rather than reading outside the authorized directory. Shared materials/textures above the model directory are deferred.

Support multiple MTLs, repeated/shared textures, blank lines, comments, slash/backslash separators and quoted filenames with spaces. Multiple unquoted MTL paths are whitespace-separated; filenames with spaces must be quoted. MTL texture directives supported for discovery are `map_Ka`, `map_Kd`, `map_Ks`, `map_Ke`, `map_Ns`, `map_d`, `bump`, `map_Bump`, `norm`, `disp`, `decal` and `refl`. Parse the standard options `-blendu`, `-blendv`, `-cc`, `-clamp`, `-imfchan`, `-type`, `-bm`, `-boost`, `-texres`, `-mm`, `-o`, `-s` and `-t` with their defined arities. Unsupported or ambiguous texture-reference syntax fails visibly instead of dropping the reference. Pure material values do not introduce files.

An OBJ with no material library can still be imported as geometry. A declared but missing MTL or texture blocks completion. Local FBX binary dependency inference and automatic repair of absolute exporter paths are deferred.

## File policy and resource limits

- Existing primary allowlist stays `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, `.ogg`. Dependency-bearing models in this slice are OBJ and FBX with known companions.
- Add `.mtl` **only as a referenced OBJ material sidecar**, plus the existing supported image extensions as model companions. An MTL is data, not a new standalone catalog import type. Do not accept companion scripts, `.meta`, executables, archives, Unity packages, `.blend`, USD, glTF or unsupported image formats by association.
- Retain 5 MiB JSON, 2 MiB thumbnail and 150 MiB per-remote-file caps. Propose an additional **150 MiB actual aggregate staged-byte budget and 64 unique files, including the primary, per dependency bundle**. Apply the bundle budget to both local and remote dependency imports; do not retroactively cap existing standalone local reads. Reject excessive declared sizes early and enforce actual bytes while streaming/copying; missing or understated sizes do not bypass limits.
- Parse OBJ/MTL incrementally with cancellation and a 64 KiB line limit. Cap each MTL at 2 MiB. These are proposed parser limits, distinct from the existing network JSON/thumbnail caps.
- Bundle output paths must be relative, nonempty and canonical. Reject traversal, rooted/drive/UNC paths, control characters, Windows reserved names, alternate data streams and unsafe trailing-dot/space aliases. Use one collision policy across sources. Never sanitize individual reference names into different filenames; reject unrepresentable names.
- Validate every file URL with the existing HTTPS/loopback-only, no-credentials and no-redirect rules. This slice does not silently add a new CDN/domain restriction or authorize new services. Keep existing broader private-host/DNS policy limitations explicit.

## Staging, completion and failure behavior

Stage the entire job outside Assets under its own owned Library staging directory. Copy local sources into that snapshot too; do not hash an original and later import changed bytes. Every staged file has a recorded relative path, actual byte count and SHA-256. Recheck byte/path constraints on the snapshot, and verify that parsed remote OBJ/MTL references resolve to declared files. Never fetch undeclared remote references.

Only after staging succeeds may completion create a unique owned destination folder and import its contents. Copy/preserve the complete layout before importing the primary model. Use Unity's native model/material importer, constrain texture/material resolution to the imported bundle and avoid whole-project searches that can bind unrelated assets. A fixture's supported diffuse material must reference its imported texture; merely copying textures is insufficient evidence of binding. Ambiguous or unresolved bindings produce an explicit failure, not a claim of a complete textured model.

V1 does not promise PBR reconstruction or shader parity across render pipelines. Verify the supported basic-material fixture in the current URP workbench, and report unsupported material features honestly. No new glTF/material-conversion package is implied.

Keep Unity singleton reads, AssetDatabase, importer settings, materials and UI on the Editor main thread. Dependency parsing, hashing, staging copies and HTTP may run off-thread. Cancellation must prevent completion after selection/window lifetime ends and clean owned staging. Once main-thread completion starts, it is an uncancelable critical section with visible feedback, as in the existing importer.

Preflight provenance validity before project mutation; a corrupt existing file must not be replaced by an empty list. Append a single bundle record while preserving earlier records and the existing root JSON array. Retain existing fields for the primary, add a job identifier and an additive file list containing relative/imported path, source, size, SHA-256 and supplied checksum. Publish provenance through a temporary file and atomic replacement suitable for the current single-writer store.

For handled copy/import/provenance failures, remove only unchanged files/folders created by this job and their generated metadata. Preserve prior provenance and all existing assets. Do not delete through links or delete files that have acquired unrelated edits; if cleanup fails, report the owned residual paths and original failure, and retain enough job information to inspect them. Test failure/recovery with injected I/O boundaries and disposable stores. This is handled-failure rollback, not a claim of atomicity across Editor crashes, power loss or arbitrary user AssetPostprocessor side effects.

## Success criteria and verification

| ID | Required evidence |
|---|---|
| DI-01 | A controlled Poly Haven-style `include` fixture and a hosted structured-dependency fixture normalize correct paths, sizes, URLs and checksums; malformed/legacy declarations stay blocked. |
| DI-02 | A local OBJ using two MTLs and a shared texture resolves exactly the required set, including quoted filenames/options and a safe MTL-relative `..` reference within the model directory. Missing files, ambiguous syntax and escapes are diagnosed. |
| DI-03 | Both source workflows import model/MTL/texture layouts into the host; the basic diffuse fixture binds the imported texture. FBX declared companions are preserved and binding is verified with an explicit fixture rather than inferred from file presence. |
| DI-04 | Repeated imports create separate folders, preserve references and never overwrite existing assets or source files. Same-basename textures in distinct subdirectories cannot silently bind to the wrong material. |
| DI-05 | Every file has matching SHA-256/provenance; supplied checksum mismatch, corrupt prior provenance, missing companion, copy failure and record-publication failure leave no successful partial bundle. Rollback failures are explicit and preserve unrelated edits. |
| DI-06 | Count, aggregate bytes, per-file caps, MTL/line limits, case/path collisions, symlinks, malicious names, unsupported formats, redirects and disabled remote imports have deterministic rejection tests. |
| DI-07 | Cancellation during lookup, parsing, download and local staging cleans temporary files; stale callbacks and canceled plans never complete an import. UI shows the file set, count, unknown sizes, progress, failure and final result. |
| DI-08 | Existing standalone import behavior, identity, curation separation and optional CLI isolation remain covered. Adjust old blanket-rejection tests to retain rejection of unresolved dependencies and add successful resolved-bundle cases; do not remove their protection. |

Use NUnit EditMode tests in `Package/Tests/Editor/`, controlled loopback HTTP fixtures and disposable filesystem/provenance stores. Keep deterministic tests independent of public API uptime. Add a narrow filesystem/store injection seam where needed instead of aiming failure tests at real ProjectSettings data. Run an affected local and hosted dependency smoke journey in Unity 6000.6.0f1, inspect actual material/texture bindings, and check UI themes, keyboard and selection/window lifetime. Live Poly Haven smoke is additional evidence, not a unit-test prerequisite.

From `NexusWorkbench/`, with the Editor stopped outside Play Mode:

```powershell
unity command script recompile --format json
unity command script recompile_status --format json
unity command test run --mode editor --filter-type Assembly --filter Sahara.AssetNexus.Editor.Tests --async-tests true --format json
unity command test status --format json
unity command console status --format json
```

Poll asynchronous commands through completion and record discovered/passed/failed/skipped counts. The [testing plan](Docs/Testing.md) supplies the alternative closed-Editor batch invocation. This proposal does not run Unity or claim new passing tests.

## Project boundaries

Production belongs in `Package/Editor/Core`, `Providers`, `Import` and the existing window. Tests belong in `Package/Tests/Editor`; hosted fixtures/documentation belong under `Package/Samples~/HostedCatalog`. Preserve C# namespace, formatting, serialized fields and `.meta` GUIDs. No runtime dependency, new service, npm/Rust change or unrelated host scene change is required.

- Always: one shared import implementation; explicit selected-set authorization; bounded/cancelable I/O; source/identity/provenance retention; meaningful failure tests; report actual execution evidence.
- Ask first: broader file types, an increased transfer policy, source access above the selected local model directory, new third-party packages/services, unattended jobs or automatic cross-pipeline material conversion.
- Never: extract archives, execute asset content, import scripts, follow unvalidated references, overwrite curated metadata, delete outside owned job paths, edit Library/vendor source or treat undeclared dependencies as verified absent.

The user's request authorizes replacing blanket dependency rejection for the supported cases above. The existing AGENTS import protections otherwise remain in force. The two historical implementation-plan copies remain historical; any implementation-era note added to them must be mirrored.

## Deferred

- Local FBX dependency inference, parent/shared-folder discovery and arbitrary catalog asset-to-asset graphs: require additional reference contracts.
- PBR map assembly, packing/conversion and Built-in/URP/HDRP visual parity: require a separate material policy and render validation.
- Archive/glTF/Blend/USD import: additional formats and dependencies are not needed for this slice.
- Crash-safe job resume, global content cache, cross-job deduplication and parallel/unattended imports: follow handled-failure recovery evidence.
- Server/admin/AI features: remain in their separate proposed initiative.

## Evidence and review

Sources accessed 2026-11-15:

- [Poly Haven OpenAPI schema](https://github.com/Poly-Haven/Public-API/blob/master/swagger.yml): `fileWithIncludes.include` maps relative paths to file records, including URL/size/MD5. [Official API overview](https://polyhaven.com/our-api) describes dependency metadata. A direct live `/files/dirty_football` request was unavailable through the browsing tool; no live payload or successful provider compatibility is claimed.
- [Unity 6000.6 Materials import reference](https://docs.unity.com/en-us/engine/6000.6/manual/assets-and-media/asset-types/models/importing/fbximporter-materials) and [model import guidance](https://docs.unity.com/en-us/engine/6000.0/manual/assets-and-media/asset-types/models/importing/importing-model-files): material/texture import needs an explicit resolution policy. Deterministic bundle-local binding above is a proposed design, not a verified result.
- [Library of Congress MTL format description](https://www.loc.gov/preservation/digital/formats/fdd/fdd000508.shtml): context for the OBJ/MTL/material/texture relationship; the supported parsing subset above is our explicit V1 contract.

The two source workflows are confirmed. File/parser budgets, the local model-directory boundary and basic native-material scope are proposed defaults for review. There are no further blocking source-priority questions.
