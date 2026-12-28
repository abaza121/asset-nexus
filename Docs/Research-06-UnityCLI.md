# Research 06: Unity CLI integration and verification

> Renamed on 2026-12-23: this record keeps the names used when it was written. The package is now `com.sahara.asset-nexus`, the namespace `Sahara.AssetNexus` and the CLI group `asset_nexus`. See the [release migration record](log-2026-12-23-f2-release-decisions-and-migration.md).

Researched/accessed 2026-11-14. Execution evidence updated 2026-12-17. Question: can the optional sample be treated as compatible with the workbench's Pipeline 1.0.0?

## External evidence and version conflict

Unity documents grouped commands and naming conventions for Pipeline 0.9.0-exp.1 and later. The current command-definition page shows `group` plus `description` with an inferred name. [Naming conventions](https://docs.unity.com/en-us/unity-cli/command-name-conventions), [command definitions](https://docs.unity.com/en-us/unity-cli/command-name-conventions/define-command).

**The installed source differs from that example.** The workbench lockfile resolves Pipeline 1.0.0. Its cached `Runtime/Attributes/CliCommandAttribute.cs` declares constructors `(group, name, description)`, `(name, description)`, and `(description)`; `name` is not optional in the constructor accepting `group`. Its `MainThreadRequired`, `Tags`, and `Effect` properties exist, as does `CliArgAttribute.Required` in the adjacent source file. The cache path is `NexusWorkbench/Library/PackageCache/com.unity.pipeline@178b93997022/Runtime/Attributes/` (cache fingerprint `178b93997022dac70383e98be82e92f4cd42de6b`); it is version evidence, not a file to edit.

The original 2026-11-14 static review identified that the sample used `[CliCommand(group: ..., description: ...)]`, which has no matching constructor/property in the resolved API. That mismatch is now fixed in the local [sample](../Package/Samples~/UnityCLI/Editor/AssetExplorerCliCommands.cs) and verified by compilation and discovery below.

## Recommendation and implemented sample

Keep the sample optional and the base assembly free of Pipeline references. The sample now:

- Uses `Example.AssetExplorer` and `[CliCommand("asset_explorer", "search" | "inspect" | "import_asset", "...")]`, preserving the `asset_explorer` group and command names.
- Declares `MainThreadRequired = true`; marks `search`/`inspect` with `Effect = CommandEffect.ReadOnly` and `import_asset` with `Effect = CommandEffect.Destructive`. `Tags` are browse metadata, not an authorization mechanism, so `import_asset` does not rely on a `"destructive"` tag.
- Imports through the shared `AssetImportService` prepared-bundle flow: `PrepareAsync` -> `GetPreparedImportBlockReason` -> `StagePreparedAsync` -> `CompleteImport`. It throws on `DependencyError`, on declared-dependency variants without resolved companions (`GetImportBlockReason`), and on prepared-plan blocks (including disabled remote imports). It does not add unattended imports, new authorization, or annotation writes. `CompleteImport` remains on the CLI Editor main thread.
- Still recreates providers per call, uses a total search limit of 30, returns serialized JSON strings, and blocks synchronously on the Editor main thread. It lacks annotation-write commands, async job progress, and import rollback.

## Executed verification (2026-12-17)

Environment: Windows; Unity Editor `6000.6.0f1` (`f7f8ed4d1e24`); Unity CLI `1.0.0`; installed `com.unity.pipeline` `1.0.0` (registry source, cache `178b93997022`); package `com.example.asset-explorer` `0.1.0`; resolved `com.unity.nuget.newtonsoft-json` `3.2.2` (package dependency requests `3.2.1`).

The optional sample was copied temporarily to `NexusWorkbench/Assets/Editor/AssetExplorerCliCommands.cs` for the live host check. The host manifest and base package assembly were not changed for Pipeline; the temporary assets and settings/provenance edits from the fixture run were removed/restored afterward.

### Live workbench compile, discovery, and command execution

1. Launched the host with `unity open "C:\Unity Projects\asset-nexus\NexusWorkbench" --until-ready --timeout 300 --json`: ready in 25 seconds (PID 55464, Pipeline port 7800). `NexusWorkbench/Logs/Editor.log` records script compilation succeeded (12.037 s compile time, one domain reload).
2. `unity command --project-path "C:\Unity Projects\asset-nexus\NexusWorkbench" script recompile --format json` -> `{"status":"up_to_date"}`; `script recompile_status --format json` -> `{"status":"up_to_date","failed":false,"errors":[],"compilationFailed":false}`. `unity recompile --project-path "C:\Unity Projects\asset-nexus\NexusWorkbench" --format json` also reported `success: true`, `failed: false`, 0 errors, 0 warnings.
3. Discovery (`unity command --project-path ... --query asset_explorer --format json`, artifact `TestResults/t05-cli-discovery.json`) listed exactly three commands from `Assembly-CSharp-Editor`:

   | Command | Parameters | `mainThreadRequired` | `readOnly` | `destructive` | `idempotent` |
   |---|---|---|---|---|---|
   | `asset_explorer search` | `query:String` required | true | true | false | true |
   | `asset_explorer inspect` | `id:String` required | true | true | false | true |
   | `asset_explorer import_asset` | `id:String`, `variant:String` required | true | false | true | false |

4. `unity command --project-path ... asset_explorer search --query crate --format json` (artifact `TestResults/t05-cli-search-crate.json`) returned a JSON-encoded result string; parsing the CLI envelope's string and parsing that payload again yields an object with `assets` count 16 (the temporary local `crate` fixture plus 15 Poly Haven results) and `providerErrors: {}`. `--result-only` still emitted the result as a quoted JSON string.
5. `unity command --project-path ... asset_explorer inspect --id "local:fa4072a4abc024d325ab" --format json` (artifact `TestResults/t05-cli-inspect-local.json`) returned the assembled asset and `original` variant plus annotations.
6. Authorized local fixture import: copied `Package/Samples~/HostedCatalog/files/demo_crate.obj` to the temporary `Assets/__CliFixture/crate.obj`, then ran `unity command --project-path ... asset_explorer import_asset --id "local:fa4072a4abc024d325ab" --variant original --format json` (artifact `TestResults/t05-cli-import-local.json`). Result: `importedPath: Assets/ImportedCatalog/crate.obj`, `variantId: original`, `sha256: b34c383582c67ae57e88ae0e76b89150b235007fa17d41c01c174b790545d939`. The imported file/meta were deleted and `ProjectSettings/AssetExplorer/imports.json` and `AssetExplorerSettings.asset` restored from backup; `git status` showed no host `Assets`/`ProjectSettings` changes.

The live import exercised the standalone local path. The remote-disabled rejection, unresolved-dependency rejection, and prepared-bundle fixture paths were verified by source review against `AssetImportService` and the existing package tests, not separately toggled through the CLI in this run.

### Pipeline-free disposable host

A clean host was created at `TestResults/T05PipelineFreeHost` with no `com.unity.pipeline` dependency and `Packages/manifest.json` containing only `com.example.asset-explorer` (`file:C:/Unity Projects/asset-nexus/Package`), built-in `com.unity.test-framework` `1.8.0`, and `testables: ["com.example.asset-explorer"]`. Its lockfile resolved only `com.example.asset-explorer` (file), `com.unity.nuget.newtonsoft-json` `3.2.2`, `com.unity.test-framework` `1.8.0`, `com.unity.ext.nunit` `2.1.0`, and built-in `imgui`/`jsonserialize` modules; no Pipeline package was registered.

Executed (omit `-quit`):

```powershell
& 'C:\Program Files\Unity\Hub\Editor\6000.6.0f1\Editor\Unity.exe' `
  -batchmode `
  -projectPath 'C:\Unity Projects\asset-nexus\TestResults\T05PipelineFreeHost' `
  -runTests -testPlatform EditMode `
  -assemblyNames Example.AssetExplorer.Editor.Tests `
  -testResults 'C:\Unity Projects\asset-nexus\TestResults\t05-pipeline-free-tests.xml' `
  -logFile 'C:\Unity Projects\asset-nexus\TestResults\t05-pipeline-free-tests.log'
```

Result: exit code 0; `Example.AssetExplorer.Editor` and `Example.AssetExplorer.Editor.Tests` compiled; `Example.AssetExplorer.Editor.Tests.dll` ran 204 tests with 204 passed, 0 failed, 0 skipped, 0 inconclusive (79.98 s). Evidence: `TestResults/t05-pipeline-free-tests.xml` and `.log`. The base package compiles and tests without Pipeline; the optional sample is not part of the base assembly (and was not present in this host).

## Remaining limitations and verification scope

- `search`/`inspect`/`import_asset` return serialized JSON strings; the CLI wraps them as JSON strings (double-encoded payloads), so consumers must parse the outer envelope and the result string. The sample could return a structured object in a later change.
- Synchronous `.GetAwaiter().GetResult()` calls block the Editor main thread for network/import work; there is no async job, progress reporting, or cancellation in the sample.
- The sample still has no annotation-write command, import rollback, or unattended-import support; those remain out of scope until reliability concerns are addressed.
- The base test assembly remains Pipeline-free. No dedicated Pipeline CLI test was added to `Package/Tests/Editor` because referencing Pipeline there would break the Pipeline-free test host; live CLI verification remains a host-import smoke check.
- The `Package/Samples~/UnityCLI` sample has no `.meta` file because it is an optional sample outside the host's `Assets` tree; none was created for the package.
- Unity's API surface was verified against the installed cache and runtime in the workbench; this does not establish compatibility with other Pipeline versions or older Unity Editors.

Relates to FR-09, NFR-01/02, Delivery D1/D6 and [Testing](Testing.md). The published/installed API discrepancy is resolved for the verified Pipeline 1.0.0/Unity 6000.6.0f1 combination; other versions remain unverified.
