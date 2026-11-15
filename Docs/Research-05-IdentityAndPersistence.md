# Research 05: identity, persistence, and recovery

Researched/accessed 2026-11-14. Question: how can curation survive failures and future portability without unnecessary infrastructure?

## Local evidence

[LocalFolderProvider](../Package/Editor/Providers/LocalFolderProvider.cs) hashes the absolute slash-normalized path. The ID changes when a file moves or a workspace is cloned elsewhere, and no case or symlink canonicalization is applied. `GetAssetAsync` finds IDs by rescanning, capped at 100,000 matches.

[HostedJsonProvider](../Package/Editor/Providers/HostedJsonProvider.cs) hashes the exact manifest URL for provider identity and uses entry IDs for asset identity. Moving a catalog URL changes all corresponding global IDs even if `catalogId` is unchanged. Duplicate entry IDs are not rejected.

[AnnotationStore](../Package/Editor/Core/AnnotationStore.cs) stores annotations and collections together, writes temp/delete/move, and substitutes an empty in-memory document on load failure. There is no schema version, lock, backup recovery, or migration. [Provenance](../Package/Editor/Import/AssetImportService.cs) is a separately rewritten JSON list after asset import; it is not a transaction spanning the output asset and records.

## External evidence

Unity stores imported asset identity in companion `.meta` files; keeping them with assets preserves references. This identity can help files inside a Unity project but does not identify all external or remote catalog entries. [Unity asset metadata](https://docs.unity3d.com/6000.0/Documentation/Manual/AssetMetadata.html).

The .NET `File.Replace` API describes replacing one file with another while optionally backing up the replaced file. Platform/runtime/filesystem behavior still needs Unity-specific testing; the API alone does not make a multi-file import transactional. [Microsoft File.Replace](https://learn.microsoft.com/en-us/dotnet/api/system.io.file.replace).

## Recommendation and alternatives

Keep project JSON for the initial single-writer workflow. First add explicit schema versions, load validation, backup-preserving replacement, and a recovery path that never overwrites the only corrupt original without preserving it. Test replace behavior on the actual supported Unity runtimes/filesystems and separately handle initial file creation.

Before changing identity, define migration aliases for annotations, collection members, and provenance. Evaluate Unity GUIDs for in-project files, assigned sidecar IDs for external files, and content hashes as optional deduplication evidence. Content hashes identify bytes rather than editable logical assets; they cost reads and change with edits. For hosted catalogs, publisher identity/relocation mapping needs a collision policy before replacing URL hashing.

SQLite and team synchronization are deferred: current problems can be addressed in the existing store, and shared writes introduce conflict/auth/backup requirements that the confirmed brief does not demand.

## Verification experiment

Create curation for a remote-only item; restart and inspect it. Simulate malformed JSON, interrupted replace, disk-write failure, stale temp files, a moved local file, and a changed catalog URL using disposable project data. Assert original/backup recovery and visible errors, then verify any proposed migration preserves all references. Exercise failure after copy but before provenance and define recoverable cleanup/job state.

Relates to FR-04/07/10, NFR-05, Delivery D3/D4. No migration, crash simulation, or data repair was performed in this session.
