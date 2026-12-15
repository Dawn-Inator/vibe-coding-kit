// Display projection only; no authorization decisions belong here.
export function outcome({
  execution = 'not-run',
  acceptance = 'not-run',
  integration = 'not-run',
  admission = 'not-granted',
  deployment = 'not-run',
} = {}) {
  return { execution, acceptance, integration, admission, deployment };
}

export function executionStatus(state) {
  if (state === 'succeeded' || state === 'completed') return 'passed';
  if (state === 'submitted') return 'queued';
  return [
    'planned',
    'queued',
    'running',
    'passed',
    'failed',
    'blocked',
    'cancelled',
    'unknown',
    'not-run',
    'simulated',
    'partial',
  ].includes(state)
    ? state
    : 'unknown';
}
