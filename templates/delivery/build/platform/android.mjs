// Explicitly activated command adapter. Paths must be configured for the project.
import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
const format = process.argv[2];
if (
  !['apk', 'aab'].includes(format) ||
  !process.env.KIT_ANDROID_OUTPUT ||
  !process.env.KIT_OUTPUT_FILE ||
  !process.env.KIT_BUILD_VERSION
)
  throw new Error('Set format, KIT_ANDROID_OUTPUT and build variables');
const task = format === 'apk' ? 'assembleRelease' : 'bundleRelease';
const r = spawnSync('./gradlew', [task, `-PkitBuildVersion=${process.env.KIT_BUILD_VERSION}`], {
  stdio: 'inherit',
});
if (r.status !== 0) process.exit(r.status || 1);
copyFileSync(process.env.KIT_ANDROID_OUTPUT, process.env.KIT_OUTPUT_FILE, 1);
