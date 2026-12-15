import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validate, plan, evaluate, sendFeishu } from '../../src/ops/alerting.mjs';

const config = () => ({ ...defaults({ stages: ['dev', 'prod'] }), dedupMs: 1000, feishu: { enabled: true } });
const ctx = (now, results = {}, stage = 'dev') => ({ project: 'sample', stage, now, results });
const failed = (severity = 'warning') => ({
  ok: false,
  findings: [{ code: 'cpu-high', severity, message: 'token=secret https://example.invalid/hook/secret' }],
});

test('planning is offline and default destinations contain no credentials', () => {
  const base = defaults({ stages: ['dev'] });
  assert.deepEqual(validate(base), []);
  assert.equal(plan(base, ctx(100, {}, 'dev')).transport, 'disabled');
  assert.equal(plan(base, ctx(100, {}, 'prod')).ok, false);
  assert.ok(validate({ ...base, feishu: { enabled: true, webhook: 'https://example.invalid/token' } }).length);
  assert.doesNotMatch(JSON.stringify(plan(base, ctx(100))), /https:|token=/);
});

test('alerts deduplicate, escalate immediately, recover once and isolate environments', () => {
  const first = evaluate(config(), {}, ctx(10000, { monitoring: failed() }));
  assert.equal(first.ok, true);
  assert.deepEqual(
    first.notifications.map((n) => [n.kind, n.severity]),
    [['active', 'warning']],
  );
  assert.equal(first.commitAfterDelivery, true);
  assert.doesNotMatch(JSON.stringify(first), /token=secret|example\.invalid/);
  const duplicate = evaluate(config(), { state: first.nextState }, ctx(10500, { monitoring: failed() }));
  assert.equal(duplicate.notifications.length, 0);
  const escalated = evaluate(
    config(),
    { state: duplicate.nextState },
    ctx(10600, { monitoring: failed('critical') }),
  );
  assert.equal(escalated.notifications[0].severity, 'critical');
  const pending = evaluate(
    config(),
    { state: escalated.nextState },
    ctx(10700, { tracing: { ok: true, findings: [] } }),
  );
  assert.equal(pending.notifications.length, 0);
  assert.equal(Object.keys(pending.nextState.alerts).length, 1);
  const recovered = evaluate(
    config(),
    { state: pending.nextState },
    ctx(10800, { monitoring: { ok: true, findings: [] } }),
  );
  assert.equal(recovered.notifications[0].kind, 'recovered');
  assert.equal(Object.keys(recovered.nextState.alerts).length, 0);
  assert.equal(evaluate(config(), { state: first.nextState }, ctx(11000, {}, 'prod')).ok, false);
});

test('retries and missing or invalid evidence do not silently close alerts', () => {
  const initial = evaluate(config(), {}, ctx(10000, { logging: failed('error') }));
  const resend = evaluate(config(), { state: initial.nextState }, ctx(11000, { logging: failed('error') }));
  assert.equal(resend.notifications.length, 1);
  assert.equal(resend.notifications[0].severity, 'critical');
  const stillBad = evaluate(
    config(),
    { state: resend.nextState },
    ctx(11100, { logging: { ok: false, findings: [{ code: 'other', severity: 'critical' }] } }),
  );
  assert.ok(Object.hasOwn(stillBad.nextState.alerts, 'logging:cpu-high'));
  assert.equal(evaluate(config(), { state: initial.nextState }, ctx(9999, {})).ok, false);
  assert.equal(
    evaluate(
      config(),
      {},
      ctx(100, { logging: { ok: false, findings: [{ code: '../../bad', severity: 'error' }] } }),
    ).ok,
    false,
  );
});

test('Feishu is explicit, pinned to trusted HTTPS endpoint and sends sanitized cards', async () => {
  const notice = evaluate(config(), {}, ctx(100, { monitoring: failed() })).notifications[0];
  const webhook = 'https://open.feishu.cn/open-apis/bot/v2/hook/example-token';
  const requests = [];
  const fetchImpl = async (...args) => {
    requests.push(args);
    return { ok: true, json: async () => ({ code: 0 }) };
  };
  assert.equal((await sendFeishu(notice, { webhook, trustedWebhooks: [], fetchImpl })).ok, false);
  assert.equal(requests.length, 0);
  assert.equal(
    (
      await sendFeishu(notice, {
        webhook: 'http://127.0.0.1/hook',
        trustedWebhooks: ['http://127.0.0.1/hook'],
        fetchImpl,
      })
    ).ok,
    false,
  );
  assert.equal(requests.length, 0);
  assert.deepEqual(await sendFeishu(notice, { webhook, trustedWebhooks: [webhook], fetchImpl }), { ok: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0][1].redirect, 'error');
  assert.doesNotMatch(requests[0][1].body, /token=secret|example\.invalid/);
  assert.equal(JSON.parse(requests[0][1].body).msg_type, 'interactive');
  const failure = await sendFeishu(notice, {
    webhook,
    trustedWebhooks: [webhook],
    fetchImpl: async () => {
      throw new Error(webhook);
    },
  });
  assert.equal(failure.ok, false);
  assert.doesNotMatch(JSON.stringify(failure), /example-token|open\.feishu/);
});

