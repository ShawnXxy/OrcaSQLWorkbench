import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.test-dist');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({ entryPoints: [path.join(root, 'tests', 'unit.test.ts')], bundle: true, platform: 'node', format: 'esm', target: ['node22'], outfile: path.join(out, 'unit.test.mjs') });
const result = spawnSync(process.execPath, ['--test', path.join(out, 'unit.test.mjs')], { stdio: 'inherit' });
await rm(out, { recursive: true, force: true });
if (result.status !== 0) process.exit(result.status ?? 1);