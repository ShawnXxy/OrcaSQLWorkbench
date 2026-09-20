import assert from 'node:assert/strict';
import { linkSync, mkdirSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  MYSQL_V1_INPUT_LIMITS, MysqlV1EvidenceInput, evidenceRelativePath,
  readMysqlV1VerificationContract, validateMysqlV1EvidenceBinding, verifyMysqlV1OfflineInput
} from './mysql-v1-evidence-input.mjs';
import {
  syntheticBinding, syntheticEvidenceRoot, writeSyntheticEvidence, writeSyntheticJson
} from './mysql-v1-verifier-test-fixtures.mjs';

test('bounded input verifies byte-exact UTF-8 references and a closed bundle inventory', (t) => {
  const root = syntheticEvidenceRoot(t);
  const ref = writeSyntheticEvidence(root, 'capture\\part.log', 'synthetic \u6d4b\u8bd5\n');
  const input = new MysqlV1EvidenceInput(root);
  assert.equal(input.referenced(ref, 'capture').text, 'synthetic \u6d4b\u8bd5\n');
  input.complete();
});

test('input rejects unsafe portable path aliases before touching their targets', () => {
  for (const path of ['..\\outside', 'a\\..\\b', '.\\file', '\\root', 'C:\\private',
    'C:file', 'file:stream', 'a//b', 'a\\b.', 'a\\b ', 'CON', 'NUL.txt', 'x\nsecret']) {
    assert.throws(() => evidenceRelativePath(path), /input:/, path);
  }
  assert.equal(evidenceRelativePath('capture\\main.1.log'), 'capture/main.1.log');
});

test('input rejects missing, empty, oversized and unreferenced files and directories', (t) => {
  const root = syntheticEvidenceRoot(t);
  writeSyntheticEvidence(root, 'one.txt', 'one\n');
  let input = new MysqlV1EvidenceInput(root);
  assert.throws(() => input.read('missing.txt'), /missing/);
  assert.throws(() => input.complete(), /unreferenced/);
  input.read('one.txt');
  mkdirSync(join(root, 'unexpected'));
  assert.throws(() => input.complete(), /changed/);
  input = new MysqlV1EvidenceInput(root);
  input.read('one.txt');
  assert.throws(() => input.complete(), /unreferenced/);
  writeFileSync(join(root, 'empty.txt'), '');
  assert.throws(() => new MysqlV1EvidenceInput(root), /empty or oversized/);
  truncateSync(join(root, 'empty.txt'), MYSQL_V1_INPUT_LIMITS.fileBytes + 1);
  assert.throws(() => new MysqlV1EvidenceInput(root), /empty or oversized/);
});

test('input rejects modified and stale digests without printing paths or contents', (t) => {
  const root = syntheticEvidenceRoot(t);
  const ref = writeSyntheticEvidence(root, 'capture.txt', 'synthetic-PRIVATE-value\n');
  const input = new MysqlV1EvidenceInput(root);
  assert.throws(() => input.referenced({ ...ref, sha256: 'f'.repeat(64) }, 'capture'),
    /^MysqlV1EvidenceError: capture: content digest or byte length mismatch$/);
  writeFileSync(join(root, 'capture.txt'), 'different\n');
  assert.throws(() => input.read('capture.txt'), /changed before reading/);
});

test('fatal UTF-8 and control checks do not replace or normalize invalid bytes', (t) => {
  for (const [index, bytes] of [
    Buffer.from([0xc3, 0x28]), Buffer.from([0xef, 0xbb, 0xbf, 0x61]),
    Buffer.from('line\rpartial'), Buffer.from('a\u0000b')
  ].entries()) {
    const root = syntheticEvidenceRoot(t);
    writeSyntheticEvidence(root, `bad${index}.txt`, bytes);
    const input = new MysqlV1EvidenceInput(root);
    assert.throws(() => input.read(`bad${index}.txt`), /UTF-8|controls/);
  }
});

test('JSON rejects malformed, duplicate escaped keys and excessive nesting', (t) => {
  for (const text of ['{"a":', '{"a":1,"\\u0061":2}', '{"items":[{"x":1,"x":2}]}',
    '['.repeat(26) + '0' + ']'.repeat(26)]) {
    const root = syntheticEvidenceRoot(t);
    writeSyntheticEvidence(root, 'observation.json', text);
    assert.throws(() => new MysqlV1EvidenceInput(root).json('observation.json', 'observation'),
      /malformed|duplicate|structure exceeds/);
  }
});