test('enabling notifications sends an active alert that was previously silent', () => {
  const disabled = { ...config(), feishu: { enabled: false } };
  const first = evaluate(disabled, {}, ctx(10000, { monitoring: failed() }));
  assert.equal(first.notifications.length, 0);
  assert.equal(first.nextState.alerts['monitoring:cpu-high'].lastNotifiedAt, null);
  const enabled = evaluate(config(), { state: first.nextState }, ctx(10001, { monitoring: failed() }));
  assert.equal(enabled.notifications.length, 1);
  const silentRecovery = evaluate(
    config(),
    { state: first.nextState },
    ctx(10001, { monitoring: { ok: true, findings: [] } }),
  );
  assert.equal(silentRecovery.notifications.length, 0);
});

test('per-object failures remain distinct across deduplication and recovery', () => {
  const issues = [
    { code: 'threshold', severity: 'error', ruleId: 'cpu', host: 'machine-a', service: 'api' },
    { code: 'threshold', severity: 'error', ruleId: 'cpu', host: 'machine-b', service: 'api' },
    { code: 'threshold', severity: 'error', ruleId: 'memory', host: 'machine-a', service: 'api' },
    { code: 'threshold', severity: 'error', ruleId: 'cpu', host: 'machine-a', service: 'worker' },
    { code: 'threshold', severity: 'error', stream: 'audit' },
  ];
  const first = evaluate(config(), {}, ctx(10000, { monitoring: { ok: false, findings: issues } }));
  assert.equal(first.notifications.length, 5);
  assert.equal(Object.keys(first.nextState.alerts).length, 5);
  assert.match(first.notifications[0].card.card.elements[0].text.content, /host=machine-a/);
  const again = evaluate(
    config(),
    { state: first.nextState },
    ctx(10001, { monitoring: { ok: false, findings: issues } }),
  );
  assert.equal(again.notifications.length, 0);
  const stillFailing = evaluate(
    config(),
    { state: again.nextState },
    ctx(10002, { monitoring: { ok: false, findings: [issues[0]] } }),
  );
  assert.equal(stillFailing.notifications.length, 0);
  assert.equal(Object.keys(stillFailing.nextState.alerts).length, 5);
  const recovered = evaluate(
    config(),
    { state: stillFailing.nextState },
    ctx(10003, { monitoring: { ok: true, findings: [] } }),
  );
  assert.equal(recovered.notifications.filter((n) => n.kind === 'recovered').length, 5);
  assert.equal(
    evaluate(
      config(),
      {},
      ctx(100, { monitoring: { ok: false, findings: [{ code: 'bad', host: 'https://unsafe.invalid' }] } }),
    ).ok,
    false,
  );
});

test('standalone external findings require explicit evidence and permit explicit recovery', () => {
  assert.equal(evaluate(config(), {}, ctx(10)).ok, false);
  assert.equal(evaluate(config(), { findings: [] }, ctx(10)).ok, false);
  const input = { findings: [{ module: 'external', code: 'down', severity: 'critical', objectId: 'worker-a' }] };
  const failed = evaluate(config(), input, ctx(100));
  assert.equal(failed.notifications.length, 1);
  assert.equal(failed.notifications[0].objects.objectId, 'worker-a');
  const recovered = evaluate(
    config(),
    { state: failed.nextState, results: { external: { ok: true, findings: [] } } },
    ctx(101),
  );
  assert.equal(recovered.notifications[0].kind, 'recovered');
  assert.equal(
    evaluate(config(), { findings: [{ module: 'external', code: 'down', host: 'not safe!' }] }, ctx(100)).ok,
    false,
  );
  assert.equal(
    evaluate(
      config(),
      { results: { external: { ok: true, findings: [] } } },
      ctx(100, { external: { ok: true, findings: [] } }),
    ).ok,
    false,
  );
});

test('filtered low-severity findings do not become critical fallback alerts', () => {
  const strict = { ...config(), minSeverity: 'critical' };
  const warning = evaluate(
    strict,
    {},
    ctx(100, { monitoring: { ok: false, findings: [{ code: 'warn', severity: 'warning' }] } }),
  );
  assert.equal(warning.ok, true);
  assert.equal(warning.notifications.length, 0);
  assert.equal(Object.keys(warning.nextState.alerts).length, 0);
  const info = evaluate(
    strict,
    {},
    ctx(100, { monitoring: { ok: false, findings: [{ code: 'low', severity: 'info' }] } }),
  );
  assert.equal(info.notifications.length, 0);
  const missing = evaluate(strict, {}, ctx(100, { monitoring: { ok: false, findings: [] } }));
  assert.equal(missing.notifications[0].code, 'module-failed');
  assert.equal(missing.notifications[0].severity, 'critical');
});

test('disabled modules preserve earlier alerts and never claim recovery', () => {
  const first = evaluate(config(), {}, ctx(100, { monitoring: failed() }));
  const disabled = evaluate(
    config(),
    { state: first.nextState },
    ctx(101, { monitoring: { ok: true, disabled: true, findings: [] } }),
  );
  assert.equal(disabled.ok, true);
  assert.equal(disabled.notifications.length, 0);
  assert.deepEqual(disabled.nextState.alerts, first.nextState.alerts);
  const restored = evaluate(
    config(),
    { state: disabled.nextState },
    ctx(102, { monitoring: { ok: true, findings: [] } }),
  );
  assert.equal(restored.notifications[0].kind, 'recovered');
});
