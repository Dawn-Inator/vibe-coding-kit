import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { inspectOptionalComponent, installOptionalComponent } from '../../src/optional/runtime.mjs';

function fixture(t, id = 'lark') {
  const root = mkdtempSync(join(tmpdir(), 'kit-optional-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kitRoot = join(root, 'kit');
  mkdirSync(join(kitRoot, 'optional', id), { recursive: true });
  return { kitRoot, home: join(root, 'home'), component: { id, type: 'skills', path: `optional/${id}`, requirements: [] } };
}

function response(code, stdout = '', stderr = '') { return { code, stdout, stderr }; }

test('installed lark-cli is detected and reused without installation', async (t) => {
  const f = fixture(t), calls = [];
  const runner = async (command, args, options) => { calls.push({ command, args, options }); return response(0, 'lark-cli v1.2.3\n'); };
  assert.equal((await inspectOptionalComponent({ ...f, runner })).status, 'installed');
  assert.equal((await installOptionalComponent({ ...f, runner })).status, 'installed');
  assert.equal(calls.filter((call) => call.command === 'npm').length, 0);
});

test('missing lark-cli uses the documented package, then reprobes before success', async (t) => {
  const f = fixture(t), calls = [];
  let installed = false;
  const runner = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'lark-cli') return installed ? response(0, 'lark-cli 1.0.0') : response(127);
    if (command === 'npm' && args[0] === '--version') return response(0, '10.0.0');
    if (command === 'npm' && args.join(' ') === 'install --global @larksuite/cli') { installed = true; return response(0); }
    return response(1);
  };
  const result = await installOptionalComponent({ ...f, runner, env: { PATH: '/safe', HOME: f.home, NPM_TOKEN: 'never-forward' } });
  assert.equal(result.status, 'installed');
  assert.deepEqual(calls.find((call) => call.command === 'npm' && call.args[0] === 'install')?.args, ['install', '--global', '@larksuite/cli']);
  assert.equal(calls.every((call) => !('NPM_TOKEN' in call.options.env)), true);
  assert.equal(calls.at(-1).command, 'lark-cli');
});

test('failed install reports error and never runs Lark configuration or login', async (t) => {
  const f = fixture(t), calls = [];
  const runner = async (command, args) => {
    calls.push([command, args]);
    if (command === 'lark-cli') return response(127);
    if (command === 'npm') return response(args[0] === '--version' ? 0 : 7);
    return response(1);
  };
  assert.equal((await installOptionalComponent({ ...f, runner })).status, 'error');
  assert.equal(calls.some(([command, args]) => command === 'lark-cli' && (args[0] === 'config' || args[0] === 'auth')), false);
});


test('versioned requirements reject unknown versions and retain argv boundaries', async (t) => {
  const f = fixture(t, 'sample'), calls = [];
  f.component.requirements = [{ command: 'node --version', minimumVersion: '22' }];
  const unknown = await inspectOptionalComponent({ ...f, runner: async (command, args) => { calls.push([command, args]); return response(0, 'node version unavailable'); } });
  assert.equal(unknown.status, 'error');
  assert.deepEqual(calls[0], ['node', ['--version']]);
  f.component.requirements = [{ command: 'node --version; touch /tmp/not-allowed', minimumVersion: '22' }];
  assert.equal((await inspectOptionalComponent({ ...f, runner: async () => response(0, 'v22.1.0') })).status, 'error');
});

test('component path traversal is rejected before runner invocation', async (t) => {
  const f = fixture(t); let calls = 0;
  const runner = async () => { calls += 1; return response(0); };
  assert.equal((await inspectOptionalComponent({ ...f, component: { ...f.component, path: '../escape' }, runner })).status, 'error');
  assert.equal(calls, 0);
});
