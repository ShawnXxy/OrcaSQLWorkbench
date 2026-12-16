import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { certificationViolations, deliveryReadiness } from '../release/delivery-readiness.mjs';
import { deviceSelectorApprovalFixture } from '../test-fixtures/mysql-v1-campaign-fixtures.mjs';
import {
  artifactDownloadRequestViolations,
  artifactUploadKindViolations,
  artifactUploadResultViolations,
  manifestResolutionResultViolations,
  mysqlV1HdcSelectorSha256,
  mysqlV1EvidenceViolations,
  storedArtifactManifestViolations
} from './check-mysql-v1-evidence.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const evidenceRoot = join(repoRoot, 'release', 'evidence', 'mysql-v1');
const campaignPath = join(evidenceRoot, 'campaign.json');
const campaignTemplate = JSON.parse(await readFile(campaignPath, 'utf8'));
const acceptanceTemplate = JSON.parse(await readFile(
  join(repoRoot, 'release', 'contracts', 'mysql-v1-acceptance.json'),
  'utf8'
));
const requiredCasesPath = join(repoRoot, 'release', 'contracts', 'connector-required-cases.json');
const checkerPath = join(repoRoot, 'tools', 'evidence/check-mysql-v1-evidence.mjs');

test('approved devices require fixture-bound reviewed selector evidence, not generic attestation text', async (t) => {
  const fixture = await createFrozenFixture(t, 'device-selector-approval');
  const device = fixture.campaign.devices.find((value) => value.approved);
  const original = deviceSelectorApprovalFixture(device, 'offline-device-key');
  assert.deepEqual(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot), []);
  const invalid = [
    'fixtureStatus=approved\n',
    original.replace('status=approved', 'status=pending'),
    original.replace(`fixtureId=${device.fixtureId}`, 'fixtureId=foreign-device'),
    original.replace(`deviceType=${device.deviceType}`, 'deviceType=foreign'),
    original.replace('apiLevel=24', 'apiLevel=23'),
    original.replace(/hdcTargetSha256=[^\n]+/, `hdcTargetSha256=${'0'.repeat(64)}`),
    original.replace(/hdcTargetSha256=[^\n]+/, 'hdcTargetSha256=invalid'),
    original.replace(/hdcToolSha256=[^\n]+\n/, ''),
    original.replace(/hdcToolSha256=[^\n]+/, `hdcToolSha256=${'0'.repeat(64)}`),
    original.replace(/hdcToolSha256=[^\n]+/, 'hdcToolSha256=invalid'),
    original.replace(/hdcToolSha256=[^\n]+/, `hdcToolSha256=${'F'.repeat(64)}`),
    original.replace('format=mysql-v1-hdc-install-approval-v2', 'format=mysql-v1-hdc-selector-approval-v1')
      .replace(/hdcToolSha256=[^\n]+\n/, ''),
    original.replace('approvalSource=offline-device-review', 'approvalSource='),
    original.replace('approvalDate=2026-08-30', 'approvalDate=2026-02-30'),
    original + 'unreviewedField=extra\n'
  ];
  for (const [index, text] of invalid.entries()) {
    device.attestation = await writeArtifact(fixture.evidenceRoot,
      `artifacts/invalid-device-selector-${index}.txt`, text);
    assert.match(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /device selector approval/i);
  }
});

test('canonical device approvals reject outside hard-link aliases', async (t) => {
  const fixture = await createFrozenFixture(t, 'single-link-device-approval');
  const device = fixture.campaign.devices.find((value) => value.approved);
  const path = join(fixture.evidenceRoot, device.attestation.path);
  const alias = join(fixture.root, 'outside-device-approval.txt');
  await link(path, alias);
  const violations = mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot);
  assert.match(violations.join('\n'), /devices\[\d+\]\.attestation:.*single-link/);
  await rm(alias);
  assert.deepEqual(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot), []);
});

test('canonical attestation reads enforce the campaign artifact byte bound', async (t) => {
  const fixture = await createFrozenFixture(t, 'bounded-device-approval');
  const device = fixture.campaign.devices.find((value) => value.approved);
  const text = deviceSelectorApprovalFixture(device, 'offline-device-key');
  const bytes = Buffer.from(text + ' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(text) + 1));
  device.attestation = await writeArtifact(fixture.evidenceRoot, 'artifacts/oversized-device.txt', bytes);
  assert.match(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /devices\[\d+\]\.attestation:.*bounded/);
});

test('canonical artifact byte custody preserves existing text decoding and the exact size boundary', async (t) => {
  const fixture = await createFrozenFixture(t, 'artifact-byte-boundary');
  const run = fixture.campaign.runs.find((value) => value.verdict === 'pass');
  for (const bytes of [Buffer.alloc(0), Buffer.from('\uFEFFstatus=pass\r\n'), Buffer.alloc(4 * 1024 * 1024, 0x5a)]) {
    run.evidence[0] = await writeArtifact(fixture.evidenceRoot, 'artifacts/byte-boundary.txt', bytes);
    assert.deepEqual(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot), []);
  }
  run.evidence[0] = await writeArtifact(fixture.evidenceRoot,
    'artifacts/byte-boundary.txt', Buffer.alloc(4 * 1024 * 1024 + 1, 0x5a));
  assert.match(mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'), /bounded/);
});

test('selector digests are exact, domain-separated and fixture-scoped without returning private inputs', () => {
  const selector = 'offline-selector-a';
  const digest = mysqlV1HdcSelectorSha256('fixture-a', selector);
  const expected = createHash('sha256').update(
    'orcasql-mysql-v1-hdc-selector-v1\0fixture-a\0offline-selector-a', 'utf8').digest('hex');
  assert.equal(digest, expected);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, mysqlV1HdcSelectorSha256('fixture-b', selector));
  assert.notEqual(digest, mysqlV1HdcSelectorSha256('fixture-a', selector.toUpperCase()));
  for (const value of ['', 'any', 'ALL', 'not allowed', 'private\nselector']) {
    assert.throws(() => mysqlV1HdcSelectorSha256('fixture-a', value), (error) => {
      assert.equal(error.message, 'A canonical fixture ID and exact single-device HDC selector are required.');
      return true;
    });
  }
});

test('canonical evidence and projection CLIs reject duplicate decoded campaign fields', async (t) => {
  const fixture = await createFrozenFixture(t, 'duplicate-campaign-json');
  await writeCliCampaign(fixture, fixture.campaign);
  const path = join(fixture.evidenceRoot, 'campaign.json');
  const original = await readFile(path, 'utf8');
  assert.ok(original.includes('"schemaVersion": 1'));
  const valid = runChecker(fixture.root, []);
  assert.equal(valid.status, 0, valid.stderr);
  const projectionTool = join(repoRoot, 'tools', 'evidence/project-mysql-v1-evidence.mjs');
  for (const replacement of ['"schemaVersion": 0, "schemaVersion": 1',
    '"schemaVersion": 0, "\\u0073chemaVersion": 1']) {
    await writeFile(path, original.replace('"schemaVersion": 1', replacement));
    const result = runChecker(fixture.root, []);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate JSON field/);
    const projection = spawnSync(process.execPath, [projectionTool, '--root', fixture.root, '--dry-run'],
      { encoding: 'utf8', windowsHide: true });
    assert.equal(projection.status, 1);
    assert.match(projection.stderr, /duplicate JSON field/);
  }
});

