# Asset Nexus

<div align="center">
  <img src="./Docs/images/asset-nexus-logo.png" alt="Asset Nexus logo" width="180" />
  <p><strong>Discover, review, and import 3D assets from one Unity workspace.</strong></p>
</div>

Asset Nexus is a Unity Editor asset catalog for local files, Poly Haven and hosted JSON catalogs. It combines a Unity browser, explicit import review, project-local annotations, and an optional loopback-only Rust service with a React admin panel.

> [!NOTE]
> Release identity (2026-12-23): **Asset Nexus**, package ID `com.sahara.asset-nexus`, namespace `Sahara.AssetNexus`, MIT license, first release for Windows only (tested on Windows 11). The code license is in [LICENSE](LICENSE); package notices are in [Package/Third Party Notices.md](Package/Third%20Party%20Notices.md).

## What you can do

- Search local folders, Poly Haven and multiple hosted JSON catalogs.
- Inspect previews, metadata, variants, license state and resolved dependencies.
- Save favorites, tags, review status, comments, custom metadata and collections in the Unity project.
- Upload, organize and preview assets through the optional local admin panel.
- Import standalone or resolved dependency bundles with unique paths and SHA-256 provenance.
- Convert `.blend` models through an installed Blender CLI into Unity FBX and textures.
- Run the optional Rust service, browser capture worker, AI auto-tag tool and Unity CLI adapter separately.

## Demo

<div align="center">
  <table>
    <tr>
      <td align="center"><strong>Admin panel</strong></td>
      <td align="center"><strong>Unity import</strong></td>
    </tr>
    <tr>
      <td><img src="./Docs/images/admin-panel.gif" alt="Asset Nexus admin panel" width="640" /></td>
      <td><img src="./Docs/images/unity-import.gif" alt="Asset Nexus Unity import flow" width="640" /></td>
    </tr>
  </table>
</div>

The Unity GIF shows an Asset Nexus search, review of the five-file Aegis artillery bundle, and the successful Unity import.

## Getting started

### Unity package

**Prerequisites**

- Windows 11 for the first release (Windows only; other operating systems are unverified).
- Unity **6000.6** or newer (tested on `6000.6.0f1`; older versions are unsupported and untested).
- Git.

`NexusWorkbench/` is a development host that references `Package/` with a sibling-relative UPM path:

```json
"com.sahara.asset-nexus": "file:../../Package"
```

1. Open `NexusWorkbench/` in Unity.
2. Wait for package resolution and compilation.
3. Open **Window > Asset Nexus**.
4. Search a local folder or configure an HTTPS hosted catalog manifest.
5. Select an asset, review its variant and destination, then import explicitly.

For another project, open **Window > Package Manager > + > Add package from disk** and select `Package/package.json`. The package is Editor-only. The local provider defaults to the Unity project's `Assets/` directory.

### Moving from `com.example.asset-explorer`

Existing projects used the old package ID `com.example.asset-explorer` and namespace `Example.AssetExplorer`. To migrate, update `Packages/manifest.json` so the dependency key and `testables` entry use `com.sahara.asset-nexus` with the same local path (for this host, `file:../../Package`), then let Unity resolve and recompile. Open **Window > Asset Nexus** afterward; if a saved Editor layout still points at the old window type, close or reset that layout tab and reopen the window.

The project data paths did not change: `ProjectSettings/AssetExplorerSettings.asset`, `ProjectSettings/AssetExplorer/`, and `Library/AssetExplorer/` keep their names and formats. Existing settings, annotations, collections and provenance load without migration. Provider IDs (`local`, `polyhaven`, `hosted-<hash>`) also stay the same. The optional CLI command group is now `asset_nexus` instead of `asset_explorer`.

### Optional local admin and catalog service

The Rust service and React admin panel are separate, loopback-only tools. They do not replace Unity project-local curation or require a cloud account.

**Prerequisites**

- Rust `1.100.0` or newer compatible toolchain.
- Node `24.14.1+` and npm `11.19.0+` for the admin panel.
- Chromium only for the optional capture worker.

Build the service and admin app:

