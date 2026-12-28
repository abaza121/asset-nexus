CREATE TABLE captures (
 id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), revision TEXT NOT NULL,
 preset TEXT NOT NULL, requester TEXT NOT NULL REFERENCES tokens(id),
 status TEXT NOT NULL, worker TEXT REFERENCES tokens(id), scope_digest TEXT,
 started_ms INTEGER, lease_ms INTEGER, error_code TEXT, manifest TEXT,
 created_at TEXT NOT NULL
);
CREATE TABLE workers (principal TEXT PRIMARY KEY REFERENCES tokens(id), last_seen_ms INTEGER NOT NULL);
CREATE TABLE artifacts (job_id TEXT NOT NULL REFERENCES captures(id), view TEXT NOT NULL, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL, PRIMARY KEY(job_id,view));
