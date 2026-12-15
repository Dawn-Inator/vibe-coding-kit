// platform-gate: posix-only
import test from 'node:test';
import assert from 'node:assert/strict';

test(
  'standard main production stages a matching trusted artifact and passes its ID only when supplied',
  async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const crypto = await import('node:crypto');
    const { spawnSync } = await import('node:child_process');
    const { selectPolicy } = await import('../../src/policy/selection.mjs');
    const selection = await selectPolicy({
      branchMode: 'standard',
      testMode: 'standard',
      trigger: 'manual',
      check: true,
    });
    const main = selection.files['branch-policy.json'].branches.find((item) => item.pattern === 'main');
    assert.equal(main.environment, 'prod');
    assert.equal(selection.files['gates.json'].gates[main.gate].release, true);
    const rapid = await selectPolicy({
      branchMode: 'rapid',
      testMode: 'standard',
      trigger: 'manual',
      check: true,
    });
    const rapidMain = rapid.files['branch-policy.json'].branches.find((item) => item.pattern === 'main');
    assert.equal(rapid.files['gates.json'].gates[rapidMain.gate].release, false);
    const workflow = fs.readFileSync(
      new URL('../../templates/delivery/policy/workflow.example.yml', import.meta.url),
      'utf8',
    );
    assert.match(workflow, /ARTIFACT_ID: \$\{\{ inputs\.artifact \}\}/);
    assert.match(workflow, /if \[ -n "\$ARTIFACT_ID" \]; then set -- "\$@" --artifact "\$ARTIFACT_ID"; fi/);
    const script = workflow.match(/          node <<'NODE'\n([\s\S]*?)\n          NODE/);
    assert.ok(script);
    const code = script[1]
      .split('\n')
      .map((line) => line.slice(10))
      .join('\n');
    const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kit-policy-artifact-'));
    const store = path.join(temp, 'store');
    const workspace = path.join(temp, 'workspace');
    try {
      fs.mkdirSync(store, { mode: 0o700 });
      fs.mkdirSync(workspace, { mode: 0o700 });
      fs.mkdirSync(path.join(store, 'artifacts'));
      fs.mkdirSync(path.join(store, 'files'));
      const id = 'artifact-fixture';
      const revision = 'a'.repeat(40);
      const content = Buffer.from('trusted fixture');
      const manifest = {
        id,
        revision,
        file: `.kit-delivery/files/${id}.tar`,
        sha256: crypto.createHash('sha256').update(content).digest('hex'),
      };
      fs.writeFileSync(path.join(store, 'artifacts', `${id}.json`), JSON.stringify(manifest));
      fs.writeFileSync(path.join(store, 'files', `${id}.tar`), content);
      const env = { ...process.env, KIT_POLICY_ARTIFACT_STORE: store, ARTIFACT_ID: id, GITHUB_SHA: revision };
      const staged = spawnSync(process.execPath, ['-e', code], { cwd: workspace, env, encoding: 'utf8' });
      assert.equal(staged.status, 0, staged.stderr);
      assert.deepEqual(fs.readFileSync(path.join(workspace, manifest.file)), content);
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(workspace, '.kit-delivery/artifacts', `${id}.json`))),
        manifest,
      );
      const invalid = spawnSync(process.execPath, ['-e', code], {
        cwd: workspace,
        env: { ...env, ARTIFACT_ID: '../../outside' },
        encoding: 'utf8',
      });
      assert.notEqual(invalid.status, 0);
      const wrongRevision = spawnSync(process.execPath, ['-e', code], {
        cwd: workspace,
        env: { ...env, GITHUB_SHA: 'b'.repeat(40) },
        encoding: 'utf8',
      });
      assert.notEqual(wrongRevision.status, 0);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  },
);
