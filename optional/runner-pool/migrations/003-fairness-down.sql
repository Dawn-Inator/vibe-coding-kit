BEGIN;
LOCK TABLE kit_coordinator.jobs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM kit_coordinator.jobs WHERE state='running') THEN RAISE EXCEPTION 'stop and fence all running workers before downgrade'; END IF; END $$;
ALTER TABLE kit_coordinator.jobs DROP COLUMN IF EXISTS last_served_at;
DELETE FROM kit_coordinator.schema_version WHERE version=3;
COMMIT;
