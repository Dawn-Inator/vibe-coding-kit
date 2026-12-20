import { assertGroupCoverage } from './file-groups.mjs';

// Accept an explicit Node test inventory only. Never convert an unknown flag,
// directory or discovery pattern into an independent invocation.
export function planNodeTestGroups(args, options) {
  if (!Array.isArray(args) || args[0] !== '--test' || typeof args[1] !== 'string' ||
      !/^--test-concurrency=[1-9][0-9]*$/.test(args[1]) ||
      !Number.isSafeInteger(Number(args[1].split('=')[1])))
    throw new TypeError('Expected --test and explicit positive test concurrency');
  const { isolated, maxFiles } = options ?? {};
  if (!Array.isArray(isolated) || !Number.isSafeInteger(maxFiles) || maxFiles < 1)
    throw new TypeError('Expected isolated paths and positive file budget');

  const files = args.slice(2);
  const singles = new Set(isolated);
  const names = new Set(files);
  if (singles.size !== isolated.length || Array.from(singles).some(file => !names.has(file)))
    throw new Error('Duplicate or unknown isolated test file');

  const aliases = new Set();
  const groups = [];
  let batch = [];
  for (const file of files) {
    if (typeof file !== 'string' || !/\.[cm]?[jt]s$/.test(file) || /[\[\]{}()!]/.test(file) ||
        file.split('/').some(part => part.trim() !== part || part.endsWith('.')))
      throw new Error('Expected literal Node test file');
    // Case-insensitive and Unicode-normalizing checkouts may alias spellings.
    const alias = file.normalize('NFC').toLowerCase();
    if (aliases.has(alias)) throw new Error('Duplicate or ambiguous Node test path');
    aliases.add(alias);
    if (singles.has(file)) {
      groups.push([file]);
      batch = [];
    } else {
      if (!batch.length) groups.push(batch);
      batch.push(file);
      if (batch.length === maxFiles) batch = [];
    }
  }
  assertGroupCoverage(files, groups.flat());
  return groups.map(group => [args[0], args[1], ...group]);
}
