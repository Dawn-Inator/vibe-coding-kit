import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const BUNDLES = Object.freeze({
  core: ['coding-gate-preflight', 'agent-worktree-lifecycle', 'agent-orchestration-guardrails', 'agent-task-supervision', 'bugfix-regression-tests', 'test-gate-router', 'ai-history-memory', 'glisse'],
  frontend: [
    'frontend-api-client-contract',
    'frontend-design-draft',
    'frontend-error-display-boundary',
    'ui-locale-boundary',
    'client-routing-and-deeplink',
    'client-telemetry-contract',
    'frontend-layering-boundaries',
  ],
  backend: [
    'api-contract-change',
    'backend-governance-ratchets',
    'backend-layering',
    'business-boundary-cards',
    'coding-discipline',
    'cross-service-event-contract',
    'data-architecture-card',
    'data-erasure-boundary',
    'domain-boundary',
    'migration-downpath',
    'provider-gateway',
    'repository-layout',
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
  scale: ['architecture-rot-audit', 'ultra-plan', 'normal-plan', 'task-progress', 'manage-knowledge-artifacts'],
});
// Explicit dependencies for published cross-skill links; plain mentions are optional reading.
export const REQUIRED_DEPENDENCIES = Object.freeze({
  'agent-orchestration-guardrails': ['agent-task-supervision'],
  'agent-task-supervision': ['agent-orchestration-guardrails'],
  'agent-worktree-lifecycle': ['agent-orchestration-guardrails'],
  'api-contract-change': ['bugfix-regression-tests', 'repository-layout'],
  'backend-governance-ratchets': ['backend-layering', 'coding-discipline'],
  'backend-layering': [
    'api-contract-change',
    'backend-governance-ratchets',
    'business-boundary-cards',
    'coding-discipline',
  ],
  'bugfix-regression-tests': ['test-gate-router'],
  'business-boundary-cards': ['data-architecture-card', 'migration-downpath'],
  'client-routing-and-deeplink': ['client-telemetry-contract', 'domain-boundary'],
  'client-telemetry-contract': ['api-contract-change', 'client-routing-and-deeplink', 'domain-boundary'],
  'coding-discipline': ['architecture-rot-audit', 'backend-governance-ratchets', 'backend-layering'],
  'coding-gate-preflight': [
    'agent-orchestration-guardrails',
    'agent-worktree-lifecycle',
    'bugfix-regression-tests',
    'test-gate-router',
  ],
  'data-architecture-card': ['business-boundary-cards', 'data-erasure-boundary', 'migration-downpath'],
  'data-erasure-boundary': ['data-architecture-card', 'migration-downpath', 'test-database-isolation'],
  'domain-boundary': ['object-storage-layout'],
  'frontend-api-client-contract': ['api-contract-change', 'frontend-error-display-boundary'],
  'frontend-design-draft': ['coding-gate-preflight'],
  'frontend-error-display-boundary': ['frontend-api-client-contract', 'ui-locale-boundary'],
  'frontend-layering-boundaries': ['backend-governance-ratchets', 'backend-layering'],
  'migration-downpath': [
    'business-boundary-cards',
    'data-architecture-card',
    'data-erasure-boundary',
    'test-database-isolation',
  ],
  'mobile-app-build': ['api-contract-change', 'repository-layout'],
  'normal-plan': [
    'agent-orchestration-guardrails',
    'agent-worktree-lifecycle',
    'bugfix-regression-tests',
    'coding-gate-preflight',
    'migration-downpath',
    'test-gate-router',
  ],
  'object-storage-layout': ['domain-boundary', 'provider-gateway', 'repository-layout'],
  'provider-gateway': ['api-contract-change'],
  'repository-layout': [
    'backend-layering',
    'business-boundary-cards',
    'migration-downpath',
    'provider-gateway',
  ],
  'static-frontend-delivery': ['domain-boundary', 'object-storage-layout'],
  'task-progress': ['agent-task-supervision', 'manage-knowledge-artifacts'],
  'test-database-isolation': ['data-erasure-boundary', 'migration-downpath'],
  'test-gate-router': ['bugfix-regression-tests'],
  'ui-locale-boundary': ['backend-governance-ratchets', 'frontend-layering-boundaries'],
  'ultra-plan': ['agent-orchestration-guardrails', 'normal-plan'],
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
  const queue = [...selected];
  while (queue.length) {
    const name = queue.shift();
    if (!existsSync(join(kitRoot, 'skills', name, 'SKILL.md'))) throw new Error(`Bundle skill source missing: ${name}`);
    for (const dependency of REQUIRED_DEPENDENCIES[name] ?? []) {
      if (!known.has(dependency)) throw new Error(`Bundle dependency missing: ${dependency}`);
      if (!selected.has(dependency)) { selected.add(dependency); queue.push(dependency); }
    }
  }
  return selected;
}
