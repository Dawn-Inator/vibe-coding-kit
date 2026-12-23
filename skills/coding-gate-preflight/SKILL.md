---
name: coding-gate-preflight
description: "Use before implementation to classify the change, assess risk and identify required checks. Skip read-only questions."
---

# coding-gate-preflight: pre-coding gate check

## When to use this

Before any non-read-only implementation task (including before Plan Mode moves into execution): code, docs, tests, config, generated artifacts. Skip it for pure read-only analysis, status queries, log reading, or when the user explicitly skips the preflight. If the user scopes the writable area, the preflight covers only that scope.

This skill is not the test gate. The preflight lives in your plan, execution context, or final report — never a repo file, and there is no fixed-field card (historical background is in `.vibe-coding/kit/tutorial/04-gate-and-release/preflight-card-history.md`, read only when tracing the decision).

For bug fixes, apply [regression coverage](../bugfix-regression-tests/SKILL.md) and the project's
test policy. Require both local regression and same-class prevention or evidence that the class cannot recur.
Flag weakened assertions, new skips and polarity reversals with the old and new guarantees and reasons.

## Lite / full classification

Use the project's validated, project-aware classifier when one is configured. For worktree-managed tiny edits, projects may also opt into `worktrees.lite` in `.vibe-coding/project.config.json` and check eligibility deterministically with `node .vibe-coding/kit/cli.mjs worktree lite-check` (and enforce it on landing via `worktree finish --lite`, which reads the base commit's policy and rejects ineligible diffs). Otherwise the kit includes a conservative, full-only classifier at `.vibe-coding/kit/src/contracts/cli.mjs`: `node .vibe-coding/kit/src/contracts/cli.mjs [--base <base-ref> [--head <head-ref>]]`. Without refs it reports staged, unstaged, and untracked files; explicit refs compare committed trees only. Its result is informational until integrated into a complete preflight process. A narrower tier such as `lite` requires a validated project-aware classifier or `worktrees.lite`, not the kit's full-only result or an agent heuristic. Missing classifier, incomplete evidence, invalid refs, or a result outside the project's declared tiers must not be treated as a pass.

Determine scope, exclusions, risk, base, [worktree](../agent-worktree-lifecycle/SKILL.md) and checks
before editing. Use [test routing](../test-gate-router/SKILL.md) for scope and host decisions.
Report material risks, blockers and requested details. Routine preflight needs no scripted announcement.
Before delegation read [orchestration](../agent-orchestration-guardrails/SKILL.md).

## Verification command tiers

Fill in your project's command names.

- **Tier 0, cheap, select by impact and run locally**: choose affected static checks, focused tests or knowledge-artifact checks according to the actual inputs; do not require all three for a local wording edit. Instruction changes affecting commands, permissions or release behavior still need the relevant contracts.
- **Tier 1, triggered**: full local check for the layer touched, static-contract check after an API change, pre-merge/"promote" check. Route local vs. remote by script weight (read the body) and local headroom; confirm execution authority before starting.
- **Tier 2, never by default**: full e2e, whole-repo tests, nightly/release gate, full browser acceptance. Only on request, in a release flow, or when assessed risk requires it.

Large-blast-radius triggers (more than one deployable service, schema migration, payment/webhook ownership, deploy readback) send already-selected commands to a remote/CI runner; if none is reachable, report a blocker instead of silently running locally. This changes where, never scope.

## Trigger conditions

- Business/service boundary (new capability, table/queue/worker/provider/admin module, projection, or multi-domain change): expand your boundary card; "same import/transaction today" is not proof of ownership.
- Provider/integration: a capability-neutral port/DTO, vendor code in an allowed directory, a fake/conformance test; business logic naming a vendor SDK is `blocked`.
- New persistent store: workload, capacity, retention, placement rationale.
- API contract: regenerate artifacts, run static-contract checks.
- Schema/migration: use your migration convention, never ad hoc SQL against a live environment.
- Deployment topology: sync mirrored docs/admin pages, run the drift check.
- Frontend/backend surface: pick the local gate; record test changes apart from the command list.
- Docs ownership: update docs; if unclear, run the docs-impact checker.
- Skill/config changes: run sync/regeneration and drift checks unless the user says not to; report an unsynced state.
- New quality gate: classify it (advisory vs. hard-blocking) before adding.

## Wrap-up

Review the actual diff and status against scope. Report material effects on docs, contracts and data,
the checks performed and any gaps. For fixes distinguish the local regression from same-class prevention.
