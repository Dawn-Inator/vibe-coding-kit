# Lite worktree fast lane (`--lite`)

Read when considering or troubleshooting `worktree begin --lite`, `worktree finish --lite`, or
`worktree lite-check`.

## What it is

Projects that frequently make tiny, low-risk edits (such as admin UI copy, i18n text, or small docs updates)
can opt into `worktrees.lite` in `.vibe-coding/project.config.json`. It keeps full worktree isolation and
all primary-checkout guards intact (`primary-write-guard`, `primary-lock`, `stash-guard`,
`hook-bypass-guard`), while avoiding dependency installs, heavy `verifyCandidate` runs, and candidate
verification slot waits when the real Git diff fits the project's deterministic rules.

It is **disabled by default** (`enabled: false`). Without explicit opt-in, `--lite` fails closed.

## When to propose `--lite`

An agent may proactively use the lite lane when **all** of the following hold:

- The project has `worktrees.lite.enabled: true` in its base commit's `.vibe-coding/project.config.json`.
- The target base branch is allowed by `allowedBranches` and not excluded by `deniedBranches`.
- The planned edit fits `allowPaths`, `maxFiles`, `maxChangedLines`, `maxDiffBytes`, and the
  add/delete/rename/binary flags.

Agents propose `--lite`; they never authorize skipping verification themselves. `finish --lite`
deterministically evaluates the integrated diff (`baseSha..HEAD`) against the **base commit's**
`worktrees.lite` policy before skipping `verifyCandidate`. A candidate commit cannot relax its own rules.

```bash
node .vibe-coding/kit/cli.mjs worktree begin --lite --name "update admin button copy"
cd <printed path>
# edit the copy files
node .vibe-coding/kit/cli.mjs worktree lite-check          # optional preview
node .vibe-coding/kit/cli.mjs worktree finish --lite --message "copy(admin): tighten button label"
```

## Configuration example

```json
{
  "worktrees": {
    "lite": {
      "enabled": true,
      "allowedBranches": ["dev", "develop", "*/develop"],
      "deniedBranches": ["main", "master", "staging", "prod", "production", "release/*"],
      "allowPaths": ["apps/admin/src/locales/**", "docs/**"],
      "denyPaths": [
        ".vibe-coding/**",
        ".gitmodules",
        ".github/**",
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "go.mod",
        "go.sum",
        "**/migrations/**",
        "**/schema/**"
      ],
      "maxFiles": 3,
      "maxChangedLines": 40,
      "maxDiffBytes": 32768,
      "allowAdd": false,
      "allowDelete": false,
      "allowRename": false,
      "allowBinary": false,
      "skipAfterCreate": true,
      "skipBeforeCandidate": false,
      "checks": [
        {
          "name": "admin-i18n-json",
          "command": "node",
          "args": ["scripts/check-admin-locales.mjs"],
          "match": ["apps/admin/src/locales/**"],
          "timeoutMs": 30000
        }
      ]
    }
  }
}
```

## Hard-denied governance paths

Even if `allowPaths` is broad (e.g., `["**"]`) or `denyPaths` is emptied, the lite lane unconditionally
rejects changes touching:

- `.vibe-coding/**`
- `.gitmodules`
- `engineering/automation/vibe-coding/**`
- the configured `adapter` path from the base commit's `.vibe-coding/project.config.json`
- `.github/workflows/**`
- `.claude/settings.json` and `.claude/settings.local.json`

Merge commits, submodule/gitlink updates, symlink changes, file mode changes (`M` with mode diff or `A` with
non-`100644` mode), and empty diffs are also rejected.

## Fast checks and adapter hooks

- `checks` entries run sequentially without a shell (`shell: false`), inside the worktree (`cwd` must stay
  within the worktree), under the remaining hold budget, and with 1 MiB output caps. A check matches when its
  `match` array is empty or matches at least one changed file.
- Checks must leave `HEAD`, working-tree cleanliness, and the kit pin unchanged.
- `beforePush`, `planDelivery` (v2), and `afterLand` (v1) still run on `finish --lite`, receiving
  `lane: "lite"` and `lite: { files, fileCount, changedLines, diffBytes, checks }` in hook context so
  authorization and deployment hooks remain in control.

## Escalating back to full finish

If `finish --lite` rejects the candidate, your worktree and commits are preserved untouched. Either narrow
the diff or rerun the full finish without `--lite`:

```bash
node .vibe-coding/kit/cli.mjs worktree finish --message "type(scope): summary"
```

When escalating a worktree created with `--lite` (which skipped dependency installation), full `finish`
provisions missing dependencies automatically when `nodeDeps.lockfile` is configured.
