# Implementation Plan: `.blend` Model Support and Correct Unity Export

Date: 2026-12-18. Status: implemented and verified 2026-12-18 (B01–B11; evidence in [todo.md](todo.md), `TestResults/worker-a-blender-report.md`, `TestResults/c03-server-admin-blend/report.md`, and `TestResults/b11-live-blend/report.md`). Remaining unverified scope/open gates are recorded there.

Trigger: user request on 2026-12-18 to support `.blend` models alongside OBJ/FBX and export them correctly into Unity when imported through Asset Explorer. This plan supersedes the previous `tasks/plan.md`/`tasks/todo.md` at the user's explicit direction.

## Overview

Add `.blend` as a first-class model format without relying on Unity's implicit `.blend` importer. During an authorized prepared import, Asset Explorer runs a tightly controlled local Blender CLI conversion that converts the staged `.blend` into a Unity-compatible FBX plus extracted texture companions, validates the generated file set, and reuses the existing prepared bundle commit/binding/provenance/rollback path. Local `.blend` files may declare explicit external image references within the `.blend` directory; hosted/uploaded `.blend` bundles use declared image companions; packed textures are extracted. The Rust server and Admin UI browse/upload/store `.blend` bundles and expose structured companion declarations, while browser preview shows an explicit non-3D placeholder instead of parsing `.blend`. The original `.blend` remains the canonical source in the server/library (or local folder) after import so it can be edited later: conversion reads only a staged copy, never replaces or deletes the source `.blend`, and the original stays downloadable via `/files/{id}.blend` (uploads) or from its library path (scans).

## Architecture Decisions

1. **Convert `.blend` to FBX with an installed Blender CLI; do not use Unity's built-in `.blend` import.** Unity's documented `.blend` handling requires Blender installed and does not assign textures/diffuse automatically. Asset Explorer owns a versioned export profile so geometry transforms, materials, and textures are deterministic and fail closed. The original `.blend` is never copied into `Assets/`, avoiding duplicate native imports and opaque material results. Window and optional CLI continue to share the prepared import API; legacy unprepared `StageAsync` rejects `.blend`.
2. **Run conversion inside the existing prepared bundle lifecycle.** Staging snapshots reviewed source files (`.blend` + declared image companions) outside `Assets`; conversion runs off the main thread in an owned temporary job; only validated generated FBX/texture files enter the main-thread `BundleCommitter` critical section. Existing budgets (64 files, 150 MiB aggregate), canonical path policy, unique output folders, ownership receipts, rollback, and provenance append/preflight semantics are preserved.
3. **Ship a pinned export profile and conversion manifest.** A versioned `blend_export.py` helper opens the staged file read-only with `--background --factory-startup --disable-autoexec` and isolated Blender config/scripts/data directories, exports model geometry/materials to a controlled FBX layout (Unity-oriented axes/units/scale, applied modifiers, UVs/normals, no cameras/lights), extracts referenced images to controlled safe basenames, and writes `conversion.json` (Blender version, profile/script hash, material role mapping, output inventory). Output inventory, file signatures, canonical paths, symlinks, count, and actual bytes are validated before commit.
4. **Explicit texture/dependency policy.** Packed images inside `.blend` are extracted. For local `.blend` files, a read-only inspect helper resolves only explicit image references inside the `.blend` directory (root-contained, canonical, non-reparse, bounded; missing/escaping/unsupported references fail). Hosted and uploaded `.blend` variants never scan local folders; they use declared image companions only, matched by safe relative path/basename with ambiguity rejected. External linked `.blend` libraries, scripts, and unsupported data fail closed with actionable messages.
5. **Never run untrusted content as an unsandboxed host shell.** Blender is invoked as a separate executable with `ArgumentList` (no shell string concatenation), strict timeouts, cancellation that terminates the process tree, bounded stdout/stderr, and an isolated working directory. Embedded `.blend` scripts/drivers are not auto-executed. As with Unity native importers, Blender is a native third-party processor; this is a risk-reduction boundary, not a kernel sandbox.
6. **Additive provenance only.** `ImportRecord`/`ImportFileRecord` keep existing fields and JSON compatibility. Converted imports add an optional conversion record containing source `.blend` relative path/SHA-256, Blender version, exporter profile/script SHA-256, and output mapping; each imported output (FBX/textures) keeps per-file relative path, asset path, size, SHA-256, and supplied MD5. `GlobalId`/`VariantId`/identity rules are unchanged.
7. **Rust server and Admin keep original `.blend` files as editable canonical assets without server-side conversion.** `.blend` is indexed as a model; uploads allow `.blend` primary with image companions (`png/jpg/jpeg/tga` only; no MTL). Uploaded originals remain stored as `uploads/{id}.blend` and downloadable via `GET/HEAD /files/{id}.blend`; scanned originals stay untouched at their indexed library path; no server operation replaces them with converted FBX or removes the `.blend` extension, so users can download/edit/re-upload or rescan them. `/catalog.json` emits structured dependencies for uploaded `.blend` bundles with stored companions; scanned/uploaded `.blend` without companions omits dependencies because Unity conversion validates self-containment at import time, while scanned unresolved FBX/ambiguous OBJ behavior remains unchanged (`unverified-companions`). Admin shows an explicit browser placeholder and original-file access; no client-side `.blend` parser or arbitrary network fetch is added.
8. **Deterministic tests plus explicit real-Blender verification.** Unit tests use injectable process/runner seams and fake runners for policy, failure, timeout, cancellation, commit/rollback behavior. Real Blender conversion is exercised through committed `.blend` fixtures and an opt-in/live checkpoint with exact Blender executable/version/script hash/evidence recorded; a skipped or zero-test run never counts as validation.

