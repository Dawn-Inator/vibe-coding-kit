#!/usr/bin/env node
// Offline synthetic observations only; no cloud or notification calls.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../../../src/delivery/index.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'kit-ops-demo-'));
try {
  const setup = await run(root, 'setup', { profile: 'standard', ops: 'all', testing: 'off', confirm: 'yes' });
  if (!setup.ok) throw new Error(`Setup failed: ${JSON.stringify(setup)}`);
  const configPath = path.join(root, '.vibe-coding/delivery/ops.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  // Defaults intentionally omit real bindings. These names, limits and values are
  // synthetic and live only in this disposable project.
  config.modules.monitoring.region = 'example-region';
  config.modules.monitoring.rules = [
    {
      id: 'demo-cpu',
      stage: 'dev',
      kind: 'ecs',
      namespace: 'acs_ecs_dashboard',
      metric: 'CPUUtilization',
      statistic: 'Average',
      operator: 'gte',
      threshold: 80,
      dimensions: { instanceId: 'synthetic-host' },
    },
  ];
  config.modules.logging.streams = [{ id: 'demo-log' }];
  config.modules.tracing.services = [{ id: 'demo-service' }];
  // Enable card planning only: check never invokes the Feishu transport.
  config.modules.alerting.feishu.enabled = true;
  config.modules['cost-governance'].budget = { limit: 100, currency: 'USD' };
  await writeFile(configPath, JSON.stringify(config, null, 2));

  const now = Date.now();
  const healthy = {
    project: config.project,
    stage: 'dev',
    observedAt: now,
    modules: {
      monitoring: { samples: [{ ruleId: 'demo-cpu', timestamp: now, value: 20 }] },
      logging: {
        streams: [
          {
            id: 'demo-log',
            observedAt: now,
            collectorPresent: true,
            lastHeartbeatAt: now,
            eventCount: 10,
            windowMs: config.modules.logging.windowMs,
            retentionDays: config.modules.logging.retentionDays,
            redactionEnabled: true,
          },
        ],
      },
      tracing: {
        services: [
          {
            id: 'demo-service',
            observedAt: now,
            connected: true,
            requestCount: 100,
            tracedRequests: 100,
            errorCount: 0,
            windowMs: config.modules.tracing.windowMs,
            p95LatencyMs: 100,
          },
        ],
      },
      alerting: {},
      operations: {
        heartbeat: { at: now, status: 'ok' },
        delivery: { at: now, status: 'ok' },
        probe: { at: now, status: 'ok' },
        actions: [],
      },
      'cost-governance': { spend: { amount: 10, currency: 'USD', observedAt: now }, hosts: [] },
    },
  };
  const abnormal = structuredClone(healthy);
  abnormal.modules.monitoring.samples[0].value = 95;
  abnormal.modules.logging.streams[0].eventCount = 0;
  abnormal.modules.tracing.services[0].p95LatencyMs = 2000;
  abnormal.modules.operations.heartbeat.status = 'failed';
  abnormal.modules['cost-governance'].spend.amount = 120;

  const invoke = async (name, data) => {
    const file = `synthetic-${name}.json`;
    await writeFile(path.join(root, file), JSON.stringify(data));
    const result = await run(root, 'ops', { positional: ['ops', 'check'], stage: 'dev', input: file });
    console.log(JSON.stringify({ scenario: name, synthetic: true, result }, null, 2));
    return result;
  };
  const first = await invoke('healthy', healthy);
  const second = await invoke('abnormal', abnormal);
  if (!first.ok || second.ok) throw new Error('Synthetic observations did not produce the expected results');
  if (Object.keys(first.modules ?? {}).length !== 6 || Object.keys(second.modules ?? {}).length !== 6)
    throw new Error('The demonstration requires all six modules');
  if (!second.modules.alerting?.notifications?.some((notice) => notice.kind === 'active'))
    throw new Error('Expected synthetic active alert plans');
  // Pretend delivery was acknowledged solely to demonstrate the recovery plan.
  // No notification is sent and this state is never saved outside the temporary project.
  const recovered = structuredClone(healthy);
  recovered.modules.alerting.state = second.modules.alerting.nextState;
  const third = await invoke('recovered-simulated-ack', recovered);
  if (!third.ok || !third.modules.alerting?.notifications?.some((notice) => notice.kind === 'recovered'))
    throw new Error('Expected synthetic recovery alert plans');
} finally {
  await rm(root, { recursive: true, force: true });
}
