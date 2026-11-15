# Research 02: provider integration and licensing evidence

Researched/accessed 2026-11-14. Question: which existing providers can support a focused MVP, and what source information must remain visible?

## External evidence

Poly Haven's API page publishes asset-list and detail/file access examples and states API access is free for commercial use. The integration can therefore start with its documented public service rather than scraping webpages. [Poly Haven API](https://polyhaven.com/our-api).

Its published terms distinguish downloaded CC0 assets from live API use. API requests must identify the application through a matching unique User-Agent or Referer, and users must be able to see that the surfaced content comes from Poly Haven. The credit must not imply endorsement. [Poly Haven API terms](https://raw.githubusercontent.com/Poly-Haven/Public-API/master/ToS.md).

These are dated readings of published provider statements, not clearance for other providers or every file in an arbitrary hosted manifest. Recheck terms before release.

## Local evidence

- [PolyHavenProvider](../Package/Editor/Providers/PolyHavenProvider.cs) loads `/assets`, caches per instance for 20 minutes, and uses `/info/{id}` plus `/files/{id}` for inspection. It labels its normalized assets `CC0-1.0` and flags declared companion files.
- [CatalogClient](../Package/Editor/Core/CatalogClient.cs) sends `ExampleUnityAssetExplorer/0.1 (+asset catalog browser)`. Rename its identity deliberately with a future product-name migration, not silently in these docs.
- The [window](../Package/Editor/UI/AssetExplorerWindow.cs) names Poly Haven in provider choices and displays credit after search. Validate credit visibility across loading/error states and any future UI.
- Local assets default to `unknown` license. Hosted licenses are plain provider-supplied strings. The source sample's CC0 statement is in its README; it is not a license decision for this package's C# code.

## Recommendation

Prove the current three source types before selecting another provider. Preserve source/license fields and a source link through normalization and provenance. Make unknown licenses explicit; review status `approved` does not certify rights. Show the difference between discovery and import support: Poly Haven model dependencies and `.hdr`/`.exr` variants remain outside the current importer.

For a new provider, first capture official API documentation, permitted uses, identity/auth requirements, paging/limits, preview formats, dependencies, and redistribution conditions. No additional provider API, account, commercial terms, or demand has been researched here.

## Follow-up experiment

Run opt-in live list/detail/variant smoke tests, compare captured payloads against fixtures, check credit/User-Agent, and test a provider outage beside a healthy local catalog. Do not download a bulk dataset to validate an adapter. Relates to FR-01/02/08 and Delivery D2/D7.
