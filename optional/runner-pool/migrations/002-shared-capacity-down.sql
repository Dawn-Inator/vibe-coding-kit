-- Quiesce workers first. Preserve all jobs, receipts and events.
BEGIN;
LOCK TABLE kit_coordinator.jobs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM kit_coordinator.jobs WHERE state='running') THEN
   RAISE EXCEPTION 'stop and fence all running workers before downgrade';
 END IF;
END $$;
DROP TRIGGER IF EXISTS guard_claim_v2 ON kit_coordinator.jobs;
DROP FUNCTION IF EXISTS kit_coordinator.guard_claim_v2();
CREATE UNIQUE INDEX IF NOT EXISTS kit_coordinator_one_running_per_physical_host ON kit_coordinator.jobs ((COALESCE(physical_host,host))) WHERE state='running';
ALTER TABLE kit_coordinator.jobs DROP COLUMN IF EXISTS host_reservation;
DELETE FROM kit_coordinator.schema_version WHERE version=2;
COMMIT;
