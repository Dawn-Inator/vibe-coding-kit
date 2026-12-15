#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parsePytest, parseVitest, parsePlaywright } from './parsers.mjs';
import { workerArgs } from './workers.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const adapters = {
  pytest: {
    command: 'python3',
    base: ['-m', 'pytest'],
    output: (file) => [`--junitxml=${file}`],
    parse: parsePytest,
  },
  vitest: {
    command: path.resolve('node_modules/.bin/vitest'),
    base: ['run'],
    output: (file) => ['--reporter=json', `--outputFile=${file}`],
    parse: parseVitest,
  },
  playwright: {
    command: path.resolve('node_modules/.bin/playwright'),
    base: ['test'],
    output: () => ['--reporter=json'],
    parse: parsePlaywright,
  },
};

async function main() {
  const [runner, ...args] = process.argv.slice(2);
  const adapter = adapters[runner];
  if (!adapter) throw new Error('Choose pytest, vitest or playwright');
  // Structured output destination and reporters remain under adapter control.
  if (
    args.some((arg) =>
      /^(--junitxml|--junit-xml|--reporter|--outputFile|--output-file|--output|--config|--override-ini|-o)(=|$)/i.test(
        arg,
      ),
    )
  )
    throw new Error('Reporter, output and config override flags are not permitted');
  const workers = workerArgs(runner, args);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reporter-'));
  const file = path.join(dir, 'report.json');
  try {
    const env = { ...process.env };
    if (runner === 'playwright') env.PLAYWRIGHT_JSON_OUTPUT_NAME = file;
    const child = spawn(adapter.command, [...adapter.base, ...args, ...workers, ...adapter.output(file)], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let buffered = 0,
      overflow = false;
    const collect = (chunk) => {
      buffered += chunk.length;
      if (buffered > MAX_BYTES && !overflow) {
        overflow = true;
        child.kill();
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const status = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code, signal) => resolve({ code, signal }));
    });
    if (overflow) throw new Error('Runner output exceeded adapter limit');
    if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > MAX_BYTES)
      throw new Error('Structured report missing, unsafe or too large');
    const result = adapter.parse(fs.readFileSync(file, 'utf8'));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (status.code !== 0 || status.signal || result.failed > 0 || result.skipped > 0 || result.passed === 0)
      process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => {
  process.stderr.write(`Reporter adapter: ${error.message}\n`);
  process.stdout.write('{"passed":0,"failed":0,"skipped":0}\n');
  process.exitCode = 1;
});
