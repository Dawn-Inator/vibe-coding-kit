import { spawnSync } from 'node:child_process';
const { KIT_IMAGE_TAG, KIT_IMAGE_PLATFORM, KIT_OUTPUT_FILE } = process.env;
if (!KIT_IMAGE_TAG || !KIT_IMAGE_PLATFORM || !KIT_OUTPUT_FILE)
  throw new Error('Set KIT_IMAGE_TAG and KIT_IMAGE_PLATFORM');
for (const args of [
  ['build', '--platform', KIT_IMAGE_PLATFORM, '-t', KIT_IMAGE_TAG, '.'],
  ['save', '-o', KIT_OUTPUT_FILE, KIT_IMAGE_TAG],
]) {
  const r = spawnSync('docker', args, { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}
