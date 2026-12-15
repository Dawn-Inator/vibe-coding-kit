import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../cli.mjs', import.meta.url));
const modules = ['monitoring', 'logging', 'tracing', 'alerting', 'operations', 'cost-governance'];
function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-ops-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function command(root, ...args) {
  return spawnSync(process.execPath, [cli, 'delivery', ...args, '--project-root', root], { encoding: 'utf8' });
}
function config(root, name) {
  return JSON.parse(readFileSync(join(root, '.vibe-coding/delivery', name), 'utf8'));
}
function good(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}
function configureMonitoring(root, ops) {
  Object.assign(ops.modules.monitoring, {
    region: 'test-region',
    rules: [
      {
        id: 'cpu',
        stage: 'dev',
        kind: 'ecs',
        namespace: 'acs_ecs_dashboard',
        metric: 'CPUUtilization',
        statistic: 'Average',
        operator: 'gte',
        threshold: 80,
        dimensions: { instanceId: 'example' },
      },
    ],
  });
  writeFileSync(join(root, '.vibe-coding/delivery/ops.json'), JSON.stringify(ops));
}

test('setup all is independent of tests, validates and plans, rejects missing and wrong-stage evidence', (t) => {
  const root = project(t);
  good(command(root, 'setup', '--profile', 'standard', '--testing', 'off', '--ops', 'all', '--topology', 'yes'));
  const installed = config(root, 'install.json');
  assert.ok(installed.components.includes('ops'));
  assert.ok(!installed.components.includes('quality'));
  const ops = config(root, 'ops.json');
  assert.equal(ops.version, 1);
  assert.deepEqual(Object.keys(ops.modules).sort(), [...modules].sort());
  assert.ok(ops.stages.includes('dev'));
  const topology = config(root, 'network/topology.json');
  for (const stage of ['dev', 'stg', 'prod'])
    for (const module of modules) {
      const id = `ops-${stage}-${module}`;
      assert.ok(topology.nodes.some((n) => n.id === id && n.environment === stage));
      assert.ok(topology.edges.some((e) => e.environment === stage && (e.from === id || e.to === id)));
      assert.ok(
        topology.edges
          .filter((e) => e.from === id || e.to === id)
          .every((e) => e.environment === stage && (e.from === `${stage}-service` || e.to === `${stage}-service`)),
      );
    }
  good(command(root, 'upgrade', '--check'));
  const preview = command(root, 'ops', 'plan', '--stage', 'dev');
  good(preview);
  assert.equal(JSON.parse(preview.stdout).modules.monitoring.unbound, true);
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin);
  const marker = join(root, 'provider-called');
  writeFileSync(join(fakeBin, 'aliyun'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  const collect = spawnSync(
    process.execPath,
    [cli, 'delivery', 'ops', 'collect', '--stage', 'dev', '--check', '--execute', 'yes', '--project-root', root],
    { encoding: 'utf8', env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` } },
  );
  good(collect);
  assert.equal(JSON.parse(collect.stdout).executed, false);
  assert.equal(existsSync(marker), false);
  configureMonitoring(root, ops);
  good(command(root, 'ops', 'validate'));
  good(command(root, 'ops', 'plan', '--stage', 'dev'));
  const input = { project: ops.project, stage: 'dev', observedAt: Date.now(), modules: {} };
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(input));
  assert.notEqual(command(root, 'ops', 'check', '--stage', 'dev', '--input', 'evidence.json').status, 0);
  input.stage = 'prod';
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(input));
  assert.notEqual(command(root, 'ops', 'check', '--stage', 'dev', '--input', 'evidence.json').status, 0);
  good(command(root, 'disable', '--components', 'ops'));
  assert.ok(existsSync(join(root, '.vibe-coding/delivery/ops.json')));
  assert.notEqual(command(root, 'ops', 'plan', '--stage', 'dev').status, 0);
});

test('none and subset remain explicit with rapid profile', (t) => {
  const none = project(t);
  good(command(none, 'setup', '--profile', 'rapid', '--testing', 'off', '--ops', 'none'));
  assert.ok(!config(none, 'install.json').components.includes('ops'));
  assert.ok(!existsSync(join(none, '.vibe-coding/delivery/ops.json')));
  const subset = project(t);
  good(
    command(
      subset,
      'setup',
      '--profile',
      'rapid',
      '--testing',
      'off',
      '--ops',
      'monitoring,logging',
      '--topology',
      'yes',
    ),
  );
  const ops = config(subset, 'ops.json');
  assert.deepEqual(Object.keys(ops.modules).sort(), ['logging', 'monitoring']);
  assert.deepEqual([...ops.stages].sort(), ['dev', 'prod']);
  const topology = config(subset, 'network/topology.json');
  assert.ok(topology.nodes.some((n) => n.id === 'ops-dev-monitoring'));
  assert.ok(!topology.nodes.some((n) => n.id === 'ops-stg-monitoring' || n.id === 'ops-dev-tracing'));
  good(command(subset, 'upgrade', '--check'));
  configureMonitoring(subset, ops);
  good(command(subset, 'ops', 'validate'));
  good(command(subset, 'ops', 'plan', '--stage', 'dev'));
});
