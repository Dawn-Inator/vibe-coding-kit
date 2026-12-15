import { readFileSync } from 'node:fs';
const profiles = {
  rapid: ['dev', 'prod'],
  single: ['prod'],
  dual: ['dev', 'prod'],
  standard: ['dev', 'stg', 'prod'],
  custom: ['dev', 'stg', 'prod'],
  scale: ['dev', 'stg', 'prod'],
};
export const profileIds = Object.freeze(Object.keys(profiles));
export function stagesFor(profile) {
  if (!Object.hasOwn(profiles, profile)) throw new Error('Unknown profile');
  return [...profiles[profile]];
}
// The installed branch policy and its description share this template-derived routing.
export function branchRows(profile) {
  stagesFor(profile);
  const template = JSON.parse(
    readFileSync(new URL('../templates/delivery/policy/branch-policy.json', import.meta.url), 'utf8'),
  );
  const rows = template.branches;
  if (profile === 'rapid')
    return [
      { ...rows.find((row) => row.gate === 'develop'), pattern: 'dev', gate: 'rapid-dev' },
      { ...rows.find((row) => row.gate === 'production'), gate: 'rapid-prod' },
    ];
  if (profile === 'single' || profile === 'dual') {
    const keep = profile === 'single' ? ['production'] : ['develop', 'production'];
    return rows.filter((row) => keep.includes(row.gate));
  }
  return rows;
}
export function branchLines(profile, acceptance = profile === 'rapid' ? 'feedback' : 'release') {
  if (
    !['feedback', 'integration', 'release'].includes(acceptance) ||
    (profile === 'rapid' && acceptance !== 'feedback')
  )
    throw new Error('Invalid acceptance');
  const labels = {
    feedback: '开发反馈',
    landing: '个人集成反馈',
    develop: '开发反馈',
    candidate: '候选验证',
    staging: '正式发布',
    production: '正式发布',
    'rapid-dev': '可选变更反馈，无硬门禁',
    'rapid-prod': '可选变更反馈，无硬门禁',
  };
  const lines = branchRows(profile).map((row) => {
    let label = labels[row.gate];
    if (profile !== 'rapid' && acceptance !== 'release' && row.environment !== 'dev')
      label = acceptance === 'integration' ? '集成验证，非发布验收' : '反馈检查，非发布验收';
    return `${row.pattern} → ${row.environment}: ${label}`;
  });
  if (profile === 'custom') lines.unshift('以下为可编辑示例，请配置并审核自己的分支、环境和阶段映射。');
  return lines;
}
