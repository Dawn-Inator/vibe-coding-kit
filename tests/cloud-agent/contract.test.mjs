import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateProject,
  validateRequest,
  validateGrant,
  digestRequest,
  routes,
} from '../../src/cloud-agent/contract.mjs';

const base = { version: 1, project: 'demo', requestId: '00000000-0000-4000-8000-000000000000' };
const revision = 'a'.repeat(40);
const examples = {
  'host-status': {},
  'host-test': { revision, module: 'api' },
  'host-build': { revision, recipe: 'web' },
  'deploy-dev': { revision },
  'module-test': { revision, module: 'api', runner: 'runner' },
  'app-build': { revision, recipe: 'web', runner: 'runner' },
};
test('all exact operation shapes pass and extra or missing fields fail', () => {
  for (const [operation, fields] of Object.entries(examples)) {
    const request = { ...base, operation, ...fields };
    assert.equal(validateRequest(request), request);
    assert.throws(() => validateRequest({ ...request, stage: 'dev' }));
    assert.throws(() => validateRequest({ ...request, requestId: '00000000-0000-1000-8000-000000000000' }));
    for (const key of Object.keys(fields)) {
      const copy = { ...request };
      delete copy[key];
      assert.throws(() => validateRequest(copy));
    }
  }
  assert.ok(Object.isFrozen(routes));
});
test('project, grant and digest enforce exact JSON values', () => {
  const project = { version: 1, project: 'demo', operations: ['host-status'] };
  assert.equal(validateProject(project), project);
  assert.throws(() => validateProject({ ...project, operations: ['host-status', 'host-status'] }));
  assert.throws(() => validateProject({ ...project, extra: true }));
  const request = { ...base, operation: 'host-status' };
  assert.equal(
    digestRequest(request),
    digestRequest({
      operation: request.operation,
      requestId: request.requestId,
      project: request.project,
      version: 1,
    }),
  );
  assert.throws(() => digestRequest({ ...request, unknown: undefined }));
  assert.throws(() => validateRequest(Object.assign(new Date(), request)));
  const grant = { request, expiresAt: '2030-01-01T00:00:00.000Z' };
  assert.equal(validateGrant(grant), grant);
  assert.throws(() => validateGrant({ ...grant, expiresAt: '2030-02-30T00:00:00.000Z' }));
  assert.throws(() => validateGrant({ ...grant, expiresAt: '2030-01-01T00:00:00Z' }));
});
