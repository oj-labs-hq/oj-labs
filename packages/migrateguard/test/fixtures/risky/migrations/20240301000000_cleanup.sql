-- Remove the legacy import code now that the importer is gone.
ALTER TABLE users DROP COLUMN legacy_code;
