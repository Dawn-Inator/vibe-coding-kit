import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { syncProjectSkills } from '../../src/skills/project-sync.mjs';
import test from 'node:test';
import { loadOptionalCatalog, resolveOptionalSelection } from '../../src/optional/catalog.mjs';
import { readOptionalGroupPreference } from '../../src/optional/preferences.mjs';
import { composeSources, resolveSkillSourcePath } from '../../src/skills/composition.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-optional-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kitRoot = join(root, 'kit'), projectRoot = join(root, 'project');
  const groups = { aliyun: { components: ['aliyun-skill-discovery'] }, lark: { components: ['lark'] }, 'app-store-compliance': { components: ['app-store-compliance'] } };
  const components = Object.fromEntries(Object.values(groups).flatMap((g) => g.components).map((id) => [id, { type: 'skills', path: `optional/${id}`, skillsPath: 'skills', skills: id === 'lark' ? ['lark', 'feishu-bugfix-workflow'] : [id] }]));
  components.lark.pack = { entry: 'lark', memberPrefix: 'feishu-' };
  mkdirSync(join(kitRoot, 'skills'), { recursive: true });
  mkdirSync(join(projectRoot, '.vibe-coding', 'skills'), { recursive: true });
  for (const component of Object.values(components)) for (const name of component.skills) {
    const dir = join(kitRoot, component.path, component.skillsPath, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\ncommon\n`);
  }
  const catalog = { schemaVersion: 1, groups, components };
  const writeCatalog = () => writeFileSync(join(kitRoot, 'optional', 'catalog.json'), JSON.stringify(catalog));
  writeCatalog();
  return { kitRoot, projectRoot, catalog, writeCatalog };
}

test('fresh selection is opt in and validates preferences', (t) => {
  const f = fixture(t);
  assert.deepEqual(resolveOptionalSelection({ ...f, fresh: true }).selection, { aliyun: false, lark: false, 'app-store-compliance': false });
  const chosen = resolveOptionalSelection({ ...f, overrides: { lark: true }, fresh: true });
  assert.deepEqual([...chosen.skills.keys()], ['lark', 'feishu-bugfix-workflow']);
  assert.deepEqual(chosen.packs[0].members, ['feishu-bugfix-workflow']);
  assert.throws(() => resolveOptionalSelection({ ...f, overrides: { typo: true } }), /unknown optional group/);
  assert.throws(() => resolveOptionalSelection({ ...f, overrides: { lark: 'yes' } }), /boolean/);
});

test('disabled groups suppress local and configured sources; legacy keeps decisions and source lookup', (t) => {
  const f = fixture(t), name = 'app-store-compliance';
  const dir = join(f.projectRoot, '.vibe-coding', 'skills', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'EXTENSION.md'), `---\nname: ${name}\n---\nlocal extension\n`);
  const skillsConfig = { skills: { [name]: { mode: 'extend' } } };
  const composed = composeSources({ ...f, skillsConfig });
  assert.match(composed.skills.get(name).content, /local extension/);
  assert.match(resolveSkillSourcePath({ ...f, skillsConfig, name, path: 'SKILL.md' }), /optional\/app-store-compliance/);
  const projectConfig = { optional: { 'app-store-compliance': false } };
  assert.equal(composeSources({ ...f, skillsConfig, projectConfig }).skills.has(name), false);
  assert.throws(() => resolveSkillSourcePath({ ...f, skillsConfig, projectConfig, name, path: 'SKILL.md' }), /disabled/);
});

test('catalog rejects unsafe IDs and missing selected sources', (t) => {
  const f = fixture(t);
  f.catalog.components['app-store-compliance'].path = '../escape'; f.writeCatalog();
  assert.throws(() => loadOptionalCatalog(f.kitRoot), /invalid component/);
  f.catalog.components['app-store-compliance'].path = 'optional/app-store-compliance'; f.writeCatalog();
  rmSync(join(f.kitRoot, 'optional', 'app-store-compliance', 'skills', 'app-store-compliance', 'SKILL.md'));
  assert.throws(() => resolveOptionalSelection({ ...f, overrides: { 'app-store-compliance': true } }), /missing source/);
});

test('preference reader is synchronous and rejects malformed configuration', (t) => {
  const f = fixture(t), path = join(f.projectRoot, '.vibe-coding', 'project.config.json');
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'lark'), undefined);
  writeFileSync(path, JSON.stringify({ skills: {} }));
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'app-store-compliance'), undefined);
  writeFileSync(path, JSON.stringify({ optional: { lark: true } }));
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'lark'), true);
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'app-store-compliance'), false);
  writeFileSync(path, JSON.stringify({ optional: {} }));
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'app-store-compliance'), false);
  writeFileSync(path, JSON.stringify({ optional: { lark: false } }));
  assert.equal(readOptionalGroupPreference(f.projectRoot, 'lark'), false);
  writeFileSync(path, JSON.stringify({ optional: { lark: 'false' } }));
  assert.throws(() => readOptionalGroupPreference(f.projectRoot, 'lark'), /boolean/);
  assert.throws(() => readOptionalGroupPreference(f.projectRoot, '../bad'), /unknown/);
});

test('catalog components come from its references and invalid references fail closed', (t) => {
  const f = fixture(t);
  f.catalog.components['alternate-lark'] = { ...f.catalog.components.lark, path: 'optional/alternate-lark', skills: [] };
  delete f.catalog.components.lark;
  f.catalog.groups.lark.components = ['alternate-lark'];
  delete f.catalog.components['alternate-lark'].pack;
  f.writeCatalog();
  assert.ok(loadOptionalCatalog(f.kitRoot).components['alternate-lark']);
  f.catalog.groups.lark.components.push('missing'); f.writeCatalog();
  assert.throws(() => loadOptionalCatalog(f.kitRoot), /component reference/);
  f.catalog.groups.lark.components.pop();
  f.catalog.groups.aliyun.components.push('alternate-lark'); f.writeCatalog();
  assert.throws(() => loadOptionalCatalog(f.kitRoot), /component reference/);
});

test('legacy exclude alone does not select a group and omitted new groups are off', (t) => {
  const f = fixture(t);
  const skillsConfig = { skills: { 'app-store-compliance': { mode: 'exclude', rationale: 'unused' } } };
  const legacy = resolveOptionalSelection({ ...f, projectConfig: { skills: skillsConfig } });
  assert.equal(legacy.selection['app-store-compliance'], false);
  assert.equal(composeSources({ ...f, skillsConfig }).skills.has('app-store-compliance'), false);
  const configured = { skills: { 'app-store-compliance': { mode: 'adopt' } } };
  assert.equal(composeSources({ ...f, skillsConfig: configured, projectConfig: { optional: {} } }).skills.has('app-store-compliance'), false);
});

test('legacy local decisions and pack configuration retain their prior behavior', (t) => {
  const f = fixture(t);
  for (const name of ['lark', 'feishu-bugfix-workflow']) {
    const dir = join(f.projectRoot, '.vibe-coding', 'skills', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: local\n---\nlocal\n`);
  }
  const skillsConfig = { skills: { lark: { mode: 'local' }, 'feishu-bugfix-workflow': { mode: 'local' } }, packs: [] };
  const legacy = composeSources({ ...f, skillsConfig });
  assert.match(legacy.skills.get('lark').content, /local/);
  assert.deepEqual(legacy.packs, []);
  assert.match(resolveSkillSourcePath({ ...f, skillsConfig, name: 'lark', path: 'SKILL.md' }), /project\/\.vibe-coding/);
  const selected = resolveOptionalSelection({ ...f, projectConfig: { optional: { lark: true } } });
  assert.equal(selected.packs.length, 1);
});

