# Rust provider proposal session: 2026-11-14

## Confirmed request

The user requested a locally hosted Rust asset provider accessible through Asset Explorer, then selected automatic folder scanning and this-computer-only loopback HTTP access.

## Findings and proposed direction

The existing HostedJsonProvider and CatalogClient already supply the required client boundary: schema-version-1-style manifests, relative download/thumbnail URLs, loopback HTTP, and current import protections. Propose one optional server in the empty `Server/` directory, generating that contract without a new Unity adapter. See the [V1 delta specification](../SPEC-rust-provider-server.md) for reviewable behavior and acceptance criteria. The optional server extends the earlier documentation-only brief; earlier session records remain historical.

Important compatibility detail: download URLs must retain a supported extension because the current importer derives it from the URL path. Keep the exact manifest URL stable because it determines the hosted provider ID. Generated asset IDs may use root-relative paths without changing existing Unity identity algorithms.

Unknown licenses remain unknown. Proposed model uncertainty markers intentionally block imports until companion requirements can be established; thumbnails are initially limited to eligible images served as their own preview. These choices are proposals, not confirmed user requirements.

## Checks actually executed

- Read current-state, requirements, architecture, delivery/testing plans, hosted provider/client/settings/registry source, relevant UI labels and import validation, and the hosted fixture.
- Found no root `.git` directory; performed no Git write operation. `Server/` was empty; no Cargo manifest was present.
- Executed `rustc --version`: `rustc 1.100.0 (0ef1bc386 2026-11-09)`.
- Executed `cargo --version`: `cargo 1.100.0 (3acc79c0c 2026-11-05)`.
- Consulted official Axum routing/listener documentation, accessed 2026-11-14, linked in the specification. No dependencies were installed or resolved.
- Inspected the currently present `SelectedAssetImportTests.cs` and its assembly; six `[Test]` declarations were observed. No tests were executed. Older documentation's no-tests baseline is historical.
- Confirmed both historical implementation plans have SHA-256 `7B137E343316F01438880AEE59F413FA91639F086D26587D19749327301C5DA2`.
- Checked local Markdown links and required sections in the new proposal documents as part of saving them. This session changes Markdown only.

No Rust build/test, Unity compilation/EditMode test, provider import, benchmark, publication, or server startup was performed. Runtime compatibility remains unverified. The specification is proposed and awaits review under the specification skill's explicit review gate; planning and implementation have not started.

## Follow-up: admin panel and AI annotations

The user expanded the request to adding/managing assets in an admin panel, annotating them, and allowing an AI to connect, obtain screenshots, and suggest tags. The user explicitly chose **suggestions reviewed before publication**. Loopback-only hosting and automatic folder scanning remain confirmed.

Created a [capability map](../CAPABILITY-MAP.md) for asset-library, asset-capture, annotation-store, provider-export, admin-panel, and agent-api. This is a scope decomposition for review, not an implementation task plan. Marked the earlier server-only proposal as incomplete for the expanded scope rather than silently retaining its conflicting read-only exclusions.

Recommended React/TypeScript/Vite, shadcn/ui, TanStack Query, and a shared React Three Fiber/Three.js viewer. Proposed a local browser capture worker and provider-neutral HTTP interface, preserving human review and Unity's separate project curation. The [research note](Research-07-AdminFrontend.md) links official sources with access date and records packaging/rendering limits. SQLite is proposed for the server's durable concurrent human/agent annotations; no database was created.

Reinspected source context and the still-empty Server directory. A root `.git` directory is now present, unlike the earlier observation. Performed no Git operation; no clean-tree/history claim is made. Checked changed Markdown links and confirmed module dependencies are acyclic. No implementation, installation, screenshot generation, browser testing, Rust build, Unity run, or tests were performed in this follow-up.
