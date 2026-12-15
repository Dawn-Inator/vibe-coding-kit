const platforms = ['android', 'ios'];
export function defaults() {
  return { apps: [] };
}
export function validate(c) {
  if (!c || !Array.isArray(c.apps)) return ['apps 必须是数组'];
  const errors = [],
    seen = new Set();
  for (const app of c.apps) {
    if (
      !app ||
      !platforms.includes(app.platform) ||
      typeof app.id !== 'string' ||
      !app.id ||
      typeof app.channel !== 'string' ||
      !app.channel
    ) {
      errors.push('每个 app 必须指定 id、platform 和 channel');
      continue;
    }
    const key = `${app.platform}:${app.id}:${app.channel}`;
    if (seen.has(key)) errors.push('app 目标重复');
    seen.add(key);
  }
  return errors;
}
export function plan(c, ctx) {
  return {
    module: 'mobile',
    stage: ctx.stage,
    targets: (c.apps || []).map(({ id, platform, channel }) => ({
      id,
      platform,
      channel,
      steps: ['build', 'sign', 'upload', 'distribute', 'review-status'],
    })),
  };
}
export function evaluate(c, input) {
  const findings = [];
  if (validate(c).length || !c.apps?.length) findings.push({ code: 'mobile-config-incomplete' });
  for (const app of c.apps || []) {
    const item = input?.apps?.find(
      (x) => x.id === app.id && x.platform === app.platform && x.channel === app.channel,
    );
    if (!item) {
      findings.push({ code: 'mobile-evidence-missing', id: app.id });
      continue;
    }
    if (typeof item.artifactDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(item.artifactDigest))
      findings.push({ code: 'artifact-digest-invalid', id: app.id });
    if (
      typeof item.version !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(item.version) ||
      !Number.isSafeInteger(item.build) ||
      item.build < 1
    )
      findings.push({ code: 'mobile-version-invalid', id: app.id });
    if (item.signed !== true || typeof item.signer !== 'string' || !item.signer)
      findings.push({ code: 'signature-evidence-missing', id: app.id });
    if (
      typeof item.uploadId !== 'string' ||
      !item.uploadId ||
      !Number.isFinite(item.rolloutPercent) ||
      item.rolloutPercent <= 0 ||
      item.rolloutPercent > 100
    )
      findings.push({ code: 'distribution-evidence-missing', id: app.id });
    if (
      !Array.isArray(item.batches) ||
      !item.batches.length ||
      item.batches.some(
        (n, i) => !Number.isFinite(n) || n <= 0 || n > 100 || (i > 0 && n <= item.batches[i - 1]),
      ) ||
      item.batches.at(-1) !== item.rolloutPercent
    )
      findings.push({ code: 'rollout-batches-invalid', id: app.id });
    if (!['approved', 'not-required'].includes(item.reviewStatus))
      findings.push({ code: 'review-not-approved', id: app.id });
  }
  return { ok: findings.length === 0, findings };
}
// Adapter responses stay private. Only explicitly selected evidence is returned.
function targetKey(app) {
  return `${app.platform}:${app.id}:${app.channel}`;
}
function targetContext(app, ctx) {
  return { app: { ...app }, project: ctx.project, stage: ctx.stage };
}
function checkContext(config, ctx) {
  const errors = validate(config);
  if (errors.length || !config.apps.length || !ctx?.project || !ctx?.stage)
    throw new Error(errors.join('; ') || '应用、项目和阶段必填');
}
function requireAuthorization(app, ctx, authorization) {
  if (
    !authorization ||
    authorization.project !== ctx.project ||
    authorization.stage !== ctx.stage ||
    authorization.version !== ctx.version ||
    !/^\d+\.\d+\.\d+$/.test(ctx.version || '') ||
    !Number.isSafeInteger(ctx.build) ||
    ctx.build < 1 ||
    authorization.build !== ctx.build ||
    !Array.isArray(authorization.targets) ||
    !authorization.targets.includes(targetKey(app))
  )
    throw new Error('发布授权与项目、阶段、版本、构建号或目标不匹配');
}
function validDigest(value) {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}
// Querying review is independent of publication and requires only the read adapter.
export async function queryReview(config, ctx, adapter) {
  checkContext(config, ctx);
  if (typeof adapter !== 'function') throw new Error('必须显式提供审核查询适配器');
  const apps = [];
  for (const app of config.apps) {
    const result = await adapter(targetContext(app, ctx), ctx);
    if (
      !result ||
      result.ok !== true ||
      !['pending', 'in-review', 'approved', 'rejected', 'not-required'].includes(result.reviewStatus)
    )
      throw new Error(`${app.id}: 审核状态查询失败`);
    apps.push({ ...app, reviewStatus: result.reviewStatus });
  }
  return { apps };
}
export async function execute(config, ctx, adapters, { apply = false, authorization } = {}) {
  checkContext(config, ctx);
  if (!apply) return plan(config, ctx);
  const steps = ['build', 'sign', 'upload', 'distribute', 'reviewStatus'];
  if (!adapters || steps.some((step) => typeof adapters[step] !== 'function'))
    throw new Error('必须显式提供全部移动发布适配器');
  for (const app of config.apps) requireAuthorization(app, ctx, authorization);
  const apps = [];
  for (const app of config.apps) {
    const state = { ...targetContext(app, ctx), version: ctx.version, build: ctx.build };
    const built = await adapters.build({ ...state }, ctx);
    if (!built?.ok || !validDigest(built.artifactDigest)) throw new Error(`${app.id}: build 失败或摘要无效`);
    const signed = await adapters.sign({ ...state, artifactDigest: built.artifactDigest }, ctx);
    if (!signed?.ok || !validDigest(signed.artifactDigest) || typeof signed.signer !== 'string' || !signed.signer)
      throw new Error(`${app.id}: sign 失败或签名证据无效`);
    const upload = await adapters.upload({ ...state, artifactDigest: signed.artifactDigest }, ctx);
    if (!upload?.ok || typeof upload.uploadId !== 'string' || !upload.uploadId)
      throw new Error(`${app.id}: upload 失败`);
    const distribution = await adapters.distribute(
      { ...state, artifactDigest: signed.artifactDigest, uploadId: upload.uploadId },
      ctx,
    );
    const batches = distribution?.batches;
    if (
      !distribution?.ok ||
      !Array.isArray(batches) ||
      !batches.length ||
      batches.some((x, i) => !Number.isFinite(x) || x <= 0 || x > 100 || (i > 0 && x <= batches[i - 1]))
    )
      throw new Error(`${app.id}: 灰度批次无效`);
    const review = await adapters.reviewStatus({ ...state, uploadId: upload.uploadId }, ctx);
    if (
      !review?.ok ||
      !['pending', 'in-review', 'approved', 'rejected', 'not-required'].includes(review.reviewStatus)
    )
      throw new Error(`${app.id}: 审核状态查询失败`);
    apps.push({
      ...app,
      version: ctx.version,
      build: ctx.build,
      artifactDigest: signed.artifactDigest,
      signed: true,
      signer: signed.signer,
      uploadId: upload.uploadId,
      rolloutPercent: batches.at(-1),
      batches: [...batches],
      reviewStatus: review.reviewStatus,
    });
  }
  return { apps };
}
export function example() {
  return {
    config: { apps: [{ id: 'sample', platform: 'android', channel: 'internal' }] },
    input: {
      apps: [
        {
          id: 'sample',
          platform: 'android',
          channel: 'internal',
          version: '1.2.3',
          build: 42,
          artifactDigest: `sha256:${'a'.repeat(64)}`,
          signed: true,
          signer: 'example-signer',
          uploadId: 'example-upload',
          rolloutPercent: 10,
          batches: [5, 10],
          reviewStatus: 'approved',
        },
      ],
    },
  };
}
