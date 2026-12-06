import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const OPTIONAL_GROUPS = Object.freeze(['aliyun', 'lark', 'app-store-compliance']);
export const RETIRED_OPTIONAL_GROUPS = Object.freeze(['task-progress', 'non-code']);
export const RETIRED_OPTIONAL_SKILLS = Object.freeze([
  'animated-presentations',
  'embedded-captions',
  'faceless-explainer',
  'figma',
  'general-video',
  'hyperframes',
  'hyperframes-animation',
  'hyperframes-audio',
  'hyperframes-cli',
  'hyperframes-core',
  'hyperframes-creative',
  'hyperframes-keyframes',
  'hyperframes-registry',
  'hyperframes-studio',
  'media-use',
  'motion-graphics',
  'music-to-video',
  'pr-to-video',
  'product-launch-video',
  'remotion-to-hyperframes',
  'slideshow',
  'talking-head-recut',
]);
const RETIRED_OPTIONAL_SKILL_SET = new Set(RETIRED_OPTIONAL_SKILLS);

export function isRetiredOptionalSkill(name) {
  return RETIRED_OPTIONAL_SKILL_SET.has(name);
}

export function validateOptionalPreferences(value) {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('optional must be an object');
  for (const [group, enabled] of Object.entries(value)) {
    // Accept saved preferences for retired optional categories from older Kit versions without restoring them.
    if (!RETIRED_OPTIONAL_GROUPS.includes(group) && !OPTIONAL_GROUPS.includes(group)) throw new Error(`unknown optional group: ${group}`);
    if (typeof enabled !== 'boolean') throw new Error(`optional.${group} must be a boolean`);
  }
}

export function readOptionalGroupPreference(projectRoot, group) {
  if (!OPTIONAL_GROUPS.includes(group)) throw new Error(`unknown optional group: ${group}`);
  let text;
  try { text = readFileSync(join(projectRoot, '.vibe-coding', 'project.config.json'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  const config = JSON.parse(text);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('project config must be an object');
  validateOptionalPreferences(config.optional);
  return config.optional === undefined ? undefined : (config.optional[group] ?? false);
}
