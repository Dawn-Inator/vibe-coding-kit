import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  composeLoading,
  EXTRA_BEGIN,
  EXTRA_END,
  KIT_BEGIN,
  KIT_END,
  kitRulesFromTemplate,
  LoadingLayoutError,
  parseLoading,
  renderLoading,
  stripLoadingMarkers,
} from '../../src/skills/loading-blocks.mjs';
import { syncProjectSkills } from '../../src/skills/project-sync.mjs';

const KIT_TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), '../../templates/loading.md');

const kitTemplate = (rules) => renderLoading(rules, '# Project rules\n\nStarter text.');

test('the shipped loading template is already in canonical layout with both blocks', () => {
  const template = readFileSync(KIT_TEMPLATE, 'utf8');
  const parsed = parseLoading(template);
  assert.equal(parsed.legacy, false);
  assert.match(parsed.kit, /^# Kit rules/);
  assert.match(parsed.extra, /^# Project rules/);
  assert.equal(composeLoading(kitRulesFromTemplate(template), template).change, null);
});

test('a loading.md without markers becomes the extra block under the kit rules', () => {
  const legacy = '# F1 rules\n\n- Project rule one.\n';
  const result = composeLoading('Kit rule A.', legacy);
  assert.equal(result.change, 'migrated');
  assert.equal(result.text, `${KIT_BEGIN}\nKit rule A.\n${KIT_END}\n\n${EXTRA_BEGIN}\n# F1 rules\n\n- Project rule one.\n${EXTRA_END}\n`);
  assert.equal(composeLoading('Kit rule A.', result.text).change, null, 'the migrated text is stable');
});

test('a stale kit block is replaced and the extra block is kept byte for byte', () => {
  const extra = '# Project\n\n- Keep me.\n\n  indented detail';
  const current = renderLoading('Old kit rule.', extra);
  const result = composeLoading('New kit rule.', current);
  assert.equal(result.change, 'kit-updated');
  assert.equal(parseLoading(result.text).kit, 'New kit rule.');
  assert.equal(parseLoading(result.text).extra, extra);
  const missingKit = `${EXTRA_BEGIN}\n${extra}\n${EXTRA_END}\n`;
  assert.equal(composeLoading('New kit rule.', missingKit).change, 'kit-updated', 'a removed kit block comes back');
});

test('layout-only differences are normalized and CRLF text with current rules is left alone', () => {
  const canonical = renderLoading('Kit rule.', 'Project rule.');
  assert.equal(composeLoading('Kit rule.', canonical.replace(`${KIT_END}\n\n`, `${KIT_END}\n\n\n\n`)).change, 'normalized');
  assert.equal(composeLoading('Kit rule.', canonical.replaceAll('\n', '\r\n')).change, null);
});

test('malformed layouts are refused rather than silently rearranged', () => {
  const canonical = renderLoading('Kit rule.', 'Project rule.');
  const cases = [
    [`Stray rule.\n${canonical}`, /line 1 is outside/],
    [`${canonical}${KIT_BEGIN}\nAgain.\n${KIT_END}\n`, /duplicated kit-managed BEGIN/],
    [`${KIT_BEGIN}\nKit rule.\n\n${EXTRA_BEGIN}\nProject rule.\n${EXTRA_END}\n`, /unpaired kit-managed/],
    [`${EXTRA_BEGIN}\n${KIT_BEGIN}\nKit rule.\n${KIT_END}\n${EXTRA_END}\n`, /overlap/],
  ];
  for (const [text, message] of cases) {
    assert.throws(() => parseLoading(text), (error) => error instanceof LoadingLayoutError && message.test(error.message));
  }
});

test('projections drop the block markers but keep both rule sets', () => {
  const projected = stripLoadingMarkers(renderLoading('Kit rule.', 'Project rule.'));
  assert.equal(projected, 'Kit rule.\n\nProject rule.\n');
  assert.equal(stripLoadingMarkers('No markers here.\n'), 'No markers here.\n');
});

function fixture({ loading, kitRules = 'Kit rule A.' }) {
  const root = mkdtempSync(join(tmpdir(), 'vibe-loading-blocks-test-'));
  const kitRoot = join(root, '.vibe-coding', 'kit');
  mkdirSync(join(kitRoot, 'skills', 'public-skill'), { recursive: true });
  mkdirSync(join(kitRoot, 'templates'), { recursive: true });
  writeFileSync(join(kitRoot, 'skills', 'public-skill', 'SKILL.md'), '---\nname: public-skill\ndescription: Public skill.\n---\n\nPublic body.\n');
  writeFileSync(join(kitRoot, 'templates', 'loading.md'), kitTemplate(kitRules));
  mkdirSync(join(root, '.vibe-coding', 'skills'), { recursive: true });
  writeFileSync(join(root, '.vibe-coding', 'loading.md'), loading);
  writeFileSync(join(root, '.vibe-coding', 'project.config.json'), `${JSON.stringify({
    schemaVersion: 1,
    kit: { path: '.vibe-coding/kit', url: 'https://example.invalid/kit.git' },
    adapter: 'project-adapter.mjs',
    identity: { name: 'Synthetic User', email: 'synthetic@example.invalid' },
    skills: { skills: { 'public-skill': { mode: 'adopt' } } },
  })}\n`);
  return { root, kitRoot, loadingPath: join(root, '.vibe-coding', 'loading.md') };
}

test('project skill sync migrates a legacy loading.md, then follows Kit template updates', () => {
  const f = fixture({ loading: '# Project\n\n- Owner rule: at most 4 workers.\n' });
  try {
    const before = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot, checkOnly: true });
    assert.equal(before.ok, false);
    assert.match(before.problems.join('\n'), /stale: \.vibe-coding\/loading\.md has no kit-managed block/);
    assert.equal(readFileSync(f.loadingPath, 'utf8'), '# Project\n\n- Owner rule: at most 4 workers.\n', 'check is read-only');

    const migrated = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot });
    assert.equal(migrated.loading, 'migrated');
    const source = parseLoading(readFileSync(f.loadingPath, 'utf8'));
    assert.equal(source.kit, 'Kit rule A.');
    assert.equal(source.extra, '# Project\n\n- Owner rule: at most 4 workers.');
    for (const doc of ['AGENTS.md', 'CLAUDE.md']) {
      const text = readFileSync(join(f.root, doc), 'utf8');
      assert.match(text, /Source: \.vibe-coding\/loading\.md/);
      assert.match(text, /Kit rule A\.\n\n# Project\n\n- Owner rule: at most 4 workers\./);
      assert.doesNotMatch(text, /BEGIN: kit-managed|BEGIN: extra|END: extra/);
    }
    assert.equal(syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot, checkOnly: true }).ok, true);

    writeFileSync(join(f.kitRoot, 'templates', 'loading.md'), kitTemplate('Kit rule B.'));
    const stale = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot, checkOnly: true });
    assert.match(stale.problems.join('\n'), /stale: \.vibe-coding\/loading\.md kit-managed block differs from the pinned Kit/);
    assert.match(stale.problems.join('\n'), /changed: AGENTS\.md/);
    const refreshed = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot });
    assert.equal(refreshed.loading, 'kit-updated');
    const after = parseLoading(readFileSync(f.loadingPath, 'utf8'));
    assert.equal(after.kit, 'Kit rule B.');
    assert.equal(after.extra, source.extra, 'the extra block survives a Kit update unchanged');
    assert.match(readFileSync(join(f.root, 'AGENTS.md'), 'utf8'), /Kit rule B\./);
    assert.doesNotMatch(readFileSync(join(f.root, 'AGENTS.md'), 'utf8'), /Kit rule A\./);
    const again = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot });
    assert.equal(again.loading, null);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('a loading layout error stops sync before any file is written and is reported by check', () => {
  const broken = `Stray rule.\n${renderLoading('Kit rule A.', 'Project rule.')}`;
  const f = fixture({ loading: broken });
  try {
    const checked = syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot, checkOnly: true });
    assert.match(checked.problems.join('\n'), /loading-layout: \.vibe-coding\/loading\.md: line 1 is outside/);
    assert.throws(() => syncProjectSkills({ projectRoot: f.root, kitRoot: f.kitRoot }), /line 1 is outside/);
    assert.equal(readFileSync(f.loadingPath, 'utf8'), broken);
    assert.equal(existsSync(join(f.root, 'AGENTS.md')), false);
    assert.equal(existsSync(join(f.root, '.agents', 'skills', 'public-skill', 'SKILL.md')), false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
