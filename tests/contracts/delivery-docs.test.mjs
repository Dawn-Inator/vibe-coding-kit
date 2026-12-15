import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
function markdownFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(directory, entry.name);
    return entry.isDirectory()
      ? markdownFiles(name)
      : entry.isFile() && entry.name.endsWith('.md')
        ? [name]
        : [];
  });
}
function destinations(markdown) {
  let fence = null;
  const lines = [];
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (!fence && !/^(?: {4}|\t)/.test(line)) lines.push(line.replace(/(`+)(?:[^`]|`(?!\1))*?\1/g, ''));
  }
  const text = lines.join('\n');
  const out = [];
  // Markdown inline destinations and reference definitions, with optional title.
  const link =
    /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s()]+(?:\([^()]*\)[^\s()]*)*))\s*(?:["'][^\n]*?["']\s*)?\)/g;
  const reference = /^ {0,3}\[[^\]\n]+\]:\s*(?:<([^>\n]+)>|([^\s]+))(?:\s+["'(].*["')])?\s*$/gm;
  for (const pattern of [link, reference])
    for (const match of text.matchAll(pattern)) out.push(match[1] ?? match[2]);
  return out;
}
function localTarget(href) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(href) || /[{}*$<>]/.test(href)) return null;
  const pathname = href.split(/[?#]/, 1)[0];
  if (!pathname || (!/\.md$/i.test(pathname) && !pathname.endsWith('/') && path.extname(pathname) !== ''))
    return null;
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

test('Markdown link extraction ignores code and recognizes titles, anchors and directories', () => {
  const input =
    '[doc](../guide.md#intro "Guide") [dir](./folder/) [remote](https://example.com/a.md) [local](#top)\n`[fake](missing.md)`\n```md\n[hidden](missing.md)\n```\n[ref]: <my%20file.md> "title"';
  assert.deepEqual(destinations(input).map(localTarget).filter(Boolean), [
    '../guide.md',
    './folder/',
    'my file.md',
  ]);
  assert.equal(localTarget('<placeholder>.md'), null);
});

test('delivery documentation relative Markdown links resolve offline', () => {
  const files = [
    path.join(root, 'README.md'),
    path.join(root, 'INSTALL.md'),
    ...markdownFiles(path.join(root, 'guidance')),
    ...markdownFiles(path.join(root, 'tutorial/delivery')),
  ];
  const missing = [];
  for (const file of files) {
    if (!existsSync(file)) {
      missing.push(`${path.relative(root, file)}: source missing`);
      continue;
    }
    for (const destination of destinations(readFileSync(file, 'utf8'))) {
      const target = localTarget(destination);
      if (target && !existsSync(path.resolve(path.dirname(file), target)))
        missing.push(`${path.relative(root, file)}: ${destination}`);
    }
  }
  assert.deepEqual(missing, [], `Missing documentation targets:\n${missing.join('\n')}`);
});
