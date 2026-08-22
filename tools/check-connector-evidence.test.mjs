import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectorEvidenceViolations } from './check-connector-evidence.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const runtimeRoot = join(repoRoot, 'tools', '.tmp-check-connector-evidence');
const evidenceRoot = join(repoRoot, 'docs', 'connector', 'evidence');
const matrixPath = join(evidenceRoot, 'live-compatibility-matrix.json');
const matrixCaseIds = [
  'tls-system-ca-fast-auth',
  'tls-private-ca-verify-ca',
  'tls-private-ca-verify-identity',
  'tls-private-ca-full-auth',
  'mysql57-native-tls',
  'tls-mtls-client-cert',
  'tls12-only',
  'tls13-only',
  'tls-hostname-mismatch',
  'tls-required-no-tls',
  'tls-untrusted-private-ca',
  'tls-mtls-missing-client-cert',
  'tls-unsupported-version',
  'tls-picker-uri-restart',
  'rsa-full-auth-plaintext',
  'mariadb-handshake',
  'mariadb-tls',
  'mariadb-metadata',
  'mariadb-query-transaction',
  'mariadb-cancel',
  'mariadb-session-reuse',
  'cancel-before-completion',
  'cancel-after-completion',
  'cancel-during-drain',
  'cancel-reuse-after-1317',
  'cancel-timeout-classification',
  'cancel-user-stop-classification',
  'cancel-standalone-sleep',
  'cancel-delayed-predicate'
];
const blockedReason = 'Physical API-24 device and operator-verified isolated server configuration are not available.';

test('accepts a complete sanitized campaign', async (t) => {
  const fixture = await createArtifactFixture(t, 'accepts');
  const valid = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  assert.deepEqual(await connectorEvidenceViolations(valid, fixture.root), []);
});

test('accepts the sanitized observation fields reserved for later tasks', async (t) => {
  const fixture = await createArtifactFixture(t, 'future-observation-fields');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  Object.assign(value.cases[0].observation, {
    observedAtUtc: '2025-01-15T12:34:56Z',
    authMarker: 'caching_sha2_password',
    statementOutcome: 'rows-returned',
    cancellationOutcome: 'cancelled-by-user',
    synchronizationState: 'drained',
    sessionReuseResult: 'reused',
    metadataKinds: ['columns', 'warnings'],
    transactionState: 'autocommit'
  });
  assert.deepEqual(await connectorEvidenceViolations(value, fixture.root), []);
});

test('rejects duplicate case ids', async (t) => {
  const fixture = await createArtifactFixture(t, 'duplicate-case');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases.push(structuredClone(value.cases[0]));
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /duplicate caseId/);
});

test('rejects pass without evidence', async (t) => {
  const fixture = await createArtifactFixture(t, 'missing-evidence');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases[0].evidence = [];
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /pass requires evidence/);
});

test('rejects unknown top-level properties', async (t) => {
  const fixture = await createArtifactFixture(t, 'unknown-top-level');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.extra = 'nope';
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /unexpected property extra/);
});

test('rejects sensitive fields at any depth', async (t) => {
  const fixture = await createArtifactFixture(t, 'forbidden-key');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases[0].observation.transport = { host: 'database.internal' };
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /forbidden field host/);
});

test('rejects unknown nested case properties that hide observation or evidence', async () => {
  const value = createBlockedCampaign();
  value.cases[0].details = {
    observation: {
      result: 'failure'
    },
    evidence: [{
      path: 'artifacts/not-allowed.txt',
      sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    }]
  };
  assert.match((await connectorEvidenceViolations(value, evidenceRoot)).join('\n'),
    /unexpected property details/);
});

test('rejects renamed sensitive fields such as schemaName', async (t) => {
  const fixture = await createArtifactFixture(t, 'renamed-sensitive-field');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases[0].schemaName = 'db1';
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
    /unexpected property schemaName/);
});

test('rejects unknown observation properties', async (t) => {
  const fixture = await createArtifactFixture(t, 'unknown-observation-property');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases[0].observation.notes = 'not allowed';
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
    /unexpected property notes/);
});

test('rejects unknown evidence entry properties', async (t) => {
  const fixture = await createArtifactFixture(t, 'unknown-evidence-property');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.cases[0].evidence[0].label = 'not allowed';
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
    /unexpected property label/);
});

