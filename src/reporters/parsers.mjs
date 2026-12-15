const integer = (v) => Number.isSafeInteger(v) && v >= 0;
function counts(total, passed, failed, skipped) {
  if (![total, passed, failed, skipped].every(integer) || passed + failed + skipped !== total)
    throw new Error('Counts are missing, invalid or inconsistent');
  return { passed, failed, skipped };
}

export function parseVitest(raw) {
  const data = JSON.parse(raw);
  return counts(data.numTotalTests, data.numPassedTests, data.numFailedTests, data.numPendingTests);
}

export function parsePlaywright(raw) {
  const data = JSON.parse(raw);
  const s = data.stats;
  if (!s || ![s.expected, s.unexpected, s.skipped, s.flaky].every(integer))
    throw new Error('Playwright stats missing or invalid');
  // Flaky tests do not represent a clean first-attempt pass.
  return counts(s.expected + s.unexpected + s.skipped + s.flaky, s.expected, s.unexpected + s.flaky, s.skipped);
}

function attributes(tag) {
  const out = {};
  for (const match of tag.matchAll(/\b([\w:-]+)\s*=\s*(["'])(.*?)\2/g)) {
    if (Object.hasOwn(out, match[1])) throw new Error('Duplicate XML attribute');
    out[match[1]] = match[3];
  }
  return out;
}
function numberAttr(attrs, key, optional = false) {
  if (optional && attrs[key] === undefined) return 0;
  if (!/^(0|[1-9][0-9]*)$/.test(attrs[key] ?? '')) throw new Error(`JUnit ${key} missing or invalid`);
  const n = Number(attrs[key]);
  if (!integer(n)) throw new Error(`JUnit ${key} out of range`);
  return n;
}
export function parsePytest(raw) {
  if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('DTD and entity declarations are not supported');
  const tags = [...raw.matchAll(/<\/?(?:testsuites|testsuite)\b[^>]*>/g)];
  let depth = 0,
    found = 0,
    totals = { total: 0, failed: 0, skipped: 0 };
  for (const [tag] of tags) {
    if (/^<testsuites\b/.test(tag) || /^<\/testsuites\b/.test(tag)) continue;
    if (/^<\/testsuite\b/.test(tag)) {
      if (--depth < 0) throw new Error('Malformed JUnit suites');
      continue;
    }
    if (depth === 0) {
      const a = attributes(tag);
      totals.total += numberAttr(a, 'tests');
      totals.failed += numberAttr(a, 'failures') + numberAttr(a, 'errors');
      totals.skipped += numberAttr(a, 'skipped', true);
      found++;
    }
    if (!tag.endsWith('/>')) depth++;
  }
  if (!found || depth !== 0) throw new Error('JUnit suite missing or malformed');
  return counts(totals.total, totals.total - totals.failed - totals.skipped, totals.failed, totals.skipped);
}
