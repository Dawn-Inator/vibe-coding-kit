# Worker Model Selection

## Roles

The role table at the top of [the skill entry](../SKILL.md) is the one place that names models. This page
says what each dispatched role is for.

Select by role and available capabilities. Check the current tool schema and the project's routing policy
before dispatch. Use the latest available compatible model within the authorized family unless pinned. For Reviewer, match the developer-selected orchestrator model/tier rather than selecting independently from alternative names.
Honor host restrictions on overrides. If a required model, role or isolation mode is unavailable, report
the gap and use only an explicitly permitted fallback. Never silently downgrade review or broaden access.

The Claude column matches the shipped Claude role templates and dispatch guard. Other hosts resolve the
same responsibilities from their own catalog.

| Role | Tier | Default effort | Used for |
| --- | --- | --- | --- |
| Explorer | Read-only | `low` (`medium` if host lacks `low`) | Exploration, search, inventory and classification with `write_scope: none` |
| Executor, Coordinator | Write | `medium` | Every write-capable bounded task, including cross-module wiring, mechanical edits and high-risk work whose design or root cause is settled |
| Reviewer | Match orchestrator model family (not agent-chosen) | `medium` | Match the developer-selected orchestrator model family/tier (not its `max`/`ultra`/`persistent` effort); single-use independent pre-review and review/falsification of an executor's finished candidate ([review verdicts](review-verdict.md)): fresh, isolated context, never the implementation owner; returns a verdict, never repository writes |
| Sub-planner | Orchestrator | `medium` | Decomposition, planning, routine acceptance and judgment forks (unknown root cause, security-boundary design) for one subtree of a very large project; returns judgment and plans, never repository writes |

## Default effort and escalation

- **Model family vs effort parity for Reviewer**: a Reviewer matches the orchestrator's exact **model
  family/tier**, never its `max`, `ultra`, or `persistent` effort. Start every Reviewer at `medium`.
- **Single-task escalation (`high` / `xhigh`)**: only after a failed same-tier retry, or for an explicitly
  documented complex root cause or unresolved risk class, may a **single** task escalate to `high` or
  `xhigh`. Never elevate an entire wave or batch of workers, sub-planners, or reviewers to `high`/`xhigh`.
- **Restricted `max` effort**: avoid `max` on dispatched workers unless strictly necessary for a genuinely
  hard problem or a strict domain (such as finance/money/billing, auth(n/z)/security boundaries, or
  irreversible migrations), with the specific reason recorded in the dispatch packet. Never use `max` as a
  default or across a wave.
- **Forbidden worker efforts**: dispatched workers (Sub-planner, Executor, Coordinator, Reviewer,
  Explorer) **never** use `ultra` or `persistent`. Those settings belong strictly to the developer on the
  top-level orchestrator.
- **Explorer stays cheap**: read-only exploration defaults to `low` (or `medium` when the host catalog has
  no `low`) and does not escalate.

## Dispatch

- Identify the owner, scope, authority and evidence expected before choosing a worker.
- For an unknown root cause or a security design decision, ask a planner for a decision and give
  implementation to a bounded writer. Use stronger independent checks for high-impact changes.
- Where the Claude guard applies, use the role's pinned family explicitly. Opus and Fable are for the
  `sub-planner` and `reviewer` roles only; for such a dispatch record `opus because <role>: <reason>`.
  Respect configured session and concurrency limits.
- With Codex model overrides, set the permitted model and effort together with `fork_turns: "none"`.
  Supply the actual goal, constraints and paths in the packet. With inheritance, check that the
  resulting role and context meet the project contract before proceeding.
- Reviewers must be separate from implementers and independently evaluate the exact candidate.
  Never treat reviewer approval as authority to publish. Recheck the affected evidence after changes.
- Apply the same rules to authorized nested dispatches. Record requested and observed model identity
  separately. Unknown runtime identity stays unknown.

Revisit [rule assumptions](rule-assumptions.md) when routing or host capabilities change.
