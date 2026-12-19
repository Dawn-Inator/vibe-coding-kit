import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { goClosure, GO_LIST_JSON } from './go-closure.mjs';

// Called by a scoped session only after the project has verified the module
// graph and fingerprinted the effective Go configuration and toolchain.
export function goVetScope({ projectRoot, cwd, args, env, goRoot, moduleCache, policyFiles }) {
  if (!Array.isArray(args) || args[0] !== 'vet' || args.length < 2 ||
      !Array.from(args.slice(1)).every(p => typeof p === 'string' &&
        /^\.\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?:\/\.\.\.)?$/.test(p)) ||
      !Array.isArray(policyFiles) || !policyFiles.length ||
      env?.GOWORK !== 'off' || env.GOPROXY !== 'off' || env.GOFLAGS !== '' ||
      ![projectRoot, cwd, goRoot, moduleCache].every(p => typeof p === 'string' && isAbsolute(p)))
    throw new Error('Unsupported Go vet scope');
  const patterns = args.slice(1);
  const root = realpathSync(projectRoot);
  const dir = relative(root, cwd);
  if (isAbsolute(dir) || dir.split(sep)[0] === '..' || realpathSync(cwd) !== cwd ||
      !lstatSync(join(cwd, 'go.mod')).isFile() || lstatSync(join(cwd, 'vendor'), { throwIfNoEntry: false }))
    throw new Error('Unsupported Go module root');
  const result = spawnSync('go', ['list', '-mod=readonly', '-deps', '-test', GO_LIST_JSON, ...patterns], {
    cwd, env, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 30000,
  });
  if (result.status !== 0 || result.error || result.signal || result.stderr || !result.stdout ||
      result.stdout.includes('\uFFFD')) throw new Error('Go package discovery failed');
  const scope = goClosure({ output: result.stdout, projectRoot: root, cwd, patterns, goRoot, moduleCache });
  // Assembly includes can resolve outside the files reported by go list.
  if (scope.files.some(file => /\.(?:s|h|syso)$/i.test(file))) throw new Error('Unsupported native input');
  return { ...scope, files: [...scope.files, ...policyFiles] };
}
