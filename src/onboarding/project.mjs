import { lstat, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const prefix = '.vibe-coding/delivery/';
const paths = {
  quality: ['quality.json', '@engineering/testing/registry/suites.json'],
  release: ['release.json'],
  build: ['build/recipes.json'],
  topology: ['network/topology.json', 'network/aliyun.json', 'network/fleet.json'],
  estate: ['estate.json'],
  ops: ['ops.json'],
  platform: ['platform.json'],
  'cloud-agent': ['cloud-agent.json'],
};
const fullPath = (name) => (name.startsWith('@') ? name.slice(1) : prefix + name);
const managedPaths = new Set(Object.values(paths).flat().map(fullPath));
// Update only schema fields which represent the project, never arbitrary values or content.
export function applyProject(files, machines, config) {
  const project = config.projectId ?? 'project';
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(project)) throw new Error('invalid project ID');
  for (const [path, value] of Object.entries(files))
    if (
      managedPaths.has(path) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.hasOwn(value, 'project')
    )
      value.project = project;
  for (const host of machines?.hosts ?? []) host.projects = [project];
  for (const host of machines?.pool?.hosts ?? []) host.projects = [project];
  for (const host of files[prefix + 'pool.json']?.hosts ?? []) host.projects = [project];
  for (const host of files[prefix + 'machine-plan.json']?.hosts ?? []) host.projects = [project];
  for (const host of files[prefix + 'machine-plan.json']?.pool?.hosts ?? []) host.projects = [project];
}
async function readJson(root, path) {
  let current = resolve(root);
  for (const part of ['', ...path.split('/')]) {
    if (part) current = join(current, part);
    const st = await lstat(current);
    if (st.isSymbolicLink()) throw Error('symlink');
    if (part && current !== join(resolve(root), ...path.split('/')) && !st.isDirectory())
      throw Error('not directory');
    if (current === join(resolve(root), ...path.split('/')) && !st.isFile()) throw Error('not file');
  }
  return JSON.parse(await readFile(current, 'utf8'));
}
export async function checkProject(root, state) {
  if (!state?.onboarding || !Array.isArray(state.components)) return [];
  let expected = state.onboarding.projectId;
  const errors = [];
  if (expected !== undefined && !/^[a-z][a-z0-9-]{0,62}$/.test(expected))
    return ['onboarding project ID invalid'];
  for (const [component, names] of Object.entries(paths)) {
    if (!state.components.includes(component)) continue;
    for (const name of names) {
      const path = fullPath(name);
      if (!Object.hasOwn(state.files || {}, path)) continue;
      let data;
      try {
        data = await readJson(root, path);
      } catch {
        errors.push(`${path}: cannot read project ID`);
        continue;
      }
      if (typeof data?.project !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(data.project)) {
        errors.push(`${path}: invalid project ID`);
        continue;
      }
      if (expected === undefined) expected = data.project;
      else if (data.project !== expected)
        errors.push(
          `${path}: project differs from enabled components (${expected}); update the project field to match after reviewing existing configuration`,
        );
    }
  }
  if (state.components.includes('pool') && Object.hasOwn(state.files || {}, prefix + 'pool.json')) {
    try {
      const pool = await readJson(root, prefix + 'pool.json');
      if (
        !Array.isArray(pool.hosts) ||
        pool.hosts.some(
          (h) => !Array.isArray(h.projects) || (expected !== undefined && !h.projects.includes(expected)),
        )
      )
        errors.push(`${prefix}pool.json: host projects do not include ${expected}`);
    } catch {
      errors.push(`${prefix}pool.json: cannot read host projects`);
    }
  }
  return errors;
}
