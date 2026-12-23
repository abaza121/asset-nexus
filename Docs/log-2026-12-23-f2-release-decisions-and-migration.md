# Release decisions and identity migration (2026-12-23)

User decisions applied by F2: package ID `com.sahara.asset-nexus`, public name **Asset Nexus**, MIT license, first release for Windows only (tested on Windows 11). No commit or publication was performed by the worker.

## Identifier inventory

| Item | Before | After / kept |
|---|---|---|
| Package ID | `com.example.asset-explorer` | `com.sahara.asset-nexus` |
| Display name | Asset Explorer MVP | Asset Nexus |
| Editor assembly | `Example.AssetExplorer.Editor` | `Sahara.AssetNexus.Editor` |
| Test assembly | `Example.AssetExplorer.Editor.Tests` | `Sahara.AssetNexus.Editor.Tests` |
| Namespaces | `Example.AssetExplorer`, `Example.AssetExplorer.Tests` | `Sahara.AssetNexus`, `Sahara.AssetNexus.Tests` |
| Sample CLI | namespace `Example.AssetExplorer`, group `asset_explorer` | namespace `Sahara.AssetNexus`, group `asset_nexus`; commands `search`, `inspect`, `import_asset` |
| Window type/file | `Example.AssetExplorer.AssetExplorerWindow` | `Sahara.AssetNexus.AssetExplorerWindow` (class/file name kept) |
| Menu path / title | Window/Asset Explorer; title Asset Explorer | Window/Asset Nexus; title Asset Nexus |
| Settings singleton | `ExplorerSettings` | class/file name kept; full type now `Sahara.AssetNexus.ExplorerSettings` |
| Settings file | `ProjectSettings/AssetExplorerSettings.asset` | **kept unchanged** |
| Project/Library folders | `ProjectSettings/AssetExplorer/`, `Library/AssetExplorer/` | **kept unchanged** |
| Annotation/provenance formats | JSON fields and paths | **kept unchanged** |
| Provider IDs | `local`, `polyhaven`, `hosted-<hash>` | **kept unchanged** |
| User-Agent | `ExampleUnityAssetExplorer/0.1 (+asset catalog browser)` | `AssetNexus/0.1` |
| EditorPrefs / SessionState | none in package | none |
| Sample display names | Hosted Catalog Example; Unity CLI Commands (Optional) | **kept unchanged** |
| Serialized type names | settings `m_Script` GUID `af72939976b8b394abb453086d0a7289`, `m_EditorClassIdentifier: Example.AssetExplorer.Editor::Example.AssetExplorer.ExplorerSettings` | GUID kept; old `m_EditorClassIdentifier` still loads by GUID |
| Reflection in tests | method/field names on `AssetExplorerWindow` | names kept; assembly/type namespace updated |

The optional CLI sample has no package asmdef and compiles into `Assembly-CSharp-Editor` when imported, as before. An experimental sample asmdef was removed because Pipeline attributes live in additional Pipeline assemblies; keeping the sample assembly-less avoids extra Pipeline references and preserves discovery.

## Renames and files

- `Package/package.json`: name, displayName, license MIT, description; version remains `0.1.0`.
- `Package/Editor/Sahara.AssetNexus.Editor.asmdef` and its `.meta` (git mv from `Example.AssetExplorer.Editor`; GUID `735c3e0de639c6c48aee513c7176cc8f` kept).
- `Package/Tests/Editor/Sahara.AssetNexus.Editor.Tests.asmdef` and its `.meta` (git mv; GUID `9df57c4e5d21c2a4fa21db2cc569a31c` kept).
- All C# namespaces updated; `InternalsVisibleTo` now names `Sahara.AssetNexus.Editor.Tests`.
- `NexusWorkbench/Packages/manifest.json` uses `com.sahara.asset-nexus` with `file:../../Package`; Unity wrote the matching `packages-lock.json` key.
- Added root `LICENSE` and `Package/LICENSE.md` (MIT, `Copyright (c) 2026 abaza121`); Unity created `Package/LICENSE.md.meta`.
- Added `Package/Third Party Notices.md` (+ Unity-created `.meta`). All bundled sample/test models, textures and generated fixtures are self-authored/CC0-1.0 per their READMEs; no third-party code is vendored. Newtonsoft JSON is a UPM dependency, not vendored. Repository `Docs/images` GIFs are app recordings; the logo file's origin is not recorded in repository metadata (reported as unknown, not guessed).
- Added `Package/Tests/Editor/Fixtures/legacy/` old-format settings/annotations/imports fixtures and `LegacyDataCompatibilityTests.cs`.

## Data compatibility proof

A disposable project copy with a short temp path used the old package code from commit `c5ced50` in batch mode to write settings, annotations, collections and provenance, then switched to the new package/manifest and batch mode loaded and saved them.

- **Settings:** old values (LocalFolder, HostedManifestUrl, AllowRemoteImports, BlenderExecutablePath) loaded in `ExplorerSettings.instance`. After changing one field and calling `Persist()`, all old values remained correct and the changed field saved. The file kept its `m_Script` GUID and old `m_EditorClassIdentifier` line; Unity loaded by GUID with no missing-script error and the values round-tripped.
- **Annotations/collections:** old annotation (favorite, approved status, tags, comment and custom metadata) and two collections loaded; adding a tag and third collection then saving and reloading preserved all old and new values with no `.corrupt` file.
- **Provenance:** old record loaded unchanged; appending a new record preserved the old record fields and SHA-256 and added the new record.
- **Editor layout:** a saved layout containing the window was produced and rewritten with the old class identifier (`Example.AssetExplorer.Editor::Example.AssetExplorer.AssetExplorerWindow`) to represent a pre-rename layout. Loading it in the new version returned success and reopened one visible Asset Nexus window (`Sahara.AssetNexus.AssetExplorerWindow`) without a missing-script error, because the script GUID was preserved.
- **Regression tests:** `LegacyDataCompatibilityTests` 3/3 passed (old JSON fixtures load/save; settings field names/path kept).

## Verification

- Full EditMode from a short-path copy without the optional sample: **331/331 passed**, 0 failed/skipped/inconclusive, 203.3 s, 0 `.meta` errors.
- Optional CLI sample in a separate short-path copy compiled cleanly (`Assembly-CSharp-Editor`); batch-mode `CommandRegistry.DiscoverCommands()` discovered `asset_nexus search`, `asset_nexus inspect`, `asset_nexus import_asset`. Base copy without sample compiled and passed tests.
- Real-window check with no injected fields on a visible short-path copy after batch compile: menu `Window > Asset Nexus` opened title `Asset Nexus`; Provider settings applied to a disposable local folder; search found `alpha`, `beta`, `gamma`; single import `alpha.obj` succeeded; batch import of `beta.obj` + `gamma.obj` succeeded (`Imported 2, failed 0`); annotation saved favorite, tags `realcheck, alpha`, status `approved`, metadata `source=realwindow` and comment; window closed and reopened from the menu and all annotation controls/records matched; 3 new provenance records with 3 unique paths and matching SHA-256 verified. Settings, annotations and imports were restored; imported files were removed. The visible Editor was closed and the copy removed.
- Markdown relative link check and `git diff --check` were clean before handoff.

## Upgrade steps for existing projects

Change the dependency key and `testables` entry from `com.example.asset-explorer` to `com.sahara.asset-nexus` with the same `file:` path, let Unity resolve/recompile, and reopen `Window > Asset Nexus`. Keep the existing project data files unchanged; they load without conversion. If a saved Editor layout still shows the old window tab, reopen the window or reset that layout.
