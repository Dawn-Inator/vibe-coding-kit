import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const kit = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cli = join(kit, 'cli.mjs');
function invoke(root, ...args) {
  return spawnSync(process.execPath, [cli, 'delivery', ...args, '--project-root', root], {
    encoding: 'utf8',
    timeout: 30000,
  });
}
function success(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const value = JSON.parse(result.stdout);
  assert.equal(value.ok, true, JSON.stringify(value));
  return value;
}
function failed(result) {
  if (result.status !== 0) return;
  assert.equal(JSON.parse(result.stdout).ok, false);
}

test('CLI journey: rapid, standard, scale and evidence-bound estate verification', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'estate-journey-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const setup = (...args) => success(invoke(root, 'setup', ...args, '--confirm', 'yes'));
  const estatePath = join(root, '.vibe-coding/delivery/estate.json');
  setup('--profile', 'rapid');
  assert.equal(existsSync(estatePath), false);
  assert.equal(existsSync(join(root, '.vibe-coding/delivery/network/topology.json')), false);
  setup('--profile', 'standard', '--topology', 'yes');
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/network/topology.json')));
  setup(
    '--profile',
    'scale',
    '--testing',
    'hybrid',
    '--machines',
    '2',
    '--ops',
    'monitoring',
    '--builds',
    'android,ios',
  );
  const model = JSON.parse(readFileSync(estatePath, 'utf8'));
  assert.equal(model.tier, 'scale');
  model.stages.forEach((stage) => {
    stage.domain = `${stage.id}.fixture-real.net`;
  });
  writeFileSync(estatePath, JSON.stringify(model));
  const check = success(invoke(root, 'estate', 'check'));
  const plan = success(invoke(root, 'estate', 'plan'));
  const render = success(invoke(root, 'estate', 'render'));
  assert.equal(check.digest, plan.digest);
  assert.equal(render.digest, plan.digest);
  assert.ok(render.diagram);
  const now = Date.now();
  const evidence = {
    project: model.project,
    source: 'observed',
    collector: 'fixture-collector',
    digest: plan.digest,
    stages: model.stages.map((stage) => ({
      stage: stage.id,
      observedAt: now,
      dnsTls: stage.services
        .filter((s) => s.public)
        .map((s) => ({
          hostname: `${s.id}.${stage.domain}`,
          addresses: ['8.8.8.8'],
          tlsHostname: `${s.id}.${stage.domain}`,
          tlsValid: true,
          tlsExpiresAt: now + 86400000,
          observedAt: now,
        })),
      health: stage.services.flatMap((s) =>
        s.hosts.map((host) => ({ service: s.id, host, port: s.port, healthy: true, observedAt: now })),
      ),
      recovery: {
        stage: stage.id,
        observedAt: now,
        drillId: 'fixture-drill',
        isolated: true,
        cleanupConfirmed: true,
        rpoMinutes: stage.rpoMinutes,
        rtoMinutes: stage.rtoMinutes,
        data: stage.data,
      },
    })),
  };
  const evidencePath = join(root, 'evidence.json');
  const write = () => writeFileSync(evidencePath, JSON.stringify(evidence));
  write();
  success(invoke(root, 'estate', 'verify', '--input', 'evidence.json'));
  evidence.digest = '0'.repeat(64);
  write();
  failed(invoke(root, 'estate', 'verify', '--input', 'evidence.json'));
  evidence.digest = plan.digest;
  evidence.stages[0].observedAt = now - 2 * 86400000;
  write();
  failed(invoke(root, 'estate', 'verify', '--input', 'evidence.json'));
  model.project = 'custom-project';
  const edited = JSON.stringify(model, null, 2) + '\n';
  writeFileSync(estatePath, edited);
  success(invoke(root, 'upgrade'));
  assert.equal(readFileSync(estatePath, 'utf8'), edited);
});
