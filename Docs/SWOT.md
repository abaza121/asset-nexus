# Asset Nexus SWOT

Derived from [Requirements](requirements.md) and the [current source baseline](CurrentState.md), 2026-11-14. Strategic assessments are working hypotheses; no demand, revenue, or competitor study has been conducted.

## Strengths

| Evidence | Decision it supports |
|---|---|
| One `IAssetCatalogProvider` contract normalizes three source types | Extend through adapters after proving the current cross-provider journey |
| Window and optional CLI share catalog/import services | Keep behavior consistent and test service contracts independently of presentation |
| User annotations are separate from provider metadata | Preserve curation when a catalog refreshes; never edit upstream tags implicitly |
| Explicit remote-import gate, file allowlist, provenance | Position deliberate selection and source traceability as core product value |
| Deployable static hosted sample exists | Let studios prototype catalogs without building an application backend |

## Weaknesses

| Evidence | Response |
|---|---|
| Host now references the package by machine-specific absolute path; no authored tests or compilation evidence | Verify compile/smoke behavior and portable installation as the first delivery gate |
| Optional sample's grouped attributes do not match cached Pipeline 1.0.0 constructors | Validate and repair the sample before advertising CLI compatibility |
| Sequential provider requests, synchronous recursive local scans | Measure responsiveness before investing in a card grid or broad provider expansion |
| Path/URL-derived identity and unversioned JSON stores | Design recovery and identity migrations before portable/team workflows |
| Dependencies, archives, material setup and several common HDRI formats unsupported | Explain discoverable versus importable clearly and avoid a general importer claim |

## Opportunities

| External or local context | Product hypothesis / experiment |
|---|---|
| Poly Haven publishes a live API and reusable assets; a provider already exists | Validate a real discovery-to-import journey and retain visible provider credit; see [provider research](Research-02-ProvidersAndLicensing.md) |
| Studios can publish their own existing sample manifest | Ask a catalog maintainer to publish ten representative items and observe maintenance effort |
| Asset details, annotations, and provenance share global IDs | Test whether source history and review states reduce repeated evaluation for a developer |
| UI Toolkit supports virtualized lists | Improve dense inspection and keyboard use first; prototype card rows only if measured tasks benefit; see [UX research](Research-04-ExplorerUXAndPerformance.md) |

## Threats

| Threat | Response / trigger |
|---|---|
| Provider schema, service terms, availability, or response volume changes | Fixture tests plus opt-in live smoke checks; revisit adapter and policy when upstream changes |
| Users mistake provider metadata for verified rights or import completeness | Keep unknowns explicit; show source links and dependency/importability status |
| Malicious catalogs reference private hosts or hostile image/model bytes | Adopt a documented origin policy and strengthen import validation before general release |
| Native Unity/provider tools may already meet the user's needs | Validate the cross-provider curation task with users; do not claim an unmeasured competitive advantage |
| Flat-file corruption and identity changes undermine trust | Prioritize recoverability over collaboration and unattended automation |
| Experimental/version-sensitive automation expands maintenance cost | Keep CLI optional; support only combinations actually exercised |

The resulting priority is: prove installation and core browsing, make curation/import reliable, measure interaction, then expand providers or automation. This informs [Mission and vision](MissionVision.md) and the [delivery sequence](DeliveryPlan.md).