test('input rejects hard links and linked directories including its own root', (t) => {
  const root = syntheticEvidenceRoot(t);
  const outside = syntheticEvidenceRoot(t);
  writeSyntheticEvidence(outside, 'outside.txt', 'never-read\n');
  linkSync(join(outside, 'outside.txt'), join(root, 'linked.txt'));
  assert.throws(() => new MysqlV1EvidenceInput(root), /single-link/);
  const linkedRoot = syntheticEvidenceRoot(t);
  symlinkSync(outside, join(linkedRoot, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new MysqlV1EvidenceInput(linkedRoot), /links/);
  assert.throws(() => new MysqlV1EvidenceInput(join(linkedRoot, 'redirect')), /ancestor/);
});

test('binding validates independent source, artifact, procedure and attempt identities', () => {
  for (const scenario of ['logging-pii-audit', 'backup-restore-migration']) {
    assert.deepEqual(validateMysqlV1EvidenceBinding(syntheticBinding(scenario), scenario),
      syntheticBinding(scenario));
  }
  for (const update of [
    { sourceCommit: '0'.repeat(40) }, { productionHapSha256: '0'.repeat(64) },
    { sourceFingerprint: 'private-value' }, { attemptId: 'short' },
    { repetition: 0 }, { startedAtUtc: '2026-02-30T00:00:00.000Z' },
    { finishedAtUtc: '2026-09-19T00:01:00.000Z' }, { extra: true },
    { procedurePurpose: 'run-device-tests' }, { deviceFixture: 'https://synthetic.invalid' }
  ]) {
    assert.throws(() => validateMysqlV1EvidenceBinding(
      { ...syntheticBinding(), ...update }, 'logging-pii-audit'), /binding/);
  }
  const binding = syntheticBinding('backup-restore-migration');
  binding.destinationDeviceFixture = binding.deviceFixture;
  assert.throws(() => validateMysqlV1EvidenceBinding(binding, binding.scenarioId), /distinct/);
});

test('offline wrapper rejects missing/stale binding and never returns captured identifiers', (t) => {
  const root = syntheticEvidenceRoot(t);
  const expectedBinding = syntheticBinding();
  writeSyntheticJson(root, 'manifest.json', {
    binding: { ...expectedBinding, runId: 'untrusted-identifier' }
  });
  const options = { inputRoot: root, manifestPath: 'manifest.json', expectedBinding };
  let invoked = false;
  const result = verifyMysqlV1OfflineInput(options, 'logging-pii-audit', () => { invoked = true; });
  assert.equal(invoked, false);
  assert.equal(result.passed, false);
  assert.deepEqual(result.violations, ['manifest.binding: does not match expected evidence']);
  assert.deepEqual(result.binding, expectedBinding);
  assert.equal(JSON.stringify(result).includes('untrusted-identifier'), false);
  assert.equal(verifyMysqlV1OfflineInput({}, 'logging-pii-audit', () => {}).passed, false);
});

test('unreadable evidence remains a reported failure and never becomes empty evidence', (t) => {
  const root = syntheticEvidenceRoot(t);
  writeSyntheticEvidence(root, 'observed.txt', 'synthetic\n');
  const input = new MysqlV1EvidenceInput(root);
  unlinkSync(join(root, 'observed.txt'));
  assert.throws(() => input.read('observed.txt'), /unreadable/);
});

test('cumulative byte, entry and JSON format budgets are enforced before unbounded reads', (t) => {
  const bytesRoot = syntheticEvidenceRoot(t);
  for (let index = 0; index < 4; index++) {
    const path = join(bytesRoot, `capture-${index}.txt`);
    writeFileSync(path, 'a');
    truncateSync(path, MYSQL_V1_INPUT_LIMITS.fileBytes);
  }
  writeSyntheticEvidence(bytesRoot, 'overflow.txt', 'a');
  assert.throws(() => new MysqlV1EvidenceInput(bytesRoot), /oversized/);
  const entriesRoot = syntheticEvidenceRoot(t);
  for (let index = 0; index <= MYSQL_V1_INPUT_LIMITS.entries; index++) {
    writeSyntheticEvidence(entriesRoot, `entry-${index}.txt`, 'a');
  }
  assert.throws(() => new MysqlV1EvidenceInput(entriesRoot), /too many entries/);
  const jsonRoot = syntheticEvidenceRoot(t);
  writeSyntheticEvidence(jsonRoot, 'large.json', 'a'.repeat(MYSQL_V1_INPUT_LIMITS.jsonBytes + 1));
  assert.throws(() => new MysqlV1EvidenceInput(jsonRoot).json('large.json', 'large'), /format limit/);
});

test('repository contract reads are restricted to the two explicit immutable input locations', () => {
  assert.equal(readMysqlV1VerificationContract('acceptance').engine, 'mysql');
  assert.equal(readMysqlV1VerificationContract('backup-exclusion').allowToBackupRestore, true);
  assert.throws(() => readMysqlV1VerificationContract('..\\credentials'), /unsupported/);
});
