import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateAssets, outputRoot } from './build-lib.mjs';

await mkdir(outputRoot, { recursive: true });
for (const [name, content] of await generateAssets()) await writeFile(path.join(outputRoot, name), content, 'utf8');
console.log('Generated SQL editor assets in ' + outputRoot);