BEGIN;
ALTER TABLE kit_coordinator.jobs ADD COLUMN IF NOT EXISTS last_served_at timestamptz;
UPDATE kit_coordinator.jobs SET last_served_at=updated_at WHERE attempt>0 AND last_served_at IS NULL;
INSERT INTO kit_coordinator.schema_version(version) VALUES (3) ON CONFLICT DO NOTHING;
COMMIT;
