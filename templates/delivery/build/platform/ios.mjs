// Archive without signing, then export/sign only when invoked as the sign action.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
const mode = process.argv[2];
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
};
if (mode === 'archive') {
  const { KIT_IOS_SCHEME, KIT_IOS_ARCHIVE_DIR, KIT_OUTPUT_FILE, KIT_BUILD_VERSION } = process.env;
  if (!KIT_IOS_SCHEME || !KIT_IOS_ARCHIVE_DIR || !KIT_OUTPUT_FILE || !KIT_BUILD_VERSION)
    throw new Error('Missing iOS archive settings');
  run('xcodebuild', [
    'archive',
    '-scheme',
    KIT_IOS_SCHEME,
    '-archivePath',
    KIT_IOS_ARCHIVE_DIR,
    `CURRENT_PROJECT_VERSION=${KIT_BUILD_VERSION}`,
    'CODE_SIGNING_ALLOWED=NO',
  ]);
  run('ditto', ['-c', '-k', '--keepParent', KIT_IOS_ARCHIVE_DIR, KIT_OUTPUT_FILE]);
} else if (mode === 'export') {
  const { KIT_ARTIFACT_FILE, KIT_SIGNED_OUTPUT, KIT_IOS_EXPORT_OPTIONS, KIT_IOS_WORK_DIR, KIT_IOS_IPA_NAME } =
    process.env;
  if (
    !KIT_ARTIFACT_FILE ||
    !KIT_SIGNED_OUTPUT ||
    !KIT_IOS_EXPORT_OPTIONS ||
    !KIT_IOS_WORK_DIR ||
    !KIT_IOS_IPA_NAME ||
    path.basename(KIT_IOS_IPA_NAME) !== KIT_IOS_IPA_NAME
  )
    throw new Error('Missing iOS export settings');
  mkdirSync(KIT_IOS_WORK_DIR, { recursive: true });
  run('ditto', ['-x', '-k', KIT_ARTIFACT_FILE, KIT_IOS_WORK_DIR]);
  if (
    !process.env.KIT_IOS_ARCHIVE_NAME ||
    path.basename(process.env.KIT_IOS_ARCHIVE_NAME) !== process.env.KIT_IOS_ARCHIVE_NAME
  )
    throw new Error('Set KIT_IOS_ARCHIVE_NAME');
  run('xcodebuild', [
    '-exportArchive',
    '-archivePath',
    path.join(KIT_IOS_WORK_DIR, process.env.KIT_IOS_ARCHIVE_NAME),
    '-exportPath',
    path.join(KIT_IOS_WORK_DIR, 'export'),
    '-exportOptionsPlist',
    KIT_IOS_EXPORT_OPTIONS,
  ]);
  copyFileSync(path.join(KIT_IOS_WORK_DIR, 'export', KIT_IOS_IPA_NAME), KIT_SIGNED_OUTPUT, 1);
} else throw new Error('Choose archive or export');
