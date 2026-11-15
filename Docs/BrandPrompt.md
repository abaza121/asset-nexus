# Asset Nexus naming and brand prompts

Proposed direction, 2026-11-14. Inputs: [Mission and vision](MissionVision.md) and [Visual identity](VisualIdentity.md). No images, logos, domains, or registrations were created in this session.

## Naming candidates

| Candidate | Fit | Concern to validate |
|---|---|---|
| **Asset Nexus** | Connects multiple providers; matches workspace `asset-nexus` | Broad/common terms; uniqueness and availability not checked |
| Asset Compass | Emphasizes discovery and evaluation | May understate curation; availability unknown |
| Catalog Dock | Suggests a practical Editor workspace | Less explicit about game assets; availability unknown |
| Source Shelf | Connects provenance and collections | Can sound like a general document tool; availability unknown |

**Selected working name: Asset Nexus**, chosen for continuity with the existing folder and the multi-provider concept. This is a provisional documentation decision, not user approval of a public name. Keep existing `Asset Explorer MVP`, `com.example.asset-explorer`, `Example.AssetExplorer`, menu path, storage paths, and CLI group until a separately planned migration.

## Naming constraints

Use a pronounceable, compact name that works in a Unity window title and documentation. Avoid implying ownership or endorsement by Unity, Poly Haven, or future providers. Do not promise every format/provider can be imported. Before public use, check relevant trademarks, package identifiers, repositories, domains, and product listings; no clearance or availability claim is made here. The code license and distribution model also remain undecided.

## Palette-generation prompt

> Develop dark and light palette candidates for a Unity Editor asset discovery and curation tool named Asset Nexus. Mood: calm, precise, practical. Begin with slate surfaces, cyan focus/selection accents, restrained green success, amber uncertainty, and red failure. Supply role-based hex values, actual text/background contrast ratios, selected/hover/focus/disabled examples, and grayscale/error-state samples. Prioritize readable dense metadata and assets with varied colors. Do not rely on color alone or claim accessibility without measurements. Use Docs/VisualIdentity.md as the baseline.

## Logo-generation prompt

> Propose three original compact marks for Asset Nexus, a Unity Editor tool that connects local files, Poly Haven, and hosted catalogs. Explore a simple linked catalog-tab motif or a small group of tiles connected to a central selection. Convey source clarity and organized discovery. Keep shapes legible at 16, 24, and 32 pixels and in monochrome. Use a single cyan accent with neutral slate options. Show symbol-only, wordmark, light-background, dark-background, and one-color variants. Avoid Unity's cube mark, provider logos, complex network meshes, gradients required for recognition, and claims of affiliation. Include a transparent-background export brief and a vector-recreation brief.

## Review criteria and outputs

Evaluate recognition at toolbar scale, clarity in monochrome, native Editor fit, separation from provider identity, contrast, and naming/mark clearance. Prompts are reusable briefs only. A later design task may generate raster concepts, then produce and review production vector/icon assets. Do not add generated assets or rename source identifiers as a side effect of this document.
