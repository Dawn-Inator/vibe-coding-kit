import { lstatSync, readFileSync } from 'node:fs';
import { resolve, join, relative as relativePath, sep, isAbsolute } from 'node:path';
import { validate as validateTopology } from '../topology/index.mjs';
import { setupPlan } from '../onboarding/plan.mjs';
import { createEstate } from './model.mjs';

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
// Do not follow symlinks anywhere along a configured path, including the root.
function read(root, path, required, errors, json = true) {
  const base = resolve(root),
    target = resolve(base, path),
    rel = relativePath(base, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    errors.push(`unsafe path: ${path}`);
    return null;
  }
  let current = base;
  for (const part of ['', ...rel.split(sep)]) {
    if (part) current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        errors.push(`symlink not allowed: ${path}`);
        return null;
      }
      if (current === target && !stat.isFile()) {
        errors.push(`not a regular file: ${path}`);
        return null;
      }
    } catch (e) {
      if (e.code === 'ENOENT') {
        if (required) errors.push(`missing: ${path}`);
        return null;
      }
      errors.push(`unreadable: ${path}`);
      return null;
    }
  }
  try {
    const content = readFileSync(target, 'utf8');
    if (!json) return content;
    const value = JSON.parse(content);
    if (value === null) {
      errors.push(`invalid JSON object: ${path}`);
      return null;
    }
    return value;
  } catch {
    errors.push(`unreadable or invalid JSON: ${path}`);
    return null;
  }
}
const ids = (rows) =>
  Array.isArray(rows) ? rows.map((x) => x?.id).filter((x) => typeof x === 'string') : [];
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const edgeInventory = (edges) =>
  (Array.isArray(edges) ? edges : [])
    .map((e) =>
      JSON.stringify([
        e.id,
        e.from,
        e.to,
        e.environment,
        e.protocol,
        e.port,
        e.direction,
        e.identity,
        e.probe,
        e.public,
        e.trust,
        e.physicalHost,
        e.owner,
      ]),
    )
    .sort();
const inventory = (nodes) =>
  (Array.isArray(nodes) ? nodes : [])
    .map((n) =>
      JSON.stringify([
        n.id,
        n.environment,
        n.role,
        n.hostId,
        n.pool,
        n.identity,
        n.probe,
        n.public,
        n.trust,
        n.physicalHost,
        n.owner,
      ]),
    )
    .sort();
