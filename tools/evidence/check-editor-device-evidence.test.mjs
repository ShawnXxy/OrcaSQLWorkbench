import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  editorEvidenceViolations,
  REQUIRED_EDITOR_SCENARIOS
} from './check-editor-device-evidence.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const runtimeRoot = join(repoRoot, 'tools', '.tmp-check-editor-device-evidence');
const evidenceRoot = join(repoRoot, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor');
const matrixPath = join(evidenceRoot, 'matrix.json');

test('accepts a complete sanitized device campaign', async (t) => {
  const artifact = await createArtifactFixture(t, 'accepts');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  assert.deepEqual(editorEvidenceViolations(value, artifact.root), []);
});

test('rejects duplicate scenario ids for one device fixture', async (t) => {
  const artifact = await createArtifactFixture(t, 'duplicate-scenario');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  value.rows.push(structuredClone(value.rows[0]));
  assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
    /duplicate device scenario/);
});

test('rejects pass without an artifact digest', async (t) => {
  const artifact = await createArtifactFixture(t, 'missing-digest');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  delete value.rows[0].evidence[0].sha256;
  assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
    /sha256 must be 64 lowercase hexadecimal characters/);
});

test('rejects missing device os and commit fields', async (t) => {
  const artifact = await createArtifactFixture(t, 'missing-required');
  for (const field of ['deviceFixture', 'deviceType', 'osVersion', 'apiLevel', 'gitCommit']) {
    const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
    delete value.rows[0][field];
    assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
      new RegExp(field));
  }
});

test('rejects missing expected or observed behavior', async (t) => {
  const artifact = await createArtifactFixture(t, 'missing-behavior');
  for (const field of ['expected', 'observed']) {
    const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
    value.rows[0][field] = '';
    assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
      new RegExp(`${field} must be non-empty`));
  }
});

test('rejects absent repetition counts', async (t) => {
  const artifact = await createArtifactFixture(t, 'missing-repetitions');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  delete value.rows[0].repetitions;
  assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
    /repetitions must be a positive integer/);
});

test('rejects SQL result rows credentials hostnames and schema values', async (t) => {
  const artifact = await createArtifactFixture(t, 'privacy');
  const mutations = [
    (row) => { row.observed = 'SELECT secret_value FROM private_table'; },
    (row) => { row.resultRows = [['private-value']]; },
    (row) => { row.observed = 'password=synthetic-secret'; },
    (row) => { row.observed = 'hostname=database.internal'; },
    (row) => { row.observed = 'schema=private_schema'; }
  ];
  for (const mutate of mutations) {
    const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
    mutate(value.rows[0]);
    assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
      /sensitive|forbidden|SQL statement/);
  }
});

test('rejects a required scenario absent from one device fixture', async (t) => {
  const artifact = await createArtifactFixture(t, 'missing-scenario');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  value.rows = value.rows.filter((row) => row.scenarioId !== 'font-scaling');
  assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
    /missing required scenario font-scaling/);
});

test('requires three recovery repetitions', async (t) => {
  const artifact = await createArtifactFixture(t, 'recovery-repetitions');
  const value = createExecutedCampaign(artifact.relativePath, artifact.sha256);
  value.rows.find((row) => row.scenarioId === 'worker-web-recovery').repetitions = 2;
  assert.match(editorEvidenceViolations(value, artifact.root).join('\n'),
    /worker-web-recovery requires at least 3 repetitions/);
});

test('repository matrix remains complete and blocked for tablet and 2in1', async () => {
  const matrix = JSON.parse(await readFile(matrixPath, 'utf8'));
  assert.deepEqual(editorEvidenceViolations(matrix, evidenceRoot), []);
  assert.deepEqual([...new Set(matrix.rows.map((row) => row.deviceType))], ['tablet', '2in1']);
  assert.equal(matrix.rows.length, REQUIRED_EDITOR_SCENARIOS.length * 2);
  assert.ok(matrix.rows.every((row) =>
    row.verdict === 'blocked' &&
    row.observed === 'Not executed; required external inputs are not evidenced.' &&
    row.evidence.length === 0 &&
    row.blockedReason.length > 0));
});

test('cli resolves the repository matrix without depending on cwd', () => {
  const result = spawnSync(process.execPath,
    [join(repoRoot, 'tools', 'evidence/check-editor-device-evidence.mjs')], {
      cwd: join(repoRoot, 'docs'),
      encoding: 'utf8'
    });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SQL editor device evidence passed\./);
});

function createExecutedCampaign(relativePath, sha256) {
  return {
    schemaVersion: 1,
    rows: REQUIRED_EDITOR_SCENARIOS.map((scenarioId) => ({
      runId: 'editor-device-api24-001',
      gitCommit: '0123456789abcdef0123456789abcdef01234567',
      buildMode: 'debug',
      deviceFixture: 'tablet-api24-a',
      deviceType: 'tablet',
      osVersion: 'HarmonyOS 6.1.1',
      apiLevel: 24,
      scenarioId,
      repetitions: scenarioId === 'worker-web-recovery' ? 3 : 1,
      preconditions: ['Approved physical fixture', 'Synthetic isolated server fixtures'],
      steps: ['Perform the documented device scenario'],
      expected: 'The documented editor invariants remain satisfied.',
      observed: 'The documented editor invariants remained satisfied.',
      verdict: 'pass',
      evidence: [{
        path: relativePath,
        sha256
      }]
    }))
  };
}

async function createArtifactFixture(t, name) {
  const root = join(runtimeRoot, name, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor');
  const artifacts = join(root, 'artifacts');
  await rm(join(runtimeRoot, name), { recursive: true, force: true });
  await mkdir(artifacts, { recursive: true });
  const content = `sanitized editor evidence ${name}\n`;
  const relativePath = 'artifacts/device-run.txt';
  await writeFile(join(root, relativePath), content, 'utf8');
  t.after(async () => {
    await rm(join(runtimeRoot, name), { recursive: true, force: true });
  });
  return {
    root,
    relativePath,
    sha256: createHash('sha256').update(content).digest('hex')
  };
}
