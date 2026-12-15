import { moduleNames } from './machines.mjs';
import { stagesFor } from '../profiles.mjs';

// These are deliberately failing starting points, not acceptance evidence.
export function moduleStarter(id) {
  return `// Starter for module ${id}. Replace with real assertions.\nconsole.error(${JSON.stringify(`Implement the ${id} unit tests before accepting this module.`)});\nprocess.exitCode = 1;\n`;
}
export function testingFiles(config, machines) {
  const modules = moduleNames(config);
  const files = {};
  const definitions = modules.map((id) => {
    const root = `engineering/testing/modules/${id}`;
    const script = `${root}/unit/check.mjs`;
    files[script] = moduleStarter(id);
    return { id, root, script };
  });
  files['.vibe-coding/delivery/quality.json'] = {
    version: 1,
    project: 'project',
    modules: definitions.map(({ id, root, script }) => ({
      id,
      inputs: [root, ...(config.moduleInputs?.[id] ? [config.moduleInputs[id]] : [])],
      tasks: [{ id: 'unit', command: ['node', script], requires: ['node'], timeoutMs: 30000, report: 'counts' }],
    })),
  };
  if (config.profile === 'rapid' || config.acceptance === 'feedback') return files;
  const integrations = ['contract', 'e2e'].map((id) => {
    const script = `engineering/testing/integration/${id}.mjs`;
    files[script] =
      `// Starter ${id} integration. Replace with real assertions.\nconsole.error(${JSON.stringify(`Implement the ${id} integration test before a formal release.`)});\nprocess.exitCode = 1;\n`;
    return { id, script };
  });
  if (config.acceptance !== 'integration') files['engineering/testing/registry/suites.json'] = {
    version: 1,
    project: 'project',
    scanRoots: ['engineering/testing/modules', 'engineering/testing/integration'],
    modules: definitions.map(({ id, root, script }) => ({
      id,
      root,
      owner: 'project-owner',
      suites: [{ task: 'unit', kind: 'unit', files: [script] }],
    })),
    integrations: integrations.map(({ id, script }) => ({
      integration: id,
      kind: id,
      owner: 'project-owner',
      files: [script],
    })),
  };
  const environments = stagesFor(config.profile);
  files['.vibe-coding/delivery/release.json'] = {
    version: 1,
    project: 'project',
    integrations: integrations.map(({ id, script }) => ({
      id,
      command: ['node', script],
      inputs: [script, ...definitions.map((x) => x.root)],
      timeoutMs: 30000,
    })),
    environments: Object.fromEntries(environments.map((id) => [id, { requireArtifact: id !== 'dev' }])),
    adapters: {},
  };
  return files;
}