test('evidence and projection CLIs never fall back to a campaign under docs', async (t) => {
  const fixture = await createFrozenFixture(t, 'obsolete-campaign');
  await writeCliCampaign(fixture, fixture.campaign);
  const previous = join(fixture.root, 'docs', 'release', 'mysql-v1-evidence', 'campaign.json');
  await mkdir(dirname(previous), { recursive: true });
  await rename(join(fixture.evidenceRoot, 'campaign.json'), previous);
  const checker = runChecker(fixture.root, []);
  assert.equal(checker.status, 1);
  assert.match(checker.stderr, /campaign:/);
  const projection = spawnSync(process.execPath, [
    join(repoRoot, 'tools', 'evidence/project-mysql-v1-evidence.mjs'), '--root', fixture.root, '--dry-run'
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(projection.status, 1);
  assert.match(projection.stderr, /ENOENT|does not exist|missing/);
});

test('canonical JSON contracts reject symbolic and hard-link aliases', async (t) => {
  for (const [path, label] of [
    ['release/contracts/mysql-v1-acceptance.json', 'acceptance contract'],
    ['release/contracts/connector-required-cases.json', 'required connector cases'],
    ['release/config/artifact-storage.json', 'artifact storage contract'],
    ['release/config/release-prerequisites.json', 'release prerequisites']
  ]) {
    for (const kind of ['symbolic', 'hard', 'parent']) {
      await t.test(`${label}:${kind}`, async (subtest) => {
        const fixture = await createFrozenFixture(subtest, 'linked-json-contract');
        const file = join(fixture.root, ...path.split('/'));
        const outside = await mkdtemp(join(tmpdir(), 'orcasql-contract-alias-'));
        subtest.after(() => rm(outside, { recursive: true, force: true }));
        const alias = join(outside, 'contract.json');
        if (kind === 'symbolic' || kind === 'parent') {
          const target = kind === 'parent' ? dirname(file) : file;
          await rename(target, alias);
          await symlink(alias, target,
            kind === 'parent' ? process.platform === 'win32' ? 'junction' : 'dir' : 'file');
        } else {
          await link(file, alias);
        }
        const result = mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot, {
          requireAppGalleryPublication: true
        });
        assert.ok(result.some((value) => value.startsWith(`${label}:`) &&
          /single-link|linked|canonical/.test(value)), result.join('\n'));
      });
    }
  }
});

test('canonical and projection campaign reads reject aliases before rewriting outputs', async (t) => {
  for (const kind of ['symbolic', 'hard']) {
    await t.test(kind, async (subtest) => {
      const fixture = await createFrozenFixture(subtest, 'linked-campaign-input');
      await writeCliCampaign(fixture, fixture.campaign);
      const campaign = join(fixture.evidenceRoot, 'campaign.json');
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-campaign-alias-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const alias = join(outside, 'campaign.json');
      if (kind === 'symbolic') {
        await rename(campaign, alias);
        await symlink(alias, campaign, 'file');
      } else {
        await link(campaign, alias);
      }
      const roadmap = join(fixture.root, 'docs', 'roadmap.md');
      const before = '# Unchanged owner notes\n';
      await writeFile(roadmap, before);
      const checker = runChecker(fixture.root, []);
      const projection = spawnSync(process.execPath, [
        join(repoRoot, 'tools', 'evidence/project-mysql-v1-evidence.mjs'), '--root', fixture.root
      ], { encoding: 'utf8', windowsHide: true });
      assert.equal(projection.status, 1, projection.stdout);
      assert.match(projection.stderr, /single-link|linked|links/);
      assert.equal(await readFile(roadmap, 'utf8'), before);
      assert.equal(checker.status, 1, checker.stdout);
      assert.match(checker.stderr, /single-link|linked|links/);
    });
  }
});

test('canonical and projection campaign reads accept the byte limit and reject overflow before output', async (t) => {
  const fixture = await createFrozenFixture(t, 'campaign-read-bound');
  await writeCliCampaign(fixture, fixture.campaign);
  const path = join(fixture.evidenceRoot, 'campaign.json');
  const original = await readFile(path);
  const limit = 4 * 1024 * 1024;
  const exact = Buffer.concat([original, Buffer.alloc(limit - original.length, 0x20)]);
  await writeFile(path, exact);
  const valid = runChecker(fixture.root, []);
  assert.equal(valid.status, 0, valid.stderr);
  const tool = join(repoRoot, 'tools', 'evidence/project-mysql-v1-evidence.mjs');
  const projected = spawnSync(process.execPath, [tool, '--root', fixture.root, '--dry-run'],
    { encoding: 'utf8', windowsHide: true });
  assert.equal(projected.status, 0, projected.stderr);
  await writeFile(path, Buffer.concat([exact, Buffer.from(' ')]));
  const invalid = runChecker(fixture.root, []);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /format limit/);
  const roadmap = join(fixture.root, 'docs', 'roadmap.md');
  await writeFile(roadmap, '# Retained\n');
  const refused = spawnSync(process.execPath, [tool, '--root', fixture.root],
    { encoding: 'utf8', windowsHide: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /bounded/);
  assert.equal(await readFile(roadmap, 'utf8'), '# Retained\n');
});

const expectedScenarioOutcomes = {
  'connector-tls-auth':
    'The canonical TLS and authentication case completes with its declared expected outcome.',
  'connector-negative-tls':
    'The canonical negative TLS case is rejected without downgrade and matches its declared expected outcome.',
  'connector-rsa-full-auth':
    'The configured caching-SHA2 full-authentication path completes with its declared expected outcome.',
  'connector-cancellation-races':
    'Cancellation is classified correctly, protocol synchronization is restored, and session reuse matches the canonical case.',
  'table-metadata-compatibility':
    'Column, index, and foreign-key metadata match the accepted MySQL shape for the version family.',
  'table-drilldown-lifecycle':
    'Expand, refresh, collapse, reconnect, profile edit, and profile deletion discard stale table-detail replies.',
  'worker-exit-recovery':
    'Worker exit rejects pending work, clears timers and session state, and requires explicit reconnection without replay.',
  'editor-retained-state':
    'Tab text, selection, scroll, undo history, profile binding, schema binding, dirty state, theme, and keymap remain independent through activation and recovery.',
  'editor-mixed-profile':
    'Tabs retain separate sessions, bindings, transaction state, background execution state, and explicit history rerun destinations.',
  'editor-large-grid':
    'Large and wide results remain bounded and interactive while truncation, export scope, and retention-pressure choices stay explicit.',
  'editor-screen-reader':
    'Focus and announcements remain ordered, specific, interruptible, and free of SQL text, result values, and server identifiers.',
  'editor-font-scaling':
    'Required controls and text remain usable without clipping, overlap, or loss of access.',
  'editor-worker-web-recovery':
    'Documents and decoded results remain UI-owned, stale callbacks are dropped, sessions reconnect explicitly, and no SQL is replayed automatically.',
  'server-metrics-overview-processes':
    'Overview and process-summary availability, bounds, and permission handling match the accepted version-family behavior.',
  'server-metrics-innodb':
    'InnoDB category availability, units, rates, reset handling, and permission behavior match the accepted version-family behavior.',
  'server-metrics-query-activity':
    'Query-activity category availability, units, rates, reset handling, and permission behavior match the accepted version-family behavior.',
  'server-metrics-replication':
    'Replication source selection, empty or disabled state, channel bounds, and permission behavior match the accepted version-family behavior.',
  'server-metrics-lifecycle':
    'Refresh pause, resume, disconnect, reconnect, and stale-response handling preserve bounded in-memory metrics state.',
  'backup-restore-migration':
    'The structured migration observation exactly matches mysql-v1-acceptance.json backupMigrationExpected.',
  'logging-pii-audit':
    'Active and rolled logs contain none of the prohibited secrets, identifiers, SQL, result values, metric or process details, or synthetic canaries.'
};
const requiredCaseIds = [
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

test('repository campaign is a complete fully blocked MySQL v1 scaffold', async () => {
  const campaign = JSON.parse(await readFile(campaignPath, 'utf8'));

  assert.deepEqual(mysqlV1EvidenceViolations(campaign, evidenceRoot), []);
  assert.equal(campaign.status, 'blocked');
  assert.equal(campaign.gitCommit, '0'.repeat(40));
  assert.equal(campaign.sourceFingerprint, '0'.repeat(64));
  assert.equal(campaign.artifacts, null);
  assert.deepEqual(campaign.syntheticDatasetApproval, {
    profileIds: acceptanceTemplate.requiredSyntheticDatasetProfiles,
    inventorySha256: '8e8c48b340487fd62b1ffdc59eba89b1792b078d813976bd61fcf22b70b1364a',
    approved: false,
    attestation: null
  });
  assert.ok(campaign.runs.length > 0);
  assert.ok(campaign.runs.every((run) => run.verdict === 'blocked'));
  assert.ok(campaign.runs.every((run) =>
    run.connectorCase === null || run.connectorCase.observation === null));
  assert.ok(campaign.runs.every((run) =>
    run.verdict === 'blocked' &&
    run.evidence.length === 0 &&
    run.procedureResults.length === 0));
  assert.ok(campaign.runs.every((run) =>
    run.requirements.includes('C5')
      ? run.releaseBlocking === false
      : run.releaseBlocking === true));
});

test('required connector cases are immutable non-observation definitions', async () => {
  const requiredCases = JSON.parse(await readFile(requiredCasesPath, 'utf8'));
  assert.equal(requiredCases.schemaVersion, 1);
  assert.deepEqual(requiredCases.cases.map((value) => value.caseId), requiredCaseIds);
  assert.ok(requiredCases.cases.every((value) =>
    JSON.stringify(Object.keys(value)) === JSON.stringify([
      'caseId', 'requirements', 'serverFixture', 'sslMode', 'expectedOutcome'
    ])));
  assert.equal(
    requiredCases.cases.filter((value) => value.requirements.includes('C5')).length,
    6
  );
});

test('artifact storage remains explicitly blocked until an approved provider contract exists',
  async () => {
    const storage = JSON.parse(await readFile(
      join(repoRoot, 'release', 'config', 'artifact-storage.json'),
      'utf8'
    ));
    assert.deepEqual(storage, {
      schemaVersion: 1,
      approved: false,
      provider: null,
      authenticationMode: null,
      recordIdPattern: null,
      uploadCommand: null,
      downloadCommand: null,
      resolveManifestCommand: null,
      manifestLocatorPattern:
        '^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\\.json$',
      retentionDays: null,
      secretNames: [],
      references: []
    });
  });

test('campaign JSON schema contains every campaign phase and release-only record', async () => {
  const schema = JSON.parse(await readFile(
    join(repoRoot, 'release', 'schemas', 'mysql-v1-campaign.schema.json'), 'utf8'));
  assert.deepEqual(
    schema.properties.status.enum,
    ['blocked', 'frozen', 'functional-executed', 'executed']
  );
  assert.ok(schema.$defs.device);
  assert.ok(schema.$defs.server);
  assert.ok(schema.$defs.syntheticDatasetApproval);
  assert.equal(
    schema.$defs.syntheticDatasetApproval.properties.inventorySha256.$ref,
    '#/$defs/sha256'
  );
  assert.ok(schema.$defs.syntheticDatasetApproval.allOf.some((rule) =>
    rule.if?.properties?.approved?.const === true &&
    rule.then?.properties?.attestation?.$ref === '#/$defs/artifactRef' &&
    rule.else?.properties?.attestation?.type === 'null'));
  assert.ok(schema.$defs.procedure);
  assert.ok(schema.$defs.run);
  assert.ok(schema.$defs.signedRun);
  assert.ok(schema.$defs.publicationRun);
  assert.ok(schema.$defs.signedBinaryArtifact);
  assert.ok(schema.$defs.signatureVerification);
  for (const role of ['har', 'hap', 'testHap']) {
    assert.equal(
      schema.$defs.buildArtifacts.properties[role].unevaluatedProperties,
      false,
      `${role} build artifact schema must reject unknown fields`
    );
  }
  assert.ok(schema.allOf.some((rule) =>
    rule.if?.properties?.publicationRuns?.minItems === 1 &&
    rule.then?.properties?.status?.const === 'executed'));
  assert.ok(schema.allOf.some((rule) =>
    rule.else?.properties?.syntheticDatasetApproval?.properties?.approved?.const === true));
});

test('blocked campaign preserves explicit acceptance outcomes for every scenario', () => {
  for (const run of campaignTemplate.runs) {
    assert.equal(
      run.expected,
      expectedScenarioOutcomes[run.scenarioId],
      `${run.runId} must preserve the ${run.scenarioId} acceptance outcome`
    );
  }
});

test('package scripts expose the evidence gate without adding it to npm run check', async () => {
  const packageJson = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['test:mysql-v1-evidence'],
    'node --test tools/evidence/check-mysql-v1-evidence.test.mjs ' +
      'tools/evidence/project-mysql-v1-evidence.test.mjs tools/shared/source-fingerprint.test.mjs'
  );
  assert.equal(
    packageJson.scripts['check:mysql-v1-evidence'],
    'npm run test:mysql-v1-evidence && node tools/evidence/check-mysql-v1-evidence.mjs && ' +
      'node tools/evidence/project-mysql-v1-evidence.mjs --check'
  );
  assert.equal(
    packageJson.scripts['check:mysql-v1-lab-ready'],
    'node tools/evidence/check-mysql-v1-evidence.mjs --require-lab-ready && ' +
      'node tools/evidence/project-mysql-v1-evidence.mjs --check'
  );
  assert.equal(
    packageJson.scripts['check:mysql-v1-frozen'],
    'node tools/evidence/check-mysql-v1-evidence.mjs --require-frozen && ' +
      'node tools/evidence/project-mysql-v1-evidence.mjs --check'
  );
  assert.equal(
    packageJson.scripts['check:mysql-v1-functional'],
    'node tools/evidence/check-mysql-v1-evidence.mjs --require-functional-executed && ' +
      'node tools/evidence/project-mysql-v1-evidence.mjs --check'
  );
  assert.equal(
    packageJson.scripts['check:mysql-v1-executed'],
    'node tools/evidence/check-mysql-v1-evidence.mjs --require-executed && ' +
      'node tools/evidence/project-mysql-v1-evidence.mjs --check'
  );
  assert.doesNotMatch(packageJson.scripts.check, /check:mysql-v1-evidence/);
  assert.doesNotMatch(packageJson.scripts.check, /check:mysql-v1-(?:lab-ready|frozen|functional|executed)/);
});

test('cli keeps signed smoke and AppGallery publication as explicit later gates', () => {
  const normal = spawnSync(process.execPath, [checkerPath], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /MySQL v1 evidence passed\./);

  const signed = spawnSync(process.execPath, [checkerPath, '--require-signed-smoke'], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });
  assert.equal(signed.status, 1);
  assert.match(signed.stderr, /signed-HAP smoke evidence is required/);

  const publication = spawnSync(
    process.execPath,
    [checkerPath, '--require-appgallery-publication'],
    {
      cwd: join(repoRoot, 'docs'),
      encoding: 'utf8'
    }
  );
  assert.equal(publication.status, 1);
  assert.match(publication.stderr, /AppGallery publication evidence is required/);
});

