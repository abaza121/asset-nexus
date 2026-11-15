# Research 06: Unity CLI integration and verification

Researched/accessed 2026-11-14. Question: can the optional sample be treated as compatible with the workbench's Pipeline 1.0.0?

## External evidence and version conflict

Unity documents grouped commands and naming conventions for Pipeline 0.9.0-exp.1 and later. The current command-definition page shows `group` plus `description` with an inferred name. [Naming conventions](https://docs.unity.com/en-us/unity-cli/command-name-conventions), [command definitions](https://docs.unity.com/en-us/unity-cli/command-name-conventions/define-command).

**The installed source differs from that example.** The workbench lockfile resolves Pipeline 1.0.0. Its cached `Runtime/Attributes/CliCommandAttribute.cs` declares constructors `(group, name, description)`, `(name, description)`, and `(description)`; `name` is not optional in the constructor accepting `group`. Its `MainThreadRequired` and `Tags` properties exist, as does `CliArgAttribute.Required` in the adjacent source file.

The local [sample](../Package/Samples~/UnityCLI/Editor/AssetExplorerCliCommands.cs) supplies only named `group` and `description` constructor arguments. Static comparison therefore identifies a likely compile failure when that sample is imported against the inspected cache. The cache path is `NexusWorkbench/Library/PackageCache/com.unity.pipeline@178b93997022/Runtime/Attributes/`; it is version evidence, not a file to edit. No compiler was run, so no compiler diagnostic is claimed.

## Recommendation

Keep the sample optional and the base assembly free of Pipeline references. During implementation, reproduce the sample compile failure, then adapt its attributes to the exact resolved API while preserving `asset_explorer` and the intended `search`, `inspect`, `import_asset` command names. Validate command discovery; do not trust version-range prose or current web snippets over the installed definition. Inspect newer effect/permission metadata separately; a tag is not an authorization mechanism.

The sample recreates providers for each call, uses a total search limit of 30, returns serialized JSON strings, and blocks synchronously on the Editor main thread. It lacks annotation-write commands, async job progress, and import rollback. Keep unattended import out of scope until those reliability concerns are addressed.

## Verification experiment

1. Compile a clean host with only the base explorer package, without Pipeline.
2. In the workbench, import the sample after establishing the base baseline; capture exact Pipeline/CLI versions and compile outcome.
3. Discover commands with `unity command`, then search and inspect; verify the actual JSON transport/envelope and providerErrors, not just a sample string.
4. Exercise import only with explicit authorization for the exact asset/variant. Confirm the remote gate blocks it when disabled and provenance agrees with the UI path.

Unity supports test assemblies in packages and `testables` for dependent packages; batch test execution is documented separately. [Package tests](https://docs.unity.com/en-us/engine/6000.0/manual/packages-list/cus-pkg-development/cus-tests), [batch testing](https://docs.unity3d.com/6000.6/Documentation/Manual/test-framework/run-tests-from-command-line.html). There are no explorer test assemblies yet; zero discovered tests is not proof of behavior.

Relates to FR-09, NFR-01/02, Delivery D1/D6 and [Testing](Testing.md). The published/installed API discrepancy remains open until compile/discovery verification.
