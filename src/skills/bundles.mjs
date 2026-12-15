import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, relative, dirname, isAbsolute } from 'node:path';

export const BUNDLES = Object.freeze({
  core: [
    'coding-discipline',
    'coding-gate-preflight',
    'normal-plan',
    'repository-layout',
    'manage-knowledge-artifacts',
    'agent-worktree-lifecycle',
    'agent-orchestration-guardrails',
    'agent-task-supervision',
    'ai-history-memory',
    'frontend-layering-boundaries',
    'backend-layering',
    'glisse',
    'test-gate-router',
  ],
  frontend: [
    'frontend-api-client-contract',
    'frontend-design-draft',
    'frontend-error-display-boundary',
    'ui-locale-boundary',
    'client-routing-and-deeplink',
    'client-telemetry-contract',
  ],
  backend: [
    'api-contract-change',
    'backend-governance-ratchets',
    'business-boundary-cards',
    'cross-service-event-contract',
    'data-architecture-card',
    'data-erasure-boundary',
    'domain-boundary',
    'migration-downpath',
    'provider-gateway',
  ],
  mobile: [
    'mobile-app-build',
    'store-review-monitor',
    'client-routing-and-deeplink',
    'client-telemetry-contract',
    'ui-locale-boundary',
  ],
  testing: ['bugfix-regression-tests', 'test-database-isolation', 'test-gate-router'],
  cloud: ['object-storage-layout', 'static-frontend-delivery', 'incident-evidence-triage'],
  scale: ['architecture-rot-audit', 'ultra-plan', 'task-progress'],
});
export function parseBundles(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error('Invalid --skill-bundles');
  const ids = value.split(',');
  if (
    ids.some((id) => !id || (id !== 'all' && !Object.hasOwn(BUNDLES, id))) ||
    (ids.includes('all') && ids.length !== 1)
  )
    throw new Error(
      '--skill-bundles must be all or comma-separated core,frontend,backend,mobile,testing,cloud,scale',
    );
  return ids;
}
export function selectBundles(value, { kitRoot, onboarding, fresh = true } = {}) {
  const names = readdirSync(join(kitRoot, 'skills'), { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((x) => x.name);
  const known = new Set(names);
  if (value === undefined && !(fresh && onboarding === 'rapid')) return new Set(names);
  const ids = parseBundles(value) ?? ['core'];
  if (ids.includes('all')) return new Set(names);
  const selected = new Set(['core', ...ids].flatMap((id) => BUNDLES[id]));
  for (const name of selected) if (!known.has(name)) throw new Error(`Bundle skill missing: ${name}`);
  // Traverse linked local Markdown references as well as public skill links.
  const skillsRoot = resolve(kitRoot, 'skills');
  const queue = [join(kitRoot, 'templates', 'loading.md')];
  const visited = new Set();
  const enqueueSkills = () => {
    for (const name of selected) queue.push(join(skillsRoot, name, 'SKILL.md'));
  };
  enqueueSkills();
  while (queue.length) {
    const file = resolve(queue.shift());
    if (visited.has(file) || !existsSync(file)) continue;
    visited.add(file);
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/`([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`/g))
      if (known.has(match[1])) selected.add(match[1]);
    for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+[^)]*)?\)/g)) {
      const link = match[1].split('#')[0];
      if (!link || isAbsolute(link) || /^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      const target = resolve(dirname(file), link);
      const rel = relative(skillsRoot, target);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      const parts = rel.split(/[\\/]/);
      if (known.has(parts[0])) {
        selected.add(parts[0]);
        if (/\.md$/i.test(target)) queue.push(target);
      }
    }
    for (const name of selected) {
      const entry = join(skillsRoot, name, 'SKILL.md');
      if (!existsSync(entry)) throw new Error(`Bundle skill source missing: ${name}`);
      if (!visited.has(entry)) queue.push(entry);
    }
  }
  return selected;
}
