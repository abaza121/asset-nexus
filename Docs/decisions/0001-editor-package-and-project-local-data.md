# ADR 0001: retain the Editor package and project-local data boundary

## Status

Proposed retention of the observed architecture. This records a documentation working decision, not user approval of a new implementation or release policy.

## Date

2026-11-14.

## Context

The confirmed task is a Unity asset explorer for multiple providers and documentation of its current state. The source already separates an Editor-only UPM package, a Unity workbench, provider adapters, shared services, and project-local curation/provenance. No backend, account system, or shared-writer requirement is confirmed. See [Requirements](../requirements.md) and [Current state](../CurrentState.md).

## Decision

Keep Package as the product source and NexusWorkbench as the development host. Retain the shared catalog/import services for UI and optional CLI, with public static hosted catalogs and project-local JSON for the initial single-writer scope. First establish compilation and recovery tests. Preserve existing identities until a documented migration is designed.

## Alternatives considered

- **Copy the product into host Assets:** simplifies one-project setup but duplicates or obscures the distributable source boundary. Prefer a local UPM dependency.
- **Add a backend and account system:** could enable sync/auth but introduces deployment and privacy work without a confirmed need. Defer.
- **Replace JSON with SQLite immediately:** could improve indexing/transactions inside one database, but does not alone solve file import rollback or stable identity. Fix recovery and measure catalog scale first.
- **Make Pipeline a base dependency:** would simplify sample availability but tie ordinary browsing to optional automation APIs. Keep the sample isolated and verify exact versions.

## Consequences

Small setup and no required service operations; adapters remain testable behind normalized DTOs. Flat-file recovery, single-writer assumptions, local-path/manifest-URL identity limits, and import consistency must remain explicit. Team sync, authenticated providers, or demonstrated indexing pressure should trigger a new ADR. See [Architecture](../TechnicalArchitecture.md), [Delivery](../DeliveryPlan.md), and [identity research](../Research-05-IdentityAndPersistence.md).
