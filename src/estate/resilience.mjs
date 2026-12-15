import { isIP } from 'node:net';
import { validateEstate } from './model.mjs';

const DAY = 86400000;
export function resiliencePlan(model) {
  const errors = validateEstate(model);
  if (errors.length) throw new Error(`invalid estate: ${errors.join('; ')}`);
  return {
    project: model.project,
    stages: model.stages.map((stage) => ({
      stage: stage.id,
      availability: stage.services.map((s) => ({
        service: s.id,
        replicas: s.hosts.length,
        zones: [...new Set(s.hosts.map((id) => stage.hosts.find((h) => h.id === id).zone))].sort(),
        target: model.tier === 'scale' && stage.id === 'prod' ? 'multi-zone' : 'single-zone-acceptable',
      })),
      capacity: stage.hosts.map((h) => {
        const placed = stage.services.filter((s) => s.hosts.includes(h.id));
        return {
          host: h.id,
          cpu: h.cpu,
          memoryMb: h.memoryMb,
          allocatedCpu: placed.reduce((n, s) => n + s.cpu, 0),
          allocatedMemoryMb: placed.reduce((n, s) => n + s.memoryMb, 0),
        };
      }),
      recovery: {
        rpoMinutes: stage.rpoMinutes,
        rtoMinutes: stage.rtoMinutes,
        data: stage.data,
        procedure: [
          'identify-recovery-point',
          'restore-in-isolation',
          'verify-data',
          'measure-recovery',
          'clean-up',
        ],
      },
      replacement: {
        procedure: [
          'provision-in-zone',
          'configure',
          'health-check',
          'shift-traffic',
          'retire-old-after-confirmation',
        ],
      },
      rollout: {
        strategies: ['blue-green', 'canary'],
        procedure: ['deploy-inactive', 'health-check', 'shift-in-steps', 'observe', 'rollback-on-failure'],
      },
      alerts: model.monitoring
        ? [
            {
              provider: 'CloudMonitor',
              metric: 'host-cpu-utilization',
              thresholdPercent: 80,
              durationMinutes: 5,
            },
            {
              provider: 'CloudMonitor',
              metric: 'host-memory-utilization',
              thresholdPercent: 80,
              durationMinutes: 5,
            },
            {
              provider: 'CloudMonitor',
              metric: 'service-health',
              threshold: 'unhealthy',
              durationMinutes: 2,
            },
          ]
        : [],
      incident: [
        'identify-impact',
        'notify-owner',
        'mitigate',
        'verify-recovery',
        'record-timeline-and-follow-up',
      ],
    })),
  };
}
const fresh = (time, now) => Number.isSafeInteger(time) && time <= now && now - time <= DAY;
const unique = (items, predicate) => (Array.isArray(items) ? items.filter(predicate) : []);
export function verifyResilience(model, input, now = Date.now()) {
  const invalid = validateEstate(model);
  if (invalid.length) return invalid.map((e) => `model: ${e}`);
  const errors = [];
  if (!Number.isSafeInteger(now)) return ['invalid verification time'];
  if (!input || input.project !== model.project || !Array.isArray(input.stages))
    return ['input project or stages invalid'];
  for (const stage of model.stages) {
    const matches = unique(input.stages, (s) => s?.stage === stage.id);
    if (matches.length !== 1) {
      errors.push(`${stage.id}: exactly one stage evidence required`);
      continue;
    }
    const evidence = matches[0];
    if (!fresh(evidence.observedAt, now)) errors.push(`${stage.id}: stage evidence stale or future`);
    for (const service of stage.services.filter((s) => s.public)) {
      const hostname = `${service.id}.${stage.domain}`;
      const records = unique(evidence.dnsTls, (d) => d?.hostname === hostname);
      const d = records[0];
      if (
        records.length !== 1 ||
        !fresh(d.observedAt, now) ||
        !Array.isArray(d.addresses) ||
        !d.addresses.length ||
        d.addresses.some((a) => typeof a !== 'string' || isIP(a) === 0) ||
        d.tlsHostname !== hostname ||
        d.tlsValid !== true ||
        !Number.isSafeInteger(d.tlsExpiresAt) ||
        d.tlsExpiresAt <= now
      )
        errors.push(`${stage.id}/${hostname}: DNS/TLS evidence invalid`);
    }
    for (const service of stage.services)
      for (const host of service.hosts) {
        const h = unique(evidence.health, (x) => x?.service === service.id && x?.host === host);
        if (
          h.length !== 1 ||
          !fresh(h[0].observedAt, now) ||
          h[0].port !== service.port ||
          h[0].healthy !== true
        )
          errors.push(`${stage.id}/${service.id}/${host}: health evidence invalid`);
      }
    const r = evidence.recovery;
    if (
      !r ||
      r.stage !== stage.id ||
      !fresh(r.observedAt, now) ||
      typeof r.drillId !== 'string' ||
      !r.drillId.trim() ||
      r.isolated !== true ||
      r.cleanupConfirmed !== true ||
      !Number.isFinite(r.rpoMinutes) ||
      r.rpoMinutes < 0 ||
      r.rpoMinutes > stage.rpoMinutes ||
      !Number.isFinite(r.rtoMinutes) ||
      r.rtoMinutes < 0 ||
      r.rtoMinutes > stage.rtoMinutes ||
      !['db', 'cache', 'queue'].every((key) => r.data?.[key] === stage.data[key])
    )
      errors.push(`${stage.id}: recovery evidence invalid`);
  }
  return errors;
}