const realKitRoot = fileURLToPath(new URL('../..', import.meta.url));
function realProject(t) {
  const projectRoot = mkdtempSync(join(tmpdir(), 'kit-optional-real-'));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true }));
  mkdirSync(join(projectRoot, '.vibe-coding', 'skills'), { recursive: true });
  const skills = Object.fromEntries(readdirSync(join(realKitRoot, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => [entry.name, { mode: 'adopt' }]));
  return { projectRoot, kitRoot: realKitRoot, skillsConfig: { skills } };
}

test('all optional category combinations compose the actual catalog skills and packs', (t) => {
  const f = realProject(t);
  const catalog = loadOptionalCatalog(realKitRoot);
  const groups = Object.keys(catalog.groups);
  for (let mask = 0; mask < 2 ** groups.length; mask++) {
    const optional = Object.fromEntries(groups.map((group, index) => [group, Boolean(mask & (1 << index))]));
    const result = composeSources({ ...f, projectConfig: { optional } });
    const expectedPacks = [];
    for (const group of groups) for (const id of catalog.groups[group].components) {
      const component = catalog.components[id];
      for (const name of component.skills) assert.equal(result.skills.has(name), optional[group], `${mask}: ${group}/${name}`);
      if (optional[group] && component.pack) expectedPacks.push(id);
    }
    assert.deepEqual(result.packs.map((pack) => pack.id).sort(), expectedPacks.sort(), `packs for ${mask}`);
  }
});