test('cli enforces exact campaign stages with controlled failing and passing fixtures',
  async (t) => {
    const labReady = await createLabReadyFixture(t, 'cli-lab-ready');
    const blocked = structuredClone(labReady.campaign);
    blocked.devices[0].approved = false;
    blocked.devices[0].attestation = null;
    await writeCliCampaign(labReady, blocked);

    const blockedResult = runChecker(labReady.root, ['--require-lab-ready']);
    assert.equal(blockedResult.status, 1);
    assert.match(blockedResult.stderr, /lab-ready gate requires/);

    const serverMissing = structuredClone(labReady.campaign);
    const requiredServerId = serverMissing.runs.find((run) =>
      run.releaseBlocking === true && run.serverFixture !== null).serverFixture;
    const requiredServer = serverMissing.servers.find((server) =>
      server.fixtureId === requiredServerId);
    requiredServer.approved = false;
    requiredServer.attestation = null;
    await writeCliCampaign(labReady, serverMissing);
    assert.match(
      runChecker(labReady.root, ['--require-lab-ready']).stderr,
      /lab-ready gate requires approved attested server/
    );

    const datasetMissing = structuredClone(labReady.campaign);
    datasetMissing.syntheticDatasetApproval.approved = false;
    datasetMissing.syntheticDatasetApproval.attestation = null;
    await writeCliCampaign(labReady, datasetMissing);
    assert.match(
      runChecker(labReady.root, ['--require-lab-ready']).stderr,
      /lab-ready gate requires approved attested synthetic datasets/
    );

    const procedureMissing = structuredClone(labReady.campaign);
    const captureLogs = procedureMissing.procedures.find((procedure) =>
      procedure.purpose === 'capture-logs');
    captureLogs.approved = false;
    captureLogs.command = '';
    captureLogs.references = [];
    await writeCliCampaign(labReady, procedureMissing);
    assert.match(
      runChecker(labReady.root, ['--require-lab-ready']).stderr,
      /lab-ready gate requires an approved capture-logs procedure/
    );

    await writeCliCampaign(labReady, labReady.campaign);
    await writeJson(
      join(labReady.root, 'release', 'config', 'artifact-storage.json'),
      {
        schemaVersion: 1,
        approved: false,
        provider: null,
        authenticationMode: null,
        recordIdPattern: null,
        uploadCommand: null,
        downloadCommand: null,
        resolveManifestCommand: null,
        manifestLocatorPattern:
          '^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\\.json$',
        retentionDays: null,
        secretNames: [],
        references: []
      }
    );
    assert.match(
      runChecker(labReady.root, ['--require-lab-ready']).stderr,
      /lab-ready gate requires operational artifact storage/
    );
    await writeJson(
      join(labReady.root, 'release', 'config', 'artifact-storage.json'),
      labReady.storage
    );

    await writeCliCampaign(labReady, labReady.campaign);
    const labReadyResult = runChecker(labReady.root, ['--require-lab-ready']);
    assert.equal(labReadyResult.status, 0, labReadyResult.stderr);

    const frozenMismatch = runChecker(labReady.root, ['--require-frozen']);
    assert.equal(frozenMismatch.status, 1);
    assert.match(frozenMismatch.stderr, /campaign status frozen/);

    const frozen = await createFrozenFixture(t, 'cli-frozen');
    await writeCliCampaign(frozen, frozen.campaign);
    const frozenResult = runChecker(frozen.root, ['--require-frozen']);
    assert.equal(frozenResult.status, 0, frozenResult.stderr);

    const functionalMismatch = runChecker(
      frozen.root,
      ['--require-functional-executed']
    );
    assert.equal(functionalMismatch.status, 1);
    assert.match(functionalMismatch.stderr, /campaign status functional-executed/);

    const functional = await createFunctionalFixture(t, 'cli-functional');
    await writeCliCampaign(functional, functional.campaign);
    const functionalResult = runChecker(
      functional.root,
      ['--require-functional-executed']
    );
    assert.equal(functionalResult.status, 0, functionalResult.stderr);

    const executedMismatch = runChecker(functional.root, ['--require-executed']);
    assert.equal(executedMismatch.status, 1);
    assert.match(executedMismatch.stderr, /campaign status executed/);

    const executed = await createExecutedFixture(t, 'cli-executed');
    await writeCliCampaign(executed, executed.campaign);
    const executedResult = runChecker(executed.root, ['--require-executed']);
    assert.equal(executedResult.status, 0, executedResult.stderr);
  });

test('cli rejects conflicting campaign stage flags', () => {
  const result = runChecker(repoRoot, ['--require-frozen', '--require-executed']);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /campaign stage flags are mutually exclusive/);
});

test('rejects unknown requirements and duplicate run IDs', () => {
  const campaign = cloneCampaign();
  campaign.runs[0].requirements.push('UNKNOWN');
  campaign.runs[1].runId = campaign.runs[0].runId;

  assert.match(violations(campaign), /unknown requirement ID UNKNOWN/);
  assert.match(violations(campaign), /duplicate run ID/);
});

test('rejects blocked runs with observations, procedure results, or artifacts', () => {
  const campaign = cloneCampaign();
  const connectorRun = campaign.runs.find((run) => run.connectorCase !== null);
  connectorRun.connectorCase.observation = { result: 'success' };
  connectorRun.procedureResults.push({
    procedureId: 'pending-run-device-tests',
    observedExitCode: 0,
    startedAtUtc: '2026-08-30T00:00:00Z',
    finishedAtUtc: '2026-08-30T00:00:01Z'
  });
  connectorRun.evidence.push({
    path: 'artifacts/not-executed.txt',
    sha256: 'a'.repeat(64)
  });

  const result = violations(campaign);
  assert.match(result, /blocked connector runs require null/);
  assert.match(result, /blocked runs must not include procedure results/);
  assert.match(result, /blocked runs must not include evidence/);
});

test('rejects missing device, version-family, scenario, and connector-source coverage', () => {
  const missingDevice = cloneCampaign();
  missingDevice.devices = missingDevice.devices.filter((device) => device.deviceType !== '2in1');
  missingDevice.runs = missingDevice.runs.filter((run) =>
    !run.deviceFixture.startsWith('2in1-'));
  assert.match(violations(missingDevice), /missing required device type 2in1/);

  const missingFamily = cloneCampaign();
  const fixtureIds = new Set(missingFamily.servers
    .filter((server) => server.versionFamily === 'mysql-9')
    .map((server) => server.fixtureId));
  missingFamily.servers = missingFamily.servers.filter((server) =>
    server.versionFamily !== 'mysql-9');
  missingFamily.runs = missingFamily.runs.filter((run) =>
    !fixtureIds.has(run.serverFixture));
  assert.match(violations(missingFamily), /missing required MySQL version family mysql-9/);

  const missingScenario = cloneCampaign();
  missingScenario.runs = missingScenario.runs.filter((run) =>
    !(run.scenarioId === 'server-metrics-replication' &&
      serverFamily(missingScenario, run) === 'mysql-8.0-pre-8.0.22'));
  assert.match(violations(missingScenario),
    /missing mysql-8\.0-pre-8\.0\.22\/server-metrics-replication coverage/);

  const missingSource = cloneCampaign();
  missingSource.runs = missingSource.runs.filter((run) =>
    !(run.sourceCaseId === 'tls-system-ca-fast-auth' &&
      deviceType(missingSource, run) === 'tablet'));
  assert.match(violations(missingSource),
    /missing connector source case tls-system-ca-fast-auth for tablet/);
});

test('rejects duplicate projected editor scenarios for one device fixture', () => {
  const campaign = cloneCampaign();
  const editorRun = campaign.runs.find((run) =>
    run.scenarioId === 'editor-retained-state' &&
    deviceType(campaign, run) === 'tablet');
  campaign.runs.push({
    ...structuredClone(editorRun),
    runId: `${editorRun.runId}-duplicate`
  });

  assert.match(
    violations(campaign),
    /duplicate projected editor scenario tablet-api24-pending\/editor-retained-state/
  );
});

test('rejects editor scenario sets split across device fixtures', () => {
  const campaign = cloneCampaign();
  const tablet = campaign.devices.find((device) => device.deviceType === 'tablet');
  campaign.devices.push({
    ...structuredClone(tablet),
    fixtureId: 'tablet-api24-secondary'
  });
  const movedRun = campaign.runs.find((run) =>
    run.scenarioId === 'editor-retained-state' &&
    run.deviceFixture === tablet.fixtureId);
  movedRun.deviceFixture = 'tablet-api24-secondary';

  const result = violations(campaign);
  assert.match(
    result,
    /device fixture tablet-api24-pending: missing projected editor scenario editor-retained-state/
  );
  assert.match(
    result,
    /device fixture tablet-api24-secondary: missing projected editor scenario editor-mixed-profile/
  );
});

test('does not count non-blocking MariaDB rows toward required device coverage', () => {
  const campaign = cloneCampaign();
  campaign.runs = campaign.runs.filter((run) =>
    !(run.scenarioId === 'editor-retained-state' &&
      deviceType(campaign, run) === 'tablet'));
  const mariaDbTemplate = campaign.runs.find((run) =>
    run.requirements.includes('C5') &&
    deviceType(campaign, run) === 'tablet');
  campaign.runs.push({
    ...structuredClone(mariaDbTemplate),
    runId: 'mariadb-editor-retained-state-tablet',
    sourceCaseId: null,
    scenarioId: 'editor-retained-state',
    requirements: ['C5', 'C10'],
    projectToConnectorMatrix: false,
    connectorCase: null
  });

  assert.match(
    violations(campaign),
    /missing tablet\/editor-retained-state coverage/
  );
});

test('requires every canonical C5 case for both device types without making it blocking', () => {
  const campaign = cloneCampaign();
  campaign.runs = campaign.runs.filter((run) =>
    !(run.sourceCaseId === 'mariadb-handshake' &&
      deviceType(campaign, run) === 'tablet'));

  assert.match(
    violations(campaign),
    /missing connector source case mariadb-handshake for tablet/
  );
});

test('requires scenario requirements to match the acceptance contract before coverage counts',
  () => {
    const campaign = cloneCampaign();
    const editorRun = campaign.runs.find((run) =>
      run.scenarioId === 'editor-retained-state' &&
      deviceType(campaign, run) === 'tablet');
    editorRun.requirements = ['M4'];

    const result = violations(campaign);
    assert.match(
      result,
      /requirements: must match the acceptance mapping for editor-retained-state/
    );
    assert.match(result, /missing tablet\/editor-retained-state coverage/);
  });

test('rejects missing and unrecognized acceptance coverage fields instead of weakening them',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'acceptance-shape');
    const acceptancePath = join(
      fixture.root,
      'release',
      'contracts',
      'mysql-v1-acceptance.json'
    );

    const missingFamilies = structuredClone(acceptanceTemplate);
    delete missingFamilies.supportedVersionFamilies;
    await writeJson(acceptancePath, missingFamilies);
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /acceptance contract\.supportedVersionFamilies: is required/
    );

    const missingScenarioList = structuredClone(acceptanceTemplate);
    delete missingScenarioList.requiredScenariosByVersionFamily['mysql-9'];
    await writeJson(acceptancePath, missingScenarioList);
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /requiredScenariosByVersionFamily\.mysql-9: is required/
    );

    const unknownDevice = structuredClone(acceptanceTemplate);
    unknownDevice.requiredConnectorDeviceTypes = ['tablet', 'phone'];
    await writeJson(acceptancePath, unknownDevice);
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /requiredConnectorDeviceTypes: must equal tablet, 2in1/
    );

    const missingDatasets = structuredClone(acceptanceTemplate);
    delete missingDatasets.requiredSyntheticDatasetProfiles;
    await writeJson(acceptancePath, missingDatasets);
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /requiredSyntheticDatasetProfiles: is required/
    );

    const unknownDataset = structuredClone(acceptanceTemplate);
    unknownDataset.requiredSyntheticDatasetProfiles.push('unapproved-profile');
    await writeJson(acceptancePath, unknownDataset);
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /requiredSyntheticDatasetProfiles: must equal/
    );
  });

test('rejects projected connector source mismatches and non-projected source IDs', () => {
  const mismatched = cloneCampaign();
  const projected = mismatched.runs.find((run) =>
    run.sourceCaseId === 'tls-system-ca-fast-auth');
  projected.scenarioId = 'connector-negative-tls';
  projected.connectorCase.sslMode = 'disabled';
  projected.connectorCase.expectedOutcome = 'failure';
  projected.serverFixture = 'mysql8-no-tls';
  const mismatchResult = violations(mismatched);
  assert.match(mismatchResult, /canonical case requires connector-tls-auth/);
  assert.match(mismatchResult, /sslMode: must match canonical connector case/);
  assert.match(mismatchResult, /expectedOutcome: must match canonical connector case/);
  assert.match(mismatchResult, /serverFixture: must match canonical connector case/);

  const unknown = cloneCampaign();
  unknown.runs[0].sourceCaseId = 'not-a-canonical-case';
  assert.match(violations(unknown), /requires a known canonical case/);

  const duplicate = cloneCampaign();
  const duplicateRun = structuredClone(duplicate.runs[0]);
  duplicateRun.runId += '-copy';
  duplicate.runs.push(duplicateRun);
  assert.match(violations(duplicate), /duplicate projected case for device type/);

  const nonProjected = cloneCampaign();
  const qualification = nonProjected.runs.find((run) =>
    run.projectToConnectorMatrix === false);
  qualification.sourceCaseId = 'tls-system-ca-fast-auth';
  assert.match(violations(nonProjected), /non-projected runs require null/);

  const wrongFamily = cloneCampaign();
  wrongFamily.servers.find((server) =>
    server.fixtureId === 'mysql57-native-tls').versionFamily = 'mysql-8.4';
  assert.match(
    violations(wrongFamily),
    /server version family must match mysql-v1-acceptance\.json/
  );
});

test('keeps MariaDB C5 observations explicitly non-blocking', () => {
  const campaign = cloneCampaign();
  const mariaDb = campaign.runs.find((run) => run.requirements.includes('C5'));
  mariaDb.releaseBlocking = true;

  assert.match(violations(campaign), /C5 MariaDB runs must be non-blocking/);
});

