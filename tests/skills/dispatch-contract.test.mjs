import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SKILLS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');
const readSkill = (name) => readFileSync(join(SKILLS_ROOT, name, 'SKILL.md'), 'utf8');

function assertDispatchBoundary(entry, recovery, dispatchDecision, reviewVerdict) {
  assert.match(entry, /spawn_agent.*shares the current directory/);
  assert.match(entry, /does not create an isolated worktree/);
  assert.match(entry, /disjoint file write sets/);
  assert.match(entry, /only the orchestrator stages, commits and finishes/);
  assert.match(entry, /fork_turns: "none"/);
  assert.match(entry, /full-history fork inherits the parent and rejects overrides/);
  assert.match(entry, /exactly one.*final structured handoff privately/);
  assert.match(entry, /never calls `send_message`, `followup_task`, `wait_agent` or[\s\S]*`list_agents`/);
  assert.match(entry, /never busy-poll `wait_agent` with `< 60s` timeouts/);
  assert.match(entry, /single-use: fresh isolated context, one SHA-bound verdict/);
  assert.match(entry, /rotate after first compaction or[\s\S]*~150k/);
  assert.match(entry, /max 2 fix\/rework rounds/);
  assert.match(entry, /Never run multi-round adversarial review on throwaway/);
  assert.match(dispatchDecision, /Strict hub-and-spoke communication/);
  assert.match(dispatchDecision, /never busy-poll with short[\s\S]*timeouts \(`< 60s`/);
  assert.match(dispatchDecision, /Thread lifecycle and context rotation/);
  assert.match(reviewVerdict, /strictly single-use/);
  assert.match(reviewVerdict, /Hard 2-round rework cap/);
  assert.match(reviewVerdict, /No multi-round adversarial review of throwaway scratch harnesses/);
  assert.match(recovery, /process tree/);
  assert.match(recovery, /background tasks/);
  assert.match(recovery, /own worktree `git status` and `git log`/);
  assert.match(recovery, /liveness is unknown[\s\S]*do not edit/i);
  assert.match(recovery, /confirmed gone[\s\S]*fresh managed worktree[\s\S]*cherry-pick/);
  assert.match(recovery, /completed[\s\S]*not proof/);
}

test('Codex dispatch and takeover protect actual writers, not lifecycle status', () => {
  const entry = readSkill('agent-orchestration-guardrails');
  const recovery = readFileSync(
    join(SKILLS_ROOT, 'agent-orchestration-guardrails/references/ownership-and-recovery.md'),
    'utf8',
  );
  const dispatchDecision = readFileSync(
    join(SKILLS_ROOT, 'agent-orchestration-guardrails/references/dispatch-decision.md'),
    'utf8',
  );
  const reviewVerdict = readFileSync(
    join(SKILLS_ROOT, 'agent-orchestration-guardrails/references/review-verdict.md'),
    'utf8',
  );
  assertDispatchBoundary(entry, recovery, dispatchDecision, reviewVerdict);
  assert.match(
    readSkill('agent-worktree-lifecycle'),
    /Worker takeover[\s\S]*process tree[\s\S]*background tasks/,
  );
  // Negative mutations guard the same contract across the two entry points and references.
  assert.throws(() =>
    assertDispatchBoundary(
      entry.replace('does not create an isolated worktree', 'isolates files'),
      recovery,
      dispatchDecision,
      reviewVerdict,
    ),
  );
  assert.throws(() =>
    assertDispatchBoundary(entry.replace('fork_turns: "none"', 'fork_turns: "all"'), recovery, dispatchDecision, reviewVerdict),
  );
  assert.throws(() =>
    assertDispatchBoundary(
      entry.replace('never busy-poll `wait_agent` with `< 60s` timeouts', 'poll `wait_agent` every 10s'),
      recovery,
      dispatchDecision,
      reviewVerdict,
    ),
  );
  assert.throws(() =>
    assertDispatchBoundary(
      entry,
      recovery,
      dispatchDecision.replace('Strict hub-and-spoke communication', 'Peer-to-peer mesh allowed'),
      reviewVerdict,
    ),
  );
  assert.throws(() =>
    assertDispatchBoundary(
      entry,
      recovery.replace('confirmed gone', 'reported complete'),
      dispatchDecision,
      reviewVerdict,
    ),
  );
});