test('project sync removes disabled mirrors while preserving extension, credentials, and history', (t) => {
  const f = realProject(t);
  const configPath = join(f.projectRoot, '.vibe-coding', 'project.config.json');
  const extension = join(f.projectRoot, '.vibe-coding', 'skills', 'app-store-compliance', 'EXTENSION.md');
  const credentials = join(f.projectRoot, '.vibe-coding', 'credentials.json');
  const history = join(f.projectRoot, '.workspace', 'history.md');
  for (const path of [extension, credentials, history]) mkdirSync(join(path, '..'), { recursive: true });
  const preserved = new Map([[extension, '---\nname: app-store-compliance\n---\ncustom appendix\n'], [credentials, '{"token":"example"}\n'], [history, 'historical notes\n']]);
  for (const [path, content] of preserved) writeFileSync(path, content);
  const config = { schemaVersion: 1, kit: { path: '.vibe-coding/kit', url: 'https://example.invalid/kit.git' }, adapter: 'test', identity: { name: 'Test', email: 'test@example.invalid' }, skills: { skills: { ...f.skillsConfig.skills, 'app-store-compliance': { mode: 'extend' } } }, optional: { lark: true, 'app-store-compliance': true } };
  const writeConfig = () => writeFileSync(configPath, JSON.stringify(config));
  writeConfig();
  syncProjectSkills(f);
  const entry = join(f.projectRoot, '.agents', 'skills', 'lark', 'SKILL.md');
  const member = join(f.projectRoot, '.agents', 'skill-packs', 'lark-doc', 'SKILL.md');
  const compliance = join(f.projectRoot, '.agents', 'skills', 'app-store-compliance', 'SKILL.md');
  assert.ok(existsSync(entry)); assert.ok(existsSync(member));
  assert.match(readFileSync(compliance, 'utf8'), /custom appendix/);
  config.optional = { lark: false, 'app-store-compliance': false }; writeConfig();
  syncProjectSkills(f);
  for (const path of [entry, member, compliance]) assert.equal(existsSync(path), false, path);
  for (const [path, content] of preserved) assert.equal(readFileSync(path, 'utf8'), content);
});

test('selected optional skill detects undeclared customization collisions without altering local source', (t) => {
  const f = realProject(t);
  const dir = join(f.projectRoot, '.vibe-coding', 'skills', 'app-store-compliance');
  mkdirSync(dir, { recursive: true });
  const source = join(dir, 'SKILL.md'), contents = '---\nname: app-store-compliance\ndescription: local\n---\ncustom\n';
  writeFileSync(source, contents);
  assert.throws(() => composeSources({ ...f, projectConfig: { optional: { 'app-store-compliance': true } } }), /collision/);
  assert.equal(readFileSync(source, 'utf8'), contents);
});

test('first configuration preserves an untouched legacy lark skill and later explicit enable expands it', async (t) => {
  const { planOptionalConfiguration, GENERATED_EXCLUDE_RATIONALE } = await import('../../src/optional/configuration.mjs');
  const f = realProject(t);
  const localDir = join(f.projectRoot, '.vibe-coding', 'skills', 'feishu-bugfix-workflow');
  mkdirSync(localDir, { recursive: true });
  const local = '---\nname: feishu-bugfix-workflow\ndescription: legacy\n---\ncustom local body\n';
  writeFileSync(join(localDir, 'SKILL.md'), local);
  const legacy = { skills: { skills: { ...f.skillsConfig.skills, 'feishu-bugfix-workflow': { mode: 'local' } }, packs: [] } };
  const nextSelection = { aliyun: true, lark: true, 'app-store-compliance': false };
  const config = planOptionalConfiguration({ ...f, projectConfig: legacy, nextSelection, explicitGroups: ['aliyun'] });
  assert.equal(config.skills.skills['feishu-bugfix-workflow'].mode, 'replace');
  assert.equal(config.skills.skills.lark.rationale, GENERATED_EXCLUDE_RATIONALE);
  assert.deepEqual(config.skills.packs, []);
  const result = composeSources({ ...f, skillsConfig: config.skills, projectConfig: config });
  assert.equal(result.skills.get('feishu-bugfix-workflow').content, local);
  assert.equal(result.skills.has('lark'), false);
  const selected = resolveOptionalSelection({ ...f, projectConfig: config });
  assert.equal(selected.selection.lark, true);
  assert.equal(selected.components.some((component) => component.id === 'lark'), true);
  assert.equal(result.skills.has('alibabacloud-find-skills'), true);
  const expanded = planOptionalConfiguration({ ...f, projectConfig: config, nextSelection, explicitGroups: ['lark'] });
  assert.equal(expanded.skills.skills.lark, undefined);
  assert.equal(expanded.skills.skills['feishu-bugfix-workflow'].mode, 'replace');
  assert.ok(expanded.skills.packs.some((pack) => pack.id === 'lark'));
  assert.equal(composeSources({ ...f, skillsConfig: expanded.skills, projectConfig: expanded }).skills.has('lark'), true);
});

