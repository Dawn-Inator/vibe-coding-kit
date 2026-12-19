// Use literal, project-relative paths throughout. In particular, never silently
// normalize a second spelling of a file into an apparently valid test result.
function inventory(paths, label) {
  if (!Array.isArray(paths) || !paths.length) throw new Error(`Empty or invalid ${label} file list`);
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || path.startsWith('-') || /[\\:*?\x00-\x1f\x7f]/.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..'))
      throw new Error(`Invalid ${label} file path`);
    if (seen.has(path)) throw new Error(`Duplicate ${label} file: ${path}`);
    seen.add(path);
  }
  return seen;
}

// Compare a runner's reported files against the independent discovery list.
// Counts alone cannot distinguish a missing file from an extra matching filter.
export function assertGroupCoverage(expected, actual) {
  const planned = inventory(expected, 'expected');
  const reported = inventory(actual, 'reported');
  for (const path of planned) if (!reported.has(path)) throw new Error('Missing file: ' + path);
  for (const path of reported) if (!planned.has(path)) throw new Error('Unexpected file: ' + path);
}

const positive = n => Number.isFinite(n) && n > 0;

// Start at the larger of the two lower bounds. Assign the costliest remaining
// file to the lightest non-full group. If it cannot fit there, open a group.
// An oversized file still runs alone with the project's original deadline.
export function planFileGroups(items, { maxFiles = 8, maxWeight = 8 } = {}) {
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || !positive(maxWeight))
    throw new RangeError('Invalid file group budget');
  if (!Array.isArray(items)) throw new TypeError('Expected file items');
  const files = Array.from(items, item => ({ path: item?.path, weight: item?.weight }));
  inventory(files.map(file => file.path), 'input');
  if (!files.every(file => positive(file.weight))) throw new RangeError('Invalid file weight');
  files.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : 1));

  const groups = [];
  const regular = [];
  let total = 0;
  for (const file of files) {
    if (file.weight > maxWeight) groups.push([file.path]);
    else {
      regular.push(file);
      total += file.weight;
    }
  }

  // Divide after summing to avoid splitting exact integer budgets due to
  // rounding. Only scale first if the sum of finite weights overflows.
  const units = Number.isFinite(total) ? total / maxWeight :
    regular.reduce((sum, file) => sum + file.weight / maxWeight, 0);
  const count = Math.max(Math.ceil(regular.length / maxFiles), Math.ceil(units));
  const empty = () => ({ weight: 0, paths: [] });
  const bins = Array.from({ length: count }, empty);
  for (const file of regular) {
    let target;
    for (const bin of bins) {
      if (bin.paths.length === maxFiles) continue;
      if (!target || bin.weight < target.weight ||
          (bin.weight === target.weight && bin.paths.length < target.paths.length)) target = bin;
    }
    if (!target || target.weight + file.weight > maxWeight) {
      target = empty();
      bins.push(target);
    }
    target.paths.push(file.path);
    target.weight += file.weight;
  }
  return groups.concat(bins.map(bin => bin.paths));
}
