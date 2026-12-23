ALTER TABLE assets ADD COLUMN archived_at TEXT;
-- A permanent delete is recorded before any file is removed and completed afterwards,
-- so an interrupted delete can be finished. Deleted rows stay for their history.
ALTER TABLE assets ADD COLUMN delete_requested_at TEXT;
ALTER TABLE assets ADD COLUMN deleted_at TEXT;
CREATE INDEX assets_revision ON assets(revision);
