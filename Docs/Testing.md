# Asset Nexus verification plan

Current import verification: the authored Editor assembly and deterministic filesystem/loopback fixtures exist in `Package/Tests/Editor/`. The workbench includes the package in `testables`. See the [dependency-import execution record](log-2026-11-15-dependency-imports.md) for final counts and artifacts. Historical documentation-only baseline results do not satisfy these gates.

From `NexusWorkbench/`, outside Play Mode:

```powershell
unity command editor set_auto_tick --enabled true --persist false --format json
unity command script recompile --format json
unity command script recompile_status --format json
unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json
unity command test status --format json
```

Poll compile and test status to completion; require a nonzero count with no unexplained failures/skips. Restore temporary auto-tick state afterward. Installed Pipeline 1.0.0 uses `--enabled`, despite older skill examples using `--enable`. A compile request or process exit is not a successful test result.

The reviewable `TestResults/LocalBundleWindowSmoke.cs` entries `Run` and `HostedRun` exercise actual search/selection, reviewed sets, remote opt-in, two keyboard imports, native texture paths and all provenance hashes. `SampleBundleWindowSmoke.HostedRun` serves the final distributed sample. Each uses a private destination/store, cleans owned fixtures and restores selection/remote settings in memory. They leave a check window for appearance inspection; call their `Close` entry afterward. `ThemeCheck` changes the Editor skin for approved appearance checks; restore the original skin. These local helpers and raw results are verification artifacts, not shipped package dependencies.

Focused suites include `ImportPlanTests`, `ObjDependencyResolverTests`, `BundleStagingTests`, `ImportRecordStoreTests`, `BundleCommitTests`, `BundleMaterialBindingTests`, `LocalBundleWorkflowTests`, `PolyHavenDependencyTests`, `HostedDependencyTests`, `BundleWindowLifecycleTests`, `DependencyImportSafetyTests` and the retained `SelectedAssetImportTests`. Use `--filter <fixture>` with the same async/poll sequence. Real byte-limit cases allocate/transfer up to 150 MiB; allow about 90 seconds for a full run. Native URP checks render and assert the basic surface, as well as inspecting texture objects.

## Setup and test boundaries

Complete the remaining [Delivery D1](DeliveryPlan.md) checks: verify the now-configured sibling package reference, compile it without the optional CLI sample, and record host/package/resolved dependency versions. Use disposable data for destructive/error cases and preserve existing curation files.

