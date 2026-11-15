# Selected-asset import implementation: 2026-11-14

## Authorized scope and decision

The user requested importing a selected asset into the Unity project. The baseline already contained an import service and a button below all curation controls, plus a manual variant lookup. This slice makes the selected-asset journey visible and usable using those shared services. It does not add dependency resolution or archive extraction. The two historical implementation plans remain unchanged and aligned.

## Intentional changes

- `Package/Editor/UI/AssetExplorerWindow.cs`: import controls before preview/annotations; automatic missing-variant discovery and retry; variant/destination visibility; policy reasons; staging progress, cancel and result; select/ping imported asset. Cancellation follows details/window lifetime, and stale responses are ignored. Keyboard focus returns after import when no other control has taken it.
- `Package/Editor/Import/AssetImportService.cs`: shared policy reason for UI and staging; cancellable worker hashing; disposable staging and cleanup on validation failure. Unique paths, provenance, remote-off default, URL policy and transfer limits retained.
- `Package/Tests/Editor/`: first authored EditMode suite and Editor-only test assembly. `NexusWorkbench/Packages/manifest.json`: add package to `testables`, preserving dependencies.
- Package README and foundation documents describe the flow and distinguish this execution from the original source-only baseline.

## Environment and restore point

Unity 6000.6.0f1, Pipeline 1.0.0, Unity CLI 1.0.0, Test Framework 1.8.0; workbench resolves Newtonsoft 3.2.2. The optional CLI sample remains unimported. No `.git` directory was present at initial inspection; one appeared during concurrent workspace activity. Final read-only `git status --short` reports untracked source folders, and `git log -1` reports no commits on `master`. No Git writes or commits were performed. Before source changes, the two production files and host manifest were copied to the local temporary directory `asset-nexus-import-20261114-124820` for rollback. New Unity-generated `.meta` GUIDs are preserved alongside the tests; existing metadata is unchanged. Concurrent Rust-provider planning files were preserved.

Pipeline documentation read from the installed cache: `commands/scripts.md`, `commands/build-and-compilation.md`, `commands/editor-lifecycle-and-observability.md`, `commands/capture.md`, and `commands/runtime.md`. Commands were run with `NexusWorkbench/` as working directory, which is necessary for this CLI's instance discovery. The CLI emitted an optional Codex integration setup tip; no integration installation was needed.

## Verification evidence

Initial six regression tests: **6 failed, 0 passed**, confirming absent visible/automatic controls, missing lookup cancellation, ignored local staging cancellation and leaked staging after destination rejection.

An intermediate run passed 5/6; NUnit required accepting the `TaskCanceledException` subtype of `OperationCanceledException`. The assertion now uses `CatchAsync<OperationCanceledException>`; cancellation remains required. Expanded coverage then passed **12/12**, zero skipped.

The window smoke helper used the bundled OBJ copied into a disposable local folder. It exercised search/selection, two keyboard-submitted imports, distinct paths, AssetDatabase registration/selection and matching provenance. Its first two runs failed only the final focus assertion: disabling the active import button left focus null. The importer now restores focus when no other control acquired it. Smoke fixture assets/provenance were cleaned after each run; user curation and settings were not saved or modified.

The added variant-switch regression initially failed because a detached DropdownField does not dispatch panel events. It now uses a disposable real EditorWindow panel; the focused check passed. A review mutation inverted the import-enable policy condition; the original visibility/enabled test failed as expected (1 failed). The mutation was restored before final verification.

The final window smoke passed in Unity 6000.6.0f1: two unique OBJ outputs, two matching provenance records, keyboard submit, selected/pinged imported assets and restored keyboard focus. Outputs were removed, previous provenance restored, and the temporary check window closed. A screenshot was captured and visually inspected in the current dark Editor theme at `TestResults/selected-asset-import-dark.png` (2000 x 1400 pixels).

Documentation check: 67 relative links resolved, zero broken targets at the time checked. Both historical plan files retain identical SHA-256 `7B137E343316F01438880AEE59F413FA91639F086D26587D19749327301C5DA2`.

Final full-suite result is recorded in `TestResults/selected-asset-import-tests.json`. The host was kept outside Play Mode. Pipeline auto-tick was temporarily enabled for compilation/testing; its final state is recorded below. No generated Library/cache files were edited as source fixes.

Final execution at approximately 13:03 UTC: **14 tests passed, 0 failed, 0 skipped, 0 inconclusive**. `script recompile_status` reported completed with no compilation errors. `console status` ground truth reported 0 current errors and 0 warnings; its historical counters still include earlier test/review failures. Editor status was ready, not compiling, Play Mode stopped. Auto-tick was explicitly disabled at the end. The temporary imported folder and newly created provenance file were absent after smoke cleanup. No test windows or test assets were left open/in the project.

## Remaining limits

Final copy, AssetDatabase import and record write are synchronous and cannot be canceled once begun. Provenance failures can leave copied assets; rollback/recovery is still D4 work. Local source/dependency inference, symlink hardening and decoded-image memory limits remain open. No live remote-provider compatibility, optional CLI discovery, minimum Unity version, full D2/D4 gate or broad release readiness is claimed. Light theme, physical keyboard traversal and display scaling require separate manual checks unless explicitly recorded below.
