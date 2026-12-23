# Research 01: Unity packaging and compatibility

> Renamed on 2026-12-23: this record keeps the names used when it was written. The package is now `com.sahara.asset-nexus`, the namespace `Sahara.AssetNexus` and the CLI group `asset_nexus`. See the [release migration record](log-2026-12-23-f2-release-decisions-and-migration.md).

Researched/accessed 2026-11-14. Question: how should the existing sibling UPM package be developed and verified in NexusWorkbench?

## Evidence

Unity resolves a local `file:` dependency relative to the project's **Packages folder**, and recommends forward-slash relative paths for portability. [Unity local paths](https://docs.unity3d.com/6000.0/Documentation/Manual/upm-localpath.html).

Unity's package layout describes Editor assemblies, tests, `Samples~`, and `Documentation~`; Editor-only assembly configuration matters, and stable `.meta` files belong with importable package content. [Unity package layout](https://docs.unity3d.com/6000.0/Documentation/Manual/cus-layout.html).

Local evidence: [package manifest](../Package/package.json) declares Unity 6000.0 and Newtonsoft 3.2.1; the host records 6000.6.0f1. The [host manifest](../NexusWorkbench/Packages/manifest.json) initially omitted the explorer, but final reinspection showed `file:C:/Unity Projects/asset-nexus/Package`. The [lockfile](../NexusWorkbench/Packages/packages-lock.json) now lists it as local and still resolves Newtonsoft 3.2.2. Package `.meta` files increased from zero to 18 during concurrent workspace activity. The Editor asmdef already limits the assembly to Editor.

## Recommendation and trade-offs

Retain sibling package/host separation and the current local package installation. For this layout, the proposed portable dependency is `"com.example.asset-explorer": "file:../../Package"` in the host manifest. This path is derived from NexusWorkbench/Packages; it has not been applied by this task. An embedded copy would create a second source tree and is unnecessary for the current workflow.

Establish a 6000.6.0f1 compile baseline, preserve the Unity `.meta` files now generated, then test a clean 6000.0 project separately. Do not change dependency versions merely to match a documentation example; record the resolved versions and test actual APIs.

## Verification experiment

1. Add from disk and confirm the package resolves to the sibling directory.
2. Open the window, compile with the CLI sample unimported, and check Console.
3. Repeat in a clean minimum-version project without Pipeline.
4. Confirm GUIDs remain stable after reopening/moving the workspace; distinguish Unity `.meta` identity from catalog path hashes.

This research task did not perform package wiring, resolution, or compilation; it observed the concurrent manifest/metadata changes and preserved them. Release licensing, changelog, distribution metadata, and supported OS/version claims require a later release task. Relates to FR-09, NFR-01/02, Delivery D1/D7.
