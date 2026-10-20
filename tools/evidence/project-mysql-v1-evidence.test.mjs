import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkMysqlV1EvidenceProjections,
  projectMysqlV1Evidence,
  writeMysqlV1EvidenceProjections
} from './project-mysql-v1-evidence.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const campaignPath = join(
  repoRoot,
  'release',
  'evidence',
  'mysql-v1',
  'campaign.json'
);
const campaignTemplate = JSON.parse(await readFile(campaignPath, 'utf8'));
const toolPath = join(repoRoot, 'tools', 'evidence/project-mysql-v1-evidence.mjs');

test('projects the blocked campaign into connector, editor, metrics, and roadmap views', () => {
  const projections = projectMysqlV1Evidence(campaignTemplate);
  const projectedRuns = campaignTemplate.runs.filter((run) =>
    run.projectToConnectorMatrix);

  assert.equal(projections.connector.cases.length, projectedRuns.length);
  assert.equal(
    projections.connector.cases[0].caseId,
    `${projectedRuns[0].sourceCaseId}-tablet`
  );
  assert.ok(projections.connector.cases.every((row) =>
    row.verdict === 'blocked' &&
    !Object.hasOwn(row, 'observation') &&
    !Object.hasOwn(row, 'evidence')));

  assert.equal(projections.editor.rows.length, 12);
  assert.deepEqual(
    [...new Set(projections.editor.rows.map((row) => row.scenarioId))],
    [
      'retained-web-state',
      'mixed-profile-activation',
      'large-grid-interaction',
      'screen-reader-order',
      'font-scaling',
      'worker-web-recovery'
    ]
  );
  assert.ok(projections.editor.rows.every((row) =>
    row.osVersion === 'unverified' &&
    row.apiLevel === 24 &&
    row.evidence.length === 0));

  assert.match(projections.serverMetricsMarkdown, /server-metrics-overview-processes/);
  assert.match(projections.serverMetricsMarkdown, /\| blocked \|/);
  assert.equal(
    projections.serverMetricsMarkdown.split('\n\n')[1],
    'Generated from `release/evidence/mysql-v1/campaign.json`. ' +
    'The summary intentionally excludes observations, artifact text, device models, server versions, ' +
    'authentication profiles, TLS profiles, endpoints, and process or metric values.'
  );
  assert.match(projections.roadmapSummaryMarkdown, /Blocked requirement IDs/);
  assert.match(projections.roadmapSummaryMarkdown, /C4/);
  const blockedRequirements = projections.roadmapSummaryMarkdown
    .split('\n')
    .find((line) => line.startsWith('- Blocked requirement IDs:'));
  assert.match(blockedRequirements, /`R9`/);
  assert.match(blockedRequirements, /`R12`/);
  assert.deepEqual(projections.artifactCopies, []);
});

test('refuses editor projection shapes rejected by the downstream validator', () => {
  const campaign = structuredClone(campaignTemplate);
  const editorRun = campaign.runs.find((run) =>
    run.scenarioId === 'editor-retained-state' &&
    run.deviceFixture === 'tablet-api24-pending');
  campaign.runs.push({
    ...structuredClone(editorRun),
    runId: `${editorRun.runId}-duplicate`
  });

  assert.throws(
    () => projectMysqlV1Evidence(campaign),
    /duplicate projected editor scenario tablet-api24-pending\/editor-retained-state/
  );
});

test('projects structured observations and rewrites artifact paths without embedding contents',
  () => {
    const campaign = createProjectionCampaign();
    const projections = projectMysqlV1Evidence(campaign);

    assert.deepEqual(projections.connector.cases[0], {
      caseId: 'tls-system-ca-fast-auth-tablet',
      requirements: ['C4', 'C10'],
      deviceFixture: 'tablet-api24-a',
      serverFixture: 'mysql8-system-ca-fast',
      sslMode: 'verify_identity',
      expectedOutcome: 'success',
      observation: {
        result: 'success',
        serverProduct: 'MySQL',
        serverVersion: '8.4.x',
        tlsActive: true
      },
      verdict: 'pass',
      evidence: [{
        path: 'artifacts/connector-pass/run.txt',
        sha256: 'a'.repeat(64)
      }]
    });
    assert.equal(
      projections.editor.rows[0].scenarioId,
      'retained-web-state'
    );
    assert.equal(
      projections.editor.rows[0].evidence[0].path,
      'artifacts/editor-pass/run.txt'
    );
    assert.ok(projections.artifactCopies.some((copy) =>
      copy.destinationPath ===
      'release/evidence/mysql-v1/projections/connector/artifacts/connector-pass/run.txt'));
    assert.ok(projections.artifactCopies.some((copy) =>
      copy.destinationPath ===
      'release/evidence/mysql-v1/projections/sql-editor/artifacts/editor-pass/run.txt'));
    const serialized = JSON.stringify(projections);
    assert.doesNotMatch(serialized, /artifact-private-content/);
    assert.doesNotMatch(projections.serverMetricsMarkdown, /private-model|private-auth/);
    assert.doesNotMatch(projections.roadmapSummaryMarkdown, /private-model|private-auth/);
  });

