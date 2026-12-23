# Asset Nexus requirements

Baseline: 2026-11-14. Read alongside [Current state](CurrentState.md). Asset Nexus is the selected name and release identity as of 2026-12-23: package `com.sahara.asset-nexus`, namespace `Sahara.AssetNexus`, MIT license, Windows-only first release tested on Windows 11. Targets below are confirmed or proposed as marked; older dated constraints are historical.

## Confirmed brief

The original brief requested a **Unity asset explorer for assets from different providers**, documentation based on the **current folder structure and implementation**, and an **AGENTS.md**. That baseline session authorized documentation only. A subsequent 2026-11-14 request explicitly authorizes implementation of **importing the selected asset into the Unity project**.

For the selected-asset import slice, the window must expose an import action before annotation controls, discover missing variants automatically, show the selected variant and destination, explain blocked imports, and report success/failure. Repeated imports must use unique paths with provenance. Staging supports cancellation and must not complete an import or update stale controls after selection changes or window closure. Existing single-file policy and remote-import opt-in remain in force. See the [implementation record](log-2026-11-14-selected-asset-import.md) for execution evidence and remaining limits.

Dependency import V1 was explicitly approved on 2026-11-15. Its [DI-01–DI-08 acceptance contract](../SPEC-dependency-aware-imports.md), [implemented usage/safety limits](../Package/Documentation~/DependencyImports.md) and [execution evidence](log-2026-11-15-dependency-imports.md) extend FR-06/07 with resolved bundles, atomic prepared-import provenance and handled ownership-aware rollback. Broader requirements below remain proposed or pending where the record supplies no evidence.

## Goals and audiences

Subsequent server/admin scope: the user requested automatic local-folder discovery through a Rust server, loopback-only hosting, asset administration and AI screenshot-based suggestions reviewed before publication. On 2026-11-15 the user approved the [module map and React frontend stack](../CAPABILITY-MAP.md). That map indexes proposed detailed contracts; it extends the earlier no-required-backend baseline with an optional local service and does not replace Unity project-local curation.

Help Unity developers and technical artists find, inspect, shortlist, and deliberately import suitable assets without losing their source identity. Secondary audiences are studio catalog maintainers and developers using the optional agent/CLI interface. These audiences and import/curation priorities are inferred from the existing code and plans; no user interviews have been conducted.

Success means a contributor can reproduce the package setup, find the same item across inspection and annotation, understand missing metadata and import limits, and trace an imported file back to its source.

## User journeys

1. **Discover:** open `Window > Asset Nexus`, choose all or one configured provider, search, and distinguish an empty result from a failed provider.
2. **Evaluate:** select an item, inspect identity/license/source, see a preview where available, and load variants without downloading the asset file.
3. **Curate:** explicitly save favorite/tags/status/custom metadata, add a comment or collection, and recover the annotation after reopening Unity. Current collection filters cover fetched results only.
4. **Import:** inspect a specific variant and resolved file set, authorize it, snapshot its allowed files, create unique output with verified native binding, and record per-file provenance.
5. **Maintain a hosted catalog:** publish the existing sample layout, configure the manifest URL, and keep IDs stable when metadata changes.
6. **Automate optionally:** discover CLI commands, search/inspect JSON, and import only within explicit user authorization. CLI availability is not required for the normal window.

## Functional requirements and acceptance criteria

| ID | Requirement | Observed source baseline | Proposed measurable acceptance |
|---|---|---|---|
| FR-01 | Search multiple providers | Local, Poly Haven, multiple hosted instances; sequential queries | One fixture from each source is discoverable; two hosted catalogs with the same asset ID remain distinct |
| FR-02 | Inspect metadata honestly | DTO has source/license/type/tags/variants; UI shows a subset | UI and CLI preserve missing values as unknown; source, identity, and chosen variant are inspectable |
| FR-03 | Preview without asset import | Selected-item Unity preview or image decode | A supported image previews; absent/bad previews leave selection usable; no full asset is imported |
| FR-04 | Persist curation separately | JSON annotations and collections keyed by GlobalId | Favorite, tags, review state, comment, metadata, and collection membership survive an Editor restart |
| FR-05 | Configure providers | One local root, multiple hosted URLs, remote-import toggle | Defaults use project Assets; two valid hosted URLs coexist; invalid configuration produces a recoverable error |
| FR-06 | Bound explicit imports | Allowlist, dependency flag, remote gate, staging | Remote-disabled import fails; archives/scripts/unresolved dependencies are rejected; supported prepared bundles follow the approved DI contract |
| FR-07 | Avoid overwrite and retain provenance | Unique asset paths; append JSON record after import | Import sample twice into different paths; each record includes global/variant ID, source, license, SHA-256, path, UTC time |
| FR-08 | Report provider failure independently | ProviderErrors map returned and shown | One failing provider does not erase successful results, and is identified by ID |
| FR-09 | Keep CLI optional and consistent | Sample calls shared services | Base package compiles without Pipeline; imported sample compiles against workbench Pipeline and returns parseable JSON |
| FR-10 | Make curation scope clear | Filters applied after capped fetch | Favorites/collection UI says it filters fetched results; no claim of complete-library results without an index |

