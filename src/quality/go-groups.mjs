import { isAbsolute, relative, sep } from 'node:path';

// Follow Imports (including Go's rewritten test variants) instead of requesting
// the full, repeated Deps array for every node of a large application.
export const GO_GROUP_JSON = '-json=' + [
  'ImportPath', 'Match', 'ForTest', 'Imports', 'TestImports', 'XTestImports',
  'Incomplete', 'Error', 'DepsErrors', 'Name', 'Module', 'Dir', 'Standard', 'DepOnly',
  'GoFiles', 'CgoFiles', 'TestGoFiles', 'XTestGoFiles',
].join(',');

function check(valid) {
  if (!valid) throw new Error('Unverifiable Go package groups');
}

function strings(values = []) {
  check(Array.isArray(values) && values.every(s => typeof s === 'string' && s.length > 0));
  return values;
}

function matches(path, pattern) {
  if (!pattern.endsWith('/...')) return path === pattern;
  const prefix = pattern.slice(0, -4);
  return path === prefix || path.startsWith(prefix + '/');
}

// The caller runs go list -deps -test from the module root using the command's
// build flags, and supplies successful, untruncated stdout. On any uncertainty
// run the original unsplit command. Never interpret a failure as no work.
export function planGoGroups(patterns, output, { maxPackages = 6, maxWeight = 96 } = {}) {
  check(Number.isSafeInteger(maxPackages) && maxPackages > 0);
  check(Number.isSafeInteger(maxWeight) && maxWeight > 0);
  const requested = new Set(strings(patterns));
  check(requested.size > 0 && typeof output === 'string' && !output.includes('\uFFFD'));
  for (const p of requested) check(/^(?:\.|\.\/(?:[\w-]+\/)*(?:[\w-]+|\.\.\.))$/.test(p));

  const nodes = new Map(), roots = new Map(), covered = new Set();
  let moduleDir;
  for (const record of output.trim().split(/\r?\n(?=\{)/)) {
    const node = JSON.parse(record);
    const id = node?.ImportPath;
    check(typeof id === 'string' && id && !nodes.has(id) && !node.Incomplete &&
      !node.Error && !node.Module?.Error && !node.DepsErrors?.length);
    nodes.set(id, node);
    if (!strings(node.Match).length || node.ForTest) continue;
    check(!node.DepOnly);
    const mod = node.Module;
    check(mod?.Main === true && mod.Path && isAbsolute(mod.Dir) && isAbsolute(node.Dir));
    moduleDir ??= mod.Dir;
    const sub = relative(moduleDir, node.Dir).split(sep).join('/');
    check(moduleDir === mod.Dir && (!sub || /^[\w-]+(?:\/[\w-]+)*$/.test(sub)));
    check(id === (sub ? mod.Path + '/' + sub : mod.Path));
    const path = sub ? './' + sub : '.';
    check(!roots.has(path));
    for (const p of node.Match) {
      check(requested.has(p) && matches(path, p));
      covered.add(p);
    }
    roots.set(path, node);
  }
  check(covered.size === requested.size);
  for (const node of nodes.values()) {
    for (const dep of strings(node.Imports)) check(dep === 'C' || nodes.has(dep));
    if (node.ForTest) check(nodes.has(node.ForTest));
    else if (!node.DepOnly && !node.Match?.length) {
      // Only generated test binaries may be top-level without a Match.
      const subject = nodes.get(node.ImportPath.slice(0, -5));
      check(node.ImportPath.endsWith('.test') && node.Name === 'main' &&
        subject?.Match?.length && subject.Dir === node.Dir);
    }
  }

  function describe([path, node]) {
    const testFiles = strings(node.TestGoFiles).length + strings(node.XTestGoFiles).length;
    const stack = [node.ImportPath, ...strings(node.TestImports), ...strings(node.XTestImports)];
    if (testFiles) {
      const binary = nodes.get(node.ImportPath + '.test');
      check(binary?.Name === 'main' && binary.Dir === node.Dir);
      stack.push(binary.ImportPath);
    }
    const visited = new Set(), deps = new Set();
    while (stack.length) {
      const id = stack.pop();
      if (id === 'C' || visited.has(id)) continue;
      visited.add(id);
      const pkg = nodes.get(id);
      check(pkg);
      if (!pkg.Standard) deps.add(id.split(' [')[0]);
      for (const dep of strings(pkg.Imports)) stack.push(dep);
    }
    // Source and test file counts proxy compiler and linker work. Ignore
    // ubiquitous standard library imports when measuring affinity.
    const weight = strings(node.GoFiles).length + strings(node.CgoFiles).length +
      2 * testFiles + Math.ceil(deps.size / 4);
    return { path, deps, weight };
  }

  const remaining = [...roots].map(describe).sort((a, b) =>
    b.weight - a.weight || (a.path < b.path ? -1 : 1));
  const groups = [];
  while (remaining.length) {
    const first = remaining.shift();
    const group = [first.path];
    const shared = new Set(first.deps);
    let weight = first.weight;
    // Oversized roots always stand alone. Prefer shared dependency work,
    // then heavier roots, with stable path order for equal estimates.
    while (group.length < maxPackages && weight < maxWeight) {
      let best = -1, score = -1;
      for (const [index, item] of remaining.entries()) {
        if (weight + item.weight > maxWeight) continue;
        let overlap = 0;
        for (const dep of item.deps) if (shared.has(dep)) overlap++;
        if (overlap > score) { best = index; score = overlap; }
      }
      if (best < 0) break;
      const [next] = remaining.splice(best, 1);
      group.push(next.path);
      weight += next.weight;
      for (const dep of next.deps) shared.add(dep);
    }
    groups.push(group);
  }
  return groups;
}