test('requires every non-C5 MySQL acceptance run to be release-blocking', () => {
  const campaign = cloneCampaign();
  const mysqlRun = campaign.runs.find((run) => !run.requirements.includes('C5'));
  mysqlRun.releaseBlocking = false;

  assert.match(
    violations(campaign),
    /non-C5 MySQL acceptance runs must be release-blocking/
  );
});

test('does not let an injected C5 requirement make a MySQL run non-blocking', () => {
  const campaign = cloneCampaign();
  const mysqlRun = campaign.runs.find((run) =>
    run.projectToConnectorMatrix === false &&
    run.serverFixture !== null &&
    serverFamily(campaign, run) !== 'mariadb-experimental');
  mysqlRun.requirements.push('C5');
  mysqlRun.releaseBlocking = false;

  assert.match(
    violations(campaign),
    /only valid MariaDB experimental runs may be non-blocking/
  );
});

test('allows C5 and C10 to remain non-blocking for a valid MariaDB experimental run', () => {
  const campaign = cloneCampaign();
  const mariaDb = campaign.runs.find((run) =>
    run.requirements.includes('C5') &&
    run.requirements.includes('C10'));
  const server = campaign.servers.find((value) =>
    value.fixtureId === mariaDb.serverFixture);

  assert.equal(server.product, 'MariaDB');
  assert.equal(server.versionFamily, 'mariadb-experimental');
  assert.equal(mariaDb.releaseBlocking, false);
  assert.deepEqual(mysqlV1EvidenceViolations(campaign, evidenceRoot), []);
});

test('rejects server product and version-family mismatches', () => {
  const wrongMariaDbProduct = cloneCampaign();
  wrongMariaDbProduct.servers.find((server) =>
    server.versionFamily === 'mariadb-experimental').product = 'MySQL';
  assert.match(
    violations(wrongMariaDbProduct),
    /mariadb-experimental requires product MariaDB/
  );

  const wrongMysqlProduct = cloneCampaign();
  wrongMysqlProduct.servers.find((server) =>
    server.versionFamily === 'mysql-8.4').product = 'MariaDB';
  assert.match(
    violations(wrongMysqlProduct),
    /MySQL version families require product MySQL/
  );
});

test('rejects executed evidence when a referenced artifact digest does not match', async (t) => {
  const fixture = await createFrozenFixture(t, 'digest-mismatch');
  const campaign = fixture.campaign;
  campaign.runs.find((run) => run.verdict === 'pass').evidence[0].sha256 = 'f'.repeat(64);

  assert.match(
    mysqlV1EvidenceViolations(campaign, fixture.evidenceRoot).join('\n'),
    /sha256 mismatch/
  );
});

test('accepts a partially executed frozen campaign with approved attestations and procedures',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'valid-frozen');

    assert.deepEqual(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot),
      []
    );
    assert.match(
      mysqlV1EvidenceViolations(
        fixture.campaign,
        fixture.evidenceRoot,
        { expectedCampaignSourceFingerprint: '2'.repeat(64) }
      ).join('\n'),
      /sourceFingerprint: must match the campaign gitCommit/
    );
  });

test('requires exact synthetic dataset inventory and approved attestation before freeze',
  async (t) => {
    const incomplete = cloneCampaign();
    incomplete.syntheticDatasetApproval.profileIds.pop();
    assert.match(
      violations(incomplete),
      /syntheticDatasetApproval\.profileIds: must equal/
    );

    const wrongDigest = cloneCampaign();
    wrongDigest.syntheticDatasetApproval.inventorySha256 = 'f'.repeat(64);
    assert.match(
      violations(wrongDigest),
      /syntheticDatasetApproval\.inventorySha256: must match/
    );

    const fixture = await createFrozenFixture(t, 'dataset-approval');
    fixture.campaign.syntheticDatasetApproval.approved = false;
    fixture.campaign.syntheticDatasetApproval.attestation = null;
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /frozen or executed campaign requires approved attested synthetic datasets/
    );

    fixture.campaign.syntheticDatasetApproval.approved = true;
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /approved synthetic datasets require an attestation/
    );

    fixture.campaign.syntheticDatasetApproval.attestation = await writeArtifact(
      fixture.evidenceRoot,
      'artifacts/unrelated-dataset-attestation.txt',
      'status=approved\n'
    );
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /five-line synthetic dataset approval attestation/
    );

    fixture.campaign.syntheticDatasetApproval.attestation = await writeArtifact(
      fixture.evidenceRoot,
      'artifacts/wrong-dataset-fingerprint.txt',
      [
        'status=approved',
        'profileCount=12',
        `inventorySha256=${'f'.repeat(64)}`,
        'approvalSource=test-review',
        'approvalDate=2026-08-30'
      ].join('\n') + '\n'
    );
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /five-line synthetic dataset approval attestation/
    );

    fixture.campaign.syntheticDatasetApproval.attestation = await writeArtifact(
      fixture.evidenceRoot,
      'artifacts/invalid-dataset-approval-metadata.txt',
      [
        'status=approved',
        'profileCount=12',
        `inventorySha256=${fixture.campaign.syntheticDatasetApproval.inventorySha256}`,
        'approvalSource=not sanitized',
        'approvalDate=2026-02-30'
      ].join('\n') + '\n'
    );
    const invalidMetadata = mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot
    ).join('\n');
    assert.match(invalidMetadata, /approvalSource: must be a sanitized identifier/);
    assert.match(invalidMetadata, /approvalDate: must be a valid YYYY-MM-DD calendar date/);
  });

test('rejects SQL, sensitive labels, URIs, PEM data, and canary strings', async (t) => {
  const mutations = [
    ['SELECT secret_value FROM private_table', /SQL statement/],
    ['password=synthetic-secret', /forbidden sensitive label password/],
    ['location=mysql:\/\/operator@example.invalid\/db', /URI with a scheme/],
    ['-----BEGIN CERTIFICATE-----', /PEM header/],
    ['ORCASQL_CANARY_DO_NOT_LOG', /canary string/]
  ];

  for (const [value, expected] of mutations) {
    const fixture = await createFrozenFixture(t, `privacy-${mutations.indexOf(
      mutations.find((entry) => entry[0] === value))}`);
    fixture.campaign.runs.find((run) => run.verdict === 'pass').observed = value;
    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      expected
    );
  }
});

test('requires passing migration observations to exactly match the acceptance contract',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'migration-contract');
    const migration = fixture.campaign.runs.find((run) =>
      run.scenarioId === 'backup-restore-migration' &&
      deviceType(fixture.campaign, run) === 'tablet');
    const procedure = fixture.campaign.procedures.find((value) =>
      value.procedureId === 'pending-migrate-device');
    procedure.approved = true;
    procedure.command =
      '& $env:MYSQL_V1_MIGRATION_TOOL $env:MYSQL_V1_SOURCE_DEVICE_ID ' +
      '$env:MYSQL_V1_DESTINATION_DEVICE_ID';
    procedure.references = ['internal-migration-procedure'];
    migration.procedureIds = [procedure.procedureId];
    migration.procedureResults = [{
      procedureId: procedure.procedureId,
      observedExitCode: 0,
      startedAtUtc: '2026-08-30T00:01:00Z',
      finishedAtUtc: '2026-08-30T00:01:02Z'
    }];
    migration.observed = 'Migration acceptance outcomes were recorded.';
    migration.verdict = 'pass';
    migration.blockedReason = '';
    migration.backupMigrationCase.observation = {
      connectionProfiles: 'restored-with-passwords',
      sqlEditorSettings: 'restored',
      workspaceDrafts: 'absent',
      queryHistory: 'absent',
      documentUriBindings: 'absent',
      results: 'absent',
      sessions: 'absent',
      transactions: 'absent',
      assetStorePasswordsOnDestinationDevice: 'absent'
    };
    migration.evidence = [
      await writeArtifact(fixture.evidenceRoot, 'artifacts/migration-result.txt', 'status=pass\n')
    ];

    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /passing migration observation must exactly match mysql-v1-acceptance\.json/
    );
  });

test('rejects artifact escapes, missing files, invalid UTF-8, binary controls, and linked paths',
  async (t) => {
    const escaped = await createFrozenFixture(t, 'artifact-escape');
    escaped.campaign.runs.find((run) => run.verdict === 'pass').evidence[0].path =
      'artifacts/../../outside.txt';
    assert.match(
      mysqlV1EvidenceViolations(escaped.campaign, escaped.evidenceRoot).join('\n'),
      /must stay under the MySQL v1 evidence artifacts root/
    );

    const missing = await createFrozenFixture(t, 'artifact-missing');
    missing.campaign.runs.find((run) => run.verdict === 'pass').evidence[0].path =
      'artifacts/missing.txt';
    assert.match(
      mysqlV1EvidenceViolations(missing.campaign, missing.evidenceRoot).join('\n'),
      /artifact does not exist/
    );

    for (const [name, bytes, expected] of [
      ['invalid-utf8', Buffer.from([0xc3, 0x28]), /valid UTF-8 text/],
      ['binary-control', Buffer.from([0x74, 0x65, 0x78, 0x74, 0x00]), /binary control characters/]
    ]) {
      const fixture = await createFrozenFixture(t, name);
      const run = fixture.campaign.runs.find((value) => value.verdict === 'pass');
      run.evidence[0] = await writeArtifact(
        fixture.evidenceRoot,
        `artifacts/${name}.txt`,
        bytes
      );
      assert.match(
        mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
        expected
      );
    }

    const linked = await createFrozenFixture(t, 'artifact-link');
    const outside = join(linked.root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'linked.txt'), 'status=pass\n', 'utf8');
    try {
      await symlink(outside, join(linked.evidenceRoot, 'artifacts', 'linked'), 'junction');
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) {
        t.diagnostic(`junction creation unavailable: ${error.code}`);
        return;
      }
      throw error;
    }
    const run = linked.campaign.runs.find((value) => value.verdict === 'pass');
    run.evidence[0] = {
      path: 'artifacts/linked/linked.txt',
      sha256: createHash('sha256').update('status=pass\n').digest('hex')
    };
    assert.match(
      mysqlV1EvidenceViolations(linked.campaign, linked.evidenceRoot).join('\n'),
      /symbolic links or junctions|canonical artifact path/
    );
  });

test('rejects invalid binary metadata and mismatched five-line attestations', async (t) => {
  const fixture = await createFrozenFixture(t, 'binary-metadata');
  fixture.campaign.artifacts.har.role = 'hap';
  fixture.campaign.artifacts.hap.fileName = '../entry.hap';
  fixture.campaign.artifacts.testHap.byteLength = 0;
  fixture.campaign.artifacts.hap.storageRecordId = 'invalid record id';
  fixture.campaign.artifacts.har.sha256 = '0'.repeat(64);

  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /document\.artifacts\.har\.role: must equal har/);
  assert.match(result, /fileName: must be a base file name/);
  assert.match(result, /byteLength: must be a positive safe integer/);
  assert.match(result, /storageRecordId: must match the approved recordIdPattern/);
  assert.match(result, /sha256: must be non-zero/);
  assert.match(result, /five-line binary attestation/);
});

test('requires approved attested fixtures and exact successful procedure results', async (t) => {
  const fixture = await createFrozenFixture(t, 'procedure-results');
  const run = fixture.campaign.runs.find((value) => value.verdict === 'pass');
  const device = fixture.campaign.devices.find((value) =>
    value.fixtureId === run.deviceFixture);
  const server = fixture.campaign.servers.find((value) =>
    value.fixtureId === run.serverFixture);
  device.approved = false;
  device.attestation = null;
  server.approved = false;
  server.attestation = null;
  run.procedureResults[0].observedExitCode = 7;
  run.procedureResults[0].finishedAtUtc = '2026-08-29T23:59:59Z';

  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /approved attested device/);
  assert.match(result, /approved attested server/);
  assert.match(result, /must match approved expectedExitCode/);
  assert.match(result, /finishedAtUtc must not precede startedAtUtc/);
});

