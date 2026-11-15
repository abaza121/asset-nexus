# Asset Nexus verification plan

Status: **not executed in Unity during this session**. No project-authored test suite exists yet. This plan defines meaningful checks for future implementation; the documentation session checks document structure and local links only.

**Subsequent import implementation:** `Package/Tests/Editor/SelectedAssetImportTests.cs` and the Editor test assembly now exist; the workbench manifest includes the package in `testables`. The baseline statements below describe the earlier documentation session. See the [import session record](log-2026-11-14-selected-asset-import.md) for actual execution evidence. With the workbench Editor running and stopped outside Play Mode, run from `NexusWorkbench/`:

```powershell
unity command test run --mode editor --filter-type Assembly --filter Example.AssetExplorer.Editor.Tests --async-tests true --format json
unity command test status --format json
```

Poll status through completion and verify nonzero counts. The reviewable local smoke helper `TestResults/SelectedAssetImportSmoke.cs` exercises local search, selection, two keyboard-submitted imports, AssetDatabase selection and provenance; it cleans up its fixture outputs and restores prior provenance while preserving unrelated records. It leaves a temporary check window for visual inspection; call its `SelectedAssetImportSmoke.Close` entry point afterward. TestResults is local verification output, not package source.

## Setup and test boundaries

Complete the remaining [Delivery D1](DeliveryPlan.md) checks: verify the now-configured sibling package reference, compile it without the optional CLI sample, and record host/package/resolved dependency versions. Use disposable data for destructive/error cases and preserve existing curation files.

Proposed test location: `Package/Tests/Editor/`, with Editor-only assembly `Example.AssetExplorer.Editor.Tests` referencing the production assembly and test framework. Add the package to host `testables` if needed for discovery as a dependency; confirm the actual tests appear. This is consistent with [Unity package test guidance](https://docs.unity.com/en-us/engine/6000.0/manual/packages-list/cus-pkg-development/cus-tests), accessed 2026-11-14. No tests or manifest entries are created by this plan.

Prefer deterministic provider/HTTP/filesystem fixtures. Live Poly Haven availability is an opt-in integration check, not a prerequisite for unit test success. Existing static singletons/current-directory storage may require a small injection seam when adding isolated tests; do not point failure tests at real project annotations.

## Proposed automated coverage

| Area | Meaningful cases | Expected outcome |
|---|---|---|
| Registry/identity | Two hosted URLs with same entry ID; malformed global IDs; missing provider | Distinct global IDs or clear failures; no cross-provider annotation collision |
| Hosted schema | Missing assets, unknown version, duplicate/invalid IDs, relative URLs, missing fields | Defined validation errors; unknown values preserved; explicit partial-entry policy |
| Search | Healthy plus failing provider, canceled request, total cap | Healthy results retained, providerErrors accurate, cancellation not disguised as empty success |
| Local scan | No matches in large tree, unsupported files, inaccessible directories, symlinks | Bounded/responsive policy demonstrated; failures identified; identity changes documented |
| Curation | Round trip all fields/collections, malformed JSON, interrupted replace, repeated writer | Recoverable data and visible errors under the chosen single-writer policy |
| HTTP | Redirect, non-loopback HTTP, credentials, invalid scheme, allowed host policy, slow/chunked bodies | Reject forbidden targets; enforce counted byte limits and cancellation/deadlines |
| Media | Invalid bytes and huge decoded dimensions | Controlled failure and bounded memory; no stale preview attached |
| Import | Unsupported/dependent variants, disabled remote, local missing file, unsafe/symlink destination | Reject before final project mutation under documented policy |
| Provenance | Two copies, hash match, failed record write after copy | Unique outputs with accurate records or explicit recoverable partial job state |
| CLI sample | Separate compilation/discovery, JSON serialization and shared service parity | Intended command names and parseable payloads, no Pipeline requirement in base package |

Some rows target missing hardening rather than describing current behavior. Write failing tests when implementing those requirements, then make the smallest supporting change.

## Batch execution after a test assembly exists

Run from the workspace root with the workbench closed in other Editor processes. This example assumes the normal Hub installation path; verify it on the actual machine. The assembly name below is the proposed test assembly, which does not exist at baseline.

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
6. Reject archives, scripts, dependency-marked variants, `.prefab`, `.mat`, and unsupported `.hdr`/`.exr` variants without pretending a complete model/material was imported.
7. Exercise rapid selection, search cancellation, delayed preview/window closure, repeated opening, long text, keyboard traversal, both Editor themes, and display scaling. Inspect Console and object/memory lifetime.
8. After resolving the [CLI mismatch](Research-06-UnityCLI.md), import the optional sample in a separate baseline, discover commands, search/inspect, and test an authorized fixture import. Check its output against UI results.
9. Enter Play mode and verify the Editor-only assembly introduces no player dependency. Test a clean Unity 6000.0 install before claiming the package minimum.

## Evidence required

Record date, exact Editor/Pipeline/CLI versions, resolved Newtonsoft version, fixture IDs, commands, test counts, result/log locations, manual outcomes, failures, and unresolved limitations. For NFR-04 use the 20-run/10,000-file benchmark in [UX research](Research-04-ExplorerUXAndPerformance.md) and record hardware/storage plus cold/warm conditions. Do not substitute network latency for local-search timing or claim an unmeasured performance result.
