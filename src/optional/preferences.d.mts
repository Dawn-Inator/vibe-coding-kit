export const OPTIONAL_GROUPS: readonly ['aliyun', 'lark', 'app-store-compliance'];
export const RETIRED_OPTIONAL_GROUPS: readonly ['task-progress', 'non-code'];
export const RETIRED_OPTIONAL_SKILLS: readonly string[];
export function isRetiredOptionalSkill(name: string): boolean;
export function validateOptionalPreferences(value: unknown): void;
export function readOptionalGroupPreference(projectRoot: string, group: string): boolean | undefined;
