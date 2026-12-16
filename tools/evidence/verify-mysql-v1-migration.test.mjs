import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyMysqlV1Migration } from './verify-mysql-v1-migration.mjs';
import {
  syntheticEvidenceRoot, syntheticMigrationBundle, writeSyntheticEvidence, writeSyntheticJson
} from '../test-fixtures/mysql-v1-verifier-test-fixtures.mjs';

const script = fileURLToPath(new URL('./verify-mysql-v1-migration.mjs', import.meta.url));
const acceptance = JSON.parse(readFileSync(
  new URL('../../release/contracts/mysql-v1-acceptance.json', import.meta.url), 'utf8'));

test('concrete backup/restore and device migration observations match frozen acceptance', (t) => {
  for (const purpose of ['restore-backup', 'migrate-device']) {
    const bundle = syntheticMigrationBundle(t, purpose);
    const paths = ['manifest.json', join('observations', 'source-before.json'),
      join('observations', 'destination-before.json'), join('observations', 'backup.json'),
      join('observations', 'destination-after.json')];
    const before = paths.map((path) => readFileSync(join(bundle.root, path)));
    const result = verifyMysqlV1Migration(bundle.options);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.deepEqual(result.violations, []);
    assert.deepEqual(result.binding, bundle.binding);
    assert.deepEqual(result.observation, acceptance.backupMigrationExpected);
    assert.equal(result.summary.profileCount, 2);
    assert.equal(result.summary.destinationPasswordProbes, 2);
    assert.equal(result.summary.backupSha256, bundle.manifest.backupArtifact.sha256);
    assert.deepEqual(paths.map((path) => readFileSync(join(bundle.root, path))), before);
    for (const privateValue of ['synthetic-profile-1', 'synthetic_user_1', 'synthetic_schema_1']) {
      assert.equal(JSON.stringify(result).includes(privateValue), false);
    }
  }
});

