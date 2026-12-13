---
name: task-progress
description: "Use when a project enables Kit task tracking or an existing task or heartbeat binding needs progress, handoff or completion evidence."
---

# Shared task progress

This is Kit guidance, independent of the retired Task Progress plugin. Use the canonical Kit APIs directly;
no plugin, native panel, Hook, or background Helper is required. See the
[direct API workflow](../../tutorial/03-agent-orchestration/task-progress-storage.md#direct-api-workflow)
for storage selection and lifecycle operations.

Use the project's active tracking policy. Questions and acknowledgements need no checklist.
For tracked work, check for an existing task or heartbeat binding before registration. Keep one
active source per task, update it at material milestones and preserve evidence for unfinished work.
Never create a heartbeat solely to display progress.

When handing off or resuming work, read “Task handoff” in the [authoring details](../manage-knowledge-artifacts/references/authoring-details.md)
to find the original progress source and choose where to leave the handoff.

Before choosing or changing a source, follow [source selection](references/source-selection.md).
A bound heartbeat takes precedence. Keep the ordinary record dormant and update the ledger only
through its own workflow. Incomplete discovery cannot establish absence. For ordinary tasks without
a binding use the Kit task store. Preserve stable IDs, blockers and verification evidence.

## Dispatch and child milestones

Read [dispatch and child milestones](references/dispatch-and-child-milestones.md) when dispatching a child, running as a child, accepting child work, or reporting subagent or agent-allocation progress. Parent assignment, child execution, parent acceptance, and the current-turn scope fences live there. Assignment, a dispatch receipt, or a complete child checklist alone never proves acceptance, and old child completion is never carried forward.

Report completion from recorded task state and evidence. Use the applicable project planning guidance when a plan is needed; this skill does not add a separate planning or heartbeat policy.

## Kit task lifecycle

Read [task lifecycle](references/lifecycle.md) before opting into `lifecycle: true`, closing a task, rescoping after completion, reading cycle archives, or reporting the Heartbeat orchestration snapshot. Keep one closeout checkpoint; checklist 100% is not completion, and only `TaskStore.complete` with verified branch, merge, push and audit evidence closes a lifecycle.

## Persistent Markdown storage

Read [persistent storage details](references/persistent-storage.md) before touching `taskhistory.md`, `heartbeat.md`, ledger head/history migration or recovery, workspace task-storage routing, or legacy JSONL compatibility. The Kit owns durable task state; `taskhistory.md` is canonical and `heartbeat.md` is a projection, so never append task events to the head by hand.
