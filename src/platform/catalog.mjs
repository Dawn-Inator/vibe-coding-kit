export const groups = Object.freeze({
  infrastructure: ['drift', 'fleet', 'lifecycle', 'certificates'],
  security: ['secrets', 'restore', 'approvals', 'supply-chain'],
  publishing: ['web', 'mobile', 'backend', 'versioning', 'artifacts', 'preflight'],
  engineering: ['services', 'contracts', 'migrations', 'providers', 'cache', 'local', 'load', 'debt'],
});
export const revisionModules = Object.freeze([
  ...groups.publishing,
  'supply-chain',
  'contracts',
  'migrations',
  'debt',
]);
const names = Object.values(groups).flat();
export function expandSelection(value) {
  if (value === undefined || value === 'none') return [];
  const entries = (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    if (typeof entry !== 'string') throw new Error('Invalid platform selection');
    return entry.split(',').map((part) => part.trim());
  });
  if (entries.length === 1 && entries[0] === 'none') return [];
  const selected = new Set();
  for (const entry of entries) {
    const expanded =
      entry === 'all'
        ? names
        : Object.hasOwn(groups, entry)
          ? groups[entry]
          : names.includes(entry)
            ? [entry]
            : null;
    if (!expanded) throw new Error(`Unknown platform selection: ${entry}`);
    for (const name of expanded) selected.add(name);
  }
  return names.filter((name) => selected.has(name));
}
