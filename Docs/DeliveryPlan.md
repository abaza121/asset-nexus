# Asset Nexus delivery plan

Proposed ordered implementation work, derived from [Requirements](requirements.md), [Architecture](TechnicalArchitecture.md), and the six research notes. No implementation steps below were executed in this documentation session. Existing source for a feature does not mean its acceptance gate passed. No dates, staffing assumptions, or revised hour estimates are committed.

Later implementation progress is recorded in the [selected-asset import session](log-2026-11-14-selected-asset-import.md). It establishes host compilation, deterministic import tests and a local window import smoke check. These are focused portions of D1/D2/D4/D5; the broader provider, recovery, performance and release gates below remain open.

| Step | Scope and dependency | Exit evidence | Requirements |
|---|---|---|---|
| D1 | Establish host/package baseline first; local reference and metadata are now observed | Verify current absolute local reference/portable setup, record resolved versions, compile without CLI sample, open window, retain stable `.meta` files | FR-01/05/09, NFR-01/02 |
| D2 | Prove provider contracts after D1 | Add EditMode test assembly, controlled catalog fixtures, same-ID/two-hosted tests, provider error isolation, missing metadata, schema/ID validation; opt-in Poly Haven smoke evidence | FR-01/02/05/08, NFR-03/07 |
| D3 | Make curation recoverable after D2 | Restart persistence, backup/schema/corrupt-load behavior, interrupted-write tests; clear fetched-result filter scope; identity migration design before algorithm changes | FR-04/10, NFR-05 |
| D4 | Harden deliberate import after D2; integrate recovery with D3 | Transfer limits/cancel/deadlines, chosen host/origin policy, file/path checks, two imports without overwrite, matching provenance; post-copy failure recovery; unsupported formats remain rejected | FR-06/07, NFR-03/05/07 |
| D5 | Improve measured explorer UX after core baseline | Missing metadata exposed, fallback previews, stable selection/focus, operation cancellation/lifetime checks, keyboard/theme verification; recorded local-search and memory measurements | FR-02/03/10, NFR-04/06 |
| D6 | Validate optional CLI after D1/D2; imports depend on D4 | Reproduce/fix installed attribute mismatch, compile imported sample, discover intended command names, JSON contract tests, explicit-authorized import parity; base package still works without Pipeline | FR-09, NFR-01/02 |
| D7 | Decide release scope after earlier gates | Clean minimum-version install, supported OS/version matrix, package code license/notice decisions, documentation and metadata review, source attribution check, known limitations/recovery guidance | All retained MVP requirements |

## Immediate next task

D1 now has execution evidence on the current host: the local package compiled without the optional CLI sample, the window opened, and local fixture search/selection/import ran in Unity 6000.6.0f1. The import slice also adds the first deterministic test assembly. Next, extend D2 with controlled provider contract fixtures and diagnostic/identity coverage; import tests do not satisfy those broader provider gates. Preserve concurrent manifest/metadata changes and keep bootstrap side effects separate.

## Scope control

Resolve reliability before adding new providers, grids, dependency import, a database, or team sync. The next external provider should be chosen from user need and official API/use-rights evidence. Card-grid work requires a measured selection benefit. Add a persistent local index if the responsiveness experiment fails rather than assuming the existing result cap bounds scan cost.

The public name, distribution channel, code license, first supported OSes, Unity matrix, and priority of additional providers need product confirmation before D7/public release. These decisions do not block the current documentation or baseline compilation work. The code's `com.example` identity should be revisited as part of a deliberate release migration.

## Handoff record

At each completed slice record changed files, exact versions, verification commands, discovered/test counts, manual checks, unresolved risks, and the next step. If runtime access is unavailable, label the gate unverified. Do not convert skipped/zero tests into a pass or silently remove acceptance targets.