test('requires scenario-specific operator procedure purposes for executed runs', async (t) => {
  const fixture = await createExecutedFixture(t, 'procedure-purposes');
  const loggingRun = fixture.campaign.runs.find((run) =>
    run.scenarioId === 'logging-pii-audit');
  const deviceTestProcedure = fixture.campaign.procedures.find((procedure) =>
    procedure.purpose === 'run-device-tests');
  loggingRun.procedureIds = [deviceTestProcedure.procedureId];
  loggingRun.procedureResults = [{
    procedureId: deviceTestProcedure.procedureId,
    observedExitCode: deviceTestProcedure.expectedExitCode,
    startedAtUtc: '2026-08-30T00:00:00Z',
    finishedAtUtc: '2026-08-30T00:00:01Z'
  }];

  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /logging-pii-audit requires procedure purpose capture-logs/
  );

  const backupRun = fixture.campaign.runs.find((run) =>
    run.scenarioId === 'backup-restore-migration');
  backupRun.procedureIds = [deviceTestProcedure.procedureId];
  backupRun.procedureResults = [{
    procedureId: deviceTestProcedure.procedureId,
    observedExitCode: deviceTestProcedure.expectedExitCode,
    startedAtUtc: '2026-08-30T00:00:00Z',
    finishedAtUtc: '2026-08-30T00:00:01Z'
  }];
  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /backup-restore-migration requires procedure purpose create-backup/);
  assert.match(
    result,
    /backup-restore-migration requires one procedure purpose from restore-backup, migrate-device/
  );
});

test('rejects impossible RFC 3339 calendar dates in every evidence phase', async (t) => {
  const fixture = await createExecutedFixture(t, 'invalid-calendar-dates');
  const signedRuns = await createPassingSignedRuns(fixture);
  fixture.campaign.signedRuns = signedRuns;
  fixture.campaign.publicationRuns = [
    await createPublicationRun(fixture, signedRuns[0], 'invalid-date-publication')
  ];
  fixture.campaign.runs[0].procedureResults[0].startedAtUtc =
    '2026-02-30T00:00:00Z';
  fixture.campaign.signedRuns[0].signedArtifact.signatureVerification.observedAtUtc =
    '2026-02-30T00:00:00Z';
  fixture.campaign.publicationRuns[0].observedAtUtc =
    '2026-02-30T00:00:00Z';

  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /runs\[0\]\.procedureResults\[0\]\.startedAtUtc: must be a valid/);
  assert.match(
    result,
    /signedRuns\[0\]\.signedArtifact\.signatureVerification\.observedAtUtc: must be a valid/
  );
  assert.match(
    result,
    /publicationRuns\[0\]\.observedAtUtc: must be a valid/
  );
});

test('rejects frozen blocked rows that reference absent or unapproved procedures', async (t) => {
  const fixture = await createFrozenFixture(t, 'frozen-procedure');
  const blocked = fixture.campaign.runs.find((run) => run.verdict === 'blocked');
  blocked.procedureIds = ['pending-capture-logs', 'missing-procedure'];

  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /procedure pending-capture-logs is not approved/);
  assert.match(result, /unknown procedure missing-procedure/);
});

test('rejects pass or fail rows without artifacts and enforces connector verdict semantics',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'verdict-semantics');
    const run = fixture.campaign.runs.find((value) => value.verdict === 'pass');
    run.evidence = [];
    run.connectorCase.observation.result = 'failure';

    const result = mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot
    ).join('\n');
    assert.match(result, /pass\/fail requires artifacts/);
    assert.match(result, /pass requires observation\.result to equal expectedOutcome/);
  });

test('requires release-blocking functional rows to pass before campaign status advances',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'status-transition');
    fixture.campaign.status = 'functional-executed';

    assert.match(
      mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
      /functional-executed requires every non-logging release-blocking run to pass/
    );
  });

test('validates signed-HAP smoke rows and requires one passing row per approved device',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'signed-smoke');
    fixture.campaign.signedRuns = [{}];

    const malformed = mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot,
      { requireSignedSmoke: true }
    ).join('\n');
    assert.match(malformed, /signedRuns\[0\]\.scenarioId: must equal "signed-hap-smoke"/);
    assert.match(malformed, /signedArtifact/);

    fixture.campaign.signedRuns = [
      await createSignedRun(fixture, 'signed-tablet', 'tablet-api24-pending')
    ];
    assert.deepEqual(
      mysqlV1EvidenceViolations(
        fixture.campaign,
        fixture.evidenceRoot,
        {
          requireSignedSmoke: true,
          expectedReleaseTag: 'v1.0.0',
          expectedSourceCommit: 'd'.repeat(40)
        }
      ),
      []
    );
    assert.match(
      mysqlV1EvidenceViolations(
        fixture.campaign,
        fixture.evidenceRoot,
        {
          requireSignedSmoke: true,
          expectedReleaseTag: 'v1.0.0',
          expectedSourceCommit: 'd'.repeat(40),
          expectedSourceFingerprint: '2'.repeat(64)
        }
      ).join('\n'),
      /sourceFingerprint: must match the requested signed source commit/
    );

    fixture.campaign.signedRuns[0].signedArtifact.signatureVerification.verdict = 'fail';
    assert.match(
      mysqlV1EvidenceViolations(
        fixture.campaign,
        fixture.evidenceRoot,
        { requireSignedSmoke: true }
      ).join('\n'),
      /signatureVerification\.verdict: must equal "pass"/
    );
  });

test('rejects inconsistent signed-HAP metadata across device smoke rows', async (t) => {
  const fixture = await createFrozenFixture(t, 'signed-mismatch');
  const secondDevice = fixture.campaign.devices.find((device) => device.deviceType === '2in1');
  secondDevice.approved = true;
  secondDevice.attestation = await writeArtifact(
    fixture.evidenceRoot,
    'artifacts/2in1-attestation.txt',
    deviceSelectorApprovalFixture(secondDevice, 'offline-device-key')
  );
  fixture.campaign.signedRuns = [
    await createSignedRun(fixture, 'signed-tablet', 'tablet-api24-pending'),
    await createSignedRun(fixture, 'signed-2in1', '2in1-api24-pending')
  ];
  fixture.campaign.signedRuns[1].signedArtifact.sha256 = 'e'.repeat(64);

  assert.match(
    mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot,
      { requireSignedSmoke: true }
    ).join('\n'),
    /signed smoke rows must reference identical HAP metadata/
  );
});

test('rejects signed smoke rows that disagree on release tag or source commit', async (t) => {
  const fixture = await createFrozenFixture(t, 'signed-identity-mismatch');
  const secondDevice = fixture.campaign.devices.find((device) => device.deviceType === '2in1');
  secondDevice.approved = true;
  secondDevice.attestation = await writeArtifact(
    fixture.evidenceRoot,
    'artifacts/2in1-identity-attestation.txt',
    deviceSelectorApprovalFixture(secondDevice, 'offline-device-key')
  );
  fixture.campaign.signedRuns = [
    await createSignedRun(fixture, 'signed-tablet', 'tablet-api24-pending'),
    await createSignedRun(fixture, 'signed-2in1', '2in1-api24-pending')
  ];

  fixture.campaign.signedRuns[1].signedArtifact.releaseTag = 'v2.0.0';
  fixture.campaign.signedRuns[1].signedArtifact.signatureVerification.releaseTag = 'v2.0.0';
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /signed smoke rows must reference identical HAP metadata/
  );

  fixture.campaign.signedRuns[1].signedArtifact.releaseTag = 'v1.0.0';
  fixture.campaign.signedRuns[1].signedArtifact.signatureVerification.releaseTag = 'v1.0.0';
  fixture.campaign.signedRuns[1].signedArtifact.sourceCommit = 'e'.repeat(40);
  fixture.campaign.signedRuns[1].signedArtifact.signatureVerification.sourceCommit =
    'e'.repeat(40);
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /signed smoke rows must reference identical HAP metadata/
  );
});

test('AppGallery publication requires passing signed smoke coverage even without the smoke flag',
  async (t) => {
    const fixture = await createExecutedFixture(t, 'publication-failed-smoke');
    const signedRun = await createSignedRun(
      fixture,
      'failed-signed-tablet',
      'tablet-api24-pending'
    );
    signedRun.verdict = 'fail';
    fixture.campaign.signedRuns = [signedRun];
    fixture.campaign.publicationRuns = [
      await createPublicationRun(fixture, signedRun, 'publication-after-failed-smoke')
    ];

    assert.match(
      mysqlV1EvidenceViolations(
        fixture.campaign,
        fixture.evidenceRoot,
        { requireAppGalleryPublication: true }
      ).join('\n'),
      /missing passing signed-HAP smoke for tablet-api24-pending/
    );
  });

test('blocked signed smoke rows require empty procedure-result and evidence arrays', async (t) => {
  const fixture = await createFrozenFixture(t, 'blocked-signed-shape');
  const signedRun = await createSignedRun(
    fixture,
    'blocked-signed-tablet',
    'tablet-api24-pending'
  );
  signedRun.verdict = 'blocked';
  signedRun.blockedReason = 'Final signed artifact is not available.';
  signedRun.procedureResults = { claimed: true };
  signedRun.evidence = null;
  fixture.campaign.signedRuns = [signedRun];

  const result = mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot
  ).join('\n');
  assert.match(result, /procedureResults: must be an array/);
  assert.match(result, /evidence: must be an array/);
});

test('signed publication CLI uses annotated tags despite colliding branches and rejects invalid refs',
  async (t) => {
    const fixture = await createCertifiedCliFixture(t, 'cli-tag-namespace');
    const args = ['--require-executed', '--require-signed-smoke', '--require-appgallery-publication'];
    const environment = { ...process.env, MYSQL_V1_TAG: 'v1.0.0' };
    const tagObject = runGit(fixture.root, ['rev-parse', 'refs/tags/v1.0.0']).stdout.trim();
    const passed = runChecker(fixture.root, args, environment);
    assert.equal(passed.status, 0, passed.stderr);

    runGit(fixture.root, ['-c', 'user.name=OrcaSQL Tests',
      '-c', 'user.email=orcasql-tests@example.invalid', 'commit', '--quiet',
      '--no-gpg-sign', '--allow-empty', '-m', 'Different branch commit']);
    runGit(fixture.root, ['branch', 'v1.0.0']);
    const collision = runChecker(fixture.root,
      [...args, '--expected-release-tag-object', tagObject], environment);
    assert.equal(collision.status, 0, collision.stderr);

    runGit(fixture.root, ['tag', '-d', 'v1.0.0']);
    const missing = runChecker(fixture.root, args, environment);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /unable to resolve annotated tag/);
    runGit(fixture.root, ['-c', 'tag.gpgsign=false', 'tag', 'v1.0.0', fixture.gitCommit]);
    const lightweight = runChecker(fixture.root, args, environment);
    assert.equal(lightweight.status, 1);
    assert.match(lightweight.stderr, /unable to resolve annotated tag/);

    const invalidPin = runChecker(fixture.root,
      [...args, '--expected-release-tag-object', 'HEAD'], environment);
    assert.equal(invalidPin.status, 1);
    assert.match(invalidPin.stderr, /usage:/);
  });

test('delivery certification rejects an ABA tag move with real evidence for the transient commit',
  async (t) => {
    const fixture = await createCertifiedCliFixture(t, 'cli-tag-aba');
    const capabilities = {
      hostedCiReady: true, harReleaseReady: true, signingReady: true,
      fallbackReady: true, appGalleryReady: true
    };
    const originalObject = runGit(fixture.root, ['rev-parse', 'refs/tags/v1.0.0']).stdout.trim();
    const baseline = await deliveryReadiness(fixture.root, capabilities, [], undefined, 'v1.0.0');
    assert.equal(baseline.deliveryReady, true, JSON.stringify(baseline));

    const publisherPath = join(fixture.root, 'tools', 'release/agc-publish.mjs');
    const publisher = await readFile(publisherPath, 'utf8');
    runGit(fixture.root, ['rm', '--quiet', 'tools/release/agc-publish.mjs']);
    runGit(fixture.root, ['-c', 'user.name=OrcaSQL Tests',
      '-c', 'user.email=orcasql-tests@example.invalid', 'commit', '--quiet',
      '--no-gpg-sign', '-m', 'Remove publisher in transient release']);
    fixture.gitCommit = runGit(fixture.root, ['rev-parse', 'HEAD']).stdout.trim();
    bindSignedCommit(fixture);
    await writeCliCampaign(fixture, fixture.campaign);
    annotateReleaseTag(fixture.root);
    const transientObject = runGit(fixture.root, ['rev-parse', 'refs/tags/v1.0.0']).stdout.trim();
    assert.deepEqual(certificationViolations(fixture.root, spawnSync, 'v1.0.0'), []);
    runGit(fixture.root, ['update-ref', 'refs/tags/v1.0.0', originalObject]);
    await writeFile(publisherPath, publisher);

    const result = await deliveryReadiness(fixture.root, capabilities, [],
      (root, tag, tagObject) => {
        runGit(root, ['update-ref', 'refs/tags/v1.0.0', transientObject]);
        try {
          return certificationViolations(root, spawnSync, tag, tagObject);
        } finally {
          runGit(root, ['update-ref', 'refs/tags/v1.0.0', originalObject]);
        }
      }, 'v1.0.0');
    assert.equal(result.implementationAvailable, true);
    assert.equal(result.certificationComplete, false);
    assert.equal(result.deliveryReady, false);
    assert.match(result.certificationBlockers.join('\n'), /pinned delivery tag object/);
  });

