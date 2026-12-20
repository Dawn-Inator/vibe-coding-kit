import { isAbsolute, resolve } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { digestFiles } from './candidate-inputs.mjs';

// The caller fingerprints again after execution. Never substitute a lockfile,
// file size or modification time for the installed bytes.
export function dependencyTreeDigest(root, { exclude = [] } = {}) {
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root ||
      realpathSync(root) !== root || !lstatSync(root).isDirectory())
    throw new Error('Expected a canonical dependency directory');
  return digestFiles([root], { exclude });
}
