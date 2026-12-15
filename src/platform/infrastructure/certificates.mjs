export function defaults() {
  return { targets: [], renewBeforeMs: 2592000000 };
}
export function validate(c) {
  if (!Array.isArray(c?.targets)) return ['targets must be an array'];
  const e = [];
  if (!Number.isFinite(c.renewBeforeMs) || c.renewBeforeMs <= 0) e.push('renewBeforeMs must be positive');
  const seen = new Set();
  for (const x of c.targets) {
    const key = `${x.kind}:${x.id}`;
    if (!['alb', 'cdn'].includes(x.kind) || !x.id || !x.domain || seen.has(key))
      e.push('each target needs unique kind and id and a domain');
    seen.add(key);
  }
  return e;
}
export function plan(c, ctx) {
  return {
    module: 'certificates',
    stage: ctx.stage,
    mode: 'preview',
    targets: c.targets ?? [],
    renewBeforeMs: c.renewBeforeMs,
  };
}
export function evaluate(c, input, ctx) {
  const findings = [];
  if (validate(c).length || !c.targets?.length) findings.push({ code: 'unconfigured' });
  for (const x of c.targets ?? []) {
    const o = input?.targets?.find((y) => y.kind === x.kind && y.id === x.id);
    if (!o || !o.certificateId || o.domain !== x.domain || !Number.isFinite(o.expiresAt))
      findings.push({ code: 'missing-certificate', id: x.id });
    else if (o.expiresAt <= ctx.now + c.renewBeforeMs) findings.push({ code: 'certificate-expiring', id: x.id });
  }
  return { ok: findings.length === 0, findings };
}
export function example(ctx) {
  return {
    config: {
      renewBeforeMs: 2592000000,
      targets: [{ kind: 'alb', id: 'listener-example', domain: 'example.test' }],
    },
    input: {
      targets: [
        {
          kind: 'alb',
          id: 'listener-example',
          domain: 'example.test',
          certificateId: 'cert-example',
          expiresAt: ctx.now + 5184000000,
        },
      ],
    },
  };
}
// Adapter implements readBinding, issue, inspectCertificate, bind and waitForBinding.
// Issuance and DNS validation are provider-specific and remain inside the injected adapter.
export async function execute(c, request, adapter, ctx) {
  if (validate(c).length) throw new Error('invalid configuration');
  const x = c.targets.find((t) => t.kind === request.kind && t.id === request.id);
  if (!x) throw new Error('unknown target');
  const preview = { mode: 'preview', kind: x.kind, id: x.id, domain: x.domain, action: 'issue-and-switch' };
  if (request.execute !== true) return preview;
  if (
    !Number.isFinite(ctx?.now) ||
    !ctx.project ||
    !ctx.stage ||
    request.project !== ctx.project ||
    request.stage !== ctx.stage
  )
    throw new Error('project, stage and time binding required');
  if (
    typeof adapter.authorize !== 'function' ||
    (await adapter.authorize({
      module: 'certificates',
      project: ctx.project,
      stage: ctx.stage,
      action: 'switch',
      target: { ...x },
    })) !== true
  )
    throw new Error('explicit authorization required');
  const previous = await adapter.readBinding(x);
  if (!previous?.certificateId) throw new Error('previous binding unavailable');
  const existing = await adapter.inspectCertificate(previous.certificateId, x);
  if (
    !existing ||
    existing.status !== 'issued' ||
    !Array.isArray(existing.domains) ||
    !existing.domains.includes(x.domain) ||
    !Number.isFinite(existing.expiresAt)
  )
    throw new Error('current certificate evidence invalid');
  const now = (adapter.clock ?? Date.now)();
  if (!Number.isFinite(now)) throw new Error('invalid execution clock');
  if (existing.expiresAt > now + c.renewBeforeMs)
    return { ...preview, mode: 'execute', changed: false, certificateId: previous.certificateId };
  const issued = await adapter.issue(x);
  if (!issued?.certificateId) throw new Error('issuance failed');
  const cert = await adapter.inspectCertificate(issued.certificateId, x);
  const issuedNow = (adapter.clock ?? Date.now)();
  if (!Number.isFinite(issuedNow)) throw new Error('invalid execution clock');
  if (
    !cert ||
    cert.status !== 'issued' ||
    !Array.isArray(cert.domains) ||
    !cert.domains.includes(x.domain) ||
    !Number.isFinite(cert.expiresAt) ||
    cert.expiresAt <= issuedNow + c.renewBeforeMs
  )
    throw new Error('issued certificate invalid');
  try {
    await adapter.bind(x, issued.certificateId);
    const result = await adapter.waitForBinding(x, issued.certificateId);
    if (result?.certificateId !== issued.certificateId) throw new Error('binding readback failed');
  } catch (error) {
    try {
      await adapter.bind(x, previous.certificateId);
      const restored = await adapter.waitForBinding(x, previous.certificateId);
      if (restored?.certificateId !== previous.certificateId) throw new Error('rollback readback failed');
    } catch (rollback) {
      throw new AggregateError([error, rollback], 'switch failed; rollback unverified');
    }
    throw new Error('switch failed; previous binding restored', { cause: error });
  }
  return {
    ...preview,
    mode: 'execute',
    changed: true,
    certificateId: issued.certificateId,
    previousCertificateId: previous.certificateId,
  };
}
