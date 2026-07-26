import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { generateAssets, outputRoot } from './build-lib.mjs';

const stale = [];
for (const [name, expected] of await generateAssets()) {
  try {
    const actual = (await readFile(path.join(outputRoot, name), 'utf8')).replace(/\r\n/g, '\n');
    if (actual !== expected) stale.push(name);
  } catch { stale.push(name); }
}
if (stale.length > 0) {
  console.error('Generated SQL editor assets are stale or missing: ' + stale.join(', '));
  process.exit(1);
}
console.log('Generated SQL editor assets are current.');