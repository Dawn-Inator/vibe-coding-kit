-- Refuse to remove any evidence; lock writers until rollback completes.
BEGIN;
LOCK TABLE kit_coordinator.jobs, kit_coordinator.events, kit_coordinator.receipts, kit_coordinator.outbox IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM kit_coordinator.jobs) OR EXISTS (SELECT 1 FROM kit_coordinator.events)
 OR EXISTS (SELECT 1 FROM kit_coordinator.receipts) OR EXISTS (SELECT 1 FROM kit_coordinator.outbox)
 THEN RAISE EXCEPTION 'coordinator is not empty'; END IF;
END $$;
DROP TABLE kit_coordinator.outbox;
DROP TABLE kit_coordinator.receipts;
DROP TABLE kit_coordinator.events;
DROP TABLE kit_coordinator.jobs;
DROP FUNCTION IF EXISTS kit_coordinator.guard_claim_v2();
DROP TABLE kit_coordinator.schema_version;
DROP SCHEMA kit_coordinator;
COMMIT;
