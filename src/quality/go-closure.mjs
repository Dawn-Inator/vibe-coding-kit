import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// Include ignored files too. go vet checks build constraints on excluded sources.
const tests = ['TestGoFiles', 'XTestGoFiles', 'TestEmbedFiles', 'XTestEmbedFiles'];
const sources = [
  'GoFiles', 'IgnoredGoFiles', 'IgnoredOtherFiles', 'HFiles', 'SFiles', 'SysoFiles',
  'EmbedFiles',
];
const native = ['CgoFiles', 'CFiles', 'CXXFiles', 'MFiles', 'FFiles', 'SwigFiles', 'SwigCXXFiles'];
export const GO_LIST_JSON = '-json=' + [
  'Dir', 'ImportPath', 'Name', 'Module', 'Match', 'ForTest', 'Standard', 'Imports',
  'Incomplete', 'Error', 'DepsErrors', ...sources, ...tests, ...native,
].join(',');

function requireInput(condition) {
  if (!condition) throw new Error('Unverifiable Go dependency closure');
}
function list(values = []) {
  requireInput(Array.isArray(values) && values.every(v => typeof v === 'string' && v.length));
  return values;
}
function within(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
function directory(path) {
  requireInput(isAbsolute(path) && realpathSync(path) === resolve(path) && lstatSync(path).isDirectory());
  return resolve(path);
}

// Input must come directly from a successful, untruncated go list -deps -test
// (full -json or GO_LIST_JSON) in module mode, with workspaces disabled.
// The caller binds the verified module graph, toolchain and build environment.
export function goClosure({ output, projectRoot, cwd, patterns, goRoot, moduleCache }) {
  const root = directory(projectRoot);
  const app = directory(cwd);
  requireInput(within(root, app) && typeof output === 'string' && !output.includes('\uFFFD'));
  requireInput(isAbsolute(goRoot) && isAbsolute(moduleCache));
  const std = join(goRoot, 'src');
  const requested = new Set(list(patterns));
  requireInput(requested.size > 0);
  const packages = new Map();
  const targets = new Set();
  const files = new Set();
  const modules = new Set();
  function add(file) {
    requireInput(within(root, file) && lstatSync(file).isFile() && realpathSync(file) === file);
    files.add(relative(root, file).split(sep).join('/'));
  }

  // Go prints a stream of top-level objects. Nested objects are indented.
  for (const item of output.trim().split(/\r?\n(?=\{)/)) {
    const pkg = JSON.parse(item);
    const id = pkg.ImportPath;
    requireInput(typeof id === 'string' && id.length && !packages.has(id) && isAbsolute(pkg.Dir) &&
      !pkg.Error && !pkg.Incomplete && !pkg.DepsErrors?.length);
    packages.set(id, pkg);
    if (pkg.Match?.length && !pkg.ForTest) {
      requireInput(pkg.Module?.Main === true);
      for (const pattern of list(pkg.Match)) {
        requireInput(patterns.includes(pattern));
        requested.delete(pattern);
      }
      targets.add(id);
    }
  }
  requireInput(!requested.size);
  for (const [id, pkg] of packages) {
    for (const dep of list(pkg.Imports)) requireInput(dep === 'C' || packages.has(dep));
    const mod = pkg.Module;
    if (pkg.Standard) {
      requireInput(!mod && within(std, pkg.Dir));
      continue;
    }
    requireInput(mod && mod.Path && isAbsolute(mod.Dir) && within(mod.Dir, pkg.Dir));
    if (!mod.Main && !mod.Replace) {
      requireInput(mod.Version && within(moduleCache, mod.Dir) && within(moduleCache, realpathSync(pkg.Dir)));
      continue;
    }
    requireInput(mod.Main === true ? mod.Dir === app && !mod.Replace :
      mod.Replace.Dir === mod.Dir && !mod.Replace.Version);
    requireInput(mod.GoMod === join(mod.Dir, 'go.mod'));
    if (!modules.has(mod.Dir)) {
      const dir = directory(mod.Dir);
      add(mod.GoMod);
      const sum = join(dir, 'go.sum');
      if (lstatSync(sum, { throwIfNoEntry: false })) add(sum);
      modules.add(dir);
    }
    requireInput(!native.some(key => list(pkg[key]).length));
    const go = list(pkg.GoFiles);
    requireInput(go.length);
    // The test binary entrypoint is synthesized by Go in GOCACHE.
    const base = id.slice(0, -5);
    if (id.endsWith('.test') && targets.has(base) && pkg.Name === 'main' &&
        packages.get(base).Dir === pkg.Dir && go.length === 1 && isAbsolute(go[0])) continue;
    if (targets.has(id) && (list(pkg.TestGoFiles).length || list(pkg.XTestGoFiles).length))
      requireInput(packages.get(id + '.test')?.Dir === pkg.Dir);
    // Tests of an imported package are not part of this invocation unless
    // that package is itself a target. Go's test variants also list GoFiles.
    for (const key of targets.has(id) ? [...sources, ...tests] : sources) {
      for (const name of list(pkg[key])) {
        const file = resolve(pkg.Dir, name);
        requireInput(!isAbsolute(name) && within(pkg.Dir, file));
        if (!files.has(relative(root, file).split(sep).join('/'))) add(file);
      }
    }
  }
  return { files: [...files].sort(), directories: [] };
}
