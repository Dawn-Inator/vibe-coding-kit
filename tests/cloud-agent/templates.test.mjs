import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const dir = new URL('../../templates/delivery/cloud-agent/deploy/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');
test('broker example starts with read-only operations and no grants', () => {
  const config = JSON.parse(read('config.example.json'));
  assert.deepEqual(config.operations, ['host-status']);
  assert.deepEqual(config.grants, []);
  assert.deepEqual(Object.keys(config.aliyun.commands).sort(), ['deploy-dev', 'host-build', 'host-test']);
});
test('templates bind loopback and contain no credentials', () => {
  assert.match(read('Caddyfile'), /reverse_proxy 127\.0\.0\.1:8787/);
  assert.match(
    read('cloud-agent.service'),
    /ExecStart=\/opt\/node26\/bin\/node \/opt\/trusted-kit\/src\/cloud-agent\/server\.mjs/,
  );
  for (const line of read('env.example').trim().split('\n')) assert.match(line, /^[A-Z_]+=$/);
  assert.match(
    read('session-bootstrap.example.sh'),
    /\/opt\/trusted-kit\/cli\.mjs delivery cloud-agent bootstrap/,
  );
});
