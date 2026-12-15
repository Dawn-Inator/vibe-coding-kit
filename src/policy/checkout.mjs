import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { sanitizedGitEnv } from '../git-environment.mjs';
import { ensure } from './config.mjs';

const sha = /^[a-f0-9]{40}$/;
function git(root, ...args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: sanitizedGitEnv(),
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
export function checkout(root, event, expected = {}) {
  ensure(
    realpathSync(git(root, 'rev-parse', '--show-toplevel').trim()) === realpathSync(root),
    'Use the checkout root',
  );
  const pre = event === 'pre-commit';
  if (pre) {
    if (process.env.GIT_INDEX_FILE)
      ensure(
        resolve(root, process.env.GIT_INDEX_FILE) ===
          resolve(root, git(root, 'rev-parse', '--git-path', 'index').trim()),
        'Alternate Git index not supported',
      );
    ensure(
      !git(root, 'ls-files', '--unmerged') &&
        !git(root, 'diff', '--name-only', '--') &&
        !git(root, 'ls-files', '--others', '--exclude-standard'),
      'Stage changes first. Partial staging and untracked files are unsupported',
    );
  } else {
    ensure(
      !git(root, 'status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude).kit-delivery'),
      'Clean checkout required',
    );
  }
  const revision = pre ? null : git(root, 'rev-parse', '--verify', 'HEAD').trim();
  let branch;
  let base = null;
  const env = process.env;
  if (event === 'pr' || event === 'push') {
    const pr = event === 'pr';
    ensure(
      env.GITHUB_ACTIONS === 'true' &&
        env.GITHUB_EVENT_NAME === (pr ? 'pull_request' : 'push') &&
        env.GITHUB_SHA === revision,
      'Expected a GitHub event on the exact checkout',
    );
    const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    ensure(
      env.GITHUB_REPOSITORY && payload.repository?.full_name === env.GITHUB_REPOSITORY,
      'Repository mismatch',
    );
    if (pr) {
      const request = payload.pull_request;
      ensure(
        request?.head?.repo?.full_name === env.GITHUB_REPOSITORY &&
          request.base?.repo?.full_name === env.GITHUB_REPOSITORY &&
          request.base.ref === env.GITHUB_BASE_REF &&
          request.merge_commit_sha === revision &&
          /^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF),
        'Trusted same-repository PR merge checkout required',
      );
      branch = request.base.ref;
      base = sha.test(request.base.sha || '') ? request.base.sha : null;
    } else {
      ensure(
        payload.ref === env.GITHUB_REF &&
          payload.ref.startsWith('refs/heads/') &&
          payload.after === revision &&
          !payload.deleted,
        'Expected a branch push',
      );
      branch = payload.ref.slice(11);
      base = sha.test(payload.before || '') && !/^0+$/.test(payload.before) ? payload.before : null;
    }
  } else {
    ensure(
      !env.GITHUB_ACTIONS || !['push', 'pull_request', 'pull_request_target'].includes(env.GITHUB_EVENT_NAME),
      'Use the matching event entry point',
    );
    branch = git(root, 'symbolic-ref', '--short', 'HEAD').trim();
    if (!pre) {
      try {
        base = git(root, 'rev-parse', '--verify', 'HEAD^').trim();
      } catch {
        base = null;
      }
    }
  }
  ensure(!expected.branch || expected.branch === branch, 'Branch does not match checkout');
  ensure(!expected.revision || expected.revision === revision, 'Revision does not match checkout');
  return { revision, branch, base, index: pre ? git(root, 'ls-files', '--stage', '-z') : null };
}

export function affectedPaths(root, base, revision) {
  ensure(sha.test(base) && sha.test(revision) && base !== revision, 'Provide distinct full base and head commits');
  git(root, 'merge-base', '--is-ancestor', base, revision);
  return git(root, 'diff', '--no-renames', '--name-only', '-z', base, revision, '--').split('\0').filter(Boolean);
}
