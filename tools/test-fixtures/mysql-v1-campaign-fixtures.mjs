import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMysqlV1EvidenceProjections } from '../evidence/project-mysql-v1-evidence.mjs';
import { computeProductionSourceFingerprintAtCommit } from '../shared/source-fingerprint.mjs';
import { mysqlV1HdcSelectorSha256 } from '../evidence/check-mysql-v1-evidence.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PURPOSE_PORTS = {
  'install-production-hap': 'installProductionHap',
  'install-test-hap': 'installTestHap',
  'launch-application': 'launchApplication',
  'run-device-tests': 'runDeviceTests',
  'capture-logs': 'captureLogs',
  'create-backup': 'createBackup',
  'restore-backup': 'restoreBackup',
  'migrate-device': 'migrateDevice'
};

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function withDistinctInodeReads(t, target, operation) {
  const first = 2n ** 54n;
  const second = first + 1n;
  const descriptors = new Set();
  const original = { lstatSync: fs.lstatSync, openSync: fs.openSync,
    fstatSync: fs.fstatSync, closeSync: fs.closeSync };
  const mocks = [
    t.mock.method(fs, 'lstatSync', (path, options) => {
      const result = original.lstatSync(path, options);
      if (path === target) result.ino = options?.bigint ? first : Number(first);
      return result;
    }),
    t.mock.method(fs, 'openSync', (path, flags, mode) => {
      const fd = original.openSync(path, flags, mode);
      if (path === target) descriptors.add(fd);
      return fd;
    }),
    t.mock.method(fs, 'fstatSync', (fd, options) => {
      const result = original.fstatSync(fd, options);
      if (descriptors.has(fd)) result.ino = options?.bigint ? second : Number(second);
      return result;
    }),
    t.mock.method(fs, 'closeSync', (fd) => {
      descriptors.delete(fd);
      return original.closeSync(fd);
    })
  ];
  syncBuiltinESMExports();
  try {
    return await operation();
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
}

export async function writeFixtureJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function createCampaignFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-campaign-executor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const evidenceRoot = join(root, 'release', 'evidence', 'mysql-v1');
  await mkdir(join(evidenceRoot, 'artifacts'), { recursive: true });
  for (const path of [
    'release/contracts/mysql-v1-acceptance.json',
    'release/contracts/connector-required-cases.json'
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), await readFile(join(ROOT, path)));
  }
  await writeFixtureJson(join(root, 'release', 'config', 'artifact-storage.json'), {
    schemaVersion: 1, approved: true, provider: 'offline-fixture-store',
    authenticationMode: 'none', recordIdPattern: '^[A-Za-z0-9._/-]+$',
    uploadCommand: '& $env:MYSQL_V1_UPLOAD_TOOL $env:MYSQL_V1_ARTIFACT_PATH ' +
      '$env:MYSQL_V1_ARTIFACT_KIND $env:MYSQL_V1_ARTIFACT_ROLE $env:MYSQL_V1_RELEASE_TAG',
    downloadCommand: '& $env:MYSQL_V1_DOWNLOAD_TOOL $env:MYSQL_V1_STORAGE_RECORD_ID ' +
      '$env:MYSQL_V1_DESTINATION_PATH',
    resolveManifestCommand: '& $env:MYSQL_V1_MANIFEST_TOOL $env:MYSQL_V1_RELEASE_TAG ' +
      '$env:MYSQL_V1_ARTIFACT_ROLE',
    manifestLocatorPattern: '^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\\.json$',
    retentionDays: 30, secretNames: [], references: ['offline-fixture-only']
  });
  const source = join(root, 'entry', 'src', 'main', 'ets', 'Fixture.ets');
  await mkdir(dirname(source), { recursive: true });
  await writeFile(source, 'export const fixture: number = 1;\n');
  const git = (args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Offline fixture', GIT_COMMITTER_NAME: 'Offline fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' }
  }).trim();
  git(['init', '--quiet']);
  git(['-c', 'core.autocrlf=false', 'add', '--', 'entry']);
  git(['-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', 'Offline source fixture']);
  const campaign = JSON.parse(await readFile(join(ROOT,
    'release', 'evidence', 'mysql-v1', 'campaign.json'), 'utf8'));
  campaign.status = 'frozen';
  campaign.buildMode = 'release';
  campaign.gitCommit = git(['rev-parse', 'HEAD']);
  campaign.sourceFingerprint = computeProductionSourceFingerprintAtCommit(root, campaign.gitCommit);
  const fixture = { root, evidenceRoot, campaign, source, calls: [] };
  const attestation = await writeReceipt(fixture, 'fixture-approval.txt', 'fixtureStatus=approved\n');
  for (const device of campaign.devices) {
    device.approved = true;
    device.attestation = await writeReceipt(fixture, `${device.fixtureId}-selector.txt`,
      deviceSelectorApprovalFixture(device, 'offline-device-key'));
  }
  for (const server of campaign.servers) {
    server.approved = true;
    server.attestation = attestation;
  }
  campaign.syntheticDatasetApproval.approved = true;
  campaign.syntheticDatasetApproval.attestation = await writeReceipt(fixture, 'dataset.txt', [
    'status=approved',
    `profileCount=${campaign.syntheticDatasetApproval.profileIds.length}`,
    `inventorySha256=${campaign.syntheticDatasetApproval.inventorySha256}`,
    'approvalSource=offline-fixture-only',
    'approvalDate=2026-08-30'
  ].join('\n') + '\n');
  campaign.artifacts = {};
  for (const [key, role, fileName, hash] of [
    ['har', 'har', 'fixture.har', 'a'], ['hap', 'hap', 'fixture.hap', 'b'],
    ['testHap', 'test-hap', 'fixture-test.hap', 'c']
  ]) {
    const artifact = { role, fileName, byteLength: 100, sha256: hash.repeat(64),
      storageRecordId: `offline/${role}` };
    artifact.attestation = await writeReceipt(fixture, `${role}.txt`,
      Object.entries(artifact).map(([name, value]) => `${name}=${value}`).join('\n') + '\n');
    campaign.artifacts[key] = artifact;
  }
  for (const procedure of campaign.procedures) {
    procedure.approved = true;
    procedure.command = `& $env:MYSQL_V1_OFFLINE_FIXTURE ${procedure.purpose}`;
    procedure.references = ['offline-fixture-only'];
  }
  await mkdir(join(root, 'docs', 'server-metrics'), { recursive: true });
  await writeFile(join(root, 'docs', 'server-metrics', 'evidence.md'), '# Offline metrics fixture\n');
  await writeFile(join(root, 'docs', 'roadmap.md'), '# Offline roadmap fixture\n');
  await saveCampaignFixture(fixture);
  return fixture;
}

