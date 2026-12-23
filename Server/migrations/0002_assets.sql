CREATE TABLE assets (
 id TEXT PRIMARY KEY, relative_path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 asset_type TEXT NOT NULL, extension TEXT NOT NULL, size_bytes INTEGER NOT NULL,
 revision TEXT NOT NULL, available INTEGER NOT NULL, discovered_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
