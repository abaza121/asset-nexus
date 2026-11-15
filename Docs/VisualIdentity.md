# Asset Nexus visual identity direction

Proposed, not implemented. Derived from the clear-origins, useful-exploration, and durable-judgment pillars in [Mission and vision](MissionVision.md). Current UI is a programmatic UI Toolkit list and details pane, not a branded card grid.

## Character and experience

Calm, precise, practical. The tool should feel at home beside Unity's Project and Inspector panels. Put asset imagery first, keep source information readable, and make selection/import states unambiguous. Avoid storefront urgency, decorative dashboards, and implied endorsement by Unity or a provider.

Retain a search/provider area, a browsable result region, a persistent details region, and a visible status area. The existing 650 x 400 minimum is a test baseline, not proof that dense forms fit. Prefer resizable panes, wrapping labels, and scrolling details. Explain the fetched-result limit next to curation filters.

## Color direction

Use Unity theme tokens for normal controls where possible. The following palette is a starting point for future custom surfaces, not a contrast-certified theme:

| Role | Dark candidate | Light candidate | Guidance |
|---|---|---|---|
| Canvas | `#20252B` | `#F3F5F7` | Low-distraction result background |
| Raised panel | `#2B323A` | `#FFFFFF` | Details and grouped controls |
| Primary text | `#F2F5F7` | `#17212B` | Names, form labels, essential details |
| Secondary text | `#BAC5D0` | `#4C5D6D` | Provider, formats, timestamps |
| Accent/focus | `#64C9E8` | `#00647E` | Selection outline, focus, deliberate primary action |
| Positive | `#79D6AA` | `#17643E` | Text/icon-backed success |
| Attention | `#F5C66C` | `#7A4D00` | Unknowns, incomplete variants |
| Error | `#FF9E9E` | `#A52222` | Text/icon-backed failure |

Measure each actual foreground/background pair, including hover, disabled, selection, and focus states. Normal text target is at least 4.5:1; large text has a 3:1 minimum in the cited WCAG guidance. Apply these as design benchmarks for this Editor tool, without claiming WCAG conformance. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), accessed 2026-11-14.

## Typography and density

Use Unity's existing Editor font stack; no bundled font dependency for MVP. Proposed sizes: 12-13 px body and metadata, 16-18 px selected name. Validate readability at Windows display scaling. Use monospace selectively for IDs, hashes, and paths; allow copying long values and revealing truncated text. Start from an 8 px spacing rhythm while retaining native control sizing and usable pointer targets.

## Imagery and iconography

Show neutral, uncropped previews with `ScaleToFit`; use a labelled file-type fallback when absent. Do not imply a complete material/3D render from a thumbnail. Keep provider badges distinct from review-state badges. Use simple consistent line icons with text/tooltips for favorite, collection, source link, and import; icons must not carry the only meaning.

Do not replace provider marks with Asset Nexus branding. Preserve clearly visible Poly Haven attribution and review its current published requirements before release; see [provider research](Research-02-ProvidersAndLicensing.md).

## Motion and interaction states

MVP needs no decorative animation. Prefer concise progress text and a cancellable operation state; a future transition should be brief and should respect reduced-motion preferences where available. Design explicit ready, loading, partial failure, empty, selected, unsupported variant, import success, and import failure states. Keep errors near the action and retain enough context to retry.

## Accessibility and usage

- Keyboard sequence should reach search, provider/curation filters, results, details, and import without a trap.
- Show a focus indicator distinct from selection; preserve focus through refresh where practical.
- Label controls visibly; add tooltips for limits and long IDs, not as a replacement for labels.
- Use words such as `unknown`, `dependencies required`, and `failed` alongside color or icons.
- Test dark/light themes, display scaling, long paths, localization-length strings, and the minimum window size.

Brand prompts in [BrandPrompt.md](BrandPrompt.md) should follow this restrained tool aesthetic. Generated imagery or marks require human review and do not become shipping assets automatically.
