CREATE TABLE library (id TEXT PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 0);
CREATE TABLE tokens (id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK(role IN ('admin','agent','capture-worker')), label TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
