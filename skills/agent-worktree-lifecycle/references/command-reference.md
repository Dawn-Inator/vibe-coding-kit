# Command reference

The public runtime is in `.vibe-coding/kit/src/worktrees/`. Invoke supported worktree
commands from the consuming project's root through the pinned kit CLI:

```sh
node .vibe-coding/kit/cli.mjs worktree help
```

The CLI currently routes `status`, `create` / `begin`, `finish` / `end`, `lite-check`, `sync-primary`,
`close`, `cleanup`, `deps-sync`, `client-check`, `stash-audit`, `stash-guard`, `primary-lock`, and
`primary-audit`. For example:

```sh
node .vibe-coding/kit/cli.mjs worktree begin --name "<task>"
node .vibe-coding/kit/cli.mjs worktree status
node .vibe-coding/kit/cli.mjs worktree lite-check --json
node .vibe-coding/kit/cli.mjs worktree finish --message "type(scope): summary"
# Or, when worktrees.lite is enabled and the diff fits the configured lite policy:
node .vibe-coding/kit/cli.mjs worktree begin --lite --name "<small copy edit>"
node .vibe-coding/kit/cli.mjs worktree finish --lite --message "copy(scope): summary"
# Or, from an untouched task worktree with no new commits:
node .vibe-coding/kit/cli.mjs worktree close
```

Initialization adds `worktree:begin`, `worktree:end`, `worktree:status`, `worktree:cleanup`,
and `worktree:sync-primary` aliases when the project has a `package.json`. It does not create
aliases for the other commands. Add project-owned package scripts or automation adapters
if those are part of the project's workflow. Runtime command support does not establish a
project's branch, deployment, authorization, or cleanup policy.
