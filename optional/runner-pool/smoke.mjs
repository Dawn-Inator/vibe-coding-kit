import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { run } from '../../src/coordinator/index.mjs';

// Opt in only against an empty, dedicated operator-owned control database.
if (process.env.KIT_COORDINATOR_TEST !== 'yes')
  throw new Error('Set KIT_COORDINATOR_TEST=yes only for a disposable database');
{
  const database = process.env.KIT_COORDINATOR_TEST_DB;
  assert.ok(process.env.PGSERVICE && database, 'set PGSERVICE and KIT_COORDINATOR_TEST_DB');
  await run(process.cwd(), 'migrate', { testDb: 'yes', database });
  const sql = `BEGIN;
  DO $$ BEGIN IF current_database() <> :'expected' THEN RAISE EXCEPTION 'wrong database'; END IF; END $$;
  INSERT INTO kit_coordinator.jobs(id,project,revision,module,submission,requirements,state,attempt,token,host,lease_until)
    VALUES ('test-job','test','0000000000000000000000000000000000000000','orders','test','{}','running',2,'current','test-host',clock_timestamp()+interval '1 minute');
  DO $$ BEGIN
    UPDATE kit_coordinator.jobs SET state='finished' WHERE id='test-job' AND attempt=1 AND token='stale' AND lease_until>clock_timestamp();
    IF FOUND THEN RAISE EXCEPTION 'stale attempt wrote'; END IF;
  END $$;
  ROLLBACK;`;
  // Guard outside DO: psql variables are not expanded inside dollar-quoted bodies.
  const guarded = sql.replace(
    "DO $$ BEGIN IF current_database() <> :'expected' THEN RAISE EXCEPTION 'wrong database'; END IF; END $$;",
    `SELECT 1 / CASE WHEN current_database() = :'expected' THEN 1 ELSE 0 END;`,
  );
  const result = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', `expected=${database}`], {
    input: guarded,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
}
