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
