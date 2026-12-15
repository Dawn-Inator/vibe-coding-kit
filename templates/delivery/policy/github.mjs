// For a trusted, isolated Actions job on the exact event commit. Never pass a branch override.
import { run } from '../../kit/src/delivery/index.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const event = process.env.GITHUB_EVENT_NAME === 'pull_request' ? 'pr' : 'push';
const result = await run(root, 'policy', {
  positional: ['policy', 'run'],
  event,
  execute: 'yes',
  artifact: process.env.KIT_POLICY_ARTIFACT || undefined,
});
console.log(JSON.stringify(result));
if (result.ok && !result.admitted) console.log('Checks passed; no release admission was granted.');
if (!result.ok) process.exitCode = 1;