test('requires one matching R12 AppGallery publication record when requested', async (t) => {
  const fixture = await createExecutedFixture(t, 'publication');
  fixture.campaign.signedRuns = await createPassingSignedRuns(fixture);

  assert.match(
    mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot,
      { requireAppGalleryPublication: true }
    ).join('\n'),
    /AppGallery publication evidence is required/
  );

  fixture.campaign.publicationRuns = [{
    runId: 'appgallery-v1-0-0',
    scenarioId: 'appgallery-publication',
    requirements: ['R12'],
    releaseBlocking: true,
    releaseTag: 'v1.0.0',
    sourceCommit: 'd'.repeat(40),
    signedArtifactSha256: fixture.campaign.signedRuns[0].signedArtifact.sha256,
    destination: 'appgallery-production',
    resultIdentifier: 'publication-record-1',
    resultStatus: 'published',
    observedAtUtc: '2026-08-30T01:00:00Z',
    verdict: 'pass',
    evidence: [
      await writeArtifact(fixture.evidenceRoot, 'artifacts/publication.txt', 'status=published\n')
    ]
  }];
  assert.deepEqual(
    mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot,
      {
        requireSignedSmoke: true,
        requireAppGalleryPublication: true,
        expectedReleaseTag: 'v1.0.0',
        expectedSourceCommit: 'd'.repeat(40)
      }
    ),
    []
  );

  fixture.campaign.publicationRuns[0].signedArtifactSha256 = 'f'.repeat(64);
  assert.match(
    mysqlV1EvidenceViolations(
      fixture.campaign,
      fixture.evidenceRoot,
      { requireAppGalleryPublication: true }
    ).join('\n'),
    /publication signed HAP hash must match signed smoke/
  );
});

test('binds publication evidence to the approved destination and successful status', async (t) => {
  const fixture = await createExecutedFixture(t, 'publication-contract');
  const signedRuns = await createPassingSignedRuns(fixture);
  const signedRun = signedRuns[0];
  const publication = await createPublicationRun(
    fixture,
    signedRun,
    'publication-contract-v1'
  );
  fixture.campaign.signedRuns = signedRuns;
  fixture.campaign.publicationRuns = [publication];

  publication.destination = 'unapproved-destination';
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /destination: must match the approved AppGallery destination/
  );

  publication.destination = 'appgallery-production';
  publication.resultStatus = 'failed';
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /resultStatus: must equal the approved success status/
  );

  publication.resultStatus = 'published';
  fixture.releasePrerequisites.appGallery.approved = false;
  await writeJson(
    join(fixture.root, 'release', 'config', 'release-prerequisites.json'),
    fixture.releasePrerequisites
  );
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /publication validation requires an approved AppGallery contract/
  );
});

test('requires an executed campaign before accepting AppGallery publication', async (t) => {
  const fixture = await createFrozenFixture(t, 'publication-phase');
  const signedRun = await createSignedRun(
    fixture,
    'signed-tablet',
    'tablet-api24-pending'
  );
  fixture.campaign.signedRuns = [signedRun];
  fixture.campaign.publicationRuns = [
    await createPublicationRun(fixture, signedRun, 'publication-too-early')
  ];

  assert.match(
    mysqlV1EvidenceViolations(
    fixture.campaign,
    fixture.evidenceRoot,
    { requireAppGalleryPublication: true }
    ).join('\n'),
    /AppGallery publication requires campaign status executed/
  );
});

test('binds AppGallery artifact type and size limits to signed HAP metadata', async (t) => {
  const fixture = await createExecutedFixture(t, 'publication-artifact-contract');
  const signedRuns = await createPassingSignedRuns(fixture);
  const signedRun = signedRuns[0];
  fixture.campaign.signedRuns = signedRuns;
  fixture.campaign.publicationRuns = [
    await createPublicationRun(fixture, signedRun, 'publication-artifact-contract')
  ];

  fixture.releasePrerequisites.appGallery.acceptedArtifactType = 'har';
  await writeJson(
    join(fixture.root, 'release', 'config', 'release-prerequisites.json'),
    fixture.releasePrerequisites
  );
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /acceptedArtifactType: must accept the signed HAP role/
  );

  fixture.releasePrerequisites.appGallery.acceptedArtifactType = 'hap';
  fixture.releasePrerequisites.appGallery.artifactSizeLimitBytes =
    signedRun.signedArtifact.byteLength - 1;
  await writeJson(
    join(fixture.root, 'release', 'config', 'release-prerequisites.json'),
    fixture.releasePrerequisites
  );
  assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /signed HAP exceeds artifactSizeLimitBytes/
  );
});

test('requires run IDs to be globally unique across functional, signed, and publication rows',
  async (t) => {
    const fixture = await createExecutedFixture(t, 'global-run-ids');
    const signedRuns = await createPassingSignedRuns(fixture);
    const signed = signedRuns[0];
    const publication = await createPublicationRun(fixture, signed, 'publication-v1');
    fixture.campaign.signedRuns = signedRuns;
    fixture.campaign.publicationRuns = [publication];
    const mainRunId = fixture.campaign.runs[0].runId;

    signed.runId = mainRunId;
    assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /duplicate run ID .* across runs, signedRuns, and publicationRuns/
    );

    signed.runId = 'signed-tablet';
    publication.runId = signed.runId;
    assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /duplicate run ID signed-tablet across runs, signedRuns, and publicationRuns/
    );

    publication.runId = mainRunId;
    assert.match(
    mysqlV1EvidenceViolations(fixture.campaign, fixture.evidenceRoot).join('\n'),
    /duplicate run ID .* across runs, signedRuns, and publicationRuns/
    );
});

test('validates artifact-store upload kinds and upload results', async (t) => {
  const fixture = await createFrozenFixture(t, 'artifact-upload-contract');
  assert.deepEqual(
    artifactUploadKindViolations('signature-evidence', fixture.storage),
    []
  );
  assert.match(
    artifactUploadKindViolations('unknown-kind', fixture.storage).join('\n'),
    /unknown artifact kind/
  );
  assert.deepEqual(
    artifactUploadResultViolations(
      { storageRecordId: 'records/upload-1' },
      fixture.storage
    ),
    []
  );
  assert.match(
    artifactUploadResultViolations(
      { storageRecordId: 'contains spaces' },
      fixture.storage
    ).join('\n'),
    /recordIdPattern/
  );
  assert.deepEqual(
    manifestResolutionResultViolations(
      { manifestStorageRecordId: 'v1.0.0/hap/manifest.json' },
      fixture.storage,
      { releaseTag: 'v1.0.0', role: 'hap' }
    ),
    []
  );
  assert.match(
    manifestResolutionResultViolations(
      { manifestStorageRecordId: '' },
      fixture.storage,
      { releaseTag: 'v1.0.0', role: 'hap' }
    ).join('\n'),
    /manifestStorageRecordId/
  );
});

test('binds manifest resolution to the requested tag and artifact role', async (t) => {
  const fixture = await createFrozenFixture(t, 'manifest-resolution');
  assert.match(
    manifestResolutionResultViolations(
      { manifestStorageRecordId: 'records/manifest-1' },
      fixture.storage,
      { releaseTag: 'v1.0.0', role: 'hap' }
    ).join('\n'),
    /must equal v1\.0\.0\/hap\/manifest\.json/
  );
  assert.match(
    manifestResolutionResultViolations(
      { manifestStorageRecordId: 'v2.0.0/hap/manifest.json' },
      fixture.storage,
      { releaseTag: 'v1.0.0', role: 'hap' }
    ).join('\n'),
    /must equal v1\.0\.0\/hap\/manifest\.json/
  );
  assert.match(
    manifestResolutionResultViolations(
      { manifestStorageRecordId: 'v1.0.0/har/manifest.json' },
      fixture.storage,
      { releaseTag: 'v1.0.0', role: 'hap' }
    ).join('\n'),
    /must equal v1\.0\.0\/hap\/manifest\.json/
  );
  assert.deepEqual(
    artifactDownloadRequestViolations(
      {
        storageRecordId: 'records/download-1',
        destinationPath: 'C:\\release\\artifact.hap'
      },
      fixture.storage
    ),
    []
  );
});

test('storage operations and frozen evidence reject an unapproved or incomplete store',
  async (t) => {
    const blockedStorage = JSON.parse(await readFile(
      join(repoRoot, 'release', 'config', 'artifact-storage.json'),
      'utf8'
    ));
    assert.match(
      artifactUploadKindViolations('binary', blockedStorage).join('\n'),
      /requires approved artifact storage/
    );
    assert.match(
      artifactUploadResultViolations(
        { storageRecordId: 'records/upload-1' },
        blockedStorage
      ).join('\n'),
      /requires approved artifact storage/
    );
    assert.match(
      artifactDownloadRequestViolations(
        {
          storageRecordId: 'records/download-1',
          destinationPath: 'C:\\release\\artifact.hap'
        },
        blockedStorage
      ).join('\n'),
      /requires approved artifact storage/
    );
    assert.match(
      manifestResolutionResultViolations(
        { manifestStorageRecordId: 'records/manifest-1' },
        blockedStorage
      ).join('\n'),
      /requires approved artifact storage/
    );

    const incomplete = structuredClone((await createFrozenFixture(
      t,
      'incomplete-storage-base'
    )).storage);
    incomplete.recordIdPattern = '[';
    incomplete.uploadCommand = null;
    assert.match(
      artifactUploadKindViolations('binary', incomplete).join('\n'),
      /valid recordIdPattern/
    );
    assert.match(
      artifactUploadKindViolations('binary', incomplete).join('\n'),
      /valid uploadCommand/
    );

    const incompleteDownload = structuredClone(incomplete);
    incompleteDownload.recordIdPattern = '^[A-Za-z0-9._/-]+$';
    incompleteDownload.uploadCommand =
      '& $env:MYSQL_V1_UPLOAD_TOOL $env:MYSQL_V1_ARTIFACT_PATH ' +
      '$env:MYSQL_V1_ARTIFACT_KIND $env:MYSQL_V1_ARTIFACT_ROLE ' +
      '$env:MYSQL_V1_RELEASE_TAG';
    incompleteDownload.downloadCommand = null;
    assert.match(
      artifactDownloadRequestViolations(
        {
          storageRecordId: 'records/download-1',
          destinationPath: 'C:\\release\\artifact.hap'
        },
        incompleteDownload
      ).join('\n'),
      /valid downloadCommand/
    );

    const incompleteResolution = structuredClone(incompleteDownload);
    incompleteResolution.downloadCommand =
      '& $env:MYSQL_V1_DOWNLOAD_TOOL $env:MYSQL_V1_STORAGE_RECORD_ID ' +
      '$env:MYSQL_V1_DESTINATION_PATH';
    incompleteResolution.resolveManifestCommand = null;
    assert.match(
      manifestResolutionResultViolations(
        { manifestStorageRecordId: 'records/manifest-1' },
        incompleteResolution
      ).join('\n'),
      /valid resolveManifestCommand/
    );

    const frozen = await createFrozenFixture(t, 'unapproved-frozen');
    const signedRun = await createSignedRun(
      frozen,
      'unapproved-storage-signed',
      'tablet-api24-pending'
    );
    frozen.campaign.signedRuns = [signedRun];
    frozen.campaign.publicationRuns = [
      await createPublicationRun(frozen, signedRun, 'unapproved-storage-publication')
    ];
    await writeJson(
      join(frozen.root, 'release', 'config', 'artifact-storage.json'),
      blockedStorage
    );
    const frozenResult = mysqlV1EvidenceViolations(
      frozen.campaign,
      frozen.evidenceRoot
    ).join('\n');
    assert.match(
      frozenResult,
      /frozen or executed evidence requires approved artifact storage/
    );
    assert.match(frozenResult, /signed smoke validation: requires approved artifact storage/);
    assert.match(frozenResult, /publication validation: requires approved artifact storage/);

    assert.deepEqual(
      mysqlV1EvidenceViolations(campaignTemplate, evidenceRoot),
      []
    );
});

