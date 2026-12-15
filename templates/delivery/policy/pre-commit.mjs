// Invoke from the project's existing Git hook. This file does not install or replace hooks.
import { run } from '../../kit/src/delivery/index.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const result = await run(root, 'policy', {
  positional: ['policy', 'run'],
  event: 'pre-commit',
  execute: 'yes',
});
console.log(JSON.stringify(result));
if (!result.ok || !result.admitted) process.exitCode = 1;
