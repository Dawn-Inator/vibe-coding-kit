<!-- BEGIN: kit-managed loading (synced from the pinned Kit by `skills sync`; edit the extra block instead) -->
# Kit rules

These shared rules come from the pinned Kit. `skills sync` replaces this block with the pinned Kit's version; put project rules in the extra block below. Where a project rule there differs from a rule here, the project rule applies in this project.

For every commit, including AI-assisted work, use the current human developer's name and email for both Git Author and Committer. Verify the effective identity before committing: use the developer's established Git identity, and ask if it is missing or ambiguous. Never substitute Claude, Codex, another AI/tool or bot identity, invent an identity, or default all contributors to the repository owner's identity. Do not add AI `Co-authored-by` trailers or AI signature footers; human co-author trailers must reflect actual contributors. Keep identity overrides repository-local or command-scoped. Do not rewrite existing commit history unless explicitly requested.

When completing a task that changes repository files, finish on the remote by default: do not stop at local edits or local commits and report completion without pushing, unless the user explicitly asks to keep work local or project rules specify another landing flow. In a managed worktree, land and push through the project's `worktree finish` workflow (never push a temporary agent branch directly); otherwise commit the completed work, integrate with the latest remote target branch (following project branch rules, or the current branch's upstream), and push the final commit before reporting completion. Verify the remote contains the commit; if a conflict, missing remote, authorization failure, or required check blocks landing, preserve the work and report the blocker. Never force-push, bypass hooks, or deploy as part of this default.

For browser-based work, prefer the agent's built-in or in-app browser to avoid disturbing the owner's browser windows. If it cannot meet the task's needs, prefer an isolated or headless browser. Use an external browser such as Chrome or Safari only when the user explicitly requests it or the task requires capabilities unavailable through those alternatives; respect any stricter project rules.

Exception: if the built-in browser lacks the login session needed for the task, check the owner's real Chrome for an existing session and use it when needed. Minimize disruption to the owner's windows and interact only as needed for the authorized task.

Use `node engineering/automation/vibe-coding/bootstrap.mjs skills check` to validate generated skill projections and `node engineering/automation/vibe-coding/bootstrap.mjs worktree status` to inspect managed worktrees. When a project enables `worktrees.lite`, agents may use `worktree begin --lite` and `worktree finish --lite` for small edits fitting the configured lite scope; the CLI verifies the real diff deterministically against the base commit's policy and rejects ineligible changes.

For frontend or backend work, use the relevant frontend or backend skill bundle when available. Those skills guide reuse-first searches and ownership boundaries.

For first-time Kit or delivery onboarding, read `.vibe-coding/kit/tutorial/delivery/onboarding.md`. Before an actual non-interactive install, ask the developer only for the undecided branch and testing choices in small groups; respect choices already provided. Do not infer authorization for remote or gated test runs, provisioning machines, signing or deploying from generated configuration.
<!-- END: kit-managed loading -->

<!-- BEGIN: extra (project-owned rules; `skills sync` keeps this block unchanged) -->
# Project rules

Add project-specific operating rules here. Keep product policy, command names, identity, and release boundaries in this project-owned block; the shared kit supplies reusable tools and skill sources.
<!-- END: extra -->
