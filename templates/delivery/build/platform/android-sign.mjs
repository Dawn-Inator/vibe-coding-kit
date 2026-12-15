import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
const { KIT_ARTIFACT_FILE, KIT_SIGNED_OUTPUT, KIT_ANDROID_KEYSTORE, KIT_ANDROID_ALIAS, KIT_ANDROID_STOREPASS } =
  process.env;
if (
  !KIT_ARTIFACT_FILE ||
  !KIT_SIGNED_OUTPUT ||
  !KIT_ANDROID_KEYSTORE ||
  !KIT_ANDROID_ALIAS ||
  !KIT_ANDROID_STOREPASS
)
  throw new Error('Missing Android signing settings');
const format = process.argv[2];
let command, args;
if (format === 'apk') {
  command = 'apksigner';
  args = [
    'sign',
    '--ks',
    KIT_ANDROID_KEYSTORE,
    '--ks-key-alias',
    KIT_ANDROID_ALIAS,
    '--ks-pass',
    'env:KIT_ANDROID_STOREPASS',
    '--out',
    KIT_SIGNED_OUTPUT,
    KIT_ARTIFACT_FILE,
  ];
} else if (format === 'aab') {
  copyFileSync(KIT_ARTIFACT_FILE, KIT_SIGNED_OUTPUT, 1);
  command = 'jarsigner';
  args = [
    '-keystore',
    KIT_ANDROID_KEYSTORE,
    '-storepass:env',
    'KIT_ANDROID_STOREPASS',
    KIT_SIGNED_OUTPUT,
    KIT_ANDROID_ALIAS,
  ];
} else throw new Error('Choose apk or aab');
const r = spawnSync(command, args, { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status || 1);