test('validates stored manifests and requires signed HAP signature evidence', async (t) => {
  const fixture = await createFrozenFixture(t, 'stored-manifest');
  const signedRun = await createSignedRun(
    fixture,
    'signed-tablet',
    'tablet-api24-pending'
  );
  const artifact = signedRun.signedArtifact;
  const manifest = {
    schemaVersion: 1,
    releaseTag: artifact.releaseTag,
    sourceCommit: artifact.sourceCommit,
    role: 'hap',
    binary: {
      fileName: artifact.fileName,
      byteLength: artifact.byteLength,
      sha256: artifact.sha256,
      storageRecordId: artifact.storageRecordId
    },
    attestation: {
      fileName: 'hap-attestation.txt',
      sha256: artifact.attestation.sha256,
      storageRecordId: 'records/hap-attestation'
    },
    signatureVerification: artifact.signatureVerification,
    createdAtUtc: '2026-08-30T00:30:00Z'
  };
  assert.deepEqual(
    storedArtifactManifestViolations(
      manifest,
      fixture.storage,
      fixture.evidenceRoot,
      {
        expectedReleaseTag: 'v1.0.0',
        expectedRole: 'hap',
        expectedSourceCommit: 'd'.repeat(40)
      }
    ),
    []
  );

  delete manifest.signatureVerification.evidenceStorageRecordId;
  assert.match(
    storedArtifactManifestViolations(
      manifest,
      fixture.storage,
      fixture.evidenceRoot,
      {
        expectedReleaseTag: 'v1.0.0',
        expectedRole: 'hap',
        expectedSourceCommit: 'd'.repeat(40)
      }
    ).join('\n'),
    /exactly one signature-evidence storage record/
  );
});

test('binds stored manifests to the caller-requested tag, role, and source commit',
  async (t) => {
    const fixture = await createFrozenFixture(t, 'stored-manifest-binding');
    const signedRun = await createSignedRun(
      fixture,
      'signed-tablet',
      'tablet-api24-pending'
    );
    const baseline = createStoredManifest(signedRun.signedArtifact);
    const expected = {
      expectedReleaseTag: 'v1.0.0',
      expectedRole: 'hap',
      expectedSourceCommit: 'd'.repeat(40)
    };
    const missingExpectations = storedArtifactManifestViolations(
      baseline,
      fixture.storage,
      fixture.evidenceRoot
    ).join('\n');
    assert.match(missingExpectations, /requested release tag is required/);
    assert.match(missingExpectations, /requested artifact role is required/);
    assert.match(missingExpectations, /expected source commit is required/);

    const wrongTag = structuredClone(baseline);
    wrongTag.releaseTag = 'v2.0.0';
    wrongTag.signatureVerification.releaseTag = 'v2.0.0';
    assert.match(
      storedArtifactManifestViolations(
        wrongTag,
        fixture.storage,
        fixture.evidenceRoot,
        expected
      ).join('\n'),
      /releaseTag: must match the requested release tag/
    );

    const wrongRole = structuredClone(baseline);
    wrongRole.role = 'har';
    wrongRole.signatureVerification = null;
    assert.match(
      storedArtifactManifestViolations(
        wrongRole,
        fixture.storage,
        fixture.evidenceRoot,
        expected
      ).join('\n'),
      /role: must match the requested artifact role/
    );

    const wrongCommit = structuredClone(baseline);
    wrongCommit.sourceCommit = 'e'.repeat(40);
    wrongCommit.signatureVerification.sourceCommit = 'e'.repeat(40);
    assert.match(
      storedArtifactManifestViolations(
        wrongCommit,
        fixture.storage,
        fixture.evidenceRoot,
        expected
      ).join('\n'),
      /sourceCommit: must match the expected source commit/
    );
  });

function cloneCampaign() {
  return structuredClone(campaignTemplate);
}

function violations(campaign, options) {
  return mysqlV1EvidenceViolations(campaign, evidenceRoot, options).join('\n');
}

function serverFamily(campaign, run) {
  return campaign.servers.find((server) => server.fixtureId === run.serverFixture)?.versionFamily;
}

function deviceType(campaign, run) {
  return campaign.devices.find((device) => device.fixtureId === run.deviceFixture)?.deviceType;
}