test('retired non-code config and packs compose cleanly and sync removes stale mirrors', async (t) => {
  const { GENERATED_EXCLUDE_RATIONALE } = await import('../../src/optional/configuration.mjs');
  const { validateSkillPacks } = await import('../../src/skills/skill-packs.mjs');
  const f = realProject(t);
  const configPath = join(f.projectRoot, '.vibe-coding', 'project.config.json');
  const extension = join(f.projectRoot, '.vibe-coding', 'skills', 'hyperframes-core', 'EXTENSION.md');
  mkdirSync(join(extension, '..'), { recursive: true });
  writeFileSync(extension, '---\nname: hyperframes-core\n---\ncustom appendix\n');
  const config = {
    schemaVersion: 1,
    kit: { path: '.vibe-coding/kit', url: 'https://example.invalid/kit.git' },
    adapter: 'test',
    identity: { name: 'Test', email: 'test@example.invalid' },
    optional: { 'non-code': true, lark: false },
    skills: {
      skills: {
        ...f.skillsConfig.skills,
        hyperframes: { mode: 'adopt' },
        'hyperframes-core': { mode: 'extend' },
        'product-launch-video': { mode: 'exclude', rationale: GENERATED_EXCLUDE_RATIONALE },
        'animated-presentations': { mode: 'adopt' },
      },
      packs: [
        { id: 'hyperframes', entry: 'hyperframes', members: ['hyperframes-core', 'product-launch-video'], memberPrefix: 'hyperframes-' },
      ],
    },
  };
  writeFileSync(configPath, JSON.stringify(config));

  const composed = composeSources({ ...f, projectConfig: config, skillsConfig: config.skills });
  assert.equal(composed.skills.has('hyperframes'), false);
  assert.equal(composed.skills.has('hyperframes-core'), false);
  assert.equal(composed.skills.has('animated-presentations'), false);
  assert.deepEqual(composed.packs, []);
  assert.deepEqual(validateSkillPacks([...composed.skills.keys()], composed.packs), []);

  const staleMirrors = [
    join(f.projectRoot, '.agents', 'skills', 'hyperframes', 'SKILL.md'),
    join(f.projectRoot, '.agents', 'skill-packs', 'hyperframes-core', 'SKILL.md'),
    join(f.projectRoot, '.agents', 'skills', 'animated-presentations', 'SKILL.md'),
    join(f.projectRoot, '.claude', 'skills', 'hyperframes', 'SKILL.md'),
  ];
  for (const path of staleMirrors) {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'stale mirror\n');
  }

  syncProjectSkills(f);
  for (const path of staleMirrors) assert.equal(existsSync(path), false, path);
  assert.equal(readFileSync(extension, 'utf8'), '---\nname: hyperframes-core\n---\ncustom appendix\n');
  assert.ok(existsSync(join(f.projectRoot, '.agents', 'skills', 'agent-orchestration-guardrails', 'SKILL.md')));

  assert.throws(
    () => resolveSkillSourcePath({ ...f, projectConfig: config, skillsConfig: config.skills, name: 'hyperframes', path: 'SKILL.md' }),
    /retired/,
  );
  assert.throws(
    () => resolveSkillSourcePath({ ...f, projectConfig: config, skillsConfig: config.skills, name: 'hyperframes-core', path: 'SKILL.md' }),
    /retired/,
  );
  assert.throws(
    () => composeSources({
      ...f,
      projectConfig: config,
      skillsConfig: { skills: { ...f.skillsConfig.skills, hyperframes: { mode: 'exclude' } } },
    }),
    /exclude requires a common skill and an explicit rationale/,
  );
});

