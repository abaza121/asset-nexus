# `.meta` write error watcher comparison (2026-12-23)

## Question

The full Unity EditMode assembly intermittently logs `Cannot open file ... .meta for write` in asset-writing tests and fails those tests. Does the error follow the workspace location?

## Setup

- Workspace: `C:\Unity Projects\asset-nexus\NexusWorkbench`, the normal checkout used by the agent session and local indexers.
- Copy: a new empty folder with a short name in the user temp directory containing copies of `NexusWorkbench` (including `Library`) and its sibling `Package`, so `file:../../Package` resolves. The copy was outside the repository tree. After the runs, only that copy was removed.
- A first copy attempt under a long `%TEMP%` path failed three `.blend` tests with `DirectoryNotFoundException` because asset paths exceeded the Windows 260-character limit. That setup run was discarded and the copy was moved to the shorter path above; all counted runs used the same short path.
- Command for every run:

```powershell
& "C:\Program Files\Unity\Hub\Editor\6000.6.0f1\Editor\Unity.exe" -batchmode `
  -projectPath <NexusWorkbench> -runTests -testPlatform EditMode `
  -assemblyNames Example.AssetExplorer.Editor.Tests -testResults <xml> -logFile <log>
```

- Runs alternated one at a time: workspace, copy, workspace, copy, workspace, copy. No two Unity processes ran at once, and no other tests or builds ran during the sequence.
- Only the Unity test process ran from this task. No watcher, indexer, language server, Defender, OneDrive or other program was stopped or reconfigured.

## Counts

| Run | Location | `.meta` write error lines | Result XML |
|---|---|---|---|
| 1 | workspace | 2 (`__NexusCommit_...meta`, `__NexusLifetime_...Retry_...meta`) | 324/326 passed, 2 failed |
| 2 | copy | 0 | 326/326 passed |
| 3 | workspace | 1 (`__NexusPolyStyle_...model.fbx.meta`) | 325/326 passed, 1 failed |
| 4 | copy | 0 | 326/326 passed |
| 5 | workspace | 2 (`__NexusHostedFbx_...diffuse.png.meta`, `__NexusPolyStyle_...ControlledFbx_...meta`) | 324/326 passed, 2 failed |
| 6 | copy | 0 | 326/326 passed |

Totals: workspace **5 `.meta` error lines across 3 runs** (5 failed tests); copy **0 `.meta` error lines across 3 runs** (978/978 tests passed). Logs and XML are local evidence under `TestResults/f1b/meta-ws{1,2,3}.*` and `TestResults/f1b/meta-copy{1b,2,3}.*`.

## Interpretation limits

In this sample the errors occurred only in the workspace runs, not in the temp copy. That is consistent with something in the workspace environment (for example a watcher/indexer or other local process opening new files) contributing, but the counts do not identify a specific program or prove the cause. The sample is small (three alternated runs per location). Product code and tests were not changed to hide or suppress the error. Keep the failed run and repeat as before.