async function createFrozenFixture(t, name) {
  const root = await mkdtemp(join(tmpdir(), `orcasql-mysql-v1-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs'), { recursive: true });
  const temporaryEvidenceRoot = join(root, 'release', 'evidence', 'mysql-v1');
  await mkdir(join(temporaryEvidenceRoot, 'artifacts'), { recursive: true });
  await writeJson(
    join(root, 'release', 'contracts', 'mysql-v1-acceptance.json'),
    JSON.parse(await readFile(join(repoRoot, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'))
  );
  await writeJson(
    join(root, 'release', 'contracts', 'connector-required-cases.json'),
    JSON.parse(await readFile(join(repoRoot, 'release', 'contracts', 'connector-required-cases.json'), 'utf8'))
  );
  const storage = {
    schemaVersion: 1,
    approved: true,
    provider: 'test-store',
    authenticationMode: 'none',
    recordIdPattern: '^[A-Za-z0-9._/-]+$',
    uploadCommand:
      '& $env:MYSQL_V1_UPLOAD_TOOL $env:MYSQL_V1_ARTIFACT_PATH $env:MYSQL_V1_ARTIFACT_KIND ' +
      '$env:MYSQL_V1_ARTIFACT_ROLE $env:MYSQL_V1_RELEASE_TAG',
    downloadCommand:
      '& $env:MYSQL_V1_DOWNLOAD_TOOL $env:MYSQL_V1_STORAGE_RECORD_ID ' +
      '$env:MYSQL_V1_DESTINATION_PATH',
    resolveManifestCommand:
      '& $env:MYSQL_V1_MANIFEST_TOOL $env:MYSQL_V1_RELEASE_TAG $env:MYSQL_V1_ARTIFACT_ROLE',
    manifestLocatorPattern: '^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\\.json$',
    retentionDays: 30,
    secretNames: [],
    references: ['internal-test-contract']
  };
  await writeJson(join(root, 'release', 'config', 'artifact-storage.json'), storage);
  const releasePrerequisites = JSON.parse(await readFile(
    join(repoRoot, 'release', 'config', 'release-prerequisites.json'),
    'utf8'
  ));
  releasePrerequisites.appGallery = {
    approved: true,
    applicationId: 'test-application',
    vendor: 'test-vendor',
    destination: 'appgallery-production',
    acceptedArtifactType: 'hap',
    secretNames: ['AGC_CLIENT_SECRET'],
    clientIdentity: 'test-client',
    authenticationProcedure: 'test-authentication',
    endpoints: ['appgallery-api'],
    artifactSizeLimitBytes: 1000000,
    retryableStatuses: [429, 503],
    maximumRetries: 3,
    idempotencyRule: 'one publication per release tag',
    successStatus: 'published',
    successVerification: 'verify the published terminal state',
    references: ['internal-appgallery-contract']
  };
  await writeJson(
    join(root, 'release', 'config', 'release-prerequisites.json'),
    releasePrerequisites
  );

  const campaign = cloneCampaign();
  campaign.gitCommit = '0123456789abcdef0123456789abcdef01234567';
  campaign.status = 'frozen';
  campaign.buildMode = 'release';
  campaign.sourceFingerprint = '1'.repeat(64);
  campaign.syntheticDatasetApproval.approved = true;
  campaign.syntheticDatasetApproval.attestation = await writeArtifact(
    temporaryEvidenceRoot,
    'artifacts/synthetic-dataset-attestation.txt',
    [
      'status=approved',
      `profileCount=${campaign.syntheticDatasetApproval.profileIds.length}`,
      `inventorySha256=${campaign.syntheticDatasetApproval.inventorySha256}`,
      'approvalSource=test-review',
      'approvalDate=2026-08-30'
    ].join('\n') + '\n'
  );

  const artifacts = {};
  for (const [key, role, fileName, byteLength, sha256, storageRecordId] of [
    ['har', 'har', 'orcasql-core.har', 101, 'a'.repeat(64), 'records/har'],
    ['hap', 'hap', 'entry.hap', 202, 'b'.repeat(64), 'records/hap'],
    ['testHap', 'test-hap', 'entry-test.hap', 303, 'c'.repeat(64), 'records/test-hap']
  ]) {
    const attestation = [
      `role=${role}`,
      `fileName=${fileName}`,
      `byteLength=${byteLength}`,
      `sha256=${sha256}`,
      `storageRecordId=${storageRecordId}`
    ].join('\n') + '\n';
    const ref = await writeArtifact(
      temporaryEvidenceRoot,
      `artifacts/${role}-attestation.txt`,
      attestation
    );
    artifacts[key] = { role, fileName, byteLength, sha256, storageRecordId, attestation: ref };
  }
  campaign.artifacts = artifacts;

  const executed = campaign.runs.find((run) =>
    run.sourceCaseId === 'tls-system-ca-fast-auth' &&
    deviceType(campaign, run) === 'tablet');
  const device = campaign.devices.find((value) => value.fixtureId === executed.deviceFixture);
  device.approved = true;
  device.attestation = await writeArtifact(
    temporaryEvidenceRoot,
    'artifacts/tablet-attestation.txt',
    deviceSelectorApprovalFixture(device, 'offline-device-key')
  );
  const server = campaign.servers.find((value) => value.fixtureId === executed.serverFixture);
  server.approved = true;
  server.attestation = await writeArtifact(
    temporaryEvidenceRoot,
    'artifacts/server-attestation.txt',
    'fixtureStatus=approved\n'
  );
  const procedureIds = approveScenarioProcedures(campaign, executed.scenarioId);
  executed.procedureIds = procedureIds;
  executed.procedureResults = procedureResults(campaign, procedureIds);
  executed.observed = 'Expected success was observed.';
  executed.connectorCase.observation = {
    result: 'success',
    serverProduct: 'MySQL',
    serverVersion: '8.4.x',
    tlsActive: true,
    observedAtUtc: '2026-08-30T00:00:01Z'
  };
  executed.verdict = 'pass';
  executed.blockedReason = '';
  executed.evidence = [
    await writeArtifact(temporaryEvidenceRoot, 'artifacts/run-result.txt', 'status=pass\n')
  ];

  return {
    campaign,
    evidenceRoot: temporaryEvidenceRoot,
    releasePrerequisites,
    root,
    storage
  };
}

async function createLabReadyFixture(t, name) {
  const fixture = await createFrozenFixture(t, name);
  const attestation = await writeArtifact(
    fixture.evidenceRoot,
    'artifacts/lab-ready-fixture-attestation.txt',
    'fixtureStatus=approved\n'
  );
  for (const device of fixture.campaign.devices) {
    device.approved = true;
    device.attestation = await writeArtifact(
      fixture.evidenceRoot,
      `artifacts/${device.fixtureId}-selector.txt`,
      deviceSelectorApprovalFixture(device, 'offline-device-key')
    );
  }
  for (const server of fixture.campaign.servers) {
    server.approved = true;
    server.attestation = attestation;
  }
  for (const procedure of fixture.campaign.procedures) {
    approveProcedure(procedure);
  }
  for (const run of fixture.campaign.runs) {
    run.procedureResults = [];
    run.verdict = 'blocked';
    run.blockedReason = 'Awaiting release candidate freeze.';
    run.evidence = [];
    if (run.connectorCase !== null) {
      run.connectorCase.observation = null;
    }
    if (run.backupMigrationCase !== null) {
      run.backupMigrationCase.observation = null;
    }
  }
  fixture.campaign.gitCommit = '0'.repeat(40);
  fixture.campaign.status = 'blocked';
  fixture.campaign.buildMode = 'pending';
  fixture.campaign.sourceFingerprint = '0'.repeat(64);
  fixture.campaign.artifacts = null;
  return fixture;
}

async function createExecutedFixture(t, name) {
  const fixture = await createFrozenFixture(t, name);
  const fixtureAttestation = await writeArtifact(
    fixture.evidenceRoot,
    'artifacts/executed-fixture-attestation.txt',
    'fixtureStatus=approved\n'
  );
  for (const device of fixture.campaign.devices) {
    device.approved = true;
    device.attestation = await writeArtifact(
      fixture.evidenceRoot,
      `artifacts/${device.fixtureId}-selector.txt`,
      deviceSelectorApprovalFixture(device, 'offline-device-key')
    );
  }
  for (const server of fixture.campaign.servers) {
    server.approved = true;
    server.attestation = fixtureAttestation;
  }
  for (const procedure of fixture.campaign.procedures) {
    approveProcedure(procedure);
  }
  const runEvidence = await writeArtifact(
    fixture.evidenceRoot,
    'artifacts/executed-run.txt',
    'status=pass\n'
  );
  for (const run of fixture.campaign.runs) {
    if (run.releaseBlocking !== true) continue;
    run.procedureIds = scenarioProcedureIds(fixture.campaign, run.scenarioId);
    run.procedureResults = procedureResults(fixture.campaign, run.procedureIds);
    run.observed = 'The documented expected behavior was observed.';
    run.verdict = 'pass';
    run.blockedReason = '';
    run.evidence = [runEvidence];
    if (run.connectorCase !== null) {
      run.connectorCase.observation = {
        result: run.connectorCase.expectedOutcome,
        observedAtUtc: '2026-08-30T00:00:01Z'
      };
    }
    if (run.backupMigrationCase !== null) {
      run.backupMigrationCase.observation =
        structuredClone(acceptanceTemplate.backupMigrationExpected);
    }
  }
  fixture.campaign.status = 'executed';
  return fixture;
}

async function createFunctionalFixture(t, name) {
  const fixture = await createExecutedFixture(t, name);
  for (const run of fixture.campaign.runs) {
    if (run.releaseBlocking !== true || run.scenarioId !== 'logging-pii-audit') continue;
    run.procedureResults = [];
    run.verdict = 'blocked';
    run.blockedReason = 'Awaiting logging privacy audit.';
    run.evidence = [];
  }
  fixture.campaign.status = 'functional-executed';
  return fixture;
}

async function writeCliCampaign(fixture, campaign) {
  const campaignPath = join(fixture.evidenceRoot, 'campaign.json');
  await writeJson(campaignPath, campaign);
  if (!fixture.gitCommit) {
    runGit(fixture.root, ['init', '--quiet']);
    runGit(fixture.root, ['add', '.']);
    runGit(fixture.root, [
      '-c', 'user.name=OrcaSQL Tests',
      '-c', 'user.email=orcasql-tests@example.invalid',
      'commit',
      '--quiet',
      '--no-gpg-sign',
      '-m',
      'test fixture'
    ]);
    fixture.gitCommit = runGit(fixture.root, ['rev-parse', 'HEAD']).stdout.trim();
  }
  if (campaign.status !== 'blocked') {
    campaign.gitCommit = fixture.gitCommit;
    campaign.sourceFingerprint = createHash('sha256').digest('hex');
    await writeJson(campaignPath, campaign);
  }
}

function runChecker(root, args, env = process.env) {
  return spawnSync(process.execPath, [checkerPath, '--root', root, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env
  });
}

function runGit(root, args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(result.status, 0, result.stderr);
  return result;
}

async function createCertifiedCliFixture(t, name) {
  const fixture = await createExecutedFixture(t, name);
  for (const workflow of ['build', 'release', 'version-preparation']) {
    const path = join(fixture.root, '.github', 'workflows', `${workflow}.yml`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'name: fixture\non: workflow_dispatch\njobs:\n' +
      '  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run build:core\n');
  }
  const actionPath = join(fixture.root, '.github', 'actions', 'setup-harmonyos', 'action.yml');
  await mkdir(dirname(actionPath), { recursive: true });
  await writeFile(actionPath, 'name: fixture\nruns:\n  using: composite\n  steps: []\n');
  for (const tool of [
    'release/release-cli.mjs', 'release/release-policy.mjs',
    'branches/branch-policy.mjs', 'branches/branch-workflow.mjs',
    'release/release-version.mjs', 'release/prepare-release-version.mjs',
    'shared/release-io.mjs', 'release/release-credentials.mjs',
    'release/sdk-signing-provider.mjs', 'release/setup-harmonyos.mjs',
    'release/build-unsigned.mjs', 'release/build-app.mjs',
    'release/app-release-artifact.mjs', 'release/toolchain-zip.mjs',
    'harmonyos/run-hvigor.mjs', 'checks/check-arkdb-driver.mjs', 'release/set-app-version.mjs',
    'release/release-har.mjs', 'release/materialize-signing.mjs',
    'release/run-fallback-signing.mjs', 'release/agc-publish.mjs',
    'release/check-release-readiness.mjs', 'release/delivery-readiness.mjs',
    'shared/source-fingerprint.mjs', 'evidence/check-mysql-v1-evidence.mjs',
    'evidence/mysql-v1-evidence-input.mjs'
  ]) {
    const path = join(fixture.root, 'tools', tool);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path,
      'export async function run(adapter) { return adapter.execute(); }\n');
  }
  await writeFile(join(fixture.root, 'tools', 'release/invoke-local-app-release.ps1'), '# Synthetic availability fixture.\n');
  fixture.campaign.signedRuns = await createPassingSignedRuns(fixture);
  fixture.campaign.publicationRuns = [
    await createPublicationRun(fixture, fixture.campaign.signedRuns[0], 'cli-publication')
  ];
  await writeCliCampaign(fixture, fixture.campaign);
  bindSignedCommit(fixture);
  await writeCliCampaign(fixture, fixture.campaign);
  annotateReleaseTag(fixture.root);
  return fixture;
}

function bindSignedCommit(fixture) {
  for (const run of fixture.campaign.signedRuns) {
    run.signedArtifact.sourceCommit = fixture.gitCommit;
    run.signedArtifact.signatureVerification.sourceCommit = fixture.gitCommit;
  }
  for (const run of fixture.campaign.publicationRuns) {
    run.sourceCommit = fixture.gitCommit;
  }
}

function annotateReleaseTag(root) {
  runGit(root, ['-c', 'user.name=OrcaSQL Tests',
    '-c', 'user.email=orcasql-tests@example.invalid', '-c', 'tag.gpgsign=false',
    'tag', '-f', '-a', 'v1.0.0', '-m', 'Release fixture']);
}

async function createSignedRun(fixture, runId, deviceFixture) {
  const procedureIds = approveScenarioProcedures(
    fixture.campaign,
    'signed-hap-smoke'
  );
  const signedArtifact = {
    ...structuredClone(fixture.campaign.artifacts.hap),
    releaseTag: 'v1.0.0',
    sourceCommit: 'd'.repeat(40),
    signatureVerification: {
      mechanism: 'test-signature-verifier',
      verifier: 'approved-test-verifier',
      verdict: 'pass',
      releaseTag: 'v1.0.0',
      sourceCommit: 'd'.repeat(40),
      observedAtUtc: '2026-08-30T00:30:00Z',
      evidenceStorageRecordId: 'records/signature-evidence',
      evidence: await writeArtifact(
        fixture.evidenceRoot,
        `artifacts/${runId}-signature.txt`,
        'signatureStatus=pass\n'
      )
    }
  };
  return {
    runId,
    sourceCaseId: null,
    deviceFixture,
    serverFixture: 'mysql8-system-ca-fast',
    scenarioId: 'signed-hap-smoke',
    requirements: ['R9'],
    releaseBlocking: true,
    projectToConnectorMatrix: false,
    repetitions: 1,
    procedureIds,
    procedureResults: procedureResults(
      fixture.campaign,
      procedureIds,
      '2026-08-30T00:31:00Z',
      '2026-08-30T00:31:02Z'
    ),
    preconditions: ['The final signed HAP and approved fixture are available.'],
    steps: ['Execute the signed-HAP smoke procedure.'],
    expected: 'The signed application completes the release smoke path.',
    observed: 'The signed application completed the release smoke path.',
    connectorCase: null,
    backupMigrationCase: null,
    verdict: 'pass',
    blockedReason: '',
    evidence: [
      await writeArtifact(
        fixture.evidenceRoot,
        `artifacts/${runId}-result.txt`,
        'status=pass\n'
      )
    ],
    signedArtifact
  };
}

async function createPassingSignedRuns(fixture) {
  return Promise.all(fixture.campaign.devices
    .filter((device) => device.approved)
    .map((device) => createSignedRun(
      fixture,
      `signed-${device.deviceType}`,
      device.fixtureId
    )));
}

async function createPublicationRun(fixture, signedRun, runId) {
  return {
    runId,
    scenarioId: 'appgallery-publication',
    requirements: ['R12'],
    releaseBlocking: true,
    releaseTag: signedRun.signedArtifact.releaseTag,
    sourceCommit: signedRun.signedArtifact.sourceCommit,
    signedArtifactSha256: signedRun.signedArtifact.sha256,
    destination: 'appgallery-production',
    resultIdentifier: `${runId}-record`,
    resultStatus: 'published',
    observedAtUtc: '2026-08-30T01:00:00Z',
    verdict: 'pass',
    evidence: [
      await writeArtifact(
        fixture.evidenceRoot,
        `artifacts/${runId}.txt`,
        'status=published\n'
      )
    ]
  };
}

function createStoredManifest(artifact) {
  return {
    schemaVersion: 1,
    releaseTag: artifact.releaseTag,
    sourceCommit: artifact.sourceCommit,
    role: 'hap',
    binary: {
      fileName: artifact.fileName,
      byteLength: artifact.byteLength,
      sha256: artifact.sha256,
      storageRecordId: artifact.storageRecordId
    },
    attestation: {
      fileName: 'hap-attestation.txt',
      sha256: artifact.attestation.sha256,
      storageRecordId: 'records/hap-attestation'
    },
    signatureVerification: structuredClone(artifact.signatureVerification),
    createdAtUtc: '2026-08-30T00:30:00Z'
  };
}

function approveScenarioProcedures(campaign, scenarioId) {
  const ids = scenarioProcedureIds(campaign, scenarioId);
  for (const procedureId of ids) {
    approveProcedure(campaign.procedures.find((value) =>
      value.procedureId === procedureId));
  }
  return ids;
}

function scenarioProcedureIds(campaign, scenarioId) {
  const policy = acceptanceTemplate.requiredProcedurePurposesByScenario[scenarioId];
  const purposes = [
    ...policy.allOf,
    ...(policy.oneOf.length > 0 ? [policy.oneOf[0]] : [])
  ];
  return purposes.map((purpose) =>
    campaign.procedures.find((procedure) => procedure.purpose === purpose).procedureId);
}

function approveProcedure(procedure) {
  procedure.approved = true;
  const variable = procedure.purpose.replaceAll('-', '_').toUpperCase();
  procedure.command = `& $env:MYSQL_V1_${variable}`;
  procedure.references = [`internal-${procedure.purpose}-procedure`];
}

function procedureResults(
  campaign,
  procedureIds,
  startedAtUtc = '2026-08-30T00:00:00Z',
  finishedAtUtc = '2026-08-30T00:00:01Z'
) {
  return procedureIds.map((procedureId) => {
    const procedure = campaign.procedures.find((value) =>
      value.procedureId === procedureId);
    return {
      procedureId,
      observedExitCode: procedure.expectedExitCode,
      startedAtUtc,
      finishedAtUtc
    };
  });
}

async function writeArtifact(root, relativePath, content) {
  const path = join(root, ...relativePath.split('/'));
  await mkdir(dirname(path), { recursive: true });
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  await writeFile(path, bytes);
  return {
    path: relativePath,
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
