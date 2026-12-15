import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { outcome, executionStatus } from '../../src/outcome.mjs';
test('default stages do not imply acceptance or admission', () => {
  assert.deepEqual(outcome(), {
    execution: 'not-run',
    acceptance: 'not-run',
    integration: 'not-run',
    admission: 'not-granted',
    deployment: 'not-run',
  });
});
test('actual policy templates exit successfully for passed feedback and reject failures', () => {
  const root = mkdtempSync(join(tmpdir(), 'policy-template-'));
  try {
    const policy = join(root, '.vibe-coding/delivery/policy'),
      kit = join(root, '.vibe-coding/kit/src/delivery');
    mkdirSync(policy, { recursive: true });
    mkdirSync(kit, { recursive: true });
    for (const name of ['github', 'pre-commit'])
      copyFileSync(
        new URL(`../../templates/delivery/policy/${name}.mjs`, import.meta.url),
        join(policy, `${name}.mjs`),
      );
    writeFileSync(
      join(kit, 'index.mjs'),
      'export async function run() { return JSON.parse(process.env.MOCK_RESULT); }\n',
    );
    for (const name of ['github', 'pre-commit'])
      for (const result of [
        { ok: true, admitted: false, feedbackOnly: true },
        { ok: true, admitted: false },
        { ok: false, admitted: false },
      ]) {
        const child = spawnSync(process.execPath, [join(policy, `${name}.mjs`)], {
          env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request', MOCK_RESULT: JSON.stringify(result) },
          encoding: 'utf8',
        });
        assert.equal(child.status, result.ok ? 0 : 1, child.stderr);
      }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('execution states normalize without inventing success', () => {
  for (const [input, expected] of [
    ['succeeded', 'passed'],
    ['completed', 'passed'],
    ['submitted', 'queued'],
    ['planned', 'planned'],
    ['queued', 'queued'],
    ['running', 'running'],
    ['passed', 'passed'],
    ['failed', 'failed'],
    ['blocked', 'blocked'],
    ['cancelled', 'cancelled'],
    ['unknown', 'unknown'],
    ['not-run', 'not-run'],
    ['simulated', 'simulated'],
    ['partial', 'partial'],
    ['infra', 'unknown'],
    ['other', 'unknown'],
    [undefined, 'unknown'],
  ])
    assert.equal(executionStatus(input), expected);
});
