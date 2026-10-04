import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.test-dist');
const args = process.argv.slice(2);
if (args.length > 1 || args.some(value => value !== '--unit' && value !== '--browser')) {
  throw new Error('Usage: node scripts/test.mjs [--unit|--browser]');
}
const suites = args.length === 0 ? ['unit', 'browser'] : [args[0].slice(2)];
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
let result;
try {
  await build({
    entryPoints: suites.map(suite => path.join(root, 'tests', `${suite}.test.ts`)),
    bundle: true, platform: 'node', format: 'esm', target: ['node22'],
    external: ['playwright', 'esbuild'], outdir: out, outExtension: { '.js': '.mjs' }
  });
  result = spawnSync(process.execPath, ['--test', ...suites.map(suite => path.join(out, `${suite}.test.mjs`))],
    { stdio: 'inherit' });
} finally {
  await rm(out, { recursive: true, force: true });
}
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);