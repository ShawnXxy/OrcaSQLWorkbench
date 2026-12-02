import assert from 'node:assert/strict';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkArkDbDriver } from './check-arkdb-driver.mjs';
import { sha256 } from '../shared/release-io.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('verifies the actual distributed bytecode HAR without local driver sources', async () => {
  const pin = await checkArkDbDriver();
  assert.equal(pin.packageName, '@arkdb/mysql');
  assert.equal(pin.version, '1.1.0');
});

test('rejects a changed HAR before archive inspection', async (t) => {
  const root = await fixture(t);
  await appendFile(join(root, 'libs', 'arkdb-mysql-1.1.0.har'), 'changed');
  await assert.rejects(checkArkDbDriver(root), /size or SHA-256/);
});

test('rejects fallback to a local source driver or unpinned version', async (t) => {
  const root = await fixture(t);
  for (const source of ['file:../orcasql_core', '^1.0.2']) {
    await writeFile(join(root, 'entry', 'oh-package.json5'),
      JSON.stringify({ dependencies: { '@arkdb/mysql': source } }));
    await assert.rejects(checkArkDbDriver(root), /must consume the pinned ArkDB HAR/);
  }
});

test('a matching checksum cannot turn an invalid archive into a driver', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'release', 'config', 'arkdb-driver.json');
  const pin = JSON.parse(await readFile(path, 'utf8'));
  const bytes = Buffer.from('not a bytecode HAR');
  await writeFile(join(root, 'libs', 'arkdb-mysql-1.1.0.har'), bytes);
  await writeFile(path, JSON.stringify({ ...pin, byteLength: bytes.length, sha256: sha256(bytes) }));
  await assert.rejects(checkArkDbDriver(root));
});

test('rejects a source HAR registered alongside the consuming app', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'build-profile.json5'), JSON.stringify({
    modules: [{ name: 'entry', srcPath: './entry' }, { name: 'orcasql_core', srcPath: './orcasql_core' }]
  }));
  await assert.rejects(checkArkDbDriver(root), /build only entry/);
});

test('rejects mixed release identities and duplicate pin keys', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'release', 'config', 'arkdb-driver.json');
  const original = await readFile(path, 'utf8');
  const pin = JSON.parse(original);
  for (const changed of [
    { ...pin, version: '1.0.3' },
    { ...pin, downloadUrl: 'https://example.invalid/driver.har' },
    { ...pin, sha256: '0'.repeat(64) },
    { ...pin, sourceCommit: null },
    { ...pin, byteLength: 0 }
  ]) {
    await writeFile(path, JSON.stringify(changed));
    await assert.rejects(checkArkDbDriver(root));
  }
  await writeFile(path, original.replace('"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1'));
  await assert.rejects(checkArkDbDriver(root), /duplicate/i);
});

test('rejects a changed PostgreSQL HAR or missing PostgreSQL pin when declared', async (t) => {
  const root = await fixture(t);
  await appendFile(join(root, 'libs', 'arkdb-postgres-1.0.0-local.har'), 'changed');
  await assert.rejects(checkArkDbDriver(root), /size or SHA-256/);

  const rootNoPin = await fixture(t);
  await rm(join(rootNoPin, 'release', 'config', 'arkdb-postgres-driver.json'));
  await assert.rejects(checkArkDbDriver(rootNoPin), /PostgreSQL dependency requires a matching pin/);
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-arkdb-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of [
    'libs/arkdb-mysql-1.1.0.har', 'release/config/arkdb-driver.json',
    'libs/arkdb-postgres-1.0.0-local.har', 'release/config/arkdb-postgres-driver.json',
    'entry/oh-package.json5', 'build-profile.json5'
  ]) {
    const target = join(root, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(ROOT, ...path.split('/')), target);
  }
  return root;
}