export function checkConsistency(root, model) {
  const errors = [],
    prefix = '.vibe-coding/delivery/';
  const install = read(root, prefix + 'install.json', false, errors);
  const config = read(root, prefix + 'onboarding.json', Boolean(install?.onboarding), errors);
  if (!config) return errors;
  if (install?.onboardingNeedsReconfigure) errors.push('setup components require reconfiguration');
  if (!Array.isArray(config.ops) || !Array.isArray(config.builds))
    return [...errors, 'invalid onboarding choices'];
  const tier =
    config.profile === 'standard' && config.scale === true
      ? 'scale'
      : config.profile === 'rapid'
        ? 'rapid'
        : 'standard';
  if (model?.tier !== tier) errors.push('estate tier differs from onboarding');
  if (config.projectId !== undefined && model?.project !== config.projectId) errors.push('estate project differs from onboarding');
  if (model?.monitoring !== config.ops.includes('monitoring'))
    errors.push('estate monitoring differs from onboarding');
  let planned;
  try {
    planned = setupPlan(config);
  } catch {
    errors.push('invalid onboarding choices');
    return errors;
  }
  if (install?.onboarding && !equal(install.onboarding, config))
    errors.push('onboarding differs from installation');
  const expectedEstate =
    planned.files[prefix + 'estate.json'] ?? createEstate(planned.config, planned.machines);
  const expectedStages = expectedEstate.stages.map((s) => s.id);
  if (
    !Array.isArray(model?.stages) ||
    !same(
      model.stages.map((s) => s?.id),
      expectedStages,
    )
  )
    errors.push('estate stages differ from onboarding');
  const loaded = new Map();
  for (const path of Object.keys(planned.files))
    loaded.set(path, read(root, path, true, errors, path.endsWith('.json')));
  if (install && Array.isArray(install.components))
    for (const component of planned.components)
      if (!install.components.includes(component)) errors.push(`missing enabled component: ${component}`);
  const ops = loaded.get(prefix + 'ops.json');
  if (
    config.ops.length &&
    (!ops || !ops.modules || typeof ops.modules !== 'object' || !same(Object.keys(ops.modules), config.ops))
  )
    errors.push('ops modules differ from onboarding');
  const machine = loaded.get(prefix + 'machine-plan.json');
  const pool = loaded.get(prefix + 'pool.json');
  if (machine) {
    if (!Array.isArray(machine.hosts) || !Array.isArray(machine.buildHosts))
      errors.push('invalid machine inventory');
    else {
      const remote = machine.hosts.filter((h) => h.environment === 'remote').length;
      const local = machine.hosts.filter((h) => h.environment === 'local').length;
      if (remote !== config.machines || local !== (['local', 'hybrid'].includes(config.testing) ? 1 : 0))
        errors.push('runner inventory differs from onboarding');
      if (
        !same(
          new Set(machine.buildHosts.flatMap((h) => (Array.isArray(h.platforms) ? h.platforms : []))),
          new Set(config.builds),
        )
      )
        errors.push('builder platforms differ from onboarding');
      if (
        new Set(ids(machine.hosts)).size !== machine.hosts.length ||
        new Set(ids(machine.buildHosts)).size !== machine.buildHosts.length
      )
        errors.push('invalid machine host IDs');
      // Runtime health is evidence, not static inventory; legacy inline health is intentionally ignored.
      const hostFields = (hosts) => Array.isArray(hosts) ? hosts.map((h) => ({ id: h?.id, physicalHost: h?.physicalHost || h?.id, environment: h?.environment, slots: h?.slots, physicalSlots: h?.physicalSlots, resources: h?.resources, physicalResources: h?.physicalResources, capabilities: Array.isArray(h?.capabilities) ? [...h.capabilities].sort() : null, projects: Array.isArray(h?.projects) ? [...h.projects].sort() : null, modules: Array.isArray(h?.modules) ? [...h.modules].sort() : null, owner:h?.owner })).sort((a, b) => String(a.id).localeCompare(String(b.id))) : null;
      if (machine.hosts.some((h) => !h || typeof h.id !== 'string' || !h.id || !Number.isInteger(h.slots) || h.slots < 1 || !Array.isArray(h.modules))) errors.push('invalid runner identity, slots or modules');
      if (pool && (pool.mode !== config.pool || !equal(hostFields(pool.hosts), hostFields(machine.hosts)))) errors.push('pool differs from machine plan');
      if (machine.pool && (machine.pool.mode !== config.pool || !equal(hostFields(machine.pool.hosts), hostFields(machine.hosts)))) errors.push('machine pool differs from hosts');
      const assignments=loaded.get(prefix+'build/assignments.json');
      if (config.builds.length && assignments) {
        const buildFields = hosts => Array.isArray(hosts) ? hosts.map(h=>({id:h?.id,physicalHost:h?.physicalHost || h?.id,platforms:Array.isArray(h?.platforms) ? [...h.platforms].sort() : null,shared:h?.shared,os:h?.os,owner:h?.owner})).sort((a,b)=>String(a.id).localeCompare(String(b.id))) : null;
        if (assignments.pool !== config.buildPool || !equal(buildFields(assignments.hosts),buildFields(machine.buildHosts))) errors.push('build hosts differ from machine plan');
        if (!Array.isArray(assignments.assignments) || !same(assignments.assignments.map(a=>a.platform),config.builds) || assignments.assignments.some(a=>!Array.isArray(a.hostIds) || !same(a.hostIds,machine.buildHosts.filter(h=>h.platforms.includes(a.platform)).map(h=>h.id)))) errors.push('build assignments differ from machine plan');
      }
    }
  }
  for (const name of ['aliyun', 'fleet']) {
    const path = prefix + `network/${name}.json`;
    if (!loaded.has(path)) loaded.set(path, read(root, path, false, errors));
  }
  const networks = ['topology', 'aliyun', 'fleet']
    .map((n) => [n, loaded.get(prefix + `network/${n}.json`)])
    .filter(([, v]) => v);
  for (const [name, net] of networks) {
    if (!Array.isArray(net.nodes) || !Array.isArray(net.edges)) {
      errors.push(`${name}: invalid network inventory`);
      continue;
    }
    for (const error of validateTopology(net)) errors.push(`${name}: ${error}`);
    const nodes = net.nodes;
    if (net.project !== model?.project && !(config.projectId === undefined && net.project === 'project'))
      errors.push(`${name}: project differs from estate`);
    for (const stage of expectedStages) {
      if (!nodes.some((n) => n.id === `${stage}-service` && n.environment === stage))
        errors.push(`${name}: missing ${stage} service`);
      for (const op of config.ops) {
        const endpoint = `ops-${stage}-${op}`;
        if (!nodes.some((n) => n.id === endpoint && n.environment === stage))
          errors.push(`${name}: missing ${stage} ${op}`);
        if (
          !net.edges.some(
            (e) =>
              (e.from === endpoint && e.to === `${stage}-service`) ||
              (e.to === endpoint && e.from === `${stage}-service`),
          )
        )
          errors.push(`${name}: missing ${stage} ${op} edge`);
      }
    }
    for (const stage of ['dev', 'stg', 'prod'].filter((x) => !expectedStages.includes(x)))
      if (nodes.some((n) => n.environment === stage)) errors.push(`${name}: unexpected ${stage} inventory`);
    if (config.testing !== 'off')
      for (const fixture of ['fixture-db', 'fixture-cache'])
        if (!nodes.some((n) => n.id === fixture)) errors.push(`${name}: missing ${fixture}`);
    if (machine && Array.isArray(machine.hosts) && Array.isArray(machine.buildHosts)) {
      const hostIds = (role) => nodes.filter((n) => n.role === role && n.hostId).map((n) => n.hostId);
      if (!same(hostIds('runner'), ids(machine.hosts)))
        errors.push(`${name}: runners differ from machine plan`);
      if (!same(hostIds('builder'), ids(machine.buildHosts)))
        errors.push(`${name}: builders differ from machine plan`);
      for (const node of nodes.filter((n) => n.role === 'runner' && n.hostId)) {
        const host = machine.hosts.find((h) => h.id === node.hostId);
        if (!host || node.slots !== host.slots || !Array.isArray(node.modules) || !same(node.modules, host.modules || []) || node.physicalHost !== (host.physicalHost || host.id) || (host.owner !== undefined && node.owner !== host.owner)) errors.push(`${name}: runner identity, slots, modules or owner differ from machine plan`);
      }
      for (const node of nodes.filter((n) => n.role === 'builder' && n.hostId)) {
        const host = machine.buildHosts.find((h) => h.id === node.hostId);
        if (!host || node.physicalHost !== (host.physicalHost || host.id) || !Array.isArray(node.platforms) || !same(node.platforms, host.platforms || []) || node.shared !== host.shared || node.os !== host.os || (host.owner !== undefined && node.owner !== host.owner)) errors.push(`${name}: builder identity, platforms or owner differ from machine plan`);
      }
      if (nodes.some((n) => n.role === 'runner' && n.hostId && n.pool !== config.pool))
        errors.push(`${name}: runner pool differs`);
    }
  }
  if (networks.length > 1)
    for (const [name, net] of networks.slice(1))
      if (
        (config.projectId === undefined && net.project === 'project' ? model?.project : net.project) !== (config.projectId === undefined && networks[0][1].project === 'project' ? model?.project : networks[0][1].project) ||
        !same(inventory(net.nodes), inventory(networks[0][1].nodes)) ||
        !same(edgeInventory(net.edges), edgeInventory(networks[0][1].edges))
      )
        errors.push(`${name}: network inventory differs from topology`);
  return errors;
}
