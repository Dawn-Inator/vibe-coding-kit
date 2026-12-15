#!/usr/bin/env node
// Adapt Node's built-in TAP reporter to the quality counts contract.
import { spawn } from 'node:child_process';
import { workerArgs } from '../reporters/workers.mjs';
const args = process.argv.slice(2);
if (args[0] !== 'node-test' || !args.slice(1).length) {
  process.stderr.write('Usage: node counts-adapter.mjs node-test <test files...>\n');
  process.exitCode = 2;
} else {
  let workers;
  try {
    workers = workerArgs('node', args.slice(1));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...workers, ...args.slice(1)], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: process.env,
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    output = (output + chunk).slice(-1048576);
  });
  child.on('error', (err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 2;
  });
  child.on('close', (code) => {
    const find = (name) => {
      const found = [...output.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, 'gm'))];
      return found.length ? Number(found.at(-1)[1]) : null;
    };
    const passed = find('pass'),
      failed = find('fail'),
      skipped = find('skipped'),
      tests = find('tests');
    if ([passed, failed, skipped, tests].some((x) => x === null) || passed + failed + skipped !== tests) {
      process.stderr.write('Missing or inconsistent Node test counts\n');
      process.exitCode = code || 2;
      return;
    }
    process.stdout.write(`${JSON.stringify({ passed, failed, skipped })}\n`);
    process.exitCode = code ?? 2;
  });
}
