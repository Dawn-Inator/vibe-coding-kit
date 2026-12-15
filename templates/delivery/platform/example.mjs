// 离线演练：仅在新建临时目录写入合成配置和证据，结束后清理。
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const kitRoot = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(kitRoot, 'cli.mjs');
const root = mkdtempSync(path.join(tmpdir(), 'kit-platform-example-'));
function command(args, expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, '--project-root', root], { encoding: 'utf8' });
  console.log(`\n$ delivery ${args.slice(1).join(' ')}`);
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  if (result.error || (expected === 0 ? result.status !== 0 : result.status === 0)) {
    throw new Error(`Unexpected CLI result: ${result.error?.message || result.status}`);
  }
}
try {
  command(['delivery', 'setup', '--profile', 'rapid', '--testing', 'off', '--confirm', 'yes']);
  command([
    'delivery',
    'setup',
    '--profile',
    'standard',
    '--testing',
    'off',
    '--platform',
    'all',
    '--confirm',
    'yes',
  ]);
  command(['delivery', 'platform', 'validate']);
  command(['delivery', 'platform', 'plan', '--stage', 'dev']);
  command(['delivery', 'platform', 'demo', '--stage', 'dev']);

  // 只保留 web，以便 check 不要求其余 21 个模块的证据。
  const configPath = path.join(root, '.vibe-coding/delivery/platform.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.modules = { web: { target: 'web-default', maxAgeMs: 300000 } };
  config.stageModules = {
    dev: { web: { target: 'web-dev', maxAgeMs: 300000 } },
    prod: { web: { target: 'web-prod', maxAgeMs: 60000 } },
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  mkdirSync(path.join(root, 'evidence'), { recursive: true });
  const revision = 'a'.repeat(40);
  for (const stage of ['dev', 'prod']) {
    const observedAt = Date.now();
    const input = {
      project: config.project,
      stage,
      revision,
      observedAt,
      modules: {
        web: {
          target: `web-${stage}`,
          stage,
          revision,
          observedAt,
          checks: { origin: 'ok', cdn: 'ok', caddy: 'ok', tls: 'ok', route: 'ok' },
        },
      },
    };
    writeFileSync(path.join(root, 'evidence/good.json'), JSON.stringify(input));
    command([
      'delivery',
      'platform',
      'check',
      '--stage',
      stage,
      '--input',
      'evidence/good.json',
      '--revision',
      revision,
    ]);
    input.modules.web.checks.tls = 'failed';
    writeFileSync(path.join(root, 'evidence/bad.json'), JSON.stringify(input));
    command(
      ['delivery', 'platform', 'check', '--stage', stage, '--input', 'evidence/bad.json', '--revision', revision],
      1,
    );
  }
  console.log('\n合成演练结束；结果不是实际部署验收。');
} finally {
  rmSync(root, { recursive: true, force: true });
}
