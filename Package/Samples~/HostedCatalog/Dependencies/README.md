# Textured dependency catalog example

All four data files in this directory are self-authored for Asset Nexus and dedicated to CC0-1.0. The cube uses a generated 2 by 2 orange diffuse texture; it contains no third-party art. The parent catalog remains the standalone example.

Serve this whole directory from an HTTPS static host, preserving subdirectories. For local verification, a loopback HTTP static server is also permitted. Add its `catalog.json` URL to the Asset Nexus Provider settings in Unity and apply. Search **Textured Crate**, select `obj-textured`, and review the three paths and sizes. Model/material/texture downloads start only after **Import into project**. Remote file imports must first be explicitly enabled in Provider settings; they are off by default.

The primary declares `path`, `url`, `sizeBytes` and `md5`. Its structured `dependencies` array uses the same fields for `materials/crate.mtl` and `textures/base_color.png`. URLs resolve against the manifest URL. `crate.obj` names its MTL explicitly; the MTL uses a safe relative `../textures/base_color.png` reference inside the bundle. Missing size/checksum fields are optional and remain unknown, rather than being invented.

Import twice to obtain two distinct owned folders below `Assets/ImportedCatalog/`. Each native model must bind its own texture. The Editor selects the primary and records every imported path, source, actual size, SHA-256 and supplied MD5 in `ProjectSettings/AssetExplorer/imports.json`, separately from annotations.

Canceling staging leaves no successful job. The final main-thread publication cannot be canceled. Handled publication failures roll back unchanged owned files; changed, linked or locked files are preserved and residual cleanup is reported. This is basic native diffuse binding, not PBR map conversion. Unsupported or ambiguous dependencies fail; archives, scripts, external FBX dependency inference and crash recovery are outside V1.

The scoped `.gitattributes` preserves LF bytes in OBJ/MTL files so declared sizes and MD5 remain valid on Windows checkouts. If you edit the files, update those declarations to match the served bytes.