test('accepts a fully blocked matrix placeholder with zero commit', async () => {
  const value = createBlockedCampaign();
  assert.deepEqual(await connectorEvidenceViolations(value, evidenceRoot), []);
});

test('rejects blocked rows without the exact scaffolding shape', async () => {
  const missingReason = createBlockedCampaign();
  delete missingReason.cases[0].blockedReason;
  assert.match((await connectorEvidenceViolations(missingReason, evidenceRoot)).join('\n'), /blockedReason/);

  const withObservation = createBlockedCampaign();
  withObservation.cases[0].observation = { result: 'failure' };
  assert.match((await connectorEvidenceViolations(withObservation, evidenceRoot)).join('\n'), /blocked cases must not include observation/);

  const withEvidence = createBlockedCampaign();
  withEvidence.cases[0].evidence = [{
    path: 'artifacts/not-allowed.txt',
    sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  }];
  assert.match((await connectorEvidenceViolations(withEvidence, evidenceRoot)).join('\n'), /blocked cases must not include evidence/);
});

test('rejects a zero commit when any row is executed', async (t) => {
  const fixture = await createArtifactFixture(t, 'zero-commit');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  value.gitCommit = '0000000000000000000000000000000000000000';
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /zero gitCommit/);
});

test('rejects artifact paths outside the artifacts directory', async (t) => {
  const fixture = await createArtifactFixture(t, 'outside-artifacts');
  const value = createExecutedCampaign('artifacts\\..\\..\\outside.txt', fixture.sha256);
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /under docs\/connector\/evidence\/artifacts/);
});

