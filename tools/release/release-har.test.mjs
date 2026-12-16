import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { run } from './release-har.mjs';
import { inspectReleaseImplementation, runReleaseCli } from './release-cli.mjs';
import { releaseSourceViolation } from './release-policy.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('the legacy HAR operation remains guarded without accessing an adapter', async () => {
  const source = await readFile(new URL('./release-har.mjs', import.meta.url), 'utf8');
  assert.equal(releaseSourceViolation(source, 'harReleaseReady'), null);
  let effects = 0;
  await assert.rejects(run({ root }, () => { effects++; }), /harReleaseReady is required/);
  assert.equal(effects, 0);
});

test('the CLI retires Workbench HAR publication before loading inputs or providers', async () => {
  let effects = 0;
  await assert.rejects(runReleaseCli({
    root, argv: ['release-har', '--input', 'does-not-exist.json']
  }, () => { effects++; }), /belong to OrcaSQL-Workbench\/ArkDB/);
  assert.equal(effects, 0);
  const implementation = await inspectReleaseImplementation();
  assert.equal(implementation.operations.some((item) => item.operation === 'release-har'), false);
});
