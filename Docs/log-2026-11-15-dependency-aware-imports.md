# Dependency-aware import specification: 2026-11-15

## Confirmed request

The user asked to work on dependency-aware imports and explicitly selected both declared Poly Haven/hosted companions and local OBJ material/texture discovery for V1.

## Inspection and decision

Read AGENTS, CurrentState, requirements, TechnicalArchitecture, DeliveryPlan and Testing, plus the DTOs, providers, importer, HTTP client, optional CLI sample and selected-import tests. Git remains an initialized repository with untracked source folders; no Git writes were performed. Existing Rust/admin/AI planning is unrelated and preserved.

The current adapters discard dependency file metadata after setting `HasDependencies`; the importer rejects every flagged variant. Local OBJ/MTL references are not discovered. The existing direct provenance write also needs handled-failure recovery before a bundle can be treated as a single import.

The [V1 delta spec](../SPEC-dependency-aware-imports.md) proposes one shared importer for both input workflows, a structured hosted dependency contract, bounded local parsing, bundle paths/budgets, staging snapshots, per-file provenance and handled-failure rollback. It distinguishes file completeness from verified material bindings and defers cross-pipeline PBR reconstruction.

Official Poly Haven schema and Unity material-import documentation were consulted on 2026-11-15 and linked in the spec. The direct Poly Haven file endpoint could not be opened through the browser tool; no live compatibility result is claimed. Existing source was inspected, not executed.

## Validation and handoff

This turn changes Markdown only. No Unity launch, compilation, tests, imports, source-policy change, manifest edit or dependency installation is performed. Prior 14-test success belongs to the 2026-11-14 selected-import session and is not new evidence for dependency-aware imports.

The spec-driven-development skill explicitly requires ending the specification turn for human review before planning or coding. Its required review applies to the new file/size/path/material contracts; the user's choice to include both input workflows is already confirmed and does not need reconfirmation. Once approved, use this delta as the single scope for subsequent implementation planning and tests.

## Planning handoff

The user subsequently invoked `agent-skills:planning-and-task-breakdown`, authorizing preparation of the implementation plan from this delta. No existing `tasks/plan.md` or `tasks/todo.md` was found, so no incomplete plan was overwritten. The [implementation plan](../tasks/plan.md) and [task list](../tasks/todo.md) now define 16 ordered tasks, checkpoints after each group of three tasks, and final acceptance. They are ready for review; no task is marked implemented.

The first task proves native OBJ/FBX basic-material binding in the target host. Shared path/plan contracts, local resolution, immutable staging and provenance/rollback follow before a complete local window journey is enabled. Poly Haven and hosted declarations then reuse the same implementation. The plan maps all DI-01–DI-08 criteria, limits each task to at most five intentionally edited files, preserves the optional CLI boundary and lists evidence needed before calling the feature complete.

This planning turn edits Markdown only and runs document-structure/link checks. It does not run Unity, tests, provider calls or imports. Runtime/material feasibility remains the first implementation question; the earlier 14-test success is still historical evidence only. Concurrent server/admin module specifications were preserved.

Planning validation found 16 tasks and 6 checkpoints, all required task fields present, no task with more than three acceptance bullets, dependencies ordered before consumers, no completed implementation checkboxes, and 42 relative links with zero broken targets. Each task lists at most five intentionally edited files. The historical implementation-plan copies remain byte-identical at SHA-256 `7B137E343316F01438880AEE59F413FA91639F086D26587D19749327301C5DA2`.
