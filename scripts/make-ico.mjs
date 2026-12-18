#!/usr/bin/env node
// Packs extension/icons/icon-{16,32,48,128}.png into a multi-resolution
// Windows ICO file (PNG-compressed entries, supported on Windows Vista+).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sizes = [16, 32, 48, 128];
const entries = sizes.map((size) => {
  const data = fs.readFileSync(path.join(root, 'extension', 'icons', `icon-${size}.png`));
  return { size, data };
});

const headerSize = 6;
const dirEntrySize = 16;
let offset = headerSize + dirEntrySize * entries.length;

const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: 1 = ICO
header.writeUInt16LE(entries.length, 4);

const dir = Buffer.alloc(dirEntrySize * entries.length);
entries.forEach((entry, i) => {
  const base = i * dirEntrySize;
  dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 0); // width
  dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 1); // height
  dir.writeUInt8(0, base + 2); // palette
  dir.writeUInt8(0, base + 3); // reserved
  dir.writeUInt16LE(1, base + 4); // color planes
  dir.writeUInt16LE(32, base + 6); // bits per pixel
  dir.writeUInt32LE(entry.data.length, base + 8); // image size
  dir.writeUInt32LE(offset, base + 12); // offset
  offset += entry.data.length;
});

const outPath = path.join(root, 'installer', 'icon.ico');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, Buffer.concat([header, dir, ...entries.map((e) => e.data)]));
console.log(`wrote ${outPath} (${entries.length} sizes)`);
