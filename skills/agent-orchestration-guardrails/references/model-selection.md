# Worker Model Selection

## Tier map

Select by role and available capabilities. Check the current tool schema and the project's routing policy
before dispatch. Use the latest available compatible model within the authorized family unless pinned.
Honor host restrictions on overrides. If a required model, role or isolation mode is unavailable, report
the gap and use only an explicitly permitted fallback. Never silently downgrade review or broaden access.

The Claude column matches the shipped Claude role templates and dispatch guard. The Codex column is
one example deployment profile. Other hosts resolve the same responsibilities from their own catalog.

| Tier | Claude | Codex | Used for |
| --- | --- | --- | --- |
| Read-only | Haiku | Luna | Exploration, search, inventory and classification with `write_scope: none` |
| Write | Sonnet | Terra | Every write-capable bounded task, including wiring, mechanical edits and high-risk work whose design or root cause is settled |
| Review | Sonnet | Terra | Independent pre-review and review/falsification ([review verdicts](review-verdict.md)): fresh, isolated context, and never the implementation owner |
| Planning | Opus (sub-planner role only) | Sol (planner only) | Decomposition, planning, acceptance decisions and judgment forks (unknown root cause, security-boundary design); returns judgment and plans, never repository writes |

## Dispatch

- Identify the owner, scope, authority and evidence expected before choosing a worker.
- For an unknown root cause or a security design decision, ask a planner for a decision and give
  implementation to a bounded writer. Use stronger independent checks for high-impact changes.
- Where the Claude guard applies, use the role's pinned family explicitly. For an Opus sub-planner
  record `opus because sub-planner: <reason>`. Respect configured session and concurrency limits.
- With Codex model overrides, set the permitted model and effort together with `fork_turns: "none"`.
  Supply the actual goal, constraints and paths in the packet. With inheritance, check that the
  resulting role and context meet the project contract before proceeding.
- Reviewers must be separate from implementers and independently evaluate the exact candidate.
  Never treat reviewer approval as authority to publish. Recheck the affected evidence after changes.
- Apply the same rules to authorized nested dispatches. Record requested and observed model identity
  separately. Unknown runtime identity stays unknown.

Revisit [rule assumptions](rule-assumptions.md) when routing or host capabilities change.
