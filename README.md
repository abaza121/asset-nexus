# Asset Nexus

A Unity Editor asset explorer for local folders, Poly Haven, and configurable hosted JSON catalogs. The existing starter supports search, selected previews, annotations, favorites, collections, variant discovery, and limited single-file imports with provenance. Asset Nexus is a provisional documentation name; package identifiers and UI still use Asset Explorer.

Start with the [documentation index](Docs/README.md), [current state](Docs/CurrentState.md), and [contributor instructions](AGENTS.md).

## Workspace

- [Package](Package/): Editor-only UPM source, version 0.1.0, package ID `com.example.asset-explorer`.
- [NexusWorkbench](NexusWorkbench/): Unity 6000.6.0f1 development host.
- [Docs](Docs/): requirements, strategy, identity, architecture, research, delivery, and verification.

## Development quick start

These steps are documented for the next implementation session; they have not been executed in this documentation pass.

1. Open **NexusWorkbench** with the version in its [ProjectVersion.txt](NexusWorkbench/ProjectSettings/ProjectVersion.txt): 6000.6.0f1.
2. The current workbench manifest already references this workspace's package by absolute local path. On another machine, use **Add/Install package from disk** and select `Package/package.json`, or deliberately adopt the relative path below.
3. Let Unity resolve dependencies and inspect Console for compilation errors. Preserve the package `.meta` files now present; 18 appeared during this documentation pass.
4. Open **Window > Asset Explorer**. The local folder defaults to the host's Assets directory. Search can also request Poly Haven metadata; disabling remote imports does not disable browsing or thumbnails.
5. To test a custom source, serve the existing [hosted sample](Package/Samples~/HostedCatalog/README.md) with relative paths intact, then add its catalog URL under Provider settings. HTTPS is allowed, with loopback HTTP for development.
6. Use [Testing](Docs/Testing.md) to establish a real acceptance baseline before treating the scaffold as release-ready.

For a portable manifest reference, the proposed dependency value is `"com.example.asset-explorer": "file:../../Package"`, relative to `NexusWorkbench/Packages/`. The observed entry instead uses `file:C:/Unity Projects/asset-nexus/Package`; this documentation pass did not edit it. See [Unity's local-path rules](https://docs.unity3d.com/6000.0/Documentation/Manual/upm-localpath.html), accessed 2026-11-14.

## Current limits

The package declares Unity 6000.0 as its minimum, but that compatibility is unverified. No Unity compilation/runtime tests were run during documentation generation, and no project-authored test suite exists yet. Favorites/collections filter only fetched results. Import rejects archives, scripts, dependency-marked variants, prefabs, and materials. Remote file imports default to disabled.

The CLI adapter is an optional sample. A static API mismatch was found against cached Pipeline 1.0.0; verify and repair it before importing the sample into a working host. See [CLI research](Docs/Research-06-UnityCLI.md).

Next implementation action: [Delivery D1](Docs/DeliveryPlan.md). Public naming, code license, distribution channel, additional-provider priorities, and supported version/OS matrix remain open.
