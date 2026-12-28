# Archived copy of README.md (through 2026-12-23)

Historical record moved from README.md during the 2026-12-23 documentation restructure. Wording and evidence are preserved; relative links are adjusted for this Docs/ location and links into the git-ignored TestResults/ folder are shown as plain local-evidence names.

---

# Asset Nexus

<div align="center">
  <img src="images/asset-nexus-logo.png" alt="Asset Nexus logo" width="180" />
  <p><strong>Discover, review, and import 3D assets from one Unity workspace.</strong></p>
</div>

Asset Nexus is a Unity Editor asset catalog for local files, Poly Haven, and hosted JSON catalogs. It combines a Unity browser, explicit import review, project-local annotations, and an optional loopback-only Rust service with a React admin panel.

> [!NOTE]
> The package and UI retain the existing provisional identity **Asset Explorer MVP**, `com.example.asset-explorer`, and `Example.AssetExplorer`. Unity `6000.6.0f1` and the documented local checks are verified host evidence. The package minimum is Unity **6000.6** (tested on 6000.6.0f1; older versions are unsupported and were not tested; the former 6000.0 matrix, B4, was dropped by user decision on 2026-12-23). Live Poly Haven compatibility is verified only for the API snapshot in the B3 record.

## What you can do

- Search local folders, Poly Haven, and multiple hosted JSON catalogs.
- Inspect previews, provider metadata, variants, license state, and resolved dependencies.
- Save favorites, tags, review status, comments, custom metadata, and collections in the Unity project.
- Upload and preview assets through the optional local admin panel.
- Import standalone or resolved dependency bundles with unique paths and SHA-256 provenance.
- Run the optional Rust service, browser capture worker, and Unity CLI adapter separately.

## Demo

<div align="center">
  <table>
    <tr>
      <td align="center"><strong>Admin panel</strong></td>
      <td align="center"><strong>Unity import</strong></td>
    </tr>
    <tr>
      <td><img src="images/admin-panel.gif" alt="Asset Nexus admin panel" width="640" /></td>
      <td><img src="images/unity-import.gif" alt="Asset Nexus Unity import flow" width="640" /></td>
    </tr>
  </table>
</div>

The Unity GIF shows an Asset Explorer search, review of the five-file Aegis artillery bundle, and the successful Unity import.

## Getting started

### Unity package

**Prerequisites**

- Unity `6000.6` or newer (tested on `6000.6.0f1`; older versions are not supported and were not tested) for the recorded development setup
- A Unity 6 project
- Git

The repository includes `NexusWorkbench/`, a development host that references `Package/` with a sibling-relative UPM path:

```json
"com.example.asset-explorer": "file:../../Package"
```

1. Open `NexusWorkbench/` in Unity.
2. Wait for package resolution and compilation.
3. Open **Window > Asset Explorer**.
4. Search the local provider or configure an HTTPS hosted catalog manifest.
5. Select an asset, review its variant and destination, then import explicitly.

For another project or a standalone package installation:

1. Open **Window > Package Manager**.
2. Choose **+ > Add package from disk**.
3. Select `Package/package.json`.
4. Let Unity resolve `com.unity.nuget.newtonsoft-json`.

The package is Editor-only. The local provider defaults to the Unity project's `Assets/` directory.

### Optional local admin and catalog service

The Rust service and React admin panel are separate, loopback-only tools. They do not replace Unity project-local curation or require a cloud account.

**Prerequisites**

- Rust `1.100.0` or newer compatible toolchain
- Node `24.14.1+` and npm `11.19.0+` for the admin panel
- Chromium only if using the optional capture worker

