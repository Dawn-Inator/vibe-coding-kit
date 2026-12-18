---
name: agent-orchestration-guardrails
description: "Use before delegating work or running heavy commands to choose parallel owners, independent review, verification lanes and host limits."
---
# Agent Orchestration Guardrails

| Role | Claude | GPT | Gemini |
| --- | --- | --- | --- |
| Orchestrator | Opus / Fable | Astra / Sol | Carbon / Neon |
| Sub-planner (very large projects) | Opus | Sol | Neon |
| Executor | Sonnet | Terra | Hydrogen |
| Coordinator (very large projects) | Sonnet | Terra | Hydrogen |
| Reviewer | Opus | Astra / Sol | Carbon / Neon |
| Explorer | Haiku | Luna | Hydrogen |

- **Orchestrator**: the developer selects it in the AI tool's UI; an agent can neither choose nor switch
  it. Keep the developer-selected model and effort. Every other row is a worker the orchestrator dispatches.
- **Executor**: the module delivery owner; implements, tests, fixes and resubmits one module.
- **Reviewer**: sits at the orchestrator's tier because it checks an executor's finished candidate on the
  orchestrator's behalf. Fresh, isolated context, never the implementer; it returns a verdict only.
- **Explorer**: read-only search and inventory with `write_scope: none`.
- **Very large projects** (more than about six active module owners): a **sub-planner** (sub-orchestrator)
  plans and accepts one domain subtree, and a **coordinator** ("switchboard": the cross-module wiring and
  contract owner) connects the subtrees at the executor tier. See [sub-planners](references/sub-planner.md).
- Names are model families, not exact IDs: dispatch the newest model of that family the host offers; a
  cell with two names allows either. Set the worker's model explicitly on every dispatch. The Claude Code
  kit roles pin this table: `explorer`, `module-owner` (executor and coordinator), `reviewer`, `sub-planner`.

Read before launching parallel work or letting workers run local commands. This entry holds go/no-go rules
and red lines; `references/*.md` holds the full text per topic.

No startup routing card or switch wait is required. **A "maximum effort" or "ultra" setting is an effort
selection only; it never grants delegation authority on its own.** Before every dispatch decision read the
role table above, Core Rule, Orchestration Mode Selection and Worker Model Selection below.

## Core Rule

Maximize safe agent parallelism, but globally limit heavy processes **per host**. Read/grep/edit work is
cheap; tsc, dev servers, browser/e2e, builds, installs are heavy. Default until measured: at most 2 heavy
groups on a ≥10-core host, 1 on fewer; never throttle agent count "to save memory".

### When To Parallelize, When Not

When authorized, identify independent work at intake and after each unblock. Dispatch ready units
concurrently when it saves time. Serialize only the dependency, shared write scope or constrained resource.
Keep a single owner for tightly coupled work. If ready independent work waits, identify the blocking
dependency or capacity limit and revisit it when capacity changes. Task size alone does not grant delegation authority.

Give every in-flight writer exclusive ownership of its write scope.

For authorized parallel implementation, assign **module delivery owners**, not just exploration, editing,
or test-running steps. Each owner carries a bounded, independently acceptable function through requirements,
implementation, tests, fixes and resubmission. This applies from the first dispatch, not after two hours.
Explorers and reviewers support delivery; their reports do not replace an implementation owner.
Read [module delivery](references/module-delivery.md) before decomposing or dispatching implementation.
At intake, before each wave and when queues change, read [capacity balance](references/capacity-balance.md).
Adjust cross-module wiring, execution and acceptance effort from observed bottlenecks, not fixed agent counts;
preserve module ownership, independent review and all host/authorization limits.

**Threshold B:** when a single-agent autonomous session has run or is expected to run over two hours
(including overnight or unattended work), or has compacted its context at least once while implementation
work remains, the orchestrator switches to dispatch-only: delegate each
implementation write unit to a worker; retain decomposition, dispatch, integration, verification, and
acceptance. Orchestration artifacts and owned merge conflict resolution remain with the orchestrator.
Respect higher-priority delegation restrictions; if dispatch is unavailable, report the blocker instead
of silently self-implementing. This mode does not depend on heartbeat tooling being available or enabled.

### Dispatch Red Lines

- Every dispatch sets `model` explicitly where supported and permitted. Honor project role pins and
  [dispatch guards](references/runtime-enforcement.md) at every level. Record actual selections when known.

- Workers run only the checks authorized in their packet. Module tests, typechecks, builds or scoped
  integration/E2E need an exact command, prepared environment and a granted per-host resource slot when
  heavy; without a slot, queue a checkpoint. No unassigned full suites, installs, host-sync, shared-resource
  cleanup, another worktree's dependency symlinks, or whole-env/secret dumps. See
  [verification lanes](references/worker-selfcheck.md); never bypass an existing project guard.
- Workers never write into the human primary checkout; facts come from origin refs or their managed worktree.
- Default to one worker layer. A top orchestrator may explicitly authorize one nested worker layer for a bounded submodule when the runtime supports it and parallelism benefits the task. No deeper nesting or independent windows; see task-packet.
- Reap all worker-started background processes. Attach process evidence for those runs and any handoff
  requiring `ps` proof.
- Apply [configured quota policy](references/quota-and-cadence.md) only to verified readings. A stop
  threshold never authorizes merging or pushing. Keep criteria-based acceptance for every module.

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

