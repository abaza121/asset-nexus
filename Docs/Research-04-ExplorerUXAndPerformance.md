# Research 04: explorer UX and performance

Researched/accessed 2026-11-14. Question: what improves asset selection before a thumbnail-grid redesign?

## Evidence

Unity's ListView recycles visual elements and limits instantiated rows to those required for display. Its documentation distinguishes lighter item refreshes from a full `Rebuild`, which is more expensive. [Unity ListView](https://docs.unity3d.com/6000.0/Documentation/Manual/UIE-uxml-element-ListView.html).

W3C explains minimum text contrast of 4.5:1 for ordinary text and 3:1 for large text. This is a useful measurable design benchmark; applying selected criteria to a native Editor extension does not establish conformance. [W3C contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

The [current window](../Package/Editor/UI/AssetExplorerWindow.cs) uses fixed 53px rows, a selected preview, explicit Search, provider/curation dropdowns, and `Rebuild()` after filtering. It caps fetched results at 250 and clears selection when curation is reapplied. It requests variants/previews/imports without operation cancellation tokens. The [local provider](../Package/Editor/Providers/LocalFolderProvider.cs) scans recursively on the caller; the [service](../Package/Editor/Core/CatalogService.cs) queries providers sequentially.

## Inferences and proposed decisions

Rendering virtualization does not make scanning, decoding, or network work fast. Retain the list/details layout while measuring those paths. A future grid can virtualize rows of cards, but it needs bounded image ownership and explicit sizing before it is useful.

First improve task clarity: show provider errors and fetched limits, retain selected identity/focus on refresh where possible, surface source tags/metadata, and explain unsupported variants. Replacing a blank preview with a labelled fallback helps without requiring a 3D renderer.

Before choosing `RefreshItems` instead of `Rebuild`, confirm whether data/template/height changes require rebuilding in the targeted Unity version. This is a measured optimization candidate, not an unconditional replacement rule.

## Experiments and decision thresholds

- Measure 20 warm searches against 10,000 supported local files, cap 250 results, record hardware/storage/version, and compare p95 with proposed NFR-04's 1 second target. Also measure cold scan and missing/inaccessible subtree behavior separately.
- Observe UI heartbeat during a slow provider, hash/copy, and cancellation. Proposed cancellation response target: 500 ms; results are not yet measured.
- Cycle selection and window close/open during delayed thumbnails; ensure no stale image attaches and owned Texture2D count returns to baseline.
- Ask representative users to find and shortlist an item; compare completion time/error rate before adding grid/filters. No user research has been conducted.
- Test keyboard-only search/select/annotate and both themes at display scaling/minimum window size. Keep text status alongside color.

Relates to FR-02/03/10, NFR-04/06, [Visual identity](VisualIdentity.md), Delivery D5.