export async function saveCampaignFixture(fixture) {
  await writeFixtureJson(join(fixture.evidenceRoot, 'campaign.json'), fixture.campaign);
  await writeMysqlV1EvidenceProjections(fixture.campaign, fixture.root);
}

export function deviceSelectorApprovalFixture(device, selector, toolSha256 = sha256('offline tool fixture')) {
  return [
    'format=mysql-v1-hdc-install-approval-v2',
    'status=approved',
    `fixtureId=${device.fixtureId}`,
    `deviceType=${device.deviceType}`,
    `apiLevel=${device.apiLevel}`,
    `hdcTargetSha256=${mysqlV1HdcSelectorSha256(device.fixtureId, selector)}`,
    `hdcToolSha256=${toolSha256}`,
    'approvalSource=offline-device-review',
    'approvalDate=2026-08-30'
  ].join('\n') + '\n';
}

export async function completeFunctionalFixture(fixture) {
  const acceptance = JSON.parse(await readFile(
    join(fixture.root, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
  const evidence = await writeReceipt(fixture, 'earlier-offline-functional-fixture.txt',
    'syntheticFixtureOnly=true\n');
  for (const row of fixture.campaign.runs) {
    if (!row.releaseBlocking || row.scenarioId === 'logging-pii-audit') continue;
    const policy = acceptance.requiredProcedurePurposesByScenario[row.scenarioId];
    row.procedureIds = [...policy.allOf, ...policy.oneOf.slice(0, 1)].map((purpose) =>
      fixture.campaign.procedures.find((procedure) => procedure.purpose === purpose).procedureId);
    row.procedureResults = row.procedureIds.map((procedureId) => ({
      procedureId, observedExitCode: 0,
      startedAtUtc: '2026-08-30T00:00:00.000Z', finishedAtUtc: '2026-08-30T00:00:01.000Z'
    }));
    row.verdict = 'pass';
    row.blockedReason = '';
    row.observed = 'Earlier synthetic functional fixture.';
    row.evidence = [evidence];
    if (row.connectorCase) {
      row.connectorCase.observation = { result: row.connectorCase.expectedOutcome };
    }
    if (row.backupMigrationCase) {
      row.backupMigrationCase.observation = structuredClone(acceptance.backupMigrationExpected);
    }
  }
  fixture.campaign.status = 'functional-executed';
  await saveCampaignFixture(fixture);
}

export async function writeReceipt(fixture, name, value) {
  const path = `artifacts/${name}`;
  const bytes = Buffer.from(typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  await mkdir(dirname(join(fixture.evidenceRoot, path)), { recursive: true });
  await writeFile(join(fixture.evidenceRoot, path), bytes);
  return { path, sha256: sha256(bytes) };
}

export function fixturePorts(fixture, mutate = () => {}) {
  const ports = {};
  for (const procedure of fixture.campaign.procedures) {
    // One alternative must be deliberately selected for a migration run.
    if (procedure.purpose === 'migrate-device') continue;
    ports[PURPOSE_PORTS[procedure.purpose]] = {
      procedureId: procedure.procedureId,
      commandSha256: sha256(procedure.command),
      invoke: async (request, context) => {
        fixture.calls.push(request);
        const finishedAtUtc = new Date().toISOString();
        const receipt = {
          schemaVersion: 1,
          binding: { ...request.binding, finishedAtUtc },
          procedureWindow: { startedAtUtc: request.operationStartedAtUtc, finishedAtUtc },
          sourceCaseId: request.sourceCaseId,
          serverFixture: request.serverFixture,
          inputSha256: request.inputSha256,
          procedureCommandSha256: request.procedureCommandSha256,
          deviceApproval: structuredClone(request.deviceApproval),
          artifactIdentity: request.artifactIdentity,
          evidenceKind: request.measurement ? 'physical-scenario' : 'procedure',
          observedExitCode: 0,
          assertions: request.assertionIds.map((id) => ({ id, passed: true })),
          connectorObservation: request.measurement && request.observationKind === 'connector'
            ? { result: request.expectedOutcome, serverProduct: 'MySQL', serverVersion: '8.4.x',
              tlsActive: request.sslMode !== 'disabled', authMarker: 'fixture-auth',
              observedAtUtc: finishedAtUtc }
            : null
        };
        const additions = await mutate(receipt, request, context);
        return { ...additions, receipt: await writeReceipt(fixture,
          `${request.binding.attemptId}/${fixture.calls.length}.json`, receipt) };
      }
    };
  }
  return ports;
}
