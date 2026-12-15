import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflowsDir = new URL('../../.github/workflows/', import.meta.url);
const ci = readFileSync(new URL('ci.yml', workflowsDir), 'utf8');

test('CI installs Go on every runner before the backend analyzer toolchains are used', () => {
  const setupGo = ci.indexOf('uses: actions/setup-go@');
  const toolchains = ci.indexOf('- name: Record backend analyzer toolchains');
  const manifest = ci.indexOf('run: node tests/run.mjs');
  assert.ok(setupGo >= 0, 'ci.yml sets up Go explicitly instead of relying on the runner image');
  assert.ok(setupGo < toolchains && toolchains < manifest);
  assert.doesNotMatch(
    ci.slice(ci.indexOf('steps:'), setupGo),
    /\n      -? *if:/u,
    'the toolchain setup applies to every matrix runner',
  );
});

test('every workflow pins third-party actions to a full commit SHA', () => {
  for (const name of readdirSync(workflowsDir).filter((file) => file.endsWith('.yml'))) {
    const workflow = readFileSync(new URL(name, workflowsDir), 'utf8');
    for (const [, ref] of workflow.matchAll(/uses: ([^\s#]+)/gu)) {
      assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/u, `${name}: ${ref} is pinned to a commit SHA`);
    }
  }
});

test('CI runs only on explicit manual dispatch', () => {
  const trigger = ci.slice(ci.indexOf('\non:'), ci.indexOf('\npermissions:'));
  assert.match(trigger, /^\non:\s*\n  workflow_dispatch:\s*$/u);
});

test('Node 26 is the single declared runtime across CI and local version selectors', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.engines.node, '26.x');
  assert.equal(lock.packages[''].engines.node, packageJson.engines.node);
  assert.equal(readFileSync(new URL('../../.nvmrc', import.meta.url), 'utf8').trim(), '26');
  assert.equal(readFileSync(new URL('../../.node-version', import.meta.url), 'utf8').trim(), '26');
  const matrix = ci.match(/        node:\s*\n((?:          - .*\n)+)/u);
  assert.ok(matrix, 'CI declares an explicit Node matrix');
  assert.deepEqual(
    [...matrix[1].matchAll(/          - (\S+)/gu)].map((match) => match[1]),
    ['26'],
  );
  assert.match(ci, /node-version: \$\{\{ matrix\.node \}\}/u);
});

test('manual CI is limited to trusted main and self-hosted OS-specific runners', () => {
  assert.match(
    ci,
    /if: \$\{\{ github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' \}\}/u,
  );
  assert.match(ci, /runs-on: \[self-hosted, '\$\{\{ matrix\.os \}\}', kit-ci\]/u);
  const os = ci.match(/        os:\s*\n((?:          - .*\n)+)/u);
  assert.ok(os);
  assert.deepEqual(
    [...os[1].matchAll(/          - (\S+)/gu)].map((m) => m[1]),
    ['Linux', 'macOS', 'Windows'],
  );
  assert.doesNotMatch(ci, /(?:ubuntu|macos|windows)-latest/u);
});