Authored test location: `Package/Tests/Editor/`, with Editor-only assembly `Example.AssetExplorer.Editor.Tests` referencing the production assembly and test framework. Keep the package in host `testables` for discovery as a dependency; confirm the actual tests appear. This is consistent with [Unity package test guidance](https://docs.unity.com/en-us/engine/6000.0/manual/packages-list/cus-pkg-development/cus-tests), accessed 2026-11-14. The test assembly is Editor-only and does not require Pipeline.

Prefer deterministic provider/HTTP/filesystem fixtures. Live Poly Haven availability is an opt-in integration check, not a prerequisite for unit test success. Existing static singletons/current-directory storage may require a small injection seam when adding isolated tests; do not point failure tests at real project annotations.

## Broader delivery coverage (some still proposed)

| Area | Meaningful cases | Expected outcome |
|---|---|---|
| Registry/identity | Two hosted URLs with same entry ID; malformed global IDs; missing provider | Distinct global IDs or clear failures; no cross-provider annotation collision |
| Hosted schema | Missing assets, unknown version, duplicate/invalid IDs, relative URLs, missing fields | Defined validation errors; unknown values preserved; explicit partial-entry policy |
| Search | Healthy plus failing provider, canceled request, total cap | Healthy results retained, providerErrors accurate, cancellation not disguised as empty success |
| Local scan | No matches in large tree, unsupported files, inaccessible directories, symlinks | Bounded/responsive policy demonstrated; failures identified; identity changes documented |
| Curation | Round trip all fields/collections, malformed JSON, interrupted replace, repeated writer | Recoverable data and visible errors under the chosen single-writer policy |
| HTTP | Redirect, non-loopback HTTP, credentials, invalid scheme, allowed host policy, slow/chunked bodies | Reject forbidden targets; enforce counted byte limits and cancellation/deadlines |
| Media | Invalid bytes and huge decoded dimensions | Controlled failure and bounded memory; no stale preview attached |
| Import | Unsupported/unresolved variants, disabled remote, local missing file, unsafe/symlink destination | Reject before final project mutation under documented policy |
| Provenance | Two copies, hash match, failed record write after copy | Unique outputs with accurate records or explicit recoverable partial job state |
| CLI sample | Separate compilation/discovery, JSON serialization and shared service parity | Intended command names and parseable payloads, no Pipeline requirement in base package |

Some rows target missing hardening rather than describing current behavior. Write failing tests when implementing those requirements, then make the smallest supporting change.

## Batch execution

Run from the workspace root with the workbench closed in other Editor processes. This example assumes the normal Hub installation path; verify it on the actual machine. The assembly name below is the authored test assembly. Use a separate disposable host if the workbench is open; do not run two Editors on the same project.

```powershell
$unityEditor = 'C:\Program Files\Unity\Hub\Editor\6000.6.0f1\Editor\Unity.exe'
if (-not (Test-Path -LiteralPath $unityEditor)) { throw 'Locate the installed Unity Editor executable first.' }
$workbenchPath = Join-Path (Get-Location) 'NexusWorkbench'
$resultsDirectory = Join-Path (Get-Location) 'TestResults'
New-Item -ItemType Directory -Path $resultsDirectory -Force | Out-Null
& $unityEditor -batchmode -projectPath $workbenchPath -runTests -testPlatform EditMode -assemblyNames Example.AssetExplorer.Editor.Tests -testResults (Join-Path $resultsDirectory 'editmode.xml') -logFile (Join-Path $resultsDirectory 'editmode.log')
```

The invocation follows [Unity batch test guidance](https://docs.unity3d.com/6000.6/Documentation/Manual/test-framework/run-tests-from-command-line.html), accessed 2026-11-14, and was cross-checked against cached Test Framework 1.8.0 option parsing. Omit `-quit`: the inspected SettingsBuilder explicitly warns it prevents command-line test execution. Inspect logs and result XML, assert that the intended assembly ran with a nonzero test count, and record failures/skips. A process exit alone or zero tests does not satisfy a gate. Keep generated results out of a future source distribution.

## Manual end-to-end acceptance

1. Compile without sample; open `Window > Asset Explorer`; search a supported fixture under host Assets and inspect its ID, unknown license, and preview.
2. Serve the provided HostedCatalog layout via HTTPS or loopback HTTP; configure two independent catalog URLs. Search `crate`; confirm separate provider IDs and relative PNG/OBJ paths. The bundled OBJ is 245 bytes.
3. Make one provider fail; verify successful results plus its error. Test offline local-only selection as well as all-provider behavior.
4. Explicitly save favorite/tags/review state/custom metadata; add comment/collection; restart Unity and verify all fields. Confirm filtering is limited to fetched results.
5. With a deliberately selected fixture and authorization to import, first test the remote-disabled rejection, then enable remote imports and import `obj-original` twice. Verify unique outputs and both provenance records, including SHA-256.
6. Import the structured textured dependency sample twice and inspect its material/texture object paths and per-file hashes. Reject archives, scripts, unresolved dependency variants, `.prefab`, `.mat`, and unsupported `.hdr`/`.exr` variants without pretending a complete model/material was imported.
7. Exercise rapid selection, search cancellation, delayed preview/window closure, repeated opening, long text, keyboard traversal, both Editor themes, and display scaling. Inspect Console and object/memory lifetime.
8. After resolving the [CLI mismatch](Research-06-UnityCLI.md), import the optional sample in a separate baseline, discover commands, search/inspect, and test an authorized fixture import. Check its output against UI results.
9. Enter Play mode and verify the Editor-only assembly introduces no player dependency. Test a clean Unity 6000.0 install before claiming the package minimum.

## Evidence required

Record date, exact Editor/Pipeline/CLI versions, resolved Newtonsoft version, fixture IDs, commands, test counts, result/log locations, manual outcomes, failures, and unresolved limitations. For NFR-04 use the 20-run/10,000-file benchmark in [UX research](Research-04-ExplorerUXAndPerformance.md) and record hardware/storage plus cold/warm conditions. Do not substitute network latency for local-search timing or claim an unmeasured performance result.
