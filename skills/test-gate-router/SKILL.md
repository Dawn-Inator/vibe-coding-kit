---
name: test-gate-router
description: "Use before adding, moving or changing tests, fixtures, suite registrations and guards, or selecting checks and a permitted local, remote or CI host. For bug fixes apply regression coverage first."
---

# Test Gate Router

Use the project's current test contract and commands. For fixes preserve both layers of
[regression coverage](../bugfix-regression-tests/SKILL.md).

Before adding, moving or changing tests, fixtures, guards or registrations, follow the
[test architecture and authoring checklist](references/test-architecture.md). Keep module acceptance
independent of cross-service release checks and runner placement.

## Light local self-checks are allowed by default

Verify your own change before reporting it. A light local check needs no separate authorization: focused
tests for the changed code, plus typecheck, lint or build for the touched package, run on this machine in a
few minutes or less. It must not use a remote, shared or billable resource, and must not install
dependencies or change shared state. Skip it when the developer or project policy says not to run tests.
Full suites, end-to-end/browser runs, remote or CI runners, shared test pools and anything billable still
need explicit authorization. Report what actually ran; an unrun check stays unverified.

## Routine execution and parallelism

Follow the selected project policy for which affected modules need gate evidence. Testing `off` or
`rapid` in the delivery policy means delivery requires no test gate; it does not forbid light local
self-checks. Never present a self-check as gate evidence. Architecture auditing is an optional,
independent component: when enabled it is mandatory at formal release, not a routine dev gate.
Pre-commit checks require explicit project opt-in. Run independent modules and tasks in parallel
within bounded CPU, memory and shared-resource budgets. Declare genuine dependencies or exclusive
resources with reasons, use isolated reproducible fixtures and cleanup, and avoid nested fan-out.
Continue unrelated work on failure; retry only safe tasks with eligible evidence. A scheduler's
in-process mutex is not a cross-process or physical-host lock. Follow
`.vibe-coding/kit/guidance/test-parallelism.md` and the relevant quality, pool and release docs.

## Optional branch policy

When the project enables delivery policy, inspect its branch, test and gate JSON files and the
project's trigger wiring. Preview the target with `node .vibe-coding/kit/cli.mjs delivery policy plan --branch BRANCH`.
For a PR use the target branch and `--event pr`. Treat static versus dynamic checks, task weight,
scope and host as separate decisions. Name deferred modules. Never treat a preview, PR result or
pre-commit success as permission to deploy. Keep trigger and execution authorization separate.
For first-time choices see `.vibe-coding/kit/tutorial/delivery/onboarding.md`; `rapid` is manual feedback with no production admission. See `.vibe-coding/kit/tutorial/delivery/policy.md` in a consuming project.

## Scope first, then host

Scope (*what* runs, from the changed files) and host (*where* it runs) are separate decisions. A bigger
runner never expands scope, and an expensive scope is never silently narrowed by calling it a host choice.

1. For a bug fix, apply both regression layers first; choosing a command never permits skipping either.
2. Use the project's test selector when it has one: a deterministic mapping from changed files to the
   minimal sufficient tests, not "run everything to be safe".
3. Then pick the host from command weight and current local headroom.
4. Run product-level checks (integration, end-to-end, contract) only when their product surface changed.
   Docs-, skill- or governance-only changes use that layer's light checks.

## Project routing

Use the project's actual selector, test and host policy. For guidance on configuring one, read
[routing examples](references/routing-examples.md). Respect an explicit developer instruction not to
run tests; report missing verification instead of claiming it passed.

## Report evidence

For visible frontend changes, save evidence (screenshots, recordings) with clear, descriptive names in a location your project agrees on. **If a UI test tool actually ran, the final report must embed the resulting evidence, not merely describe it or list file paths.** If evidence was not generated or cannot be displayed, say so explicitly as a gap — do not imply it exists.

Evidence like screenshots is supplementary, never a replacement for the actual assertions (unit/contract/integration tests) required when APIs, databases, permissions, queues, or state machines changed.

## Remote hosts

Light checks stay local. Waking a shared or costly remote pool needs explicit approval, even for
objectively heavy work. A remote path changes only where a command runs: trust its exit code, treat a lost
connection or missing result as unknown, never as a pass, and report a blocker instead of silently
rerunning the same heavy work locally.

## Don't poll CI in a loop

Do not loop `sleep` plus a status check on a CI run. If the result is needed before the next step, use one
blocking wait (for example `gh run watch --exit-status <run-id>`); otherwise record the expected outcome and
check it when you next revisit the branch or PR.