test('does not let experimental C5 failures mark shared MySQL requirements failed', () => {
  const campaign = createProjectionCampaign();
  campaign.runs = campaign.runs.filter((run) => run.runId === 'connector-pass');
  campaign.runs.push({
    ...structuredClone(campaign.runs[0]),
    runId: 'mariadb-fail',
    sourceCaseId: 'mariadb-handshake',
    requirements: ['C5', 'C10'],
    releaseBlocking: false,
    verdict: 'fail',
    connectorCase: {
      sslMode: 'required',
      expectedOutcome: 'success',
      observation: {
        result: 'failure'
      }
    }
  });

  const summary = projectMysqlV1Evidence(campaign).roadmapSummaryMarkdown;
  assert.match(summary, /Passed requirement IDs: `C10`/);
  assert.match(summary, /Failed requirement IDs: `C5`/);
  assert.doesNotMatch(summary, /Failed requirement IDs:[^\n]*`C10`/);
});

test('keeps R9 blocked until every approved device has passing signed smoke', () => {
  const campaign = createProjectionCampaign();
  campaign.devices.push({
    ...structuredClone(campaign.devices[0]),
    fixtureId: '2in1-api24-a',
    deviceType: '2in1'
  });
  campaign.signedRuns = [{
    runId: 'signed-tablet',
    deviceFixture: 'tablet-api24-a',
    requirements: ['R9'],
    releaseBlocking: true,
    verdict: 'pass'
  }];

  let summary = projectMysqlV1Evidence(campaign).roadmapSummaryMarkdown;
  assert.match(
    summary.split('\n').find((line) => line.startsWith('- Blocked requirement IDs:')),
    /`R9`/
  );
  assert.doesNotMatch(
    summary.split('\n').find((line) => line.startsWith('- Passed requirement IDs:')),
    /`R9`/
  );

  campaign.signedRuns.push({
    runId: 'signed-2in1',
    deviceFixture: '2in1-api24-a',
    requirements: ['R9'],
    releaseBlocking: true,
    verdict: 'pass'
  });
  summary = projectMysqlV1Evidence(campaign).roadmapSummaryMarkdown;
  assert.match(
    summary.split('\n').find((line) => line.startsWith('- Passed requirement IDs:')),
    /`R9`/
  );
});

test('preserves nested artifact paths when basenames match', () => {
  const campaign = createProjectionCampaign();
  campaign.runs[0].evidence = [
    {
      path: 'artifacts/logs/result.txt',
      sha256: 'a'.repeat(64)
    },
    {
      path: 'artifacts/screenshots/result.txt',
      sha256: 'b'.repeat(64)
    }
  ];

  const projections = projectMysqlV1Evidence(campaign);
  assert.deepEqual(
    projections.connector.cases[0].evidence.map((artifact) => artifact.path),
    [
      'artifacts/connector-pass/logs/result.txt',
      'artifacts/connector-pass/screenshots/result.txt'
    ]
  );
  assert.deepEqual(
    projections.artifactCopies.map((copy) => copy.destinationPath),
    [
      'release/evidence/mysql-v1/projections/connector/artifacts/connector-pass/logs/result.txt',
      'release/evidence/mysql-v1/projections/connector/artifacts/connector-pass/screenshots/result.txt',
      'release/evidence/mysql-v1/projections/sql-editor/artifacts/editor-pass/run.txt'
    ]
  );
});

