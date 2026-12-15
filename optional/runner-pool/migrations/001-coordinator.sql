-- Dedicated operator-selected control database only. Additive and safe to reapply.
BEGIN;
CREATE SCHEMA IF NOT EXISTS kit_coordinator;
CREATE TABLE IF NOT EXISTS kit_coordinator.schema_version (version integer PRIMARY KEY, installed_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS kit_coordinator.jobs (
 id text PRIMARY KEY, project text NOT NULL, revision text NOT NULL, module text NOT NULL,
 submission text NOT NULL, requirements jsonb NOT NULL, state text NOT NULL DEFAULT 'queued'
   CHECK (state IN ('queued','running','finished','cancelled')), attempt integer NOT NULL DEFAULT 0,
 token text, host text, physical_host text, pool text, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(project,revision,module,submission)
);
ALTER TABLE kit_coordinator.jobs ADD COLUMN IF NOT EXISTS physical_host text;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM kit_coordinator.schema_version WHERE version=2) THEN
   CREATE UNIQUE INDEX IF NOT EXISTS kit_coordinator_one_running_per_physical_host ON kit_coordinator.jobs ((COALESCE(physical_host, host))) WHERE state = 'running';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS kit_coordinator.events (
 job_id text NOT NULL REFERENCES kit_coordinator.jobs(id), attempt integer NOT NULL, event_id text NOT NULL,
 payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(job_id,attempt,event_id)
);
CREATE TABLE IF NOT EXISTS kit_coordinator.receipts (
 job_id text NOT NULL REFERENCES kit_coordinator.jobs(id), attempt integer NOT NULL,
 payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(job_id,attempt)
);
CREATE TABLE IF NOT EXISTS kit_coordinator.outbox (
 id text PRIMARY KEY, job_id text NOT NULL, attempt integer NOT NULL, payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), delivered_at timestamptz,
 UNIQUE(job_id,attempt), FOREIGN KEY(job_id,attempt) REFERENCES kit_coordinator.receipts(job_id,attempt)
);
INSERT INTO kit_coordinator.schema_version(version) VALUES (1) ON CONFLICT DO NOTHING;
COMMIT;