```powershell
cargo build --manifest-path Server/Cargo.toml --locked
npm --prefix Admin ci --ignore-scripts
npm --prefix Admin run build
```

Create a disposable root, state directory and admin token:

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

The service binds only to IPv4 loopback. It does not watch folders; rescan or restart after asset changes. Full setup and security behavior are in [Server/README.md](Server/README.md) and [Admin/README.md](Admin/README.md).

## Import workflow

1. Search and select an asset.
2. Choose a variant and review its resolved file set.
3. Confirm the destination under `Assets/ImportedCatalog/`.
4. Enable remote imports for remote files if required.
5. Import explicitly.

> [!IMPORTANT]
> Remote file imports default to disabled. The importer rejects archives, scripts, unresolved dependencies, unsupported extensions, unsafe paths and overwrites.

Prepared OBJ/FBX bundles support reviewed companion textures and MTL files within conservative budgets. Imported files receive unique output paths and appended provenance records. The legacy unprepared API remains standalone-only. `.blend` files are converted from a staged copy through Blender 4.2–5.x; the original file is unchanged.

See [the dependency import contract](Package/Documentation~/DependencyImports.md) for exact file, path, size, material and rollback rules.

## Hosted catalogs

`Package/Samples~/HostedCatalog/` contains a deployable manifest and demo model. Publish it unchanged and configure the manifest URL in Unity.

```text
https://your-host.example/catalog.json
```

One manifest URL is one hosted provider. The provider ID comes from the exact manifest URL; changing it can disconnect existing project annotations. Catalogs may span multiple pages through a `next` link; responses stay within the documented limits.

## Optional Unity CLI

The CLI is an optional package sample that uses the same catalog and import services as the window.

```powershell
unity pipeline install
unity pipeline editors
unity command asset_nexus search --query "crate"
unity command asset_nexus inspect --id "<provider-id>:<asset-id>"
unity command asset_nexus import_asset --id "<provider-id>:<asset-id>" --variant obj-original
```

Import requires a real variant ID, explicit authorization and the relevant remote-import setting. The base package does not require `com.unity.pipeline`; import the sample only after installing it. Do not let an automated agent import without user approval.

## Project structure

| Path | Responsibility |
|---|---|
| `Package/Editor/Core/` | Models, provider registry, HTTP, settings and annotation storage |
| `Package/Editor/Providers/` | Local, Poly Haven and hosted JSON catalog adapters |
| `Package/Editor/Import/` | Staging, dependency binding, Blender conversion, copying and provenance |
| `Package/Editor/UI/` | Unity UI Toolkit asset browser |
| `Package/Tests/Editor/` | Editor-only test fixtures and suites |
| `NexusWorkbench/` | Unity development and verification host |
| `Server/` | Loopback Rust catalog, upload, annotation, review and capture service |
| `Admin/` | React admin panel, optional capture worker and AI auto-tag tool |
| `Docs/` | Requirements, architecture, testing, state and dated records |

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

The Rust and React components are optional. Unity curation stays project-local and separate from server-side review state.

## Provider and import limits

- Catalog, thumbnail and remote asset limits: `5 MiB`, `2 MiB` and `150 MiB`.
- Prepared bundles: at most `64` files and `150 MiB` aggregate.
- MTL: `2 MiB`; UTF-8 OBJ/MTL lines: `64 KiB`.
- Supported import extensions include `.fbx`, `.obj`, `.png`, `.jpg`, `.jpeg`, `.tga`, `.wav`, `.mp3` and `.ogg`; `.blend` converts through Blender 4.2–5.x.
- License metadata comes from the provider. Unknown license data is not permission.

## Documentation

- [Current state](Docs/CurrentState.md)
- [Release decisions and migration record](Docs/log-2026-12-23-f2-release-decisions-and-migration.md)
- [Testing](Docs/Testing.md)
- [Delivery plan](Docs/DeliveryPlan.md)
- [Requirements](Docs/requirements.md)
- [Technical architecture](Docs/TechnicalArchitecture.md)
- [Documentation index](Docs/README.md)
- [Package README](Package/README.md)
- [Rust service](Server/README.md)
- [Admin panel](Admin/README.md)
