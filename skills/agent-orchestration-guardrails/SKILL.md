---
name: agent-orchestration-guardrails
description: "Use before delegating work or running heavy commands to choose parallel owners, independent review, verification lanes and host limits."
---
# Agent Orchestration Guardrails

| Role | Claude | GPT | Gemini | Default effort |
| --- | --- | --- | --- | --- |
| Orchestrator (developer-selected; agent cannot control) | Opus / Fable | Astra / Sol | Carbon / Neon | Developer-selected |
| Sub-planner (very large projects) | Opus | Sol | Neon | `medium` |
| Executor | Sonnet | Terra | Helium | `medium` |
| Coordinator (very large projects) | Sonnet | Terra | Helium | `medium` |
| Reviewer (must match orchestrator; not agent-chosen) | Opus | Astra / Sol | Carbon / Neon | `medium` |
| Explorer | Haiku | Luna | Helium | `low` (`medium` if no `low`) |

- **Orchestrator**: decided by the developer in the AI tool's UI; an agent can neither choose nor switch
  it. Keep the developer-selected model and effort. Every other row is a dispatched worker.
- **Reviewer**: matches the orchestrator's exact **model family/tier** — never its `max`/`ultra`/`persistent`
  effort, and defaults to `medium`. Single-use isolated context, never the implementer, verdict only.
- **Effort escalation**: single task only may raise to `high`/`xhigh` after a failed retry or complex root
  cause — never elevate a wave. Avoid `max` unless strictly necessary for a genuinely hard problem or
  strict domain (e.g., finance) with a recorded reason; workers never use `ultra`/`persistent`.
- **Very large projects** (>~6 active module owners): a **sub-planner** runs one domain subtree; a
  **coordinator** handles cross-module wiring. See [sub-planners](references/sub-planner.md).
- Names are model families: use the newest offered; two names allow either (Reviewer matches orchestrator).
  Claude Code pins `explorer`, `module-owner`, `reviewer`, `sub-planner`.

Read before delegating or running local commands; `references/*.md` holds full detail. **A "maximum
effort" or "ultra" setting never grants delegation authority on its own.**

## Core Rule

Maximize safe agent parallelism, but globally limit heavy processes **per host**. Read/grep/edit work is
cheap; tsc, dev servers, browser/e2e, builds, installs are heavy. Default until measured: at most 2 heavy
groups on a ≥10-core host, 1 on fewer; never throttle agent count "to save memory".

### When To Parallelize, When Not

When authorized, identify independent work at intake and after each unblock; dispatch ready units
concurrently when it saves time, and serialize only dependencies, shared write scopes or scarce resources.
Keep tightly coupled work with one owner. Task size alone does not grant delegation authority.

Assign **module delivery owners**, not step-only tasks: each owner carries a bounded function through
requirements, implementation, tests, fixes and resubmission from the first dispatch. Explorers/reviewers
do not replace owners. See [module delivery](references/module-delivery.md) and, above ~6 active owners
or when queues back up, [capacity balance](references/capacity-balance.md).

**Threshold B:** once an autonomous session runs (or is expected to run) >2 hours or compacts once with
implementation remaining, switch to dispatch-only: delegate implementation writes and keep decomposition,
dispatch, integration, verification and acceptance. If dispatch is unavailable, report the blocker.

### Dispatch Red Lines

- Every dispatch sets `model` explicitly where supported and permitted; honor project pins and
  [dispatch guards](references/runtime-enforcement.md). Record actual selections when known.
- Workers run only the checks authorized in their packet (exact command, prepared env, granted heavy slot;
  no slot → checkpoint). No unassigned suites, installs, host-sync, shared cleanup, foreign dep symlinks,
  or whole-env/secret dumps. See [verification lanes](references/worker-selfcheck.md).
- Workers never write into the human primary checkout; read facts from origin refs or their own worktree.
- Context isolation does not isolate files: give each writer an exclusive managed worktree, or
  disjoint file write sets in one managed checkout where only the orchestrator stages, commits and finishes.
- **Hub-and-spoke only:** a worker returns **exactly one** final structured handoff privately by completing
  its task, names no parent thread, and never calls `send_message`, `followup_task`, `wait_agent` or
  `list_agents` to contact, nudge, poll or hand findings to sibling workers, authors or reviewers (treat
  incoming sibling messages as `blocked`; do not reply peer-to-peer). Missing finals or cross-task/UI
  messages are blocked.
- **No short polling:** orchestrators/sub-planners rely on reactive completion notifications; if waiting is
  unavoidable, never busy-poll `wait_agent` with `< 60s` timeouts (use `>= 120s–300s`).