## Dependency Graph

```mermaid
flowchart TD
    B01[B01 Blender toolchain & settings] --> B02[B02 .blend catalog/plan acceptance]
    B02 --> C01[Checkpoint C01: Planning & toolchain]
    B02 --> B03[B03 Local .blend reference discovery]
    B01 --> B04[B04 Export script & fixture]
    B03 --> B05[B05 Conversion orchestration]
    B04 --> B05
    B05 --> B06[B06 Pipeline integration, provenance & rollback]
    B06 --> B07[B07 Material map binding & render verification]
    B07 --> C02[Checkpoint C02: Local .blend end-to-end]
    B08[B08 Rust server .blend support] --> B09[B09 API contract & Admin upload]
    B09 --> B10[B10 Admin viewer placeholder & capture safety]
    B10 --> C03[Checkpoint C03: Server/Admin support]
    C02 --> B11[B11 Live verification & docs closure]
    C03 --> B11
    B11 --> C04[Checkpoint C04: Final acceptance]
```

## Task List

Authoritative checkboxes, verification evidence, dependencies, and file lists live in [todo.md](todo.md).

### Phase 1: Blender Toolchain & `.blend` Planning
- [x] B01: Blender toolchain locator, settings/UI, and safe process execution
- [x] B02: Accept `.blend` in Unity catalog/planning and block unprepared/raw `.blend` imports
- [x] Checkpoint C01: Toolchain and planning gates pass

### Phase 2: Local `.blend` Discovery, Conversion & Unity Import
- [x] B03: Local `.blend` explicit reference discovery (`blend_inspect.py`)
- [x] B04: Versioned Unity-FBX export script, fixtures, and real-Blender profile check
- [x] B05: Conversion orchestration and staged output validation
- [x] B06: Integrate conversion into prepared import, commit, provenance, and rollback
- [x] B07: Material/texture map binding and URP render/orientation verification
- [x] Checkpoint C02: Local `.blend` end-to-end import and full Unity assembly pass

