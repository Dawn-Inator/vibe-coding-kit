import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { target } from '../delivery/index.mjs';
import { config as qualityConfig, validateModule } from '../quality/index.mjs';
import { config as releaseConfig } from '../release/index.mjs';

const registryPath = 'engineering/testing/registry/suites.json';
const ignored = new Set([
  '.git',
  '.vibe-coding',
  '.kit-delivery',
  '.venv',
  'node_modules',
  '__pycache__',
  'coverage',
  'dist',
  '.next',
]);
const levels = {
  preflight: 'L0',
  unit: 'L1',
  integration: 'L1',
  contract: 'L1',
  e2e: 'L1',
  guard: 'L2',
  tooling: 'L3',
};
const within = (file, dir) => file === dir || file.startsWith(dir + '/');
const overlap = (a, b) => within(a, b) || within(b, a);
const matches = (file, roots) => roots.some((p) => within(file, p));
const testName =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.(?:py|go)|^tests?\.py|^test_[^/]+\.py|Test\.(?:java|kt|swift))$/;
const isScript = (file) => /\.[cm]?[jt]sx?$/.test(file);
const isTest = (file) =>
  testName.test(posix.basename(file)) || (file.split('/').includes('__tests__') && isScript(file));
const cap = 2 * 1024 * 1024;
function requireValue(ok, field) {
  if (!ok) throw new Error('Invalid ' + field);
}
function fields(value, names, field) {
  requireValue(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === names.length &&
      names.every((name) => Object.hasOwn(value, name)),
    field,
  );
}
function list(value, field) {
  requireValue(Array.isArray(value) && value.length > 0, field);
  return value;
}
function owner(value) {
  requireValue(typeof value === 'string' && value.trim(), 'suite owner');
}
function id(value) {
  requireValue(typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value), 'registry ID');
}
function validPath(file) {
  requireValue(
    typeof file === 'string' &&
      !/[\\:\0]/.test(file) &&
      file.split('/').every((s) => s && s !== '.' && s !== '..' && !ignored.has(s)),
    'source path ' + file,
  );
}
function readSource(root, file) {
  const full = target(root, file);
  const stat = lstatSync(full);
  requireValue(stat.isFile() && stat.size <= cap, 'regular file (max 2 MiB) ' + file);
  return readFileSync(full, 'utf8');
}
function validateRegistry(r) {
  fields(r, ['version', 'project', 'scanRoots', 'modules', 'integrations'], registryPath);
  requireValue(r.version === 1 && Array.isArray(r.integrations), 'registry version or integrations');
  id(r.project);
  list(r.scanRoots, 'scanRoots').forEach(validPath);
  requireValue(new Set(r.scanRoots).size === r.scanRoots.length, 'duplicate scanRoots');
  for (const m of list(r.modules, 'modules')) {
    const names = ['id', 'root', 'owner', 'suites'];
    if (m && Object.hasOwn(m, 'publicInputs')) names.push('publicInputs');
    fields(m, names, 'module');
    id(m.id);
    validPath(m.root);
    owner(m.owner);
    if (m.publicInputs !== undefined) {
      const paths = list(m.publicInputs, 'publicInputs');
      requireValue(new Set(paths).size === paths.length, 'duplicate publicInputs');
      for (const path of paths) {
        validPath(path);
        requireValue(path.startsWith(m.root + '/'), 'public input outside module or entire root ' + path);
      }
    }
    for (const s of list(m.suites, 'suites')) {
      fields(s, ['task', 'kind', 'files'], 'module suite');
      id(s.task);
      requireValue(
        typeof s.kind === 'string' && Object.hasOwn(levels, s.kind) && s.kind !== 'e2e',
        'module suite kind',
      );
      list(s.files, 'files').forEach(validPath);
    }
  }
  for (const s of r.integrations) {
    fields(s, ['integration', 'kind', 'owner', 'files'], 'integration suite');
    id(s.integration);
    owner(s.owner);
    requireValue(['contract', 'e2e'].includes(s.kind), 'integration kind');
    list(s.files, 'files').forEach(validPath);
  }
}

