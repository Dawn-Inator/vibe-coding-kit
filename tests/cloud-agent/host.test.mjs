import test from 'node:test';
import assert from 'node:assert/strict';
import { executeHost } from '../../src/cloud-agent/host.mjs';
const p = {
  project: 'project',
  requestId: '12345678-1234-4234-8234-123456789abc',
  revision: 'a'.repeat(40),
  module: 'api',
};
test('operation cannot be overridden or execute arbitrary commands', async () => {
  await assert.rejects(executeHost('host-test', { ...p, operation: 'deploy-dev' }, {}));
  await assert.rejects(executeHost('shell', p, {}));
  await assert.rejects(executeHost('host-test', { ...p, command: 'id' }, {}));
});
test('absolute trusted checkout root is mandatory', async () => {
  await assert.rejects(executeHost('host-test', p, { KIT_CLOUD_AGENT_ROOT: 'relative' }));
});

test('trusted local fixture executes quality, build, and dev release', async (t) => {
  const { mkdtempSync, realpathSync, readFileSync, writeFileSync, readdirSync, rmSync } =
    await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { run } = await import('../../src/delivery/index.mjs');
  const { run: release } = await import('../../src/release/index.mjs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-agent-host-')));
  const lock = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-agent-lock-')));
  const previous = process.env.KIT_HOST_LOCK_DIRECTORY;
  t.after(() => {
    if (previous === undefined) delete process.env.KIT_HOST_LOCK_DIRECTORY;
    else process.env.KIT_HOST_LOCK_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  });
  if (typeof process.getuid !== 'function') {
    process.env.KIT_HOST_LOCK_DIRECTORY = lock;
    const env = { KIT_CLOUD_AGENT_ROOT: root, KIT_HOST_LOCK_DIRECTORY: lock };
    const common = { project: 'project', requestId: p.requestId, revision: p.revision };
    for (const [operation, extra] of [
      ['host-test', { module: 'api' }],
      ['host-build', { recipe: 'web' }],
      ['deploy-dev', {}],
    ]) {
      await assert.rejects(executeHost(operation, { ...common, ...extra }, env), /host directory/i);
    }
    return;
  }
  const initialized = await run(root, 'init', {
    components: 'quality,architecture,policy,release,build,cloud-agent',
    example: 'yes',
    branchMode: 'standard',
    testMode: 'standard',
    trigger: 'manual',
  });
  assert.equal(initialized.ok, true);
  const file = (name) => join(root, '.vibe-coding/delivery', name);
  const cfg = JSON.parse(readFileSync(file('cloud-agent.json'), 'utf8'));
  cfg.operations = ['host-test', 'host-build', 'deploy-dev'];
  writeFileSync(file('cloud-agent.json'), JSON.stringify(cfg));
  const releaseConfig = JSON.parse(readFileSync(file('release.json'), 'utf8'));
  releaseConfig.adapters = {
    deploy: ['node', 'adapter.mjs', 'deploy'],
    readback: ['node', 'adapter.mjs', 'readback'],
  };
  writeFileSync(file('release.json'), JSON.stringify(releaseConfig));
  writeFileSync(
    join(root, 'adapter.mjs'),
    `import fs from 'node:fs'; let s=''; for await (const c of process.stdin) s+=c; const p=JSON.parse(s); const f='.kit-delivery/adapter.json'; if(process.argv[2]==='deploy') fs.writeFileSync(f,JSON.stringify({environment:p.candidate.environment,revision:p.candidate.revision,artifactSha256:p.candidate.artifact?.sha256||null})); console.log(process.argv[2]==='readback'?fs.readFileSync(f,'utf8'):'{}');`,
  );
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init');
  git('symbolic-ref', 'HEAD', 'refs/heads/develop');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  process.env.KIT_HOST_LOCK_DIRECTORY = lock;
  const env = { KIT_CLOUD_AGENT_ROOT: root, KIT_HOST_LOCK_DIRECTORY: lock };
  const requestId = '12345678-1234-4234-8234-123456789abc';
  const common = { project: cfg.project, requestId, revision };
  for (const module of ['orders', 'stock', 'client'])
    assert.equal((await executeHost('host-test', { ...common, module }, env)).ok, true);
  const runs = {};
  for (const runId of readdirSync(join(root, '.kit-delivery/receipts')))
    for (const name of readdirSync(join(root, '.kit-delivery/receipts', runId)))
      runs[name.replace(/\.json$/, '')] = runId;
  const candidate = await release(root, 'check', {
    revision,
    environment: 'dev',
    runs: JSON.stringify(runs),
  });
  assert.equal(candidate.ok, true, JSON.stringify(candidate));
  const built = await executeHost('host-build', { ...common, recipe: 'android-apk' }, env);
  assert.equal(built.ok, true);
  assert.equal(built.buildMode, 'synthetic');
  assert.match(built.artifactId, /^artifact-/);
  assert.match(built.artifactSha256, /^[a-f0-9]{64}$/);
  assert.equal((await executeHost('deploy-dev', common, env)).ok, true);
});

test('registered command templates preserve validated request parameters', async () => {
  const { readFileSync } = await import('node:fs');
  const { validateRequest } = await import('../../src/cloud-agent/contract.mjs');
  for (const [operation, extra] of [
    ['host-test', { module: 'api' }],
    ['host-build', { recipe: 'web' }],
    ['deploy-dev', {}],
  ]) {
    const request = validateRequest({
      version: 1,
      operation,
      project: 'project',
      requestId: p.requestId,
      revision: p.revision,
      ...extra,
    });
    const script = readFileSync(
      new URL(`../../templates/delivery/cloud-agent/commands/${operation}.sh`, import.meta.url),
      'utf8',
    );
    const match = /<<'KIT_REQUEST'\n([^\n]+)\nKIT_REQUEST(?:\n|$)/.exec(script);
    assert.ok(match, `missing fixed heredoc for ${operation}`);
    const { version, operation: fixed, ...parameters } = request;
    const rendered = match[1].replace(/{{([a-zA-Z]+)}}/g, (_, key) => {
      assert.ok(Object.hasOwn(parameters, key));
      return parameters[key];
    });
    assert.deepEqual(JSON.parse(rendered), parameters);
    assert.match(script, new RegExp(`host\\.mjs ${operation} <<'KIT_REQUEST'`));
  }
});