- `collaboration.spawn_agent` shares the current directory; it does not create an isolated worktree.
  Give each worker an explicit absolute managed worktree path, or disjoint file write sets in one managed
  checkout. In a shared managed checkout, only the orchestrator stages, commits and finishes; workers
  never race on the shared Git index or refs. Conversation/context isolation does not isolate files.
- Pass explicit `model`, `reasoning_effort`, and `fork_turns: "none"` when overriding model/effort with
  this tool; a full-history fork inherits the parent and rejects overrides. Other adapters use their own
  schema. Put no parent thread id or "send message to thread" instruction in a worker packet.
- A worker returns **exactly one** final structured handoff privately by completing its task; it never
  messages another task or shared UI. Liveness signals only prove the worker is alive; the worker's private
  final is the accepted result channel. A missing final, intermediate cross-task update or visible task
  message is blocked: never fall back to a user-visible handoff.
- Before taking over a stalled worker, check its process tree, own worktree commits and background work;
  a completed lifecycle signal alone is not proof of death. See
  [ownership and recovery](references/ownership-and-recovery.md) for the decision and recovery path.
- Disjoint areas, waves; limit recovery in `references/dispatch-decision.md`.
<!-- END: agent-only -->

Loop: parallel module implementation → owner tests/fixes in authorized lanes → orchestrator independently
accepts each candidate → integrates and runs selected shared checks → returns failures to the same owners.
One private final per invocation can be a resumable checkpoint; it does not end module ownership.

## Coordinated Worker Protocol (frontier orchestrator + delegated workers)

Whichever platform and model you use as the top-level orchestrator, keep goal interpretation, dependency
ordering, conflict resolution, architecture forks, integration, and final semantic acceptance **in the
orchestrator**. When delegating, assign bounded execution to a write-tier worker (see Worker Model
Selection). Owners decide local implementation within approved contracts;
return cross-module architectural or authority changes to the top orchestrator.

After an implementation candidate is committed, and before final acceptance of a non-trivial integrated
multi-agent candidate, dispatch an **independent pre-review worker** (the Reviewer row of the role table).
Give it `write_scope: none`, bind it to the exact candidate commit, name its oracle and negative
checks, and keep it separate from every implementation owner. It must not
edit, commit, merge, finish, push, deploy, invoke release/gate authority, or spawn another agent — it
returns a commit-bound [review verdict](references/review-verdict.md); the orchestrator combines that with
the approved goal and centralized validation for the final call. A changed candidate commit makes the
pre-review stale; redo it. Skip only for a bounded single-worker candidate with an exact oracle, and
record why.

The orchestrator reads verdicts, not raw diffs, except for risk classes and the other cases the verdict
page lists. Judgment-tier workers return judgment only, never repository writes.
Read [coordinated-worker-protocol](references/coordinated-worker-protocol.md) for the platform review
seats and acceptance split when they apply.

Before the first broad wave, dispatch one representative low-risk task as a health check: confirm one
private structured final, respected write scope and verification grants, usable evidence.
Nested delegation requires explicit top-level authorization and is limited to two worker layers; reviewers never delegate.
Above about six active module owners, use [sub-planners](references/sub-planner.md).

### Task Packet Reference

Name the target, writable files and absolute worktree, basis/oracle, candidate SHA, exact verification,
private final channel, requested/actual model and effort, attempt/escalation, and durable progress.
Missing runtime identity is "unknown", never inferred. Evidence is bound to a SHA; published is not
verified. Read [task-packet](references/task-packet.md) when preparing a dispatch.

## Worker Model Selection

Resolve roles with the role table at the top, [model selection](references/model-selection.md) and the
current host catalog. Honor the project's permitted families and pins. Never invent unavailable model IDs.
Use an explicit model, explicit effort and fresh context when authorized and supported.
Independent pre-review must have a different implementation owner and isolated context.
Keep read-only exploration separate from execution. Risk increases verification depth.

Adapter notes:
- Claude Code: the dispatch guard allows Opus or Fable only for the `sub-planner` and `reviewer` roles.
- Codex: never mix an override with a full-history fork.

## Worker Prompt Requirements (checklist)

- Explorer: `write_scope: none`, no edits/commits/finish/publish/git writes.
- Module owner: implement/test/fix/resubmit until accepted or specifically blocked; do not stop at code written.
- Exact checks and resource grants only; missing deps are reported, not installed; pre-created worktree only.
- Temp files in the worker's own scratchpad subdirectory; checkpoint green units on its own branch.
  In a shared managed checkout, return the patch to the orchestrator for serial commits instead.
- Name the offload directory; commands >~2 min run detached; verify landed hashes by ancestor check.
- Exactly one private structured final; report blocked rather than message elsewhere.
- Return delegated-module failures to their owner; explicitly transfer ownership if necessary. In ordinary
  undelegated tasks the main agent may fix directly; threshold B remains dispatch-only. Gate finish on results.

## References Index

Read `references/<name>.md` only when the scenario applies: `heavy-processes` (limits, memory watch) ·
`quota-and-cadence` · `dispatch-decision` (modes, Codex limit recovery, spawned windows) ·
`coordinated-worker-protocol` · `task-packet` · `model-selection` · `worker-prompt` · `context-offloading`
· `ownership-and-recovery` · `worker-selfcheck` · `orchestrator-duties` · `module-delivery` ·
`review-verdict` (what reaches the orchestrator) · `rule-assumptions` (why each red line exists, when to
revisit it after a model generation change) · `runtime-enforcement` (roles, dispatch guard, handoff
validation) · `sub-planner` (large fan-outs).
