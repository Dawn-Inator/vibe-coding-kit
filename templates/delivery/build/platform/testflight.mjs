import { spawnSync } from 'node:child_process';
const { KIT_ARTIFACT_FILE, KIT_APPLE_API_KEY_ID, KIT_APPLE_API_ISSUER } = process.env;
if (!KIT_ARTIFACT_FILE || !KIT_APPLE_API_KEY_ID || !KIT_APPLE_API_ISSUER)
  throw new Error('Missing App Store Connect API identifiers');
const r = spawnSync(
  'xcrun',
  [
    'altool',
    '--upload-app',
    '--type',
    'ios',
    '--file',
    KIT_ARTIFACT_FILE,
    '--apiKey',
    KIT_APPLE_API_KEY_ID,
    '--apiIssuer',
    KIT_APPLE_API_ISSUER,
  ],
  { stdio: 'inherit' },
);
if (r.status !== 0) process.exit(r.status || 1);
