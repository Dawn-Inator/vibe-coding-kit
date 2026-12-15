import { lstatSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

// A deliberately conservative, host-local mutex. Never infer that a lease is
// stale from a PID or clock: process death leaves it for an administrator.
export function validateHostDirectory(directory) {
  if (
    typeof directory !== 'string' ||
    !directory ||
    !isAbsolute(directory) ||
    resolve(directory) !== directory ||
    !process.getuid
  ) {
    throw new Error('KIT_HOST_LOCK_DIRECTORY must be a normalized absolute host directory');
  }
  const uid = process.getuid();
  const root = parse(directory).root;
  const parts = directory.slice(root.length).split('/').filter(Boolean);
  let current = root;
  for (let i = -1; i < parts.length; i++) {
    if (i >= 0) current = join(current, parts[i]);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      throw new Error('Host lock directory and all parents must already exist');
    }
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error('Host lock path must contain only real directories');
    const final = i === parts.length - 1;
    if (final && (stat.uid !== uid || stat.mode & 0o022))
      throw new Error('Host lock directory must be owned by the runner user and not group/world writable');
    if (!final && stat.uid !== 0 && stat.uid !== uid) throw new Error('Host lock parent has an untrusted owner');
    if (!final && stat.mode & 0o022 && !(stat.uid === 0 && stat.mode & 0o1000))
      throw new Error('Host lock parent is writable by untrusted users');
  }
  if (!parts.length) throw new Error('Filesystem root cannot be the host lock directory');
}
export function acquireHostLease(directory) {
  validateHostDirectory(directory);
  const lock = join(directory, 'kit-delivery-host.lock');
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error('Host is busy or a prior host lease needs administrator recovery');
    throw error;
  }
  const identity = lstatSync(lock);
  const token = randomBytes(32).toString('hex');
  const metadata = { version: 1, pid: process.pid, token, startedAt: new Date().toISOString() };
  // If initialization fails, leave the lease in place; automatic cleanup could
  // race another observer and must never assume an incomplete lease is stale.
  writeFileSync(join(lock, 'owner.json'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 });
  let released = false;
  return () => {
    if (released) throw new Error('Host lease was already released');
    const currentStat = lstatSync(lock);
    if (
      !currentStat.isDirectory() ||
      currentStat.isSymbolicLink() ||
      currentStat.dev !== identity.dev ||
      currentStat.ino !== identity.ino
    )
      throw new Error('Host lease identity changed; administrator recovery required');
    const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
    if (owner.token !== token || owner.pid !== process.pid)
      throw new Error('Host lease ownership changed; administrator recovery required');
    unlinkSync(join(lock, 'owner.json'));
    rmdirSync(lock);
    released = true;
  };
}