Build the Rust service and React app:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
npm --prefix Admin ci --ignore-scripts
npm --prefix Admin run build
```

Create a disposable root, state directory, and admin token:

```powershell
$demo = Join-Path $env:TEMP ("asset-nexus-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory "$demo\root", "$demo\state", "$demo\tokens" | Out-Null

& "Server\target\debug\asset-nexus-server.exe" token create `
  --state "$demo\state" --role admin --output-file "$demo\tokens\admin.txt"

& "Server\target\debug\asset-nexus-server.exe" serve `
  --root "$demo\root" --state "$demo\state" --port 8787 --admin-dist "Admin\dist"
```

Open `http://127.0.0.1:8787/admin/` and enter the admin token. Add this URL to Unity's hosted provider settings:

```text
http://127.0.0.1:8787/catalog.json
```

The service binds only to IPv4 loopback. It does not watch folders; rescan or restart after asset changes. Full setup and security behavior are documented in [Server/README.md](../Server/README.md) and [Admin/README.md](../Admin/README.md).

## Import workflow

1. Search and select an asset.
2. Choose a variant and review its resolved file set.
3. Confirm the destination under `Assets/ImportedCatalog/`.
4. Enable remote imports for remote files if required.
5. Import explicitly.

> [!IMPORTANT]
> Remote file imports default to disabled. The importer rejects archives, scripts, unresolved dependencies, unsupported extensions, unsafe paths, and overwrites.

Prepared OBJ/FBX bundles support reviewed companion textures and MTL files within conservative budgets. Imported files receive unique output paths and appended provenance records. The legacy unprepared API remains standalone-only.

See [the dependency import contract](../Package/Documentation~/DependencyImports.md) for the exact file, path, size, material, and rollback rules.

## Hosted catalogs

The `Package/Samples~/HostedCatalog/` directory contains a deployable manifest and a standalone demo model. Publish the directory unchanged and configure the manifest URL in Unity.

For example:

```text
https://your-host.example/catalog.json
```

One manifest URL is one hosted provider. The provider ID is derived from the exact manifest URL, and changing the URL can disconnect existing project annotations.

## Optional Unity CLI

The CLI is an optional package sample. It uses the same catalog and import services as the Unity window.

```powershell
unity pipeline install
unity pipeline editors
unity command asset_explorer search --query "crate"
unity command asset_explorer inspect --id "<provider-id>:<asset-id>"
unity command asset_explorer import_asset --id "<provider-id>:<asset-id>" --variant obj-original
```

Import requires a real variant ID, explicit authorization, and the relevant remote-import setting. The base package does not require `com.unity.pipeline`; import the sample only after installing it.

## Project structure

| Path | Responsibility |
|---|---|
| `Package/Editor/Core/` | Models, provider registry, HTTP, settings, and annotation storage |
| `Package/Editor/Providers/` | Local, Poly Haven, and hosted JSON catalog adapters |
| `Package/Editor/Import/` | Staging, dependency binding, copying, and provenance |
| `Package/Editor/UI/` | Unity UI Toolkit asset browser |
| `Package/Tests/Editor/` | Editor-only regression and import tests |
| `NexusWorkbench/` | Unity 6000.6.0f1 development and verification host |
| `Server/` | Loopback Rust catalog, upload, annotation, review, and capture service |
| `Admin/` | React admin panel and optional Playwright capture worker |
| `Docs/` | Requirements, architecture, research, delivery, and verification evidence |

## Architecture

```mermaid
flowchart LR
  Unity[Unity Explorer / CLI] --> Catalog[Catalog service]
  Catalog --> Local[Local provider]
  Catalog --> Poly[Poly Haven]
  Catalog --> Hosted[Hosted JSON]
  Hosted --> Rust[Rust loopback service]
  Rust --> Admin[React admin panel]
  Admin --> Rust
  Unity --> Curation[Project annotation store]
  Unity --> Import[Asset import service]
  Import --> Assets[Assets / ImportedCatalog]
  Import --> Provenance[imports.json provenance]
```

The Rust and React components are optional. Unity curation remains project-local and separate from server-side review state.

## Verification

Fresh local checks on Windows recorded:

- Unity `6000.6.0f1`: full `Example.AssetExplorer.Editor.Tests` passed `326/326` in the latest recorded B3 run (`TestResults/bulk-release/b3/final-full-editmode.xml`).
- Rust: locked fmt, clippy, build, and test gates passed; the latest recorded run passed `102` tests.
- Admin: typecheck, lint, build, unit, agent-contract, capture, and Playwright e2e gates passed; the latest recorded Playwright run passed `46` tests.
- Live loopback Unity smoke: a Rust-hosted textured OBJ/FBX bundle workflow passed `49/49` checks.

These results verify the local host and deterministic fixtures only. They do not certify Unity versions older than 6000.6 (unsupported and untested; B4 6000.0 matrix was dropped by user decision), other operating systems, live Poly Haven beyond the recorded 2026-12-23 snapshot, or public package release readiness.

Commands and evidence are maintained in [Testing.md](Testing.md), [CurrentState.md](CurrentState.md), and [DeliveryPlan.md](DeliveryPlan.md).

## Provider and import limits

- Catalog, thumbnail, and remote asset limits: `5 MiB`, `2 MiB`, and `150 MiB`.
- Prepared bundles: at most `64` files and `150 MiB` aggregate.
- MTL: `2 MiB`; UTF-8 OBJ/MTL lines: `64 KiB`.
- Supported import extensions include `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3`, and `.ogg`.
- License metadata remains provider-supplied. Unknown license data is not verified permission.

## Documentation

- [Documentation index](README.md)
- [Current state](CurrentState.md)
- [Requirements](requirements.md)
- [Technical architecture](TechnicalArchitecture.md)
- [Delivery plan](DeliveryPlan.md)
- [Testing plan](Testing.md)
- [Package documentation](../Package/README.md)
- [Rust service](../Server/README.md)
- [Admin panel](../Admin/README.md)
