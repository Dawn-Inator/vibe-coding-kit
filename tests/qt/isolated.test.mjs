import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const template = readFileSync(
  new URL('../../templates/delivery/policy/isolated-feedback.example.yml', import.meta.url),
  'utf8',
);
const manual = readFileSync(
  new URL('../../templates/delivery/policy/workflow.example.yml', import.meta.url),
  'utf8',
);
test('反馈模板明确隔离、只读且检查精确 SHA 和同仓库', () => {
  for (const part of [
    'kit-isolated-feedback',
    'kit-feedback-ephemeral',
    'contents: read',
    'persist-credentials: false',
    'submodules: false',
    'git rev-parse HEAD',
    'pr.merge_commit_sha !== sha',
    'pr?.head?.repo?.full_name',
    'event.after !== sha',
  ])
    assert.ok(template.includes(part), part);
  assert.match(template, /actions\/checkout@[a-f0-9]{40}/);
  assert.doesNotMatch(template, /pull_request_target|workflow_dispatch|secrets\.|delivery policy run/);
});
test('受信任手动模板仍与反馈流程分离', () => {
  assert.match(manual, /workflow_dispatch/);
  assert.match(manual, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(manual, /kit-isolated-feedback/);
});
