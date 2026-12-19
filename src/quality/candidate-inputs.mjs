import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync,
  readlinkSync, realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { sanitizedGitEnv } from '../git-environment.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const validSha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);

function git(root, ...args) {
  const env = sanitizedGitEnv();
  for (const key of Object.keys(env)) {
    if (/^GIT_(?:OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_(KEY|VALUE)_\d+)$/i.test(key))
      delete env[key];
  }
  const bytes = execFileSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  return utf8.decode(bytes);
}

function records(output) {
  const rows = output.split('\0');
  if (rows.pop() !== '') throw new Error('Truncated Git inventory');
  return rows;
}

function checkRevision(root, sha) {
  if (git(root, 'rev-parse', '--verify', 'HEAD^{commit}').trimEnd() !== sha)
    throw new Error('Candidate HEAD mismatch');
}

function inventory(root, sha, depth = 0) {
  if (depth > 32 || realpathSync(git(root, 'rev-parse', '--show-toplevel').replace(/\r?\n$/, '')) !== root)
    throw new Error('Expected checked out repository root');
  checkRevision(root, sha);
  // A clean porcelain status alone does not rule out hidden local modifications.
  if (records(git(root, 'ls-files', '-v', '-z')).some(row => !row.startsWith('H ')))
    throw new Error('Unsafe candidate index flags');
  const tree = records(git(root, 'ls-tree', '-r', '-z', '--full-tree', sha)).sort();
  for (const row of tree) {
    if (!row.startsWith('160000 ')) continue;
    const split = row.indexOf('\t');
    const child = row.slice(0, split).split(' ')[2];
    const dir = join(root, row.slice(split + 1));
    const metadata = lstatSync(join(dir, '.git'), { throwIfNoEntry: false });
    if (!validSha(child) || realpathSync(dir) !== dir || !(metadata?.isFile() || metadata?.isDirectory()))
      throw new Error('Invalid or uninitialized candidate submodule');
    inventory(dir, child, depth + 1);
  }
  if (git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'))
    throw new Error('Dirty candidate checkout');
  checkRevision(root, sha);
  return tree;
}

// Exclusions are part of the policy. A rename across the boundary, a mode
// change or an updated gitlink changes the digest even if file bytes match.
// Ignored inputs and environment dependencies require separate fingerprints.
export function candidateInputs({ projectRoot, candidateSha, exclude = [] }) {
  if (!isAbsolute(projectRoot) || !validSha(candidateSha) || !Array.isArray(exclude))
    throw new Error('Expected absolute project root and full candidate revision');
  const prefixes = [...exclude].sort();
  if (prefixes.some(p => typeof p !== 'string' || /[\\\0*?]/.test(p) || /^[A-Za-z]:/.test(p) ||
      p.split('/').some(segment => !segment || segment === '.' || segment === '..')))
    throw new Error('Invalid literal candidate exclusion');
  const root = realpathSync(projectRoot);
  const stateDir = realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').replace(/\r?\n$/, ''));
  const hash = createHash('sha256').update(JSON.stringify(['candidate-tree-v1', prefixes]));
  for (const row of inventory(root, candidateSha)) {
    const path = row.slice(row.indexOf('\t') + 1);
    if (prefixes.some(prefix => path === prefix || path.startsWith(prefix + '/'))) continue;
    hash.update(row).update('\0');
  }
  return { stateDir, inputDigest: hash.digest('hex') };
}

function unchanged(before, after) {
  if (['dev', 'ino', 'mode', 'size', 'ctimeNs', 'mtimeNs'].some(key => before[key] !== after[key]))
    throw new Error('Dependency changed during fingerprinting');
}

// Stream regular files only. Links must resolve inside the same directory
// input, where their targets are hashed independently during the traversal.
export function digestFiles(paths) {
  if (!Array.isArray(paths) || !paths.length || ![...paths].every(p => typeof p === 'string' && isAbsolute(p)))
    throw new Error('Expected nonempty absolute dependency paths');
  const hash = createHash('sha256').update('candidate-files-v1\0');
  const buffer = Buffer.allocUnsafe(128 * 1024);
  let entries = 0, remaining = 4 * 1024 ** 3;
  const visit = (root, file, depth) => {
    if (++entries > 250_000 || depth > 128) throw new Error('Dependency inventory too large');
    const before = lstatSync(file, { bigint: true });
    hash.update(JSON.stringify([file, String(before.mode)])).update('\0');
    if (before.isDirectory()) {
      const names = readdirSync(file, { encoding: 'buffer' }).map(bytes => utf8.decode(bytes)).sort();
      for (const name of names) visit(root, join(file, name), depth + 1);
    } else if (before.isSymbolicLink()) {
      const target = relative(root, realpathSync(file));
      if (!depth || isAbsolute(target) || target === '..' || target.startsWith('..' + sep))
        throw new Error('External dependency symlink');
      hash.update(readlinkSync(file, { encoding: 'buffer' })).update('\0');
    } else if (before.isFile()) {
      const size = Number(before.size);
      if ((remaining -= size) < 0) throw new Error('Dependency input too large');
      hash.update(String(size)).update('\0');
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        unchanged(before, fstatSync(fd, { bigint: true }));
        for (let offset = 0; offset < size;) {
          const n = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), null);
          if (!n) throw new Error('Truncated dependency input');
          hash.update(buffer.subarray(0, n));
          offset += n;
        }
        unchanged(before, fstatSync(fd, { bigint: true }));
      } finally { closeSync(fd); }
    } else throw new Error('Unsupported dependency file type');
    unchanged(before, lstatSync(file, { bigint: true }));
  };
  for (const path of [...paths].sort()) {
    if (lstatSync(path).isSymbolicLink()) throw new Error('External dependency symlink');
    hash.update(JSON.stringify(['root', path])).update('\0');
    const root = realpathSync(path);
    visit(root, root, 0);
  }
  return hash.digest('hex');
}
