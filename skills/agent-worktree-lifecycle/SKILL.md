---
name: agent-worktree-lifecycle
description: "Use when creating, taking over, finishing or cleaning managed worktrees and when checking ownership before edits."
---

# Agent Worktree Lifecycle

Agent-facing entry for projects that manage agent worktrees. The reusable runtime lives in the pinned kit
at `.vibe-coding/kit/src/worktrees/`; invoke its supported CLI through
`node .vibe-coding/kit/cli.mjs worktree ...`. The project owns its adapter, branches, identity, and release
rules. Detail and optional integration recipes are in `references/` (index at the bottom).

## When To Use

- Before any implementation that edits code, docs, tests, config or generated repo artifacts.
- When the user asks to continue a task, create a worktree, finish / submit / merge, clean up a managed
  worktree, or inspect leftover managed worktree state (`claude/*`, `codex/*`, `cursor/*`, `antigravity/*`, or your project's prefixes).
- Skip for read-only analysis, status queries, and explicit instructions not to create a worktree, commit or merge.

## Red lines

- **Never switch branches, commit, merge or reset in the primary worktree** (the one a human works in). Agent work happens in a managed worktree.
- **Never run `git stash` in a managed worktree** (including `apply` / `pop` / `show`): `refs/stash` is one ref shared by every worktree. Save with `git diff > patch`, discard with `git restore`.
- **Never `rm -rf` a managed worktree**; finish it with the lifecycle CLI or use its `cleanup` command for eligible worktrees.
- **Never push a temporary agent branch**; `finish` pushes to the recorded base and removes the temporary branch.
- **Never resolve conflicts one-sidedly** (`-X theirs`, `-X ours`, `-s ours`) and never `git reset --hard origin/<base>` on a shared branch to "get clean". Abort and resolve by hand.
- **Do not leave finished work unlanded**: use `finish` according to the project's integration policy before reporting a task done. For an untouched task worktree with no changes or new commits, run `worktree close` from that worktree to remove it without a push; it fails closed if safety cannot be proven.
- **Session closeout checks leftovers**: use `status`, then `cleanup --reclaim-stale --stale-days 14` to inspect candidates. Reclamation is a dry run unless `--apply` is supplied; apply it only when the project authorizes cleanup and the candidates are safe.
- Env-var escape hatches (`WTG_PRIMARY_LOCK_ALLOW`, `WTG_SYNC_PRIMARY_APPROVED_BY`, ...) are deliberate human/orchestrator decisions, never a reflex after a refusal. See `references/environment-variables.md`.

## Main path

```bash
git status --short --branch
node .vibe-coding/kit/cli.mjs worktree begin --name "<scope goal>" # prints the new worktree path
cd <printed path>                                 # edit only there
node .vibe-coding/kit/cli.mjs worktree finish --message "type(scope): summary"
node .vibe-coding/kit/cli.mjs worktree status
node .vibe-coding/kit/cli.mjs worktree cleanup
```

Package-script aliases are listed in `references/command-reference.md`.

## Command notes

Project adapter hooks can reject a lifecycle step; when one does, read `references/adapter-hooks.md`.

- `begin` (alias of `create`) makes a branch and worktree under the configured managed root and records guard
  metadata. Pass `--base <branch>` to choose a base explicitly. `--offline` skips the pre-branch fetch.
  Pass `--lite` on projects that opt into `worktrees.lite` to skip dependency installation and (by default)
  `afterCreate`; see [lite-lane](references/lite-lane.md).
- `finish --lite` skips full `verifyCandidate` and heavy verification slots only after deterministically
  checking the integrated diff against the base commit's `worktrees.lite` policy (and running matching
  `lite.checks`). Ineligible diffs keep the worktree and escalate to plain `worktree finish`. Use
  `worktree lite-check` to preview eligibility.
- A spawned sub-agent's worktree is created by the orchestrator with `--worker`; a worker never adds `--install` or installs dependencies on its own. A fresh worktree without `--install` has no dependencies; a missing-module error there is expected state, not a bug.
- **Branch-context rule**: follow the project adapter’s branch and identity rules first. Without project-specific rules, `begin` defaults to the primary worktree’s current branch; pass `--base` when appropriate and never guess identity. Read cross-session state from an explicit ref.
- `close` removes only the current untouched managed worktree and its original branch, after checking clean files (including ignored files), the creation commit, base reachability, and kit safety. It never pushes; if refused, preserve the worktree and investigate.
- `finish` commits dirty changes, fetches the base, rebases (a branch carrying its own merge is merged instead), then pushes the worktree's own `HEAD` to its configured upstream. A rebase conflict aborts with nothing pushed; a push that never succeeds leaves the worktree intact, so re-run it. Primary is not advanced.
- The completion report cites the terminal output of the real `finish` run (command, exit status, pushed SHA, cleanup result). Guard metadata and thread IDs are attribution only, not proof of completion.
- Run `finish` in the owning worktree. If it may wait on a lock, follow the project's process policy.
  Prefer a host-managed background job with a completion event and durable output. Without notifications,
  use bounded status checks against that job and its log. Verify terminal status before retrying.

## Worker takeover

Before takeover, check the worker process tree, background tasks, and its own worktree commits. A lifecycle
`completed` signal or silence is not proof of death. If liveness is unknown, resume or nudge its owner; do
not reuse its writable tree. Once the owner is confirmed gone, create a fresh managed worktree and
cherry-pick recoverable commits. Follow [recovery-notes](references/recovery-notes.md).

## When something goes wrong

| Symptom | Read |
| --- | --- |
| Why worktrees at all | `references/why-worktrees.md` |
| Which direct CLI command does what | `references/command-reference.md` |
| A project adapter hook rejected or timed out | `references/adapter-hooks.md` |
| `finish --lite` rejected or configuring `worktrees.lite` | `references/lite-lane.md` |
| `begin` flags, stale base, `--worker`, `--install`, `--with-deps` | `references/begin-flags.md`, `references/dependency-stamp.md` |
| Personal mirror branches | `references/personal-mirror-branches.md` |
| stash blocked by hook, primary lock, write guard | `references/safety-mechanisms.md` |
| `--no-verify`, `core.hooksPath`, `HUSKY=0`, `git stash` refused by the Bash guard | `references/hook-bypass-guard.md` |
| Commit identity rejected | `references/ai-identity.md` |
| Finish semantics, merge-preserving finish, what to report | `references/finish-work.md` |
| Finish queue stuck / dead lock holder | `references/finish-lock-queue.md` |
| Transient fetch/push failures | `references/transient-retry.md` |
| Mass-deletion guard refused the finish | `references/mass-deletion-guard.md` |
| One-sided conflict flags refused | `references/no-one-side-resolution.md` |
| Primary behind origin, `sync-primary` refused | `references/sync-primary.md` |
| Stale or abandoned worktrees, `--reclaim-stale` | `references/status-cleanup.md` |
| What an env var does and who may set it | `references/environment-variables.md` |
| Stalled worker, takeover, rebase recovery | `references/recovery-notes.md` |
