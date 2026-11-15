# Asset Nexus mission and vision

Proposed product framing, 2026-11-14. Built from [Requirements](requirements.md) and [SWOT](SWOT.md); the working name and audience priorities remain open to confirmation.

## Mission

Help Unity creators discover, evaluate, and organize assets from different providers in one Editor workflow, with clear source information and deliberate imports.

## Vision

A dependable workspace where useful assets and the decisions made about them remain easy to find, from first discovery to use in a Unity project.

## Audience promise

For developers and technical artists: find candidates across configured sources, understand what is known about each, save your judgment, and bring supported files into your project with a traceable origin.

For catalog maintainers: expose a small public catalog through ordinary static files. For automation authors: use the same domain services as the human interface, with explicit authorization for project writes.

## Product pillars

1. **Clear origins:** provider identity, license metadata, source links, and import history stay visible and connected.
2. **Useful exploration:** search and inspection are fast enough for everyday selection; a failure tells the user which source failed.
3. **Durable judgment:** user tags, comments, favorites, collections, and review state remain separate from changing source metadata.
4. **Deliberate project changes:** browsing is distinct from importing; unsupported or incomplete variants are explained before copying.
5. **Focused extension:** additional providers fit a shared contract and do not require a new product workflow for every service.

## Decision principles

- Choose a reliable local project workflow before accounts, cloud sync, or new infrastructure.
- Surface missing information; never replace an unknown license, size, or dependency state with a favorable assumption.
- Preserve the ability to inspect assets that cannot yet be imported.
- Make provider-specific failures visible without hiding healthy results.
- Evaluate UI changes against a concrete discovery/curation task, keyboard usability, and measured performance.
- Keep the base package independent of optional CLI tooling.
- Prefer migration and recovery plans over silent identity or storage changes.
- Add providers when they solve an evidenced user need and have usable, permitted integration paths.

These principles drive the [visual direction](VisualIdentity.md), [architecture](TechnicalArchitecture.md), and [delivery gates](DeliveryPlan.md). They do not imply verified performance, legal clearance, or production readiness.