FR-01 is directly aligned with the confirmed product intent. FR-02 through FR-10 are inferred from the starter and retained as the working MVP scope. The dependency-import record supplies focused FR-06/07 evidence; acceptance for broader rows remains pending where no execution evidence is cited.

## Non-functional requirements

| ID | Proposed target | Acceptance / limit |
|---|---|---|
| NFR-01 | Editor-only distribution | Package assembly includes Editor only; no runtime dependency on explorer types |
| NFR-02 | Reproducible compatibility | Package minimum is Unity **6000.6**, tested on **6000.6.0f1**; older versions are not supported and were not tested. The former 6000.0 minimum-version matrix (B4) was closed by user decision on 2026-12-23, not by a test. |
| NFR-03 | Bounded network use | Preserve 5 MiB JSON, 2 MiB thumbnails, 150 MiB remote asset limits, counted during streaming; reject redirects and URL credentials |
| NFR-04 | Responsive interaction | Proposed benchmark: warm local search of 10,000 supported files, 250-result cap, p95 under 1 second; cancellation visible within 500 ms; measure on recorded hardware over 20 runs |
| NFR-05 | Recoverable persistence | Proposed: interrupted/malformed writes preserve a recoverable previous document; failure is visible; no silent loss of curated data |
| NFR-06 | Accessible dense UI | Keyboard access to core workflow, visible focus, text status alongside color; normal text contrast at least 4.5:1 in each supported theme |
| NFR-07 | Honest diagnostics and privacy | No analytics/upload pipeline in MVP; redact private paths and URL secrets from future shared logs; show provider-specific failures |

NFR-04, NFR-05, and NFR-06 are design goals, not achieved benchmarks. Prepared hashing/parsing/staging runs on workers; final copy and local catalog scans can still block in important paths. Network byte limits do not bound decoded image dimensions or local source size.

## Constraints and assumptions

- Preserve the UPM package/workbench separation. The deliberate release migration uses package `com.sahara.asset-nexus` and namespace `Sahara.AssetNexus`; stored project data paths and provider IDs stay unchanged.
- The package declares Unity `6000.6` and Newtonsoft `3.2.1`; the workbench records Unity `6000.6.0f1`, Pipeline `1.0.0`, Test Framework `1.8.0`, and resolves Newtonsoft `3.2.2`. Tested on Unity `6000.6.0f1`; older Unity versions are not supported and were not tested (B4 6000.0 matrix closed by user decision on 2026-12-23, not by a test). First release supports Windows only and was tested on Windows 11; other platforms remain unverified and the assemblies are not technically restricted.
- Assume single-user, single-writer project-local curation; public unauthenticated remote catalogs; no required backend, account, database, or paid service.
- Treat license metadata as provider-supplied evidence. Unknown is not permission; annotation status `approved` is a user workflow value, not license validation.
- Local IDs depend on absolute path; hosted provider IDs depend on exact manifest URL. Both constrain portability and future migration.
- A Git repository now exists. Inspect current history and working state; do not infer a clean working tree from historical documentation.

## Out of scope for this MVP

Cloud/team sync, authenticated providers, scraping the Unity Asset Store, arbitrary executable provider plugins, ZIP/Unity package extraction, code imports, general PBR assembly and arbitrary FBX dependency inference, semantic/embedding search, and a standalone web or runtime player app. The optional CLI is a sample, not an unattended import service. Additional providers require a concrete API and use-rights review first.

## Risks and decisions still open

| Risk | Response / decision |
|---|---|
| Package and tests | `NexusWorkbench` uses portable `file:../../Package`; Unity 6000.6 (tested 6000.6.0f1) EditMode suite is local and passing; keep tests updated with changes |
| Data loss or orphaned annotations | Recovery tests, schema/migration plan, stable identity research before shared storage |
| Catalog failure mistaken for zero matches | Preserve provider diagnostics and test partial failures |
| Untrusted URLs/media and incomplete dependencies | Retain conservative import policy; strengthen validation before broad distribution |
| Feature growth obscures core explorer | Prove current three-provider journey before adding provider count or AI ranking |
| Release identity and platform | Public name, package ID, MIT license and Windows-only first release are decided (2026-12-23); publishing/distribution and any later platform expansion remain open |

See [Delivery plan](DeliveryPlan.md) for ordered work and [Testing](Testing.md) for acceptance execution.
