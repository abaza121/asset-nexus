# Dependency-aware imports V1

Implemented under the approved [V1 spec](../../SPEC-dependency-aware-imports.md). The [verification record](../../Docs/log-2026-11-15-dependency-imports.md) records actual execution and limits. This is an Editor-only, explicitly authorized workflow.

## Use the window

Open **Window > Asset Explorer**, search and select a model, then choose its variant. Preparation displays the frozen relative file paths, count and known sizes; omitted sizes remain unknown. Local OBJ preparation follows explicit OBJ → MTL → texture references on a worker. Hosted and Poly Haven variants use declared dependencies, with no model download during review. Refresh variants retries metadata/preparation. Import controls remain blocked when a required file or declaration cannot be resolved.

Enable remote file imports in Provider settings and apply before deliberately importing a remote variant. The setting defaults off and does not disable metadata or thumbnail browsing. **Import into project** authorizes the displayed set only. Progress reports file/count and actual bytes. **Cancel import**, reselection, a new search or window closure cancels work before publication. Once the final main-thread copy/import/provenance section starts, it cannot be canceled and may pause the Editor.

Bundles receive a unique folder below `Assets/ImportedCatalog/`, preserving relative paths. Repeat imports create new folders. Single-file prepared imports preserve the sanitized unique `Name.ext` output. The primary is selected on success. Sources and earlier imports are never overwritten.

## Supported inputs and material boundary

Primaries: OBJ, FBX, PNG, JPG, JPEG, TGA, WAV, MP3, OGG. Only OBJ/FBX models may have image companions (PNG/JPG/JPEG/TGA); OBJ may also have MTL companions. No archives, scripts, Unity packages, prefab/material files, authenticated providers or external plugins are added.

Local discovery stays beneath the selected OBJ's directory and never scans nearby directories for likely matches. Multiple MTLs and shared textures are supported. MTL-relative `..` is normalized only inside that boundary. Quoted filenames, comments, slash styles and explicit supported texture directives/options are parsed; unknown map directives, ambiguous syntax, missing references and unsafe paths fail. FBX dependencies must be declared; there is no arbitrary FBX inference.

Companions import before the model. An exact-path, process-lifetime descriptor outside Assets configures native model import to **Local**, **InPrefab**, **ImportViaMaterialDescription**, including Unity import workers. No whole-project texture search or material-conversion package is used. The imported renderer/material/shader and actual texture object paths are checked before provenance. Duplicate texture stems inside a bundle are conservatively rejected as ambiguous. The authored OBJ/FBX diffuse fixtures have supported URP materials and inspected renders with competing same-name textures present. This does not promise arbitrary PBR conversion or compatibility with every native material layout; unresolved/unsupported binding fails and rolls back.

## Hosted declaration

The self-contained [textured example](../Samples~/HostedCatalog/Dependencies/README.md) complements the unchanged standalone catalog. A download uses this additive shape:

```json
{
  "id": "obj-original",
  "format": "obj",
  "path": "model.obj",
  "url": "files/model.obj",
  "dependencies": [
    { "path": "materials/basic.mtl", "url": "files/basic.mtl" },
    { "path": "textures/diffuse.png", "url": "files/diffuse.png" }
  ]
}
```

Each member can supply nonnegative integer `sizeBytes` and a 32-hex `md5`; Poly Haven uses its object `include` contract and `size`. URL resolution is against the hosted manifest directory; output `path` is independent. Old dependency-free hosted entries remain compatible. Null, string-only legacy, malformed or partially valid dependencies retain a blocking error. Duplicate JSON properties are rejected before normalization. Provider, asset and variant identity construction is unchanged.

## Limits and file protection

- At most **64 files including primary**, **150 MiB aggregate actual bytes** for bundles, **150 MiB per remote file**. Declared sizes cannot bypass actual streaming counters. Single local files retain their existing uncapped-local policy.
- OBJ/MTL lines: **64 KiB UTF-8 bytes**; each MTL: **2 MiB**. JSON **5 MiB** and thumbnails **2 MiB** remain unchanged. These are byte limits, not decoded image memory limits.
- Canonical relative paths reject traversal, rooted/drive/UNC paths, ADS, reserved Windows devices, trailing aliases, case/file-directory collisions, and reparse-point routes at read/write/cleanup boundaries.
- Only HTTPS or loopback HTTP, no credentials or redirects. Native importers still process asset content; URL policy permits different/private HTTPS hosts. The workflow is not a content sandbox.

Local and remote members are snapshotted outside Assets. Staged OBJ references are reparsed against the reviewed set without fetching newly referenced files. Actual SHA-256 is computed for every file and supplied MD5 is verified. Missing, modified or undeclared references fail before publication.

## Provenance and handled recovery

Prepared imports preflight `ProjectSettings/AssetExplorer/imports.json`, preserve prior/unknown fields, and publish its appended record using a flushed same-directory temporary file and atomic replacement. Each job retains existing primary record fields and adds job ID plus per-file relative/output paths, source, actual size, SHA-256 and supplied MD5. Annotations/collections remain separate and untouched.

Handled copy/import/binding/store failures roll back only unchanged owned files, metadata and empty owned folders. Unknown outputs, unrelated edits, links and sharing failures are preserved and residual paths are reported. Staging cleanup failures retain the original failure as well as the cleanup error. If provenance was published but staging cleanup fails, the diagnostic explicitly says publication occurred. Inspect that diagnostic before retrying; preserve unknown files and resolve residuals deliberately.

This is handled-failure compensation with single-writer assumptions, not crash/power-loss recovery or a kernel-atomic transaction with arbitrary concurrent writers/AssetPostprocessors. OS route checks reduce tested link races but cannot make filesystem operations globally atomic.

## API and compatibility

Use `AssetImportService.PrepareAsync`, review `PreparedImport.Plan`, then `StagePreparedAsync` and the existing `CompleteImport` signature. Call settings-reading entries and completion on the Editor thread; pure parsing/HTTP/snapshot work runs off-thread. Pass cancellation and return to the Editor thread before completion.

The legacy `StageAsync` API and optional CLI sample remain standalone-only and reject companion metadata. Their earlier single-file completion path retains its legacy persistence/rollback limitations. The base package compiles and tests without Pipeline; optional CLI sample discovery and minimum Unity 6000.0 compatibility remain separate, unverified gates. Deterministic Poly Haven normalization tests do not establish live endpoint compatibility. No release, push or publication is implied.
