# Asset Nexus documentation

Asset Nexus is the selected name for a Unity Editor asset explorer spanning local folders, Poly Haven, and configurable hosted JSON catalogs. The package uses `com.sahara.asset-nexus` and `Sahara.AssetNexus`; the 2026-12-23 release decisions and migration are recorded in [the migration log](log-2026-12-23-f2-release-decisions-and-migration.md).

Current status (updated 2026-12-23): read [Current state](CurrentState.md) for what works and current limits, [Testing](Testing.md) for commands and latest results, and [Delivery plan](DeliveryPlan.md) for done/open work. The release decisions and data migration are in [the migration log](log-2026-12-23-f2-release-decisions-and-migration.md). The foundation and dated sections below are historical records; dated logs under `Docs/log-*.md` retain earlier evidence.

Baseline inspected: **2026-11-14**. Source has been inspected; Unity compilation, provider availability, and end-to-end behavior have not been verified in this session.

## Where to begin

Read [Current state](CurrentState.md), then [Requirements](requirements.md), then [Technical architecture](TechnicalArchitecture.md). For development, follow [Delivery plan](DeliveryPlan.md), [Testing](Testing.md), and the root [AGENTS.md](../AGENTS.md). The package became connected to the workbench during this documentation pass; the first remaining implementation task is establishing a verified compilation baseline.

## Foundation sequence

| Order | Artifact | Purpose |
|---|---|---|
| 1 | This index | Entry point and document authority |
| 2 | [Requirements](requirements.md) | Confirmed intent, inferred scope, acceptance criteria |
| 3 | [SWOT](SWOT.md) | Strategic choices and risks derived from scope |
| 4 | [Mission and vision](MissionVision.md) | Product promise and decision principles |
| 5 | [Visual identity](VisualIdentity.md) | Proposed experience and accessible visual direction |
| 6 | [Brand prompts](BrandPrompt.md) | Candidate names, provisional selection, generation briefs |
| 7 | [Technical architecture](TechnicalArchitecture.md) | Existing components, boundaries, and target hardening |
| 8 | Research below | Evidence behind unresolved technical choices |
| 9 | [Session record](log-2026-11-14-09-26-36.md) | Brief, assumptions, decisions, artifacts, verification |

## Focused research

1. [Unity packaging and compatibility](Research-01-UnityPackaging.md)
2. [Provider integration and licensing evidence](Research-02-ProvidersAndLicensing.md)
3. [Hosted catalogs and import trust boundaries](Research-03-HostedCatalogSecurity.md)
4. [Explorer UX and performance](Research-04-ExplorerUXAndPerformance.md)
5. [Identity, persistence, and recovery](Research-05-IdentityAndPersistence.md)
6. [Unity CLI integration and verification](Research-06-UnityCLI.md)

Research records access dates, links primary sources near claims, and separates evidence from recommendations. It is a focused engineering review, not a market survey or a compatibility certification.

## Existing documents and authority

The pre-existing [workspace implementation plan](AssetExplorerImplementationPlan.md), [package implementation plan](../Package/Documentation~/ImplementationPlan.md), and [package README](../Package/README.md) are preserved. The two implementation plans were byte-identical at inspection. Their original estimates and claims of implementation describe the starter, not completed acceptance tests.

Use actual code and manifests for current behavior, this foundation for proposed product direction, and the old plans for historical detail. In particular, do not interpret old references to a future collection sidebar as absence of the current favorites/collection dropdown. The package README's ZIP extraction instructions are superseded for this workspace by the root [quick start](../README.md). Update mirrored package documentation together when later behavior changes warrant it.

## Status conventions

- **Confirmed:** directly requested by the user.
- **Observed:** found in local source or configuration; runtime success is not implied.
- **Proposed:** a working decision or future acceptance target awaiting product validation.
- **Unverified:** requires execution, measurement, legal/name review, or user confirmation.

The public name, package ID, MIT license and Windows-only first platform were decided on 2026-12-23. Publishing/distribution, additional provider priority and later platform expansion remain open.

The proposed architecture retention decision is recorded in [ADR 0001](decisions/0001-editor-package-and-project-local-data.md); it preserves the observed baseline while making its trade-offs explicit.

## Selected-asset import follow-up

The user authorized implementation of importing a selected asset. The [import session record](log-2026-11-14-selected-asset-import.md) records the UI/service changes, authored EditMode tests, Unity execution evidence, local smoke check and remaining limitations. Baseline source-only claims above refer to the original documentation session.

## Dependency-aware import follow-up

The user confirmed declared provider dependencies **and** local OBJ/MTL/texture discovery for V1. The [dependency import delta](../SPEC-dependency-aware-imports.md), [implementation plan](../tasks/plan.md) and [task list](../tasks/todo.md) were approved for execution. The [planning record](log-2026-11-15-dependency-aware-imports.md) preserves design intent; the [implementation record](log-2026-11-15-dependency-imports.md) and [current contract](../Package/Documentation~/DependencyImports.md) record implemented behavior and fresh execution evidence. The historical baseline above is not the current test status.

## Rust provider follow-up

Planning was subsequently requested, and the user selected a separate destination to preserve the occupied dependency-import task files. The Rust/admin implementation plan (tasks/rust-admin/plan.md) and 39-task checklist (tasks/rust-admin/todo.md) cover this initiative; the [planning record](log-2026-11-15-rust-admin-planning.md) records destination authorization and checks. Implementation has not started.

The user subsequently requested an optional Rust provider server and confirmed automatic folder scanning with loopback-only access. The [V1 delta specification](../SPEC-rust-provider-server.md) is proposed for review; it reuses the existing hosted JSON client boundary. See the [follow-up session record](log-2026-11-14-rust-provider.md) for inspection evidence and limitations. No server implementation or successful runtime check is implied by this proposal.

The scope subsequently expanded to an asset admin panel and AI screenshot-based annotation, with human review of suggestions before publication. The user approved the [capability map](../CAPABILITY-MAP.md) and React stack on 2026-11-15. The map now indexes six proposed module specifications covering library, captures, annotations, export, administration and agent access. See [frontend research](Research-07-AdminFrontend.md) for sources and the [specification session](log-2026-11-15-rust-admin-specifications.md) for approval status and checks. Detailed contracts await review; no Rust/admin implementation is implied.

## Rust provider/admin implementation status (2026-12-17)

The Rust/admin initiative is implemented and locally verified for T01-T39 and C01-C13; see the [implementation record](log-2026-11-15-rust-admin-implementation.md), task checklist (tasks/rust-admin/todo.md), [Server README](../Server/README.md) and [Admin README](../Admin/README.md). Verification reports and logs are local, git-ignored artifacts under `TestResults/rust-admin/` (final summary in the implementation record and T38 report). The earlier paragraphs above describing implementation as pending reflect the 2026-11-15 planning state and remain historical. Not claimed/deferred: live AI/model inference or vendor compatibility, rename/move identity migration, LAN/TLS/remote access, model dependency resolution, archive/script import, hard process-memory isolation, and Unity minimum-version/optional-CLI release gates.
