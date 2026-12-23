CREATE TABLE uploads (
 id TEXT PRIMARY KEY, principal TEXT NOT NULL, route TEXT NOT NULL, receipt_key TEXT NOT NULL,
 name TEXT NOT NULL, extension TEXT NOT NULL, revision TEXT, size_bytes INTEGER,
 stage TEXT NOT NULL CHECK(stage IN ('receiving','staged','done','failed'))
);