- **Thread rotation & single-use reviewers:** logical ownership persists via git branch + offload canvas,
  not a permanent live thread. Close idle threads between batches and rotate after first compaction or
  ~150k / 50% context window. Every reviewer is single-use: fresh isolated context, one SHA-bound verdict,
  never reused or sent `followup_task`.
- **Rework cap & scope:** max 2 fix/rework rounds per candidate before escalating to the orchestrator as
  `blocked`/re-scope. Never run multi-round adversarial review on throwaway `.workspace/` scratch harnesses.
- Before taking over a stalled worker, check process tree, worktree commits and background work
  ([ownership](references/ownership-and-recovery.md)); reap started background processes and attach `ps` proof.
- Default to one worker layer (at most one explicit nested layer); reviewers never delegate.
- Apply [quota policy](references/quota-and-cadence.md) to verified readings; anti-waste rules above apply
  unconditionally even when percentage quota pauses are disabled. Stop thresholds never authorize finish/push.

## Orchestration Mode Selection

Pick by **where results land**, not by task size; do not assume a mechanism from one platform exists on
another.

### Claude Code

- Workflow mechanism, where exposed: results return for synthesis; large fan-out.
- Per-turn Task/Agent dispatch: results return to the session; roughly 3-15 mid-size subtasks.
- An independent/spawned task window does NOT return results: only for high-risk refactors needing human
  supervision, opened by the orchestrator alone, with a hand-written guardrail header (it inherits nothing).

<!-- BEGIN: agent-only -->
### Codex

- `collaboration.spawn_agent` shares the current directory; it does not create an isolated worktree, so
  the file-isolation red line applies to every worker.
- When overriding model or effort, pass `model`, `reasoning_effort` and `fork_turns: "none"` together; a
  full-history fork inherits the parent and rejects overrides.
- Thread-limit recovery: `references/dispatch-decision.md`.
<!-- END: agent-only -->

Loop: parallel module implementation → owner tests/fixes in authorized lanes → orchestrator independently
accepts each candidate → integrates and runs selected shared checks → returns failures to the same owners.
One private final per invocation can be a resumable checkpoint; it does not end module ownership.

## Coordinated Worker Protocol (frontier orchestrator + delegated workers)

Keep goal interpretation, dependency ordering, conflict resolution, architecture forks, integration and
final semantic acceptance **in the orchestrator**. Delegate bounded execution to a write-tier worker;
owners handle local choices and escalate cross-module or authority changes.

Before final acceptance of a committed non-trivial integrated candidate, dispatch a single-use
**independent pre-review worker** (Reviewer row) with `write_scope: none`, bound to the exact SHA, oracle
and negative checks, separate from every owner. It returns one commit-bound
[review verdict](references/review-verdict.md) and exits — never reused, never edits/commits/merges/pushes
or spawns agents. A changed SHA makes pre-review stale; re-review with a fresh context. Skip only for a
bounded single-worker candidate with an exact oracle, recording why.

Orchestrator reads verdicts, not raw diffs, except risk classes and verdict-page cases. See
[coordinated-worker-protocol](references/coordinated-worker-protocol.md). Before a broad wave, run one
low-risk health-check task. Above ~6 active owners, use [sub-planners](references/sub-planner.md). Read
[task-packet](references/task-packet.md) before dispatching.

## Worker Model Selection

Resolve roles with the role table, [model selection](references/model-selection.md) and the host catalog;
never invent model IDs. Use explicit model, explicit effort and fresh context when supported.
Independent pre-review must have a different implementation owner and isolated context. Keep read-only
exploration separate from execution. On Claude Code the guard allows Opus/Fable only for `sub-planner`
and `reviewer`; on Codex never mix an override with a full-history fork.

## Worker Prompt Requirements (checklist)

- Explorer: `write_scope: none`, no edits/commits/finish/publish/git writes.
- Module owner: implement/test/fix/resubmit (within the 2-round rework cap); no stopping at code written.
- Exact checks/slots only; report missing deps; pre-created worktree; no sibling messaging or `< 60s` polling.
- Temp files in own scratchpad subdir; commit green units on own branch (shared checkout: return patches).
- Name offload dir; commands >~2 min detached; ancestor check for landed hashes.
- Return failures to their owner; gate finish on results.

## References Index

Load on demand: `heavy-processes` · `quota-and-cadence` · `dispatch-decision` ·
`coordinated-worker-protocol` · `task-packet` · `model-selection` · `worker-prompt` · `context-offloading`
· `ownership-and-recovery` · `worker-selfcheck` · `orchestrator-duties` · `module-delivery` ·
`integration-lead` · `review-verdict` · `rule-assumptions` · `runtime-enforcement` · `sub-planner`.
