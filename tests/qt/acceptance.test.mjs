import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPolicy } from '../../src/policy/selection.mjs';
test('feedback and integration keep formal gates non-admitting', async () => {
  for (const mode of ['feedback', 'integration']) {
    const result = await selectPolicy({ check: true, acceptance: mode }, null);
    const branches = result.files['branch-policy.json'].branches,
      gates = result.files['gates.json'].gates;
    for (const row of branches.filter((r) => r.environment !== 'dev')) {
      assert.equal(gates[row.gate].scope, 'all');
      assert.equal(gates[row.gate].release, false);
      assert.equal(gates[row.gate].architecture, false);
      assert.equal(!!gates[row.gate].integrations, mode === 'integration' && row.gate !== 'candidate');
    }
  }
});
test('legacy remains unchanged and unknown acceptance fails', async () => {
  const result = await selectPolicy({ check: true }, null);
  assert.equal(result.selection.acceptance, undefined);
  assert.equal(result.files['gates.json'].gates.production.release, true);
  await assert.rejects(selectPolicy({ check: true, acceptance: 'other' }, null));
});
test('integration scheduler executes tasks and blocks failed dependencies', async () => {
  const { runIntegrations } = await import('../../src/release/index.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'policy-integration-'));
  const task = (id, code, extra = {}) => ({
    id,
    command: [process.execPath, '-e', code],
    timeoutMs: 5000,
    inputs: [],
    ...extra,
  });
  try {
    const result = await runIntegrations(root, {
      maxParallel: 2,
      integrations: [
        task('good', 'console.log(JSON.stringify({passed:1,failed:0,skipped:0}))'),
        task('bad', 'process.exit(1)'),
        task('after', 'console.log(JSON.stringify({passed:1,failed:0,skipped:0}))', {
          dependsOn: ['bad'],
          reason: 'requires bad',
        }),
      ],
    });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.results.map((x) => x.status),
      ['passed', 'failed', 'blocked'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('explicit defaults preserve legacy and rapid rejects formal acceptance', async () => {
  const rapid = await selectPolicy(
    { check: true, branchMode: 'rapid', acceptance: 'feedback' },
    { acceptance: 'integration' },
  );
  assert.equal(rapid.selection.acceptance, undefined);
  assert.equal(rapid.files['gates.json'].gates['rapid-prod'].scope, 'affected');
  const standard = await selectPolicy(
    { check: true, branchMode: 'standard', acceptance: 'release' },
    { acceptance: 'feedback' },
  );
  assert.equal(standard.selection.acceptance, undefined);
  assert.equal(standard.files['gates.json'].gates.candidate.release, false);
  await assert.rejects(selectPolicy({ check: true, branchMode: 'rapid', acceptance: 'integration' }, null));
  await assert.rejects(selectPolicy({ check: true, branchMode: 'rapid', acceptance: 'release' }, null));
});
test('delivery setup preserves default rapid and standard gates', async () => {
  const { run } = await import('../../src/delivery/index.mjs');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  for (const profile of ['rapid', 'standard']) {
    const root = mkdtempSync(join(tmpdir(), 'acceptance-'));
    try {
      await run(root, 'setup', { profile, testing: 'local', confirm: 'yes' });
      const gates = JSON.parse(readFileSync(join(root, '.vibe-coding/delivery/gates.json'), 'utf8')).gates;
      if (profile === 'rapid') assert.equal(gates['rapid-prod'].scope, 'affected');
      else {
        assert.equal(gates.candidate.release, false);
        assert.equal(gates.production.release, true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('admission engine digest covers selection and execution dependencies', async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../src/policy/config.mjs',import.meta.url),'utf8');
 for (const path of ['./selection.mjs','../profiles.mjs','../delivery/catalog.mjs','../delivery/history.mjs','../dispatch/index.mjs','../github-delivery/slots.mjs','../github-delivery/host-lease.mjs']) assert.ok(source.includes("'"+path+"'"),path);
});
