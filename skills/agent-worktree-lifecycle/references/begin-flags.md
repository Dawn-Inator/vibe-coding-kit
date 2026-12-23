# Begin: flags, base resolution, worker rules

> Moved verbatim from `SKILL.md` (slimming 2026-10-21). Entry: [../SKILL.md](../SKILL.md).

## Begin Work

From the local primary worktree, before editing files, run:

```bash
git status --short --branch
node .vibe-coding/kit/cli.mjs worktree begin --name "<scope goal>"
```

`worktree:begin` creates a new Git worktree under this tool's managed-worktrees root
(e.g. `~/.agent-client-a/worktrees/` for one agent client, `~/.agent-client-b/worktrees/` for another —
whichever your tool uses), creates a branch named `<agent-prefix>/<slug>` derived from
the current tool and your `--name`, and records guard metadata used later by `finish`.

Before branching, `create`/`begin` fetches the base branch's configured remote upstream
and bases the new worktree on that freshly-fetched remote-tracking ref, not on whatever
the local branch happens to point at — a local `develop` that is hundreds of commits
behind `origin/develop` is a common and easy-to-miss source of a worktree that silently
forks from a stale tip. A fetch failure is loud (the command throws) rather than quietly
falling back, unless you pass `--offline`, in which case it logs a warning and bases the
worktree on the local branch as-is, accepting it may be stale — use `--offline` only when
you know you're deliberately working without network access.

For a project using the kit, the selected base commit must contain the kit registration
in `.gitmodules`, its gitlink pin, `.vibe-coding/project.config.json`, the configured
adapter, and the project bootstrap when present in the source checkout. `begin` checks
that exact commit before creating any branch or directory, including in `--dry-run`.
Staged or untracked initialization files in the primary checkout do not satisfy this
check. Commit initialization to the selected base and, when using its upstream, push it
before retrying. Unrelated uncommitted files do not prevent creation. A missing required
registration after `afterCreate` also prevents a successful result.

Worktree count is unrestricted. Creation still checks the configured minimum free disk space; existing worktrees retain their ownership and cleanup protections. Legacy `maxWorktrees` settings are ignored.

Key flags:

- `--name "<scope goal>"` — required. Used to derive the branch slug.
- `--base <branch>` — pick the branch to fork from. Defaults to the primary worktree's
  current branch. Choose an explicit base according to your project's branch policy.
- `--offline` — skip the pre-branch fetch described above and base directly on the
  local branch, with a warning that it may be stale relative to the remote.
- `--lite` — create a lite-lane worktree (`lane=lite`) on projects that opt into
  `worktrees.lite`. Skips `nodeDeps` installation and (when `skipAfterCreate` is true, the
  default) `afterCreate`. Refused when `worktrees.lite` is disabled, when the base branch is
  disallowed, or when combined with `--install` or `--with-deps`. All primary-checkout and
  stash guards remain installed. See [lite-lane](lite-lane.md).
- `--worker` — marks the new worktree as belonging to a spawned sub-agent rather than
  the top-level orchestrating session. This sets `WTG_WORKTREE_ROLE=worker` inside that
  worktree's own git config, which the primary-worktree lock and `sync-primary` both
  check (see below) — a worker worktree can never be used to write to the primary
  worktree, by design.
- `--install` — after checkout, run the project's own dependency-install command. This
  is a single configurable shell command (`postCreateInstallCommand` in the
  worktree-guard config, empty by default) — the kit itself has no opinion on npm vs
  pnpm vs uv vs anything else; fill in your project's own install command there. Without
  `--install`, a freshly created worktree has no installed dependencies at all — a
  missing-module error in a brand-new worktree is expected environment state, not a bug.
- `--with-deps[=<client>|all]` — the one sanctioned dependency step for a **worker**
  worktree in a project with more than one independently-testable client/app (e.g. a web
  client and an admin client with their own `package.json` and test suite). It runs each
  selected client's `installCommand` from `config.clients` (a bare `--with-deps` installs
  only `config.defaultClient`; `--with-deps=<client>` installs one named client;
  `--with-deps=all` installs every registered client). `config.clients` is a documented
  placeholder in the shipped config — a single-app project can leave it as a no-op or
  delete the example entry; a multi-client project registers one entry per client
  (`installCommand`/`testCommand`/`typecheckCommand`) instead of hardcoding client names
  into the CLI. Refused together with `--install`.

After `--with-deps=<client>`, the supported client verification command
is `node .vibe-coding/kit/cli.mjs worktree client-check --app <client> [--typecheck] <files...>`, which runs
that client's registered `testCommand` (or `typecheckCommand` with `--typecheck`) against
the given files. It refuses a client not registered in `config.clients` and a worktree
whose deps for that client were never installed — a worktree missing a client's deps is
recreated by the orchestrator with `--with-deps=<client>` (or `=all`), never repaired by
a manual install. Other module checks require an explicit command/environment/resource grant under
`agent-orchestration-guardrails` and compatibility with project guards; `--with-deps` alone grants none.
Shared full-workspace checks and final gates remain orchestrator-controlled.

Rules:

- Check your project's configuration and branch policy before creating a worktree from
  a shared branch.
- If the same slug is already in use, the CLI allocates `<prefix>/<slug>-2`,
  `<prefix>/<slug>-3`, and so on rather than colliding.
- Move into the path printed by `worktree:begin` before editing files. Do not keep
  editing in the primary worktree once a task worktree exists for that task.
- If the user later says to continue a task after its worktree was already cleaned up,
  create a fresh worktree. Do not try to resurrect a deleted one.
- Dependencies are handled by two explicit mechanisms and nothing implicit: `--install`
  (runs `postCreateInstallCommand`) and, when `nodeDeps.lockfile` is configured, the
  dependency-stamp check below. There is no virtualenv sync and no borrowing of another
  worktree's `node_modules` — if a worktree needs more than one shell command to get
  ready, wire that into your own install command or run it by hand after `begin`.
