---
name: bugfix-regression-tests
description: "Use for bug fixes to plan local regression coverage, same-class prevention and evidence before closure or tracker updates."
---

# Bugfix regression tests

This skill is the AI trigger for automated anti-regression on every bugfix. Keep the exact decision table
and any project-specific skip rules in your own testing-workflow Doc (a reasonable name is
`doc/testing-workflow.md`, §Bugfix anti-regression closure) — do not copy that table into this Skill file;
this Skill only owns the rule and the checklist below.

## Coverage and permission

Check the project's testing workflow and preflight requirements. For tracked bugs follow the project's
tracker-specific access and writeback rules. If enabled, use the dedicated `feishu-bugfix-workflow` for
Feishu bug records. The two coverage layers below apply regardless of the intake channel.

A smoke test, screenshot or successful deployment alone cannot replace automated coverage.
Distinguish writing tests from permission to run them. Use the project's authorized commands and
[test routing](../test-gate-router/SKILL.md) for execution. If execution is restricted, record pending
verification and the reason. Never mark an unrun regression as passed or claim closure.

## Checklist

Before claiming a bugfix is closed, name exact files for both layers:

1. **Local regression (本处回归)** — a unit test, integration test, contract check, or governance/lint
   check that fails on the escaped path before the fix and passes after.
2. **Class-level guard (同类防线)** — answer "if the same mistake lands in another file or call site, do
   current tests catch it?" If no, add a class-level pin (structural assert, audit table, lint rule,
   contract test) or record why this class of mistake cannot recur elsewhere.

   Layer 2 also protects the **test architecture itself**: a layer-1 test that touches real user or
   host state (the developer's home directory, global git config, a real network service), a guard
   test that is not selected when the data it guards changes, or a repo-wide shell/test footgun pinned
   only in one file, is itself an escape. Pin the class, not the instance.

If your project has a small-task exemption list for its pre-implementation checklist (a fixed set of
criteria that together mark a change as trivial enough to skip the full process), layer 2 may be satisfied
with **one local-regression spec + one sentence explaining why this class of mistake cannot recur
elsewhere**, without a full class-level gate — but only when every criterion on that exemption list is
actually met at once, and only as a scoping refinement, never as an exemption from answering layer 2 at
all. Writing "not needed" with no reason still fails and should block the same way an empty answer would.
Outside that narrow exemption, layer 2 follows the standard above: an unblockable recurrence needs a real
class-level gate.

Default to focused unit/integration tests or source-audit gates that run in seconds, not full end-to-end
browser automation across every supported device. Device smoke, screenshots, and a green deployment check
are extra evidence when the situation calls for them; they are not automated regression and do not count
toward either layer above.

When authorized to execute tests, run only the new or changed tests for this fix, not
a full suite, unless your project's test-routing convention says otherwise for this class of change.

## External bug-tracker writeback

If your project tracks bugs in an external system (a wiki page, spreadsheet, or project-management board)
and an AI session is expected to update status there, treat read and write very differently:

- **Reading** the tracker to find the next item to fix is safe and does not need special authorization.
- **Writing** back a status change (e.g. "needs fix" → "fixed, awaiting verification") should only happen
  once both regression layers above are satisfied, and only within whatever status-transition scope you
  have been explicitly authorized to use. Do not assume you have blanket permission to bulk-edit tracker
  rows just because you were asked to fix one bug from that tracker — restrict writes to the specific
  row(s) the fix addresses, and use the narrowest status transition that's actually true (do not mark
  something "verified"/"done" if only the automated layers, and not manual verification, are complete —
  say what actually happened).

## Stop

- Do not report the bug closed, fixed, or "tests not needed because nobody explicitly asked for them."
- Do not write back a "fixed" status to an external tracker if either regression layer is missing.
- If your pre-implementation checklist has a "test script / spec" field, mark it blocked when layer 2 is
  empty or answered with "not needed" and no reason.
- If automation is genuinely impossible for this specific case, record the evidence gathered, the residual
  risk, and a concrete follow-up to add coverage later — but still do not claim closed regression coverage.
