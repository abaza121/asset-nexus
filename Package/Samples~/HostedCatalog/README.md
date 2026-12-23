# Hosted catalog example

Upload `catalog.json`, `files/demo_crate.obj`, and `previews/demo_crate.png` together to the root of any HTTPS static website. Preserve folder layout.

Enter the public URL to `catalog.json` in the Asset Nexus window's Provider settings. Search for "crate", inspect `obj-original`, enable remote imports and click Import.

The manifest's `sourceUrl` points to example.com as a placeholder; substitute your actual source page for production. The demo crate mesh and thumbnail were generated for this starter and may be used freely (CC0).

For a model with explicit MTL and texture companions, see the separate [dependency example](Dependencies/README.md). Its additive catalog leaves this standalone catalog and assets intact.