// Scan only project-declared trees. Nothing is imported from the project or executed.
function inventory(root, roots, report) {
  const files = new Set();
  const visited = new Set();
  function visit(rel) {
    if (visited.has(rel)) return;
    visited.add(rel);
    for (const entry of readdirSync(target(root, rel), { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (ignored.has(entry.name)) continue;
      const file = rel + '/' + entry.name;
      if (entry.isSymbolicLink()) report('symlink', file, 'Use a real path in a scan root');
      else if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.add(file);
    }
  }
  for (const dir of roots) visit(dir);
  return files;
}

// A conservative lint for literal relative JS/TS references, independent of execution-time
// closure evidence. Never follow imports outside the inventory or resolve npm packages.
function references(source, file) {
  const result = [];
  if (file.endsWith('.py')) {
    // Map dotted project paths only. Installed aliases and package resolution are runner-specific.
    for (const match of source.matchAll(/^\s*(?:from|import)\s+([.\w]+)/gm)) {
      const dots = match[1].match(/^\.+/)?.[0].length ?? 0;
      const suffix = match[1].slice(dots).replaceAll('.', '/');
      result.push(dots ? posix.join(posix.dirname(file), '../'.repeat(dots - 1), suffix) : suffix);
    }
    return result;
  }
  const literal =
    /(?:^|[;\n])\s*(?:import|export)\s+(?:[^;'"()\n]*?\s+from\s+)?['"](\.\.?\/[^'"\n]+)['"]|\b(?:import|require)\s*\(\s*['"](\.\.?\/[^'"\n]+)['"]\s*\)/g;
  for (const match of source.matchAll(literal)) {
    const spec = match[1] || match[2];
    result.push(posix.join(posix.dirname(file), spec));
  }
  return result;
}
function resolveScript(file, files, python) {
  if (python) return [file + '.py', file + '/__init__.py'].find((name) => files.has(name));
  if (files.has(file)) return file;
  const base = file.replace(/\.js$/, '');
  for (const ext of ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts']) {
    for (const name of [base + ext, base + '/index' + ext]) if (files.has(name)) return name;
  }
}

export async function audit(root, components) {
  const findings = [],
    warnings = [],
    suites = [];
  const report = (code, path, message) => findings.push({ code, path, message });
  let scope = registryPath;
  const releaseEnabled = components.includes('release');
  try {
    if (!components.includes('quality')) throw new Error('Enable quality to bind module suites');
    const r = JSON.parse(readSource(root, registryPath));
    validateRegistry(r);
    scope = '.vibe-coding/delivery/quality.json';
    const q = await qualityConfig(root);
    for (const m of q.modules) validateModule(m);
    scope = '.vibe-coding/delivery/release.json';
    const release = releaseEnabled ? await releaseConfig(root) : null;
    scope = registryPath;
    if (r.project !== q.project || (release && r.project !== release.project))
      report(
        'project-mismatch',
        registryPath,
        'Registry and active configurations must refer to the same project',
      );
    if (release && release.maxParallel === 1 && release.integrations.length > 1)
      warnings.push({
        code: 'serial-release',
        path: '.vibe-coding/delivery/release.json',
        message: 'Multiple integration scenarios share a single execution slot',
      });
    const files = inventory(root, r.scanRoots, report);
    for (const integration of release?.integrations ?? []) {
      for (const input of integration.inputs) {
        if (!lstatSync(target(root, input), { throwIfNoEntry: false }))
          report('missing-path', input, integration.id);
      }
    }
    const commands = new Map();
    const registered = new Map(),
      content = new Map(),
      graph = new Map();
    const moduleRoots = new Map();
    for (const m of r.modules) {
      if (moduleRoots.has(m.id)) report('duplicate-module', m.root, m.id);
      for (const other of moduleRoots.values()) if (overlap(m.root, other)) report('overlap', m.root, other);
      moduleRoots.set(m.id, m.root);
      for (const path of m.publicInputs ?? []) {
        const stat = lstatSync(target(root, path), { throwIfNoEntry: false });
        if (!stat || (!stat.isDirectory() && !stat.isFile())) report('missing-path', path, m.id);
        const producer = q.modules.find((module) => module.id === m.id);
        if (!matches(path, producer?.inputs ?? [])) report('missing-input', path, m.id);
      }
      if (!matches(m.root, r.scanRoots)) report('outside-scan', m.root, m.id);
      if (!lstatSync(target(root, m.root)).isDirectory()) report('invalid-module-root', m.root, m.id);
    }
    const foreign = (file, module) => r.modules.find((m) => m.id !== module && within(file, m.root));
    function checkImports(file, m, inputs, visited) {
      const python = file.endsWith('.py');
      if (visited.has(file) || (!isScript(file) && !python)) return;
      visited.add(file);
      if (!graph.has(file)) graph.set(file, references(readSource(root, file), file));
      for (const ref of graph.get(file)) {
        const resolved = resolveScript(ref, files, python);
        if (python && !resolved && !matches(ref, r.scanRoots)) continue;
        const dependency = resolved || ref;
        const other = m && foreign(dependency, m.id);
        if (other && !matches(dependency, other.publicInputs ?? []))
          report('cross-module-import', file, dependency);
        else if (!matches(dependency, inputs)) report('missing-input', file, dependency);
        else if (files.has(dependency)) checkImports(dependency, m, inputs, visited);
        else warnings.push({ code: 'unresolved-reference', path: file, message: dependency });
      }
    }
    function bind(s, m, definition, inputs) {
      const key = m ? 'quality/' + m.id + '/' + s.task : 'release/' + s.integration;
      const active = !!m || releaseEnabled;
      suites.push({
        key,
        owner: m?.owner ?? s.owner,
        kind: s.kind,
        level: levels[s.kind],
        files: s.files,
        active,
      });
      if (active && !definition) report('missing-command', registryPath, key);
      if (active && definition) {
        const signature = JSON.stringify([definition.command, definition.shardFiles ?? null]);
        if (commands.has(signature))
          report('duplicate-command', registryPath, commands.get(signature) + ' and ' + key);
        commands.set(signature, key);
      }
      const sharded = m && definition && definition.shardFiles !== undefined;
      if (m && definition) {
        const placeholders = definition.command.filter((arg) => arg === '{files}').length;
        if (sharded) {
          const shardFiles = definition.shardFiles;
          if (
            !Array.isArray(shardFiles) ||
            !shardFiles.length ||
            shardFiles.some((f) => typeof f !== 'string') ||
            new Set(shardFiles).size !== shardFiles.length ||
            placeholders !== 1 ||
            (definition.shardCount !== undefined &&
              (!Number.isInteger(definition.shardCount) || definition.shardCount < 1)) ||
            (Array.isArray(shardFiles) &&
              (shardFiles.length !== s.files.length || shardFiles.some((f) => !s.files.includes(f))))
          )
            report(
              'shard-mismatch',
              registryPath,
              key + ': suite files, shard files and placeholder must match exactly',
            );
        } else if (placeholders || definition.shardCount !== undefined) {
          report('shard-mismatch', registryPath, key + ': shardFiles required for sharding');
        }
        if (
          sharded &&
          definition.shardCount === 1 &&
          Array.isArray(definition.shardFiles) &&
          definition.shardFiles.length > 1 &&
          !(typeof definition.reason === 'string' && definition.reason.trim())
        )
          warnings.push({
            code: 'serial-shards',
            path: key,
            message: 'Multiple files are assigned to one shard without a reason',
          });
      }
      if (active && definition) {
        const command = definition.command;
        const serial = command.some(
          (arg, index) =>
            /^(?:--runInBand|--run-in-band|--no-file-parallelism|-n=0|--(?:test-concurrency|workers|maxWorkers|max-workers|numprocesses)=1)$/.test(
              arg,
            ) ||
            (/^(?:--test-concurrency|--workers|--maxWorkers|--max-workers|--numprocesses|-n)$/.test(arg) &&
              command[index + 1] === '1'),
        );
        if (serial && !(typeof definition.reason === 'string' && definition.reason.trim()))
          warnings.push({
            code: 'serial-execution',
            path: key,
            message: 'Explicit single-worker execution lacks a reason',
          });
        if (s.files.length > 50 || command.some((arg) => ['.', './', 'tests', 'test'].includes(arg)))
          warnings.push({
            code: 'broad-suite',
            path: key,
            message: 'Review broad discovery or a suite exceeding 50 files',
          });
      }
      const visited = new Set();
      for (const file of s.files) {
        if (registered.has(file)) report('duplicate-file', file, registered.get(file) + ' and ' + key);
        registered.set(file, key);
        if (m ? !within(file, m.root) : foreign(file, null)) report('wrong-owner', file, key);
        const segments = file.split('/');
        const part = segments.lastIndexOf('tests');
        if (
          part >= 0 &&
          part + 2 < segments.length &&
          Object.hasOwn(levels, segments[part + 1]) &&
          segments[part + 1] !== s.kind
        )
          report('wrong-kind', file, s.kind);
        if (!files.has(file)) {
          report('missing-file', file, key);
          continue;
        }
        const source = readSource(root, file);
        if (!source.trim()) report('empty-file', file, key);
        if (
          /\.listen\s*\(\s*[1-9][0-9]{1,4}\b|\b(?:listen|bind)\s*\(\s*['\"][^'\"]+['\"]\s*,\s*[1-9][0-9]{1,4}\b/.test(
            source,
          )
        )
          warnings.push({
            code: 'fixed-listener',
            path: file,
            message: 'Review fixed network listener for parallel collisions',
          });
        const digest = createHash('sha256').update(source).digest('hex');
        if (content.has(digest) && content.get(digest) !== file)
          warnings.push({ code: 'identical-content', path: file, message: content.get(digest) });
        content.set(digest, file);
        if (!active || !definition) continue;
        if (!matches(file, inputs)) report('missing-input', file, key);
        // Directory arguments support discovery by pytest, Vitest and Playwright.
        const wired = definition.command.some((arg, index) => {
          const p = arg.replace(/^\.\//, '').replace(/\/$/, '');
          return p && !p.startsWith('-') && (file === p || (index > 0 && within(file, p)));
        });
        if (!wired && !(sharded && Array.isArray(definition.shardFiles) && definition.shardFiles.includes(file)))
          report('unwired-file', file, key);
        checkImports(file, m, inputs, visited);
      }
    }
    function checkTasks(suites, definitions, m) {
      const seen = new Set();
      for (const s of suites) {
        const name = m ? s.task : s.integration;
        if (seen.has(name)) report('duplicate-suite', registryPath, (m?.id ?? 'release') + '/' + name);
        seen.add(name);
        const task = definitions.find((t) => t.id === name);
        bind(s, m, task, m?.inputs ?? task?.inputs ?? []);
      }
      const names = new Set();
      for (const task of definitions) {
        if (names.has(task.id)) report('duplicate-suite', registryPath, task.id);
        names.add(task.id);
        if (!seen.has(task.id)) report('unregistered-command', m?.root ?? registryPath, task.id);
      }
    }
    for (const spec of r.modules) {
      const m = q.modules.find((module) => module.id === spec.id);
      if (!m) report('missing-module', spec.root, spec.id);
      for (const input of m?.inputs ?? []) {
        if (!lstatSync(target(root, input), { throwIfNoEntry: false })) report('missing-path', input, spec.id);
        const other = r.modules.find((other) => other.id !== spec.id && overlap(input, other.root));
        if (other && !matches(input, other.publicInputs ?? [])) report('cross-module-input', spec.root, input);
      }
      checkTasks(spec.suites, m?.tasks ?? [], { ...spec, inputs: m?.inputs ?? [] });
    }
    for (const m of q.modules) if (!moduleRoots.has(m.id)) report('unregistered-module', registryPath, m.id);
    checkTasks(r.integrations, release?.integrations ?? [], null);
    for (const file of files)
      if (isTest(file) && !registered.has(file)) report('unregistered-file', file, 'Declare a suite');
  } catch (error) {
    report('invalid-configuration', scope, error.message);
  }
  return { ok: !findings.length, registry: registryPath, releaseEnabled, suites, findings, warnings };
}
export async function run(root, action, options, components) {
  if (action !== 'check') throw new Error('Usage: delivery architecture check --project-root <path>');
  for (const key of Object.keys(options))
    if (!['command', 'projectRoot', 'positional', 'optional', 'skill'].includes(key))
      throw new Error('Unsupported architecture option: ' + key);
  return audit(root, components);
}
