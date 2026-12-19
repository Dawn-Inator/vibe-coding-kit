// Layout of a project's `.vibe-coding/loading.md`, the source of the generated AGENTS.md / CLAUDE.md:
//
//   kit-managed block -- the shared rules of the pinned Kit. `skills sync` replaces it with the kit-managed
//                        block of the Kit checkout's `templates/loading.md`; `skills check` reports drift.
//   extra block       -- the project's own rules. `skills sync` keeps its content unchanged.
//
// Nothing else may hold text: a line outside both blocks is a layout error, so a rule can never be lost
// or moved silently. A loading.md with no block markers predates this layout; its whole text becomes the
// extra block, under a freshly inserted kit-managed block, on the next sync.

export const KIT_BEGIN = '<!-- BEGIN: kit-managed loading (synced from the pinned Kit by `skills sync`; edit the extra block instead) -->';
export const KIT_END = '<!-- END: kit-managed loading -->';
export const EXTRA_BEGIN = '<!-- BEGIN: extra (project-owned rules; `skills sync` keeps this block unchanged) -->';
export const EXTRA_END = '<!-- END: extra -->';

const MARKERS = [
  ['kitBegin', /^<!-- BEGIN: kit-managed loading(?:\s.*)?-->$/u, 'kit-managed BEGIN'],
  ['kitEnd', /^<!-- END: kit-managed loading\s*-->$/u, 'kit-managed END'],
  ['extraBegin', /^<!-- BEGIN: extra(?:\s.*)?-->$/u, 'extra BEGIN'],
  ['extraEnd', /^<!-- END: extra\s*-->$/u, 'extra END'],
];

export class LoadingLayoutError extends Error {}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function markerKind(line) {
  const trimmed = line.trim();
  return MARKERS.find(([, pattern]) => pattern.test(trimmed))?.[0] ?? null;
}

function trimBlankEdges(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end).join('\n');
}

/**
 * Split a loading.md into its blocks. Returns { legacy, kit, extra }: `legacy` is true when the text has no
 * block marker at all (then `extra` is the whole text and `kit` is null); otherwise `kit` is the kit-managed
 * body or null when that block is absent, and `extra` the extra body ('' when absent). Block bodies drop
 * leading and trailing blank lines. Throws LoadingLayoutError on duplicated, unpaired or overlapping
 * markers, or on text outside both blocks.
 */
export function parseLoading(rawText) {
  const lines = normalizeNewlines(rawText).split('\n');
  const found = { kitBegin: [], kitEnd: [], extraBegin: [], extraEnd: [] };
  lines.forEach((line, index) => {
    const kind = markerKind(line);
    if (kind) found[kind].push(index);
  });
  if (Object.values(found).every((list) => list.length === 0)) {
    return { legacy: true, kit: null, extra: trimBlankEdges(lines) };
  }
  for (const [kind, , label] of MARKERS) {
    if (found[kind].length > 1) throw new LoadingLayoutError(`duplicated ${label} marker (lines ${found[kind].map((i) => i + 1).join(', ')})`);
  }
  const block = (beginKind, endKind, label) => {
    const begin = found[beginKind][0];
    const end = found[endKind][0];
    if (begin === undefined && end === undefined) return null;
    if (begin === undefined || end === undefined || end < begin) throw new LoadingLayoutError(`unpaired ${label} block markers`);
    return { begin, end, body: trimBlankEdges(lines.slice(begin + 1, end)) };
  };
  const kit = block('kitBegin', 'kitEnd', 'kit-managed');
  const extra = block('extraBegin', 'extraEnd', 'extra');
  if (kit && extra && !(kit.end < extra.begin || extra.end < kit.begin)) {
    throw new LoadingLayoutError('the kit-managed and extra blocks overlap');
  }
  const covered = (index) => [kit, extra].some((b) => b && index >= b.begin && index <= b.end);
  const stray = lines.findIndex((line, index) => !covered(index) && line.trim() !== '');
  if (stray >= 0) {
    throw new LoadingLayoutError(`line ${stray + 1} is outside the kit-managed and extra blocks; move project rules into the extra block`);
  }
  return { legacy: false, kit: kit?.body ?? null, extra: extra?.body ?? '' };
}

/** The kit-managed rules a Kit ships: the kit-managed block body of its `templates/loading.md`. */
export function kitRulesFromTemplate(templateText) {
  const parsed = parseLoading(templateText);
  if (parsed.kit === null) throw new Error('The Kit loading template has no kit-managed block');
  return parsed.kit;
}

function renderBlock(begin, body, end) {
  return body ? `${begin}\n${body}\n${end}\n` : `${begin}\n${end}\n`;
}

/** Canonical loading.md text: the given kit rules, then the project's extra rules. */
export function renderLoading(kitRules, extra) {
  return `${renderBlock(KIT_BEGIN, kitRules, KIT_END)}\n${renderBlock(EXTRA_BEGIN, extra, EXTRA_END)}`;
}

/**
 * The loading.md that `skills sync` writes for `current` under `kitRules`, and why it differs:
 * { text, change } where change is null (already current), 'migrated' (no block markers before),
 * 'kit-updated' (kit-managed block missing or different) or 'normalized' (same rules, different layout).
 */
export function composeLoading(kitRules, current) {
  const parsed = parseLoading(current);
  const text = renderLoading(kitRules, parsed.extra);
  if (normalizeNewlines(current) === text) return { text, change: null };
  if (parsed.legacy) return { text, change: 'migrated' };
  if (parsed.kit !== kitRules) return { text, change: 'kit-updated' };
  return { text, change: 'normalized' };
}

/** Drop the block marker lines from a projection. Text without markers is returned unchanged. */
export function stripLoadingMarkers(text) {
  const lines = text.split('\n');
  if (!lines.some((line) => markerKind(line))) return text;
  const kept = lines.filter((line) => !markerKind(line));
  return `${trimBlankEdges(kept)}\n`;
}