### Phase 3: Rust Server & Admin Support
- [x] B08: Rust server `.blend` scan, upload, companion storage, and catalog policy
- [x] B09: OpenAPI contract sync and Admin Add asset `.blend` upload UI/e2e
- [x] B10: Admin viewer `.blend` placeholder and capture safety
- [x] Checkpoint C03: Rust/Admin gates and e2e pass

### Phase 4: Verification & Documentation Closure
- [x] B11: Live `.blend` verification (local + hosted/Rust), documentation, and evidence closure
- [x] Checkpoint C04: Final acceptance and handoff

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Embedded `.blend` scripts/drivers execute Python or read external linked files | High | `--background --factory-startup --disable-autoexec`, isolated temp config/scripts/data dirs, no shell, strict timeout/cancel; reject external libraries and unlisted/missing image references; document native-process trust boundary. |
| Raw `.blend` reaches `Assets/` and Unity's implicit importer creates duplicate/untextured models | High | Never copy `.blend` into `Assets/`; reject `.blend` in legacy unprepared `StageAsync`; commit only validated converted FBX/textures; tests assert no raw copy exists. |
| Exported FBX has wrong axis/unit/scale, missing UVs/normals, or unbound materials/textures | High | Versioned export profile/manifest; fixture with known orientation/scale; URP render + actual `Texture2D`/material assertions; fail closed and roll back on unsupported/missing/ambiguous maps. |
| External textures missing in staging temp directory or silently untextured | High | Local explicit reference discovery preserves relative layout in staging; hosted/uploaded use declared companions; packed images extracted; missing/escaping/symlink/ambiguous refs fail before publication. |
| Blender missing, unsupported, hangs, or is cancelled | Medium | Settings path + auto-detect + version validation; block reason before downloads/staging; bounded output, timeout, process-tree kill; fake-runner tests plus explicit real-Blender checkpoint evidence. |
| Generated outputs exceed 64-file/150 MiB budgets or produce links/extra files | Medium | Validate manifest and actual output inventory/types/signatures/symlinks/size before commit; reject oversize output; clean conversion job while preserving original failure diagnostics. |
| Provenance/rollback regression for existing OBJ/FBX imports | Medium | Additive optional conversion record only; preserve existing fields/JSON; existing `ImportRecordStore`, `BundleCommitTests`, `HostedFbxBundleTests`, `BundleMaterialBindingTests` must pass; conversion outputs included in ownership receipts. |
| Server omitting dependencies for `.blend` weakens unresolved blocking | Medium | Restrict omission to `.blend` where conversion enforces self-containment/extractions; uploaded `.blend` bundles with companions emit structured dependencies; scanned FBX/ambiguous OBJ stay `unverified-companions`; tests assert unchanged policies. |
| Admin `.blend` upload/viewer/capture crashes or attempts client parsing/network access | Low/Med | Uploader validation aligned with server (images only for `.blend`), viewer neutral placeholder, capture clean rejection, safety/e2e tests ensuring no arbitrary requests. |

## Open Questions

- Confirm texture policy: local `.blend` resolves explicit external image references only within its own directory via inspect pass; hosted/uploaded `.blend` requires declared image companions; packed images are extracted. Alternatively require all `.blend` files to pack textures before import.
- Which Blender versions should be officially supported/tested? Proposed baseline: Blender 4.2+ through installed 5.0/5.2 versions, with exact executed versions recorded; confirm whether older versions or macOS/Linux hosts are required.
- Should static mesh + static PBR materials be the verified V1 contract, with armatures/skinned meshes/animations exported but explicitly unverified, or must rig/animation parity be in scope now?
- Confirm original `.blend` should not be copied into the Unity project (only source/provenance hash retained) because the editable original stays in the server/local library; alternatively add an optional project-side original copy outside `Assets/ImportedCatalog`.
- Confirm PBR fidelity: base color + normal + metallic/smoothness packing to URP/Lit, or base color/normal only with roughness/metallic extraction recorded but deferred.
