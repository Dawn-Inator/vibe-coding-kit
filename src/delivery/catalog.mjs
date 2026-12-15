const entries = {
  quality: { capabilities: ['checks'], templates: ['quality.json'], requires: [], workflows: [] },
  pool: { capabilities: ['workers'], templates: ['pool/'], requires: [], workflows: [] },
  coordinator: {
    capabilities: ['orchestration'],
    templates: [],
    requires: [],
    workflows: ['quality', 'pool'],
  },
  build: { capabilities: ['build'], templates: ['build/'], requires: [], workflows: [] },
  release: {
    capabilities: ['release'],
    templates: ['release.json'],
    requires: [],
    workflows: ['architecture'],
  },
  topology: { capabilities: ['network'], templates: ['network/'], requires: [], workflows: [] },
  estate: { capabilities: ['infrastructure'], templates: [], requires: [], workflows: [] },
  architecture: { capabilities: ['test-registry'], templates: ['suites.json'], requires: [], workflows: [] },
  policy: { capabilities: ['admission'], templates: ['policy/'], requires: ['quality'], workflows: [] },
  ops: { capabilities: ['operations'], templates: [], requires: [], workflows: [] },
  platform: { capabilities: ['platform'], templates: [], requires: [], workflows: [] },
  'cloud-agent': { capabilities: ['cloud-agent'], templates: ['cloud-agent/project.json'], requires: [], workflows: [] },
};
for (const value of Object.values(entries)) {
  for (const item of Object.values(value)) Object.freeze(item);
  Object.freeze(value);
}
export const componentRegistry = Object.freeze(entries);
export const componentNames = Object.freeze(Object.keys(componentRegistry));
export function analyzeDependencies(components, { workflow = false } = {}) {
  if (
    !Array.isArray(components) ||
    new Set(components).size !== components.length ||
    components.some((c) => !componentNames.includes(c))
  )
    throw new Error('Invalid delivery components');
  return components.flatMap((component) =>
    [...componentRegistry[component].requires, ...(workflow ? componentRegistry[component].workflows : [])]
      .filter((required) => !components.includes(required))
      .map((required) => ({ component, required })),
  );
}
export function assertDependencies(components) {
  const missing = analyzeDependencies(components);
  if (missing.length) throw new Error(`Select ${missing[0].required} with ${missing[0].component}`);
}
export function validateVersion(state) {
  if (state?.version !== 1 || (state.configVersion !== undefined && ![1, 2].includes(state.configVersion)))
    throw new Error('Unsupported delivery configuration version');
  return state.configVersion ?? 1;
}