test('writer creates regular byte-for-byte copies and preserves non-generated roadmap content',
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'orcasql-projection-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const campaign = createProjectionCampaign();
    const sourcePath = join(
      root,
      'release',
      'evidence',
      'mysql-v1',
      'artifacts',
      'run.txt'
    );
    await mkdir(dirname(sourcePath), { recursive: true });
    const artifactContent = 'artifact-private-content\n';
    const artifactSha = createHash('sha256').update(artifactContent).digest('hex');
    await writeFile(sourcePath, artifactContent, 'utf8');
    for (const run of campaign.runs.filter((value) => value.evidence.length > 0)) {
      run.evidence[0].sha256 = artifactSha;
    }
    await mkdir(join(root, 'docs'), { recursive: true });
    await writeFile(join(root, 'docs', 'roadmap.md'), '# Existing roadmap\n\nKeep this text.\n',
      'utf8');

    await writeMysqlV1EvidenceProjections(campaign, root);
    assert.deepEqual(
      await checkMysqlV1EvidenceProjections(campaign, root),
      []
    );

    for (const relativePath of [
      'release/evidence/mysql-v1/projections/connector/live-compatibility-matrix.json',
      'release/evidence/mysql-v1/projections/sql-editor/matrix.json',
      'docs/server-metrics/evidence.md',
      'docs/roadmap.md'
    ]) {
      const path = join(root, ...relativePath.split('/'));
      const text = await readFile(path, 'utf8');
      await writeFile(path, text.replaceAll('\n', '\r\n'), 'utf8');
    }

    assert.deepEqual(
      await checkMysqlV1EvidenceProjections(campaign, root),
      []
    );

    for (const relativePath of [
      'release/evidence/mysql-v1/projections/connector/artifacts/connector-pass/run.txt',
      'release/evidence/mysql-v1/projections/sql-editor/artifacts/editor-pass/run.txt'
    ]) {
      const path = join(root, ...relativePath.split('/'));
      const metadata = await lstat(path);
      assert.equal(metadata.isFile(), true);
      assert.equal(metadata.isSymbolicLink(), false);
      assert.equal(await readFile(path, 'utf8'), 'artifact-private-content\n');
    }
    const roadmap = await readFile(join(root, 'docs', 'roadmap.md'), 'utf8');
    assert.match(roadmap, /Keep this text\./);
    assert.match(roadmap, /mysql-v1-evidence-summary:start/);

    for (const [path, expected, mutate] of [
      [
        join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'live-compatibility-matrix.json'),
        /connector projection is stale/,
        (value) => `${value}\n`
      ],
      [
        join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'matrix.json'),
        /editor projection is stale/,
        (value) => `${value}\n`
      ],
      [
        join(root, 'docs', 'server-metrics', 'evidence.md'),
        /server-metrics projection is stale/,
        (value) => value.replace('Generated from', 'Stale projection from')
      ],
      [
        join(root, 'docs', 'roadmap.md'),
        /roadmap projection is stale/,
        (value) => value.replace('### MySQL v1 evidence summary', '### Stale summary')
      ]
    ]) {
      await writeFile(path, mutate(await readFile(path, 'utf8')), 'utf8');
      assert.match(
        (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
        expected
      );
      await writeMysqlV1EvidenceProjections(campaign, root);
    }

    const connectorProjection = join(
      root,
      'release',
      'evidence',
      'mysql-v1',
      'projections',
      'connector',
      'live-compatibility-matrix.json'
    );
    const connectorText = await readFile(connectorProjection, 'utf8');
    await writeFile(connectorProjection, connectorText.replace('\n', '\r'), 'utf8');
    assert.match(
      (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
      /connector projection is stale/
    );
    await writeMysqlV1EvidenceProjections(campaign, root);

    const copiedArtifact = join(
      root,
      'release',
      'evidence',
      'mysql-v1',
      'projections',
      'connector',
      'artifacts',
      'connector-pass',
      'run.txt'
    );
    await writeFile(copiedArtifact, 'tampered\n', 'utf8');
    assert.match(
      (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
      /projected artifact SHA-256 mismatch/
    );

    await writeMysqlV1EvidenceProjections(campaign, root);
    const staleArtifact = join(
      root,
      'release',
      'evidence',
      'mysql-v1',
      'projections',
      'connector',
      'artifacts',
      'removed-run',
      'stale.txt'
    );
    await mkdir(dirname(staleArtifact), { recursive: true });
    await writeFile(staleArtifact, 'stale\n', 'utf8');
    assert.match(
      (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
      /unexpected projected artifact/
    );
    await writeMysqlV1EvidenceProjections(campaign, root);
    await assert.rejects(lstat(staleArtifact), { code: 'ENOENT' });

    const roadmapPath = join(root, 'docs', 'roadmap.md');
    await writeFile(
      roadmapPath,
      `${await readFile(roadmapPath, 'utf8')}${projectMysqlV1Evidence(campaign).roadmapSummaryMarkdown}`,
      'utf8'
    );
    assert.match(
      (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
      /roadmap projection: projection markers must occur exactly once/
    );
  });

test('cli resolves repository paths without depending on cwd', () => {
  const result = spawnSync(process.execPath, [toolPath, '--dry-run'], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MySQL v1 evidence projections are valid\./);

  const check = spawnSync(process.execPath, [toolPath, '--check'], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /MySQL v1 evidence projections are current\./);
});

test('rejects a linked ancestor above a projection artifact root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-projection-linked-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outside = await mkdtemp(join(tmpdir(), 'orcasql-projection-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const projectionsRoot = join(root, 'release', 'evidence', 'mysql-v1', 'projections');
  await mkdir(projectionsRoot, { recursive: true });
  await mkdir(join(outside, 'artifacts'), { recursive: true });
  const sentinel = join(outside, 'artifacts', 'sentinel.txt');
  await writeFile(sentinel, 'outside\n', 'utf8');
  try {
    await symlink(outside, join(projectionsRoot, 'connector'), 'junction');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) {
      t.skip(`junction creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  await assert.rejects(
    writeMysqlV1EvidenceProjections(createProjectionCampaign(), root),
    /projection artifact root path must not contain symbolic links or junctions/
  );
  assert.equal(await readFile(sentinel, 'utf8'), 'outside\n');
});

test('rejects linked JSON and Markdown projection destinations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-projection-linked-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeMysqlV1EvidenceProjections(campaignTemplate, root);
  const outside = await mkdtemp(join(tmpdir(), 'orcasql-projection-output-target-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outsideRoadmap = join(outside, 'roadmap.md');
  await writeFile(outsideRoadmap, 'outside roadmap\n', 'utf8');
  const roadmapPath = join(root, 'docs', 'roadmap.md');
  await rm(roadmapPath);
  try {
    await symlink(outsideRoadmap, roadmapPath, 'file');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) {
      t.skip(`file symlink creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  assert.match(
    (await checkMysqlV1EvidenceProjections(campaignTemplate, root)).join('\n'),
    /roadmap projection path must not contain symbolic links or junctions/
  );
  await assert.rejects(
    writeMysqlV1EvidenceProjections(campaignTemplate, root),
    /roadmap projection path must not contain symbolic links or junctions/
  );
  assert.equal(await readFile(outsideRoadmap, 'utf8'), 'outside roadmap\n');
});

test('rejects hard-linked artifact and Markdown projection destinations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-projection-hardlink-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const campaign = createProjectionCampaign();
  const sourcePath = join(
    root,
    'release',
    'evidence',
    'mysql-v1',
    'artifacts',
    'run.txt'
  );
  await mkdir(dirname(sourcePath), { recursive: true });
  const artifactContent = 'artifact-private-content\n';
  const artifactSha = createHash('sha256').update(artifactContent).digest('hex');
  await writeFile(sourcePath, artifactContent, 'utf8');
  for (const run of campaign.runs.filter((value) => value.evidence.length > 0)) {
    run.evidence[0].sha256 = artifactSha;
  }
  await writeMysqlV1EvidenceProjections(campaign, root);

  const outside = await mkdtemp(join(tmpdir(), 'orcasql-projection-hardlink-target-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outsideArtifact = join(outside, 'artifact.txt');
  await writeFile(outsideArtifact, 'outside artifact\n', 'utf8');
  const projectedArtifact = join(
    root,
    'release',
    'evidence',
    'mysql-v1',
    'projections',
    'connector',
    'artifacts',
    'connector-pass',
    'run.txt'
  );
  await rm(projectedArtifact);
  await link(outsideArtifact, projectedArtifact);
  await assert.rejects(
    writeMysqlV1EvidenceProjections(campaign, root),
    /projection destination must not have multiple hard links/
  );
  assert.equal(await readFile(outsideArtifact, 'utf8'), 'outside artifact\n');

  await rm(projectedArtifact);
  await writeMysqlV1EvidenceProjections(campaign, root);
  const outsideRoadmap = join(outside, 'roadmap.md');
  await writeFile(outsideRoadmap, 'outside roadmap\n', 'utf8');
  const roadmapPath = join(root, 'docs', 'roadmap.md');
  await rm(roadmapPath);
  await link(outsideRoadmap, roadmapPath);
  assert.match(
    (await checkMysqlV1EvidenceProjections(campaign, root)).join('\n'),
    /roadmap projection must not have multiple hard links/
  );
  await assert.rejects(
    writeMysqlV1EvidenceProjections(campaign, root),
    /roadmap projection must not have multiple hard links/
  );
  assert.equal(await readFile(outsideRoadmap, 'utf8'), 'outside roadmap\n');
});

function createProjectionCampaign() {
  const campaign = {
    schemaVersion: 1,
    campaignId: 'projection-test',
    gitCommit: '0123456789abcdef0123456789abcdef01234567',
    status: 'frozen',
    buildMode: 'release',
    sdkVersion: '6.1.1(24)',
    apiLevel: 24,
    sourceFingerprint: '1'.repeat(64),
    artifacts: null,
    devices: [{
      fixtureId: 'tablet-api24-a',
      deviceType: 'tablet',
      model: 'private-model',
      osVersion: 'HarmonyOS test',
      osBuild: 'private-build',
      apiLevel: 24,
      approved: true,
      attestation: null
    }],
    servers: [{
      fixtureId: 'mysql8-system-ca-fast',
      product: 'MySQL',
      version: '8.4.x',
      versionFamily: 'mysql-8.4',
      authProfile: 'private-auth',
      tlsProfile: 'private-tls',
      sqlModeProfile: 'default',
      roleProfile: 'private-role',
      approved: true,
      attestation: null
    }],
    procedures: [],
    runs: [
      {
        runId: 'connector-pass',
        sourceCaseId: 'tls-system-ca-fast-auth',
        deviceFixture: 'tablet-api24-a',
        serverFixture: 'mysql8-system-ca-fast',
        scenarioId: 'connector-tls-auth',
        requirements: ['C4', 'C10'],
        releaseBlocking: true,
        projectToConnectorMatrix: true,
        repetitions: 1,
        procedureIds: [],
        procedureResults: [],
        preconditions: ['Approved fixture'],
        steps: ['Run connector scenario'],
        expected: 'Connection succeeds.',
        observed: 'Connection succeeded.',
        connectorCase: {
          sslMode: 'verify_identity',
          expectedOutcome: 'success',
          observation: {
            result: 'success',
            serverProduct: 'MySQL',
            serverVersion: '8.4.x',
            tlsActive: true
          }
        },
        backupMigrationCase: null,
        verdict: 'pass',
        blockedReason: '',
        evidence: [{
          path: 'artifacts/run.txt',
          sha256: 'a'.repeat(64)
        }]
      },
      {
        runId: 'editor-pass',
        sourceCaseId: null,
        deviceFixture: 'tablet-api24-a',
        serverFixture: null,
        scenarioId: 'editor-retained-state',
        requirements: ['S3'],
        releaseBlocking: true,
        projectToConnectorMatrix: false,
        repetitions: 1,
        procedureIds: [],
        procedureResults: [],
        preconditions: ['Approved fixture'],
        steps: ['Run editor scenario'],
        expected: 'Editor state remains isolated.',
        observed: 'Editor state remained isolated.',
        connectorCase: null,
        backupMigrationCase: null,
        verdict: 'pass',
        blockedReason: '',
        evidence: [{
          path: 'artifacts/run.txt',
          sha256: 'a'.repeat(64)
        }]
      },
      {
        runId: 'metrics-blocked',
        sourceCaseId: null,
        deviceFixture: 'tablet-api24-a',
        serverFixture: 'mysql8-system-ca-fast',
        scenarioId: 'server-metrics-innodb',
        requirements: ['M4'],
        releaseBlocking: true,
        projectToConnectorMatrix: false,
        repetitions: 1,
        procedureIds: [],
        procedureResults: [],
        preconditions: ['Approved fixture'],
        steps: ['Run metrics scenario'],
        expected: 'Metrics category is available.',
        observed: 'Not executed.',
        connectorCase: null,
        backupMigrationCase: null,
        verdict: 'blocked',
        blockedReason: 'External execution is pending.',
        evidence: []
      }
    ],
    signedRuns: [],
    publicationRuns: []
  };
  const editorTemplate = campaign.runs.find((run) => run.runId === 'editor-pass');
  for (const scenarioId of [
    'editor-mixed-profile',
    'editor-large-grid',
    'editor-screen-reader',
    'editor-font-scaling',
    'editor-worker-web-recovery'
  ]) {
    campaign.runs.push({
      ...structuredClone(editorTemplate),
      runId: scenarioId,
      scenarioId,
      observed: 'Not executed.',
      verdict: 'blocked',
      blockedReason: 'External execution is pending.',
      evidence: []
    });
  }
  return campaign;
}
