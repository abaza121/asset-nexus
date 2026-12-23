# Blender `.blend` test fixtures

These fixtures exercise the real-Blender inspection and export paths in `BlendDependencyResolverTests`, `BlenderExportFixtureTests` and the `.blend` import workflow tests. They are committed binary fixtures generated with the pinned `generate_fixtures.py` script; tests copy them to temporary directories and assert the committed originals stay byte-identical.

## Files

| File | Purpose | SHA-256 |
|---|---|---|
| `basic-textured.blend` | Packed-textured box (2 × 1 × 0.5 Blender units) with `FixtureMaterial` driving Principled BSDF base color, normal and a shared metallic/smoothness image from packed PNGs. | `85c307b58bc6d169f36fea86b8f18a3fd17e0d224a1613b4bc6b75b8b7b22847` |
| `external-textured/external-textured.blend` | Box whose `ExternalMaterial` base color image is an external `//textures/base_color.png` reference; the companion PNG lives beside it under `textures/`. | `c6fde16787b2ecfb4340f535326fda473d3490cbc84b71748691fa56e4ffb1d4` |
| `external-textured/textures/base_color.png` | External base-color companion for the external fixture. | `5d318ee6d996ef5bb87eaa712e51adfc32506c06a6da99a5136f1aa9282024b8` |
| `generate_fixtures.py` | Deterministic scene/material generator used to create both `.blend` files. | `dc7b7352310432537157fdd7472798f16b95820aba9cc3e61a35c49ebbdeb15f` |

The fixture materials use the supported V1 map roles (`baseColor`, `normal`, `metallicSmoothness`). The metallic/smoothness image drives both Principled `Metallic` (Color) and `Roughness` (Alpha), which the exporter maps to the single `metallicSmoothness` role. No linked libraries, embedded text blocks or external media are present.

## Generation command

Generated on 2026-12-18 with Blender 5.0.0 (build commit date 2025-11-18) so the committed files open in both installed 5.0 and 5.2 runtimes:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 5.0\blender.exe' --background --factory-startup --disable-autoexec `
  --python Package/Tests/Editor/Fixtures/blender/generate_fixtures.py -- `
  C:/Unity Projects/asset-nexus/Package/Tests/Editor/Fixtures/blender
```

The generator writes temporary texture PNGs, packs them for the packed fixture, then removes the temporary texture folder and any `.blend1` backup. Re-running the generator overwrites the committed fixtures; update the hashes above if fixtures are deliberately regenerated.

## Real-Blender evidence

Executed evidence is recorded under the git-ignored workspace `TestResults/` directory:

- `TestResults/blender-b03-real-evidence.json` — inspection output, Blender executable/version, helper script SHA-256 and fixture hashes.
- `TestResults/blender-b04-real-evidence.json` — conversion manifests and source/output hashes for both fixtures, including the secondary Blender 5.0.0 export.
- `TestResults/blender-b06-packed-workflow-evidence.json`, `TestResults/blender-b07-binding-evidence.json`, `TestResults/blend-verified.png` — prepared-import workflow, material/importer bindings and URP render evidence.
- `TestResults/b11-live-blend/summary.json`, `TestResults/b11-live-blend/unity-live-result.json`, `TestResults/B11LiveBlendSmoke.cs`, `TestResults/b11-live-blend-smoke.py` — live prepared import of both fixtures (local packed twice + hosted uploaded external bundle with companion) through the live Editor with real Blender 5.2.3 LTS.

Unity may import these `.blend` files as model assets while they sit in the package test folder and generate adjacent `.meta` files. Those metadata files are Unity-generated; preserve their GUIDs and do not hand-edit them.
