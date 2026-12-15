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
const branches = {
  rapid: ['dev → dev: 可选变更反馈', 'main → prod: 可选变更反馈'],
  single: ['main → prod: 正式发布'],
  dual: ['develop → dev: 开发反馈', 'main → prod: 正式发布'],
  standard: [
    'feature/* → dev: 开发反馈',
    '*/develop → dev: 个人集成反馈',
    'develop → dev: 开发反馈',
    'gate/staging → stg: 候选验证',
    'staging → stg: 正式发布',
    'main → prod: 正式发布',
  ],
  custom: ['请配置并审核自己的分支、环境和阶段映射。'],
};
export function branchLines(profile) {
  stagesFor(profile);
  return [...branches[profile === 'scale' ? 'standard' : profile]];
}
