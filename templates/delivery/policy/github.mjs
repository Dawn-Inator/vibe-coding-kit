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
if (result.ok && result.feedbackOnly && !result.admitted) {
  console.log('Change feedback only: selected modules passed; other modules are unverified.');
} else if (!result.ok || !result.admitted) process.exitCode = 1;