test('missing/unreadable/partial snapshots and claims of absence without observation fail closed', (t) => {
  for (const mutate of [
    (b) => { b.sourceBefore = null; },
    (b) => { b.destinationBefore = {}; },
    (b) => { b.destinationAfter.privateState.inspection = 'incomplete'; },
    (b) => { delete b.destinationAfter.privateState.queryHistory; },
    (b) => { delete b.destinationAfter.runtimeState.transactions; },
    (b) => { b.destinationAfter.profiles.complete = false; },
    (b) => { b.destinationAfter.settings.complete = false; },
    (b) => { b.destinationAfter.settings.readStatus = 'unreadable'; },
    (b) => { b.destinationAfter.settings.value = null; },
    (b) => { b.destinationAfter.passwordProbes.complete = false; },
    (b) => { delete b.destinationAfter.passwordProbes.aliases; },
    (b) => { b.destinationAfter.passwordProbes.results.pop(); },
    (b) => { b.destinationAfter.passwordProbes.results[0].readStatus = 'error'; },
    (b) => { b.destinationAfter.passwordProbes.results[0].readStatus = 'unknown'; },
    (b) => { b.destinationAfter.privateState.queryHistory = { status: 'absent', count: 1 }; },
    (b) => { b.destinationAfter.runtimeState.results = { status: 'present', count: 0 }; },
    (b) => { b.backup.inventoryComplete = false; },
    (b) => { b.backup.entryCount++; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    const result = verifyMysqlV1Migration(bundle.options);
    assert.equal(result.passed, false);
    assert.equal(result.observation, null);
    assert.equal(result.summary, null);
    assert.ok(result.violations.length > 0);
  }
  const missing = syntheticMigrationBundle(t);
  unlinkSync(join(missing.root, 'observations', 'destination-after.json'));
  assert.match(verifyMysqlV1Migration(missing.options).violations.join(' '), /missing/);
});

test('version-eight system-following settings are observed without admitting unsupported legacy values', (t) => {
  const bundle = syntheticMigrationBundle(t);
  for (const observation of [bundle.sourceBefore, bundle.backup, bundle.destinationAfter]) {
    observation.settings.value.version = 8;
    observation.settings.value.editorTheme = 'system';
  }
  bundle.save();
  assert.equal(verifyMysqlV1Migration(bundle.options).passed, true);
  for (const version of [6, 7, 9]) {
    for (const observation of [bundle.sourceBefore, bundle.backup, bundle.destinationAfter]) {
      observation.settings.value.version = version;
    }
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false, `version ${version}`);
  }
});

test('source seeds and a clean destination baseline prevent vacuous restore success', (t) => {
  for (const mutate of [
    (b) => { b.sourceBefore.profiles.values = []; },
    (b) => { b.sourceBefore.profiles.values.pop(); },
    (b) => { b.sourceBefore.passwordProbes.results[0].readStatus = 'not-found'; },
    (b) => { b.sourceBefore.privateState.workspaceDrafts = { status: 'absent', count: 0 }; },
    (b) => { b.sourceBefore.runtimeState.transactions = { status: 'absent', count: 0 }; },
    (b) => { b.destinationBefore.profiles = structuredClone(b.sourceBefore.profiles); },
    (b) => { b.destinationBefore.settings = structuredClone(b.sourceBefore.settings); },
    (b) => { b.destinationBefore.passwordProbes.results[0].readStatus = 'present'; },
    (b) => { b.destinationBefore.passwordProbes.aliases = ['orphaned-synthetic-alias']; },
    (b) => { b.destinationBefore.privateState.queryHistory = { status: 'present', count: 1 }; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  }
});

test('profiles and settings are compared concretely, not by prefilled restored verdicts', (t) => {
  for (const mutate of [
    (b) => { b.destinationAfter.profiles.values[0].host = 'changed-synthetic.invalid'; },
    (b) => { b.destinationAfter.profiles.values[0].autocommit = true; },
    (b) => { b.destinationAfter.profiles.values.pop(); },
    (b) => { b.destinationAfter.profiles.values[1].id = b.destinationAfter.profiles.values[0].id; },
    (b) => { b.destinationAfter.settings.value.historyEnabled = true; },
    (b) => { b.destinationAfter.settings.value.editorTheme = 'light'; },
    (b) => { b.destinationAfter.settings.value.version = 6; },
    (b) => { b.destinationAfter.settings.value.besidePaneWidth = 801; },
    (b) => { b.backup.profiles.values[0].port = 3307; },
    (b) => { b.backup.settings.value.keywordCase = 'upper'; },
    (b) => { b.backup.settings.readStatus = 'not-found'; b.backup.settings.value = null; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  }
  const bundle = syntheticMigrationBundle(t);
  bundle.destinationAfter.settings.value = Object.fromEntries(
    Object.entries(bundle.destinationAfter.settings.value).reverse());
  bundle.save();
  assert.equal(verifyMysqlV1Migration(bundle.options).passed, true);
});

test('every excluded private/runtime category and destination credential must be explicitly absent', (t) => {
  for (const [group, fields] of [
    ['privateState', ['workspaceDrafts', 'queryHistory', 'documentUriBindings']],
    ['runtimeState', ['results', 'sessions', 'transactions']]
  ]) {
    for (const field of fields) {
      const bundle = syntheticMigrationBundle(t);
      bundle.destinationAfter[group][field] = { status: 'present', count: 1 };
      bundle.save();
      assert.equal(verifyMysqlV1Migration(bundle.options).passed, false, field);
    }
  }
  const bundle = syntheticMigrationBundle(t);
  bundle.destinationAfter.passwordProbes.results[0].readStatus = 'present';
  bundle.save();
  assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  const orphaned = syntheticMigrationBundle(t);
  orphaned.destinationAfter.passwordProbes.aliases.push('orphaned-synthetic-alias');
  orphaned.save();
  assert.match(verifyMysqlV1Migration(orphaned.options).violations.join(' '), /assetStoreInventory/);
});

test('credentials, SQL contents and unexpected observation fields never appear in diagnostics', (t) => {
  const privateValue = 'SYNTHETIC-DO-NOT-DISCLOSE-882299';
  for (const mutate of [
    (b) => { b.destinationAfter.profiles.values[0].password = privateValue; },
    (b) => { b.destinationAfter.passwordProbes.results[0].value = privateValue; },
    (b) => { b.destinationAfter.privateState.workspaceDrafts.sql = privateValue; },
    (b) => { b.destinationAfter.runtimeState.results.rows = [privateValue]; },
    (b) => { b.destinationAfter[privateValue] = true; },
    (b) => { b.backup.create.command = privateValue; },
    (b) => { b.manifest.expected = { workspaceDrafts: 'present' }; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    const result = verifyMysqlV1Migration(bundle.options);
    assert.equal(result.passed, false);
    assert.equal(JSON.stringify(result).includes(privateValue), false);
    assert.equal(result.observation, null);
  }
});

test('source/destination, attempt, artifact and procedure linkage reject stale or mixed observations', (t) => {
  for (const mutate of [
    (b) => { b.destinationAfter.binding.attemptId = 'previous-attempt'; },
    (b) => { b.destinationAfter.binding.repetition = 2; },
    (b) => { b.backup.binding.sourceCommit = 'a'.repeat(40); },
    (b) => { b.backup.binding.productionHapSha256 = 'a'.repeat(64); },
    (b) => { b.destinationAfter.deviceFixture = b.binding.deviceFixture; },
    (b) => { b.destinationAfter.phase = 'source-before'; },
    (b) => { b.destinationAfter.backupArtifactSha256 = 'a'.repeat(64); },
    (b) => { b.backup.artifact.byteLength++; },
    (b) => { b.backup.artifact.artifactId = 'other-artifact'; },
    (b) => { b.backup.sourceDeviceFixture = 'other-source'; },
    (b) => { b.backup.destinationDeviceFixture = b.binding.deviceFixture; },
    (b) => { b.backup.create.procedureId = 'other-backup'; },
    (b) => { b.backup.apply.purpose = 'create-backup'; },
    (b) => { b.backup.apply.deviceFixture = b.binding.deviceFixture; },
    (b) => { b.backup.apply.artifactSha256 = 'a'.repeat(64); },
    (b) => { b.backup.apply.observedExitCode = 1; },
    (b) => { b.backup.create.observedExitCode = null; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  }
});

test('timestamps bind the entire observation sequence to the caller repetition envelope', (t) => {
  for (const mutate of [
    (b) => { b.sourceBefore.observedAtUtc = '2026-09-19T23:59:59.000Z'; },
    (b) => { b.sourceBefore.observedAtUtc = '2026-09-20T00:00:25.000Z'; },
    (b) => { b.destinationBefore.observedAtUtc = '2026-09-20T00:00:45.000Z'; },
    (b) => { b.backup.create.finishedAtUtc = '2026-09-20T00:00:45.000Z'; },
    (b) => { b.backup.apply.finishedAtUtc = b.backup.apply.startedAtUtc; },
    (b) => { b.destinationAfter.observedAtUtc = '2026-09-20T00:00:45.000Z'; },
    (b) => { b.destinationAfter.observedAtUtc = '2026-09-20T00:01:01.000Z'; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  }
});

test('complete archive inventory rejects private roots, traversal, links, aliases and missing prefs', (t) => {
  for (const mutate of [
    (b) => { b.backup.entries[0].path = 'files\\sql-editor-private\\history.json'; },
    (b) => { b.backup.entries[0].path = 'files\\SQL-EDITOR-PRIVATE\\draft.sql'; },
    (b) => { b.backup.entries[0].path = '..\\outside'; },
    (b) => { b.backup.entries[0].path = 'file:stream'; },
    (b) => { b.backup.entries[0].type = 'symlink'; },
    (b) => { b.backup.entries[1].path = b.backup.entries[0].path.toUpperCase(); },
    (b) => { b.backup.profilesEntryPath = 'unobserved.xml'; },
    (b) => { b.backup.settingsEntryPath = b.backup.profilesEntryPath; },
    (b) => { b.backup.privateState.root = 'file://<files>/different-root'; },
    (b) => { b.backup.privateState.workspaceDrafts = { status: 'present', count: 1 }; }
  ]) {
    const bundle = syntheticMigrationBundle(t);
    mutate(bundle);
    bundle.save();
    assert.equal(verifyMysqlV1Migration(bundle.options).passed, false);
  }
});

test('observation bytes, identities and closed input inventory are checked before acceptance', (t) => {
  const digest = syntheticMigrationBundle(t);
  digest.manifest.destinationAfter.sha256 = 'a'.repeat(64);
  writeSyntheticJson(digest.root, 'manifest.json', digest.manifest);
  assert.match(verifyMysqlV1Migration(digest.options).violations.join(' '), /digest/);
  const swapped = syntheticMigrationBundle(t);
  swapped.manifest.destinationAfter.path = swapped.manifest.sourceBefore.path;
  writeSyntheticJson(swapped.root, 'manifest.json', swapped.manifest);
  assert.match(verifyMysqlV1Migration(swapped.options).violations.join(' '), /identity/);
  const extra = syntheticMigrationBundle(t);
  writeSyntheticEvidence(extra.root, 'observations\\unexpected.json', '{}\n');
  assert.match(verifyMysqlV1Migration(extra.options).violations.join(' '), /unreferenced/);
  const malformed = syntheticMigrationBundle(t);
  malformed.manifest.destinationAfter = writeSyntheticEvidence(malformed.root,
    'observations\\destination-after.json', '{"status":"absent","status":"present"}');
  writeSyntheticJson(malformed.root, 'manifest.json', malformed.manifest);
  assert.match(verifyMysqlV1Migration(malformed.options).violations.join(' '), /duplicate/);
  const linked = syntheticMigrationBundle(t);
  const outside = syntheticEvidenceRoot(t);
  renameSync(join(linked.root, 'observations'), join(outside, 'observations'));
  symlinkSync(join(outside, 'observations'), join(linked.root, 'observations'),
    process.platform === 'win32' ? 'junction' : 'dir');
  assert.match(verifyMysqlV1Migration(linked.options).violations.join(' '), /links/);
});

test('migration CLI/default/import paths are offline and do not manufacture observations', (t) => {
  const bundle = syntheticMigrationBundle(t);
  writeSyntheticJson(bundle.root, 'expected.json', bundle.binding);
  const child = spawnSync(process.execPath, [script, '--input', bundle.root, '--manifest',
    'manifest.json', '--expected', 'expected.json'], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.deepEqual(JSON.parse(child.stdout).observation, acceptance.backupMigrationExpected);
  const missing = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).observation, null);
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m=await import(${JSON.stringify(new URL('./verify-mysql-v1-migration.mjs', import.meta.url).href)});` +
    'console.log(typeof m.verifyMysqlV1Migration);'], { cwd: bundle.root, encoding: 'utf8' });
  assert.equal(imported.status, 0);
  assert.equal(imported.stdout.trim(), 'function');
  assert.equal(imported.stderr, '');
});