test('rejects artifact digest mismatches', async (t) => {
  const fixture = await createArtifactFixture(t, 'digest-mismatch');
  const value = createExecutedCampaign(fixture.relativePath,
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'), /sha256 mismatch/);
});

test('rejects URI and PEM strings at any depth', async (t) => {
  const fixture = await createArtifactFixture(t, 'string-scan');
  const withUri = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  withUri.cases[0].observation.authMarker =
    'Connection failed for mysql://operator@example.invalid/db';
  assert.match((await connectorEvidenceViolations(withUri, fixture.root)).join('\n'), /URI with a scheme/);

  const withPem = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  withPem.cases[0].observation.authMarker = '-----BEGIN CERTIFICATE-----';
  assert.match((await connectorEvidenceViolations(withPem, fixture.root)).join('\n'), /PEM header/);

  const withProseLabel = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  withProseLabel.cases[0].observation.errorKind = 'Error: connection refused';
  assert.deepEqual(await connectorEvidenceViolations(withProseLabel, fixture.root), []);
});

test('rejects missing and empty fixture identifiers', async (t) => {
  const fixture = await createArtifactFixture(t, 'fixture-identifiers');
  for (const field of ['deviceFixture', 'serverFixture']) {
    const missing = createExecutedCampaign(fixture.relativePath, fixture.sha256);
    delete missing.cases[0][field];
    assert.match((await connectorEvidenceViolations(missing, fixture.root)).join('\n'),
      new RegExp(`${field} must be non-empty`));

    const empty = createExecutedCampaign(fixture.relativePath, fixture.sha256);
    empty.cases[0][field] = '  ';
    assert.match((await connectorEvidenceViolations(empty, fixture.root)).join('\n'),
      new RegExp(`${field} must be non-empty`));
  }
});

test('enforces pass and fail verdict semantics in both mismatch directions', async (t) => {
  const fixture = await createArtifactFixture(t, 'verdict-semantics');

  const successExpectedFailureObserved = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  successExpectedFailureObserved.cases[0].observation.result = 'failure';
  assert.match((await connectorEvidenceViolations(
    successExpectedFailureObserved, fixture.root)).join('\n'), /pass requires observation.result to equal expectedOutcome/);

  const failureExpectedSuccessObserved = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  failureExpectedSuccessObserved.cases[0].expectedOutcome = 'failure';
  assert.match((await connectorEvidenceViolations(
    failureExpectedSuccessObserved, fixture.root)).join('\n'), /pass requires observation.result to equal expectedOutcome/);

  const matchingSuccessMarkedFail = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  matchingSuccessMarkedFail.cases[0].verdict = 'fail';
  assert.match((await connectorEvidenceViolations(
    matchingSuccessMarkedFail, fixture.root)).join('\n'), /fail requires observation.result to differ from expectedOutcome/);

  const matchingFailureMarkedFail = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  matchingFailureMarkedFail.cases[0].expectedOutcome = 'failure';
  matchingFailureMarkedFail.cases[0].observation.result = 'failure';
  matchingFailureMarkedFail.cases[0].verdict = 'fail';
  assert.match((await connectorEvidenceViolations(
    matchingFailureMarkedFail, fixture.root)).join('\n'), /fail requires observation.result to differ from expectedOutcome/);
});

test('accepts an expected negative result as pass and an unexpected result as fail', async (t) => {
  const fixture = await createArtifactFixture(t, 'negative-verdicts');
  const expectedFailure = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  expectedFailure.cases[0].expectedOutcome = 'failure';
  expectedFailure.cases[0].observation.result = 'failure';
  assert.deepEqual(await connectorEvidenceViolations(expectedFailure, fixture.root), []);

  const unexpectedFailure = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  unexpectedFailure.cases[0].observation.result = 'failure';
  unexpectedFailure.cases[0].verdict = 'fail';
  assert.deepEqual(await connectorEvidenceViolations(unexpectedFailure, fixture.root), []);
});

test('requires the raw normalized artifact path to start with artifacts/', async (t) => {
  const fixture = await createArtifactFixture(t, 'path-prefix');
  const spellings = [
    'other/../artifacts/tls-system-ca-fast-auth.txt',
    'C:\\evidence.txt',
    '\\\\server\\share\\evidence.txt',
    '\\artifacts\\evidence.txt',
    '/artifacts/evidence.txt'
  ];
  for (const path of spellings) {
    const value = createExecutedCampaign(path, fixture.sha256);
    assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
      /artifact path must start with artifacts\//);
  }
});

test('accepts Windows separators after path normalization', async (t) => {
  const fixture = await createArtifactFixture(t, 'windows-separators');
  const value = createExecutedCampaign(
    fixture.relativePath.replaceAll('/', '\\'),
    fixture.sha256);
  assert.deepEqual(await connectorEvidenceViolations(value, fixture.root), []);
});

test('rejects missing artifacts and directories', async (t) => {
  const fixture = await createArtifactFixture(t, 'artifact-kinds');
  const missing = createExecutedCampaign('artifacts/missing.txt', fixture.sha256);
  assert.match((await connectorEvidenceViolations(missing, fixture.root)).join('\n'),
    /artifact does not exist/);

  await mkdir(join(fixture.root, 'artifacts', 'directory'));
  const directory = createExecutedCampaign('artifacts/directory', fixture.sha256);
  assert.match((await connectorEvidenceViolations(directory, fixture.root)).join('\n'),
    /artifact must be a file/);
});

test('rejects linked artifact paths and canonical escapes', async (t) => {
  const fixture = await createArtifactFixture(t, 'link-containment');
  const outside = join(runtimeRoot, 'link-containment', 'outside');
  await mkdir(outside, { recursive: true });
  const content = 'outside fixture\n';
  await writeFile(join(outside, 'outside.txt'), content, 'utf8');
  try {
    await symlink(outside, join(fixture.root, 'artifacts', 'linked'), 'junction');
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOTSUP') {
      t.skip(`junction creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  const value = createExecutedCampaign(
    'artifacts/linked/outside.txt',
    createHash('sha256').update(content, 'utf8').digest('hex'));
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
    /artifact path must not contain symbolic links or junctions|canonical artifact path must stay under/);
});

test('rejects sensitive markers in artifact text before accepting its digest', async (t) => {
  const fixture = await createArtifactFixture(t, 'artifact-sensitive-label',
    'result=failed\npassword=synthetic-secret\n');
  const value = createExecutedCampaign(fixture.relativePath, fixture.sha256);
  assert.match((await connectorEvidenceViolations(value, fixture.root)).join('\n'),
    /artifact text must not contain forbidden label password/);
});

test('rejects embedded scheme URIs and PEM headers in artifact text', async (t) => {
  const withUri = await createArtifactFixture(t, 'artifact-uri',
    'Connection failed for mysql://operator@example.invalid/db\n');
  assert.match((await connectorEvidenceViolations(
    createExecutedCampaign(withUri.relativePath, withUri.sha256), withUri.root)).join('\n'),
  /URI with a scheme/);

  const withPem = await createArtifactFixture(t, 'artifact-pem',
    '-----BEGIN CERTIFICATE-----\nredacted\n');
  assert.match((await connectorEvidenceViolations(
    createExecutedCampaign(withPem.relativePath, withPem.sha256), withPem.root)).join('\n'),
  /PEM header/);
});

test('rejects invalid UTF-8 and binary control characters in artifacts', async (t) => {
  const invalidUtf8 = await createArtifactFixture(t, 'artifact-invalid-utf8',
    Buffer.from([0xc3, 0x28]));
  assert.match((await connectorEvidenceViolations(
    createExecutedCampaign(invalidUtf8.relativePath, invalidUtf8.sha256), invalidUtf8.root)).join('\n'),
  /artifact must contain valid UTF-8 text/);

  const binaryControls = await createArtifactFixture(t, 'artifact-binary-controls',
    Buffer.from([0x74, 0x65, 0x78, 0x74, 0x00]));
  assert.match((await connectorEvidenceViolations(
    createExecutedCampaign(binaryControls.relativePath, binaryControls.sha256), binaryControls.root)).join('\n'),
  /artifact must contain UTF-8 text without binary control characters/);
});

test('repository matrix stays fully blocked and complete', async () => {
  const matrix = JSON.parse(await readFile(matrixPath, 'utf8'));
  assert.deepEqual(await connectorEvidenceViolations(matrix, evidenceRoot), []);
  assert.deepEqual(matrix.cases.map((value) => value.caseId), matrixCaseIds);
  assert.ok(matrix.cases.every((value) =>
    value.verdict === 'blocked' &&
    value.blockedReason === blockedReason &&
    value.deviceFixture === 'api24-device-pending'));
});

test('cli resolves the repository matrix without depending on cwd', () => {
  const result = spawnSync(process.execPath, [join(repoRoot, 'tools', 'check-connector-evidence.mjs')], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Connector evidence passed\./);
});

function createExecutedCampaign(relativePath, sha256) {
  return {
    schemaVersion: 1,
    campaignId: 'mysql-tls-api24-001',
    gitCommit: '0123456789abcdef0123456789abcdef01234567',
    buildMode: 'debug',
    sdkVersion: '6.1.1(24)',
    apiLevel: 24,
    cases: [{
      caseId: 'tls-system-ca-fast-auth',
      requirements: ['C4', 'C10'],
      deviceFixture: 'tablet-api24-a',
      serverFixture: 'mysql8-system-ca-fast',
      sslMode: 'verify_identity',
      expectedOutcome: 'success',
      observation: {
        result: 'success',
        serverProduct: 'MySQL',
        serverVersion: '8.x',
        tlsActive: true,
        errorKind: '',
        errorCode: 0
      },
      verdict: 'pass',
      evidence: [{
        path: relativePath,
        sha256
      }]
    }]
  };
}

function createBlockedCampaign() {
  return {
    schemaVersion: 1,
    campaignId: 'mysql-tls-api24-001',
    gitCommit: '0000000000000000000000000000000000000000',
    buildMode: 'debug',
    sdkVersion: '6.1.1(24)',
    apiLevel: 24,
    cases: [{
      caseId: 'tls-system-ca-fast-auth',
      requirements: ['C4', 'C10'],
      deviceFixture: 'api24-device-pending',
      serverFixture: 'mysql8-system-ca-fast',
      sslMode: 'verify_identity',
      expectedOutcome: 'success',
      verdict: 'blocked',
      blockedReason
    }]
  };
}

async function createArtifactFixture(t, name, content = `fixture ${name}\n`) {
  const root = join(runtimeRoot, name, 'docs', 'connector', 'evidence');
  const artifacts = join(root, 'artifacts');
  await rm(join(runtimeRoot, name), { recursive: true, force: true });
  await mkdir(artifacts, { recursive: true });
  const relativePath = 'artifacts/tls-system-ca-fast-auth.txt';
  const absolutePath = join(root, 'artifacts', 'tls-system-ca-fast-auth.txt');
  await writeFile(absolutePath, content);
  t.after(async () => {
    await rm(join(runtimeRoot, name), { recursive: true, force: true });
  });
  return {
    root,
    relativePath,
    sha256: createHash('sha256').update(content).digest('hex')
  };
}