test('project-owned local and replace skills using freed retired names stay active', (t) => {
  const f = realProject(t);
  const figmaDir = join(f.projectRoot, '.vibe-coding', 'skills', 'figma');
  const slidesDir = join(f.projectRoot, '.vibe-coding', 'skills', 'animated-presentations');
  mkdirSync(figmaDir, { recursive: true });
  mkdirSync(slidesDir, { recursive: true });
  const figmaSource = '---\nname: figma\ndescription: project local figma\n---\nlocal figma body\n';
  const slidesSource = '---\nname: animated-presentations\ndescription: project local slides\n---\nlocal slides body\n';
  writeFileSync(join(figmaDir, 'SKILL.md'), figmaSource);
  writeFileSync(join(slidesDir, 'SKILL.md'), slidesSource);
  const projectConfig = { optional: { 'non-code': false } };
  const skillsConfig = {
    skills: {
      ...f.skillsConfig.skills,
      'animated-presentations': { mode: 'replace', rationale: 'Project maintains its own deck skill.', replaces: 'animated-presentations' },
    },
  };

  const composed = composeSources({ ...f, projectConfig, skillsConfig });
  assert.equal(composed.skills.get('figma').content, figmaSource);
  assert.equal(composed.skills.get('animated-presentations').content, slidesSource);
  assert.equal(resolveSkillSourcePath({ ...f, projectConfig, skillsConfig, name: 'figma', path: 'SKILL.md' }), join(figmaDir, 'SKILL.md'));
  assert.equal(resolveSkillSourcePath({ ...f, projectConfig, skillsConfig, name: 'animated-presentations', path: 'SKILL.md' }), join(slidesDir, 'SKILL.md'));
});

test('explicit packs remain authoritative and drop excluded or disabled skills from projections', (t) => {
  const f = realProject(t);
  const config = { optional: { lark: true }, skills: { skills: { ...f.skillsConfig.skills, 'lark-doc': { mode: 'exclude', rationale: 'user choice' } }, packs: [{ id: 'custom', entry: 'lark', members: ['lark-doc', 'lark-drive'], memberPrefix: null }] } };
  const result = composeSources({ ...f, projectConfig: config, skillsConfig: config.skills });
  assert.deepEqual(result.packs, [{ id: 'custom', entry: 'lark', members: ['lark-drive'], memberPrefix: null }]);
  config.optional.lark = false;
  assert.deepEqual(composeSources({ ...f, projectConfig: config, skillsConfig: config.skills }).packs, []);
});


test('default catalog packs include only active skills and require an active entry', (t) => {
  const f = realProject(t);
  const config = { optional: { lark: true }, skills: { skills: { ...f.skillsConfig.skills, 'lark-doc': { mode: 'exclude', rationale: 'user' } } } };
  let selected = resolveOptionalSelection({ ...f, projectConfig: config });
  assert.equal(selected.packs.find((pack) => pack.id === 'lark').members.includes('lark-doc'), false);
  config.skills.skills.lark = { mode: 'exclude', rationale: 'user' };
  selected = resolveOptionalSelection({ ...f, projectConfig: config });
  assert.equal(selected.packs.some((pack) => pack.id === 'lark'), false);
});


test('custom pack unknown entries and members remain visible to fail-closed validation', async (t) => {
  const { validateSkillPacks } = await import('../../src/skills/skill-packs.mjs');
  const f = realProject(t);
  const config = { optional: { lark: true }, skills: { skills: f.skillsConfig.skills, packs: [
    { id: 'custom', entry: 'lark', members: ['missing-member'], memberPrefix: null },
    { id: 'missing', entry: 'missing-entry', members: [], memberPrefix: null },
  ] } };
  const result = composeSources({ ...f, projectConfig: config, skillsConfig: config.skills });
  const errors = validateSkillPacks([...result.skills.keys()], result.packs).join('\n');
  assert.match(errors, /missing-member/);
  assert.match(errors, /missing-entry/);
});

test('catalog supports typed and legacy paths while rejecting mismatched type and symlinks', async (t) => {
  const { renameSync, symlinkSync } = await import('node:fs');
  const f = fixture(t);
  assert.ok(loadOptionalCatalog(f.kitRoot));
  const legacyPath = join(f.kitRoot, 'optional', 'lark');
  const typedParent = join(f.kitRoot, 'optional', 'skills');
  mkdirSync(typedParent, { recursive: true });
  renameSync(legacyPath, join(typedParent, 'lark'));
  f.catalog.components.lark.path = 'optional/skills/lark'; f.writeCatalog();
  assert.ok(resolveOptionalSelection({ ...f, overrides: { lark: true } }).skills.has('lark'));
  f.catalog.components.lark.path = 'optional/plugins/lark'; f.writeCatalog();
  assert.throws(() => loadOptionalCatalog(f.kitRoot), /invalid component/);
  f.catalog.components.lark.path = 'optional/skills/lark'; f.writeCatalog();
  renameSync(join(typedParent, 'lark'), legacyPath);
  symlinkSync(legacyPath, join(typedParent, 'lark'));
  assert.throws(() => resolveOptionalSelection({ ...f, overrides: { lark: true } }), /symlink/);
});
