import { access } from 'node:fs/promises';

export async function flagged(url) {
  try {
    await access(url);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function run(check) {
  try {
    await check();
    console.log(JSON.stringify({ passed: 1, failed: 0, skipped: 0 }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
