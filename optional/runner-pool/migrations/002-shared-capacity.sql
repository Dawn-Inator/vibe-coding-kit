-- Upgrade with existing jobs preserved.
BEGIN;
-- Older runners still use the same advisory host lock and cannot join an occupied host.
-- Null reservations from older runners force conservative exclusivity in new claims.
ALTER TABLE kit_coordinator.jobs ADD COLUMN IF NOT EXISTS host_reservation jsonb;
CREATE OR REPLACE FUNCTION kit_coordinator.guard_claim_v2() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.state='running' AND (OLD.state IS DISTINCT FROM 'running' OR OLD.token IS DISTINCT FROM NEW.token)
    AND (current_setting('kit_coordinator.claim_version', true) IS DISTINCT FROM CASE WHEN EXISTS (SELECT 1 FROM kit_coordinator.schema_version WHERE version=3) THEN '3' ELSE '2' END OR NEW.host_reservation IS NULL) THEN
   RAISE EXCEPTION 'runner upgrade required';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_claim_v2 ON kit_coordinator.jobs;
CREATE TRIGGER guard_claim_v2 BEFORE UPDATE ON kit_coordinator.jobs FOR EACH ROW EXECUTE FUNCTION kit_coordinator.guard_claim_v2();
DROP INDEX IF EXISTS kit_coordinator.kit_coordinator_one_running_per_physical_host;
INSERT INTO kit_coordinator.schema_version(version) VALUES (2) ON CONFLICT DO NOTHING;
COMMIT;
