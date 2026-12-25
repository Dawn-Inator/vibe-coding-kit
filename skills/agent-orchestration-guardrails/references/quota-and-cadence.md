# Quota, Wake Cadence And Review Fan-Out

## Project quota policy

Read the active project's limits, measurement source, time window and stop actions. Apply them only
when configured and measured for this session. Follow host limits regardless. Without a project policy
there is no Kit percentage cutoff or new polling schedule. Missing telemetry stays unknown. If policy
requires a reading before dispatch, pause the affected dispatch and report that missing reading.

At a configured pause, preserve in-flight work and record remaining checks, owners and recovery steps.
Follow the configured safe stop procedure. Merging, publishing and pushing require their own authority
and successful gates. A quota signal never supplies either.

## Quota-Aware Wake And Review Cadence

This section pairs with `agent-task-supervision`'s heartbeat mechanics — that skill owns the audit
workflow and the merged wake cycle; this section states batching preferences and rationale the orchestrator applies
while running it. See your project's tutorial for the incident that motivated it.

- **One session wake mechanism, with batched routine progress.** Do not add a separate backstop timer or
  per-worker notification window. Handle human requests, candidate/checkpoint finals, returned findings and
  blockers when they arrive; run the full audit when the supervision due probe requires it. Only routine
  interim activity can accumulate for a later batch. Do not claim quiet-time wake delivery without a delivered
  timer probe. Print an audit line only after an actual full audit; ordinary event handling is not an audit.
- Batch sequential steps that need no intermediate decision. Use host completion notifications
  when available. Surface blockers promptly and keep independent work running.

- **Keep a module's implementation/test/fix loop with one delivery owner.** Avoid turning its short
  sequential steps into separate dispatches and notifications. Merge small packages only when they share
  the write set and blocking dependency; a shared feature-line label alone is insufficient. Keep genuinely
  independent scopes/dependencies or different scarce resources separate when parallel execution helps;
  otherwise one blocked package can unnecessarily stop its unblocked sibling. Exact shared-file writes
  still have one owner and cannot run concurrently.
- **Never call `date` just to stamp a status line.** Use a timestamp already present in tool output or a
  notification; omit the time field if none exists.
- **Batching targets, not acceptance exemptions**: prefer shared verification once per hour or per three
  landings when dependencies permit; combine optional deep-review findings into one pass plus one re-review.
  These targets never delay required module checks/acceptance or waive commit-bound pre-review after a
  candidate changes. Repeated rework means diagnose the bottleneck, not accept stale evidence. Keep routine
  temporary status batches (heartbeat category 3) at most hourly; material events still get prompt handling.

Use `agent-task-supervision`'s wake/due rules for full audit cadence and reporting.

## Review fan-out: prioritize risk, falsify only blocking/major

Independent review/falsification fan-out is valuable but not free, and its cost does not scale linearly
with the value it returns — most of the value concentrates in a small number of genuinely load-bearing
findings.

- **Prioritize additional review budget for four categories**: money/billing paths, security boundaries, SQL that has never
  been executed against a real database, and interactions only verifiable on a real device or a real
  browser. Reviewing everything else at the same depth mostly produces noise rather than catching real
  defects. This prioritizes extra deep-review fan-out; it does not narrow module acceptance criteria or
  the required independent pre-review of an integrated candidate. Every module receives requirements-based acceptance.
- **The reviewer self-rates severity (blocking / major / minor) before anything else happens.** Only a
  self-rated **blocking** or **major** finding gets its own independent falsifier worker. A **minor**
  finding goes straight into the findings list marked "unfalsified" — falsifying every minor finding
  individually burns the same independent-worker budget a blocking finding needs, for a finding that, even
  if wrong, costs little to leave unconfirmed.
- **A reviewer must read the exact candidate commit**, from its managed worktree or a verified immutable
  ref, never a possibly-stale primary/shared working tree. A pre-review may precede push; bind its result
  to that SHA and invalidate it when the candidate changes.
- **State your project's standing "not a defect" conventions explicitly in the review dispatch prompt.**
  Without them, a reviewer surfaces a pile of generic hardening suggestions the project has already decided
  against, diluting the small number of findings that actually matter.

## Unattended / `persistent`-mode discipline

These structural anti-waste guardrails apply **unconditionally**, even when a project disables percentage
quota monitoring or threshold pauses:

- **Land small green batches incrementally**: in `persistent` or overnight unattended runs, close each
  batch into committed repository changes (or an explicit `blocked` record) before opening the next batch.
  Do not run for hours accumulating uncommitted `.workspace/` scratch artifacts across dozens of open
  threads.
- **Close idle threads between batches**: retire finished batch threads and rotate active worker threads
  after first compaction or ~150k / 50% context window so stale context is not re-sent on every call.
- **Circuit-break spinning loops**: when multiple workers or reviews repeat rework rounds, short timeouts,
  or harness churn without advancing repository deliverables, stop the loop, record the blocker, and move
  to unblocked work or exit cleanly.

See your project's tutorial for a worked example of the token/finding-yield tradeoff this scoping is based on.
