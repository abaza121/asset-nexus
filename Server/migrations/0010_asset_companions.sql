CREATE TABLE asset_companions (
 asset_id TEXT NOT NULL REFERENCES assets(id), relative_path TEXT NOT NULL,
 size_bytes INTEGER NOT NULL, revision TEXT NOT NULL,
 PRIMARY KEY(asset_id, relative_path)
);
