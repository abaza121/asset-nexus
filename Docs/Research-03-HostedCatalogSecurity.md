# Research 03: hosted catalogs and import trust boundaries

Researched/accessed 2026-11-14. Question: what must be hardened before accepting arbitrary third-party manifests?

## External evidence

OWASP recommends separating trusted-destination allowlists from arbitrary-destination request policies and disabling redirects that can bypass initial destination validation. Although this is a desktop Editor tool, the same request-confusion concern applies when a manifest makes it contact local/private services. [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

OWASP's file handling guidance calls for layered validation, size limits, controlled filenames, and content checks; an extension alone does not establish safe content. Applying this to downloaded Unity media is an engineering inference, not a claim that web-upload controls certify native asset importers. [OWASP file handling guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).

## Local evidence and gaps

| Boundary | Existing control | Remaining uncertainty |
|---|---|---|
| Catalog/thumbnail/file URL | HTTPS or loopback HTTP; URL credentials rejected; redirects disabled | Private HTTPS hosts and cross-origin references allowed; no DNS/origin trust policy |
| Manifest bytes | 5 MiB streaming cap; assets array required | Version/duplicate IDs/entry budgets not validated; malformed dependency values can imply false |
| Thumbnail bytes | 2 MiB cap | Decoded dimensions/memory and local-image size not capped |
| Remote asset | 150 MiB cap, extension allowlist, declared dependency rejection | No signature/content-type/provider-checksum verification; local companion files not inferred |
| Output path | Sanitized name, Assets-prefix/full-path checks, unique filename | Symlink/reparse-point containment and path races need testing |
| Project write | Explicit action; remote gate defaults off | No rollback if asset creation succeeds but provenance fails |

Source: [CatalogClient](../Package/Editor/Core/CatalogClient.cs), [HostedJsonProvider](../Package/Editor/Providers/HostedJsonProvider.cs), [importer](../Package/Editor/Import/AssetImportService.cs), and [preview UI](../Package/Editor/UI/AssetExplorerWindow.cs).

## Proposed policy and experiment

Keep static manifests and conservative single-file imports. Before general third-party support, define allowed catalog/file/thumbnail origins, with explicit studio-host exceptions; separate loopback development from public-catalog trust. Do not simply forbid every CDN, since legitimate providers use them. Apply the selected policy to all request types and source-link navigation.

Add version and duplicate-ID validation, bounded JSON structure/field counts, image dimension limits, and cancellation/deadlines for complete body reads. Validate actual content where feasible and distinguish dependency information that is absent from independently verified completeness. Test malicious fixtures on a controlled local server, not against real internal infrastructure.

Required cases: redirect, ordinary HTTP, embedded credentials, cross-origin/private target, oversized body without Content-Length, corrupt JSON, duplicate ID, unknown schema, decompressed oversized response, huge image dimensions, traversal/symlink destination, and post-copy provenance failure. Keep archives/scripts blocked. See [Testing](Testing.md), FR-05/06/07, NFR-03/05, Delivery D2/D4.
