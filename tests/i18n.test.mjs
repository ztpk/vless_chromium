// Checks that every message key referenced by the extension exists in all
// locales and that the locales have identical key sets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const locales = fs.readdirSync(path.join(root, '_locales'));
const messages = Object.fromEntries(locales.map((l) => [l, JSON.parse(read(`_locales/${l}/messages.json`))]));

function walk(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '_locales' ? [] : walk(p);
    return /\.(js|html|json)$/.test(e.name) ? [p] : [];
  });
}

function usedKeys() {
  const keys = new Set();
  const add = (k) => keys.add(k);
  for (const f of walk('.')) {
    const src = read(f);
    for (const m of src.matchAll(/data-i18n(?:-[a-z]+)?="([A-Za-z0-9_]+)"/g)) add(m[1]);
    for (const m of src.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) add(m[1]);
    for (const m of src.matchAll(/\bt\(\s*'([A-Za-z0-9_]+)'/g)) add(m[1]);
    for (const m of src.matchAll(/\b(?:label|hint):\s*'([A-Za-z0-9_]+)'/g)) add(m[1]);
    for (const m of src.matchAll(/\['(sec[A-Za-z]+)',\s*\[/g)) add(m[1]);
    for (const m of src.matchAll(/\bS\('([A-Za-z.]+)'/g)) add(`set_${m[1].replace('.', '_')}`);
  }
  return keys;
}

test('locales have identical keys', () => {
  const [first, ...rest] = locales;
  const base = Object.keys(messages[first]).sort();
  for (const l of rest) assert.deepEqual(Object.keys(messages[l]).sort(), base, `${l} vs ${first}`);
});

test('every referenced key exists', () => {
  const missing = [...usedKeys()].filter((k) => !messages.en[k]);
  assert.deepEqual(missing, []);
});

test('placeholders match between locales', () => {
  for (const [k, v] of Object.entries(messages.en)) {
    const ph = (s) => (s.match(/\$\d/g) || []).sort().join(',');
    for (const l of locales) assert.equal(ph(messages[l][k].message), ph(v.message), `${l}:${k}`);
  }
});
