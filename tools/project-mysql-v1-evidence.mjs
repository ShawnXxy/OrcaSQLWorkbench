#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  writeFile
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mysqlV1EvidenceViolations } from './check-mysql-v1-evidence.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ROADMAP_START = '<!-- mysql-v1-evidence-summary:start -->';
const ROADMAP_END = '<!-- mysql-v1-evidence-summary:end -->';
const EDITOR_SCENARIO_MAP = new Map([
  ['editor-retained-state', 'retained-web-state'],
  ['editor-mixed-profile', 'mixed-profile-activation'],
  ['editor-large-grid', 'large-grid-interaction'],
  ['editor-screen-reader', 'screen-reader-order'],
  ['editor-font-scaling', 'font-scaling'],
  ['editor-worker-web-recovery', 'worker-web-recovery']
]);

export function projectMysqlV1Evidence(document) {
  const devices = new Map(document.devices.map((value) => [value.fixtureId, value]));
  const servers = new Map(document.servers.map((value) => [value.fixtureId, value]));
  const artifactCopies = [];
  const connectorCases = document.runs
    .filter((run) => run.projectToConnectorMatrix === true)
    .map((run) => projectConnectorRun(run, document, devices, artifactCopies));
  const editorRows = document.runs
    .filter((run) => EDITOR_SCENARIO_MAP.has(run.scenarioId))
    .map((run) => projectEditorRun(run, document, devices, artifactCopies));

  return {
    connector: {
      schemaVersion: 1,
      campaignId: document.campaignId,
      gitCommit: document.gitCommit,
      buildMode: document.buildMode,
      sdkVersion: document.sdkVersion,
      apiLevel: document.apiLevel,
      cases: connectorCases
    },
    editor: {
      schemaVersion: 1,
      rows: editorRows
    },
    serverMetricsMarkdown: projectServerMetricsMarkdown(document, devices, servers),
    roadmapSummaryMarkdown: projectRoadmapSummary(document),
    artifactCopies: deduplicateCopies(artifactCopies)
  };
}

export async function writeMysqlV1EvidenceProjections(document, repositoryRoot = DEFAULT_ROOT) {
  const root = resolve(repositoryRoot);
  const projections = projectMysqlV1Evidence(document);
  for (const copy of projections.artifactCopies) {
    await copyArtifact(root, copy);
  }
  await writeJson(
    join(root, 'docs', 'connector', 'evidence', 'live-compatibility-matrix.json'),
    projections.connector
  );
  await writeJson(
    join(root, 'docs', 'sql-editor', 'device-evidence', 'matrix.json'),
    projections.editor
  );
  await writeText(
    join(root, 'docs', 'server-metrics', 'evidence.md'),
    projections.serverMetricsMarkdown
  );
  await writeRoadmapSummary(
    join(root, 'docs', 'roadmap.md'),
    projections.roadmapSummaryMarkdown
  );
  return projections;
}

function projectConnectorRun(run, document, devices, copies) {
  const device = requireDevice(devices, run.deviceFixture);
  const value = {
    caseId: `${run.sourceCaseId}-${device.deviceType}`,
    requirements: [...run.requirements],
    deviceFixture: run.deviceFixture,
    serverFixture: run.serverFixture,
    sslMode: run.connectorCase.sslMode,
    expectedOutcome: run.connectorCase.expectedOutcome,
    verdict: run.verdict
  };
  if (run.verdict === 'blocked') {
    value.blockedReason = run.blockedReason;
  } else {
    value.observation = structuredClone(run.connectorCase.observation);
    value.evidence = projectEvidence(
      run,
      'docs/connector/evidence/artifacts',
      copies
    );
  }
  return value;
}

function projectEditorRun(run, document, devices, copies) {
  const device = requireDevice(devices, run.deviceFixture);
  const value = {
    runId: run.runId,
    gitCommit: document.gitCommit,
    buildMode: document.buildMode,
    deviceFixture: run.deviceFixture,
    deviceType: device.deviceType,
    osVersion: device.osVersion,
    apiLevel: device.apiLevel,
    scenarioId: EDITOR_SCENARIO_MAP.get(run.scenarioId),
    repetitions: run.repetitions,
    preconditions: [...run.preconditions],
    steps: [...run.steps],
    expected: run.expected,
    observed: run.observed,
    verdict: run.verdict,
    evidence: run.verdict === 'blocked'
      ? []
      : projectEvidence(run, 'docs/sql-editor/device-evidence/artifacts', copies)
  };
  if (run.verdict === 'blocked') {
    value.blockedReason = run.blockedReason;
  }
  return value;
}

function projectEvidence(run, destinationRoot, copies) {
  return run.evidence.map((artifact) => {
    const normalized = artifact.path.replaceAll('\\', '/');
    const fileName = basename(normalized);
    const relativeArtifactPath = `artifacts/${run.runId}/${fileName}`;
    copies.push({
      sourcePath: `docs/release/mysql-v1-evidence/${normalized}`,
      destinationPath: `${destinationRoot}/${run.runId}/${fileName}`,
      sha256: artifact.sha256
    });
    return {
      path: relativeArtifactPath,
      sha256: artifact.sha256
    };
  });
}

function projectServerMetricsMarkdown(document, devices, servers) {
  const rows = document.runs.filter((run) => run.scenarioId.startsWith('server-metrics-'));
  const lines = [
    '# Server metrics live compatibility evidence',
    '',
    'Generated from `docs/release/mysql-v1-evidence/campaign.json`.',
    'The summary intentionally excludes observations, artifact text, device models, server versions,',
    'authentication profiles, TLS profiles, endpoints, and process or metric values.',
    '',
    '| Scenario | Coverage | Requirements | Status |',
    '|---|---|---|---|'
  ];
  for (const run of rows) {
    const device = devices.get(run.deviceFixture);
    const server = servers.get(run.serverFixture);
    const coverage = [
      device?.deviceType,
      server?.versionFamily
    ].filter(Boolean).join(' / ');
    lines.push(
      `| ${run.scenarioId} | ${coverage || 'campaign'} | ` +
      `${run.requirements.join(', ')} | ${run.verdict} |`
    );
  }
  lines.push('');
  return `${lines.join('\n')}`;
}

function projectRoadmapSummary(document) {
  const states = new Map();
  const allRuns = [
    ...document.runs,
    ...document.signedRuns,
    ...document.publicationRuns
  ];
  for (const run of allRuns) {
    const requirements = run.releaseBlocking === false
      ? run.requirements.filter((requirement) => requirement === 'C5')
      : run.requirements;
    for (const requirement of requirements) {
      let state = states.get(requirement);
      if (state === undefined) {
        state = [];
        states.set(requirement, state);
      }
      state.push(run.verdict);
    }
  }
  const passed = [];
  const failed = [];
  const blocked = [];
  for (const [requirement, verdicts] of [...states].sort(([left], [right]) =>
    left.localeCompare(right, 'en'))) {
    if (verdicts.includes('fail')) {
      failed.push(requirement);
    } else if (verdicts.length > 0 && verdicts.every((verdict) => verdict === 'pass')) {
      passed.push(requirement);
    } else {
      blocked.push(requirement);
    }
  }
  return [
    ROADMAP_START,
    '### MySQL v1 evidence summary',
    '',
    `- Campaign: \`${document.campaignId}\` (\`${document.status}\`)`,
    `- Passed requirement IDs: ${formatRequirementList(passed)}`,
    `- Failed requirement IDs: ${formatRequirementList(failed)}`,
    `- Blocked requirement IDs: ${formatRequirementList(blocked)}`,
    '- MariaDB C5 rows are experimental and do not block MySQL v1.',
    ROADMAP_END,
    ''
  ].join('\n');
}

function formatRequirementList(values) {
  return values.length === 0 ? 'none' : values.map((value) => `\`${value}\``).join(', ');
}

function requireDevice(devices, fixtureId) {
  const device = devices.get(fixtureId);
  if (device === undefined) {
    throw new Error(`unknown device fixture ${fixtureId}`);
  }
  return device;
}

function deduplicateCopies(copies) {
  const result = new Map();
  for (const copy of copies) {
    const existing = result.get(copy.destinationPath);
    if (existing !== undefined &&
      (existing.sourcePath !== copy.sourcePath || existing.sha256 !== copy.sha256)) {
      throw new Error(`conflicting projected artifact destination ${copy.destinationPath}`);
    }
    result.set(copy.destinationPath, copy);
  }
  return [...result.values()];
}

async function copyArtifact(root, copy) {
  const sourceRoot = resolve(root, 'docs', 'release', 'mysql-v1-evidence', 'artifacts');
  const source = safeRepositoryPath(root, copy.sourcePath);
  if (!isStrictDescendant(sourceRoot, source)) {
    throw new Error(`projection source must stay under ${relative(root, sourceRoot)}`);
  }
  const sourceMetadata = await lstat(source);
  if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
    throw new Error(`projection source must be a regular file: ${copy.sourcePath}`);
  }
  const canonicalSourceRoot = await realpath(sourceRoot);
  const canonicalSource = await realpath(source);
  if (!isStrictDescendant(canonicalSourceRoot, canonicalSource)) {
    throw new Error(`projection source escapes the canonical evidence root: ${copy.sourcePath}`);
  }
  const bytes = await readFile(canonicalSource);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== copy.sha256) {
    throw new Error(`projection source SHA-256 mismatch: ${copy.sourcePath}`);
  }

  const destination = safeRepositoryPath(root, copy.destinationPath);
  const allowedDestinationRoots = [
    resolve(root, 'docs', 'connector', 'evidence', 'artifacts'),
    resolve(root, 'docs', 'sql-editor', 'device-evidence', 'artifacts')
  ];
  const allowedRoot = allowedDestinationRoots.find((allowed) =>
    isStrictDescendant(allowed, destination));
  if (allowedRoot === undefined) {
    throw new Error(`projection destination is outside a canonical artifact root`);
  }
  await mkdir(dirname(destination), { recursive: true });
  const destinationParent = dirname(destination);
  if (await pathContainsLink(allowedRoot, relative(allowedRoot, destinationParent))) {
    throw new Error(
      `projection destination path must not contain symbolic links or junctions: ` +
      copy.destinationPath);
  }
  const canonicalAllowedRoot = await realpath(allowedRoot);
  const canonicalDestinationParent = await realpath(destinationParent);
  if (!isSameOrDescendant(canonicalAllowedRoot, canonicalDestinationParent)) {
    throw new Error(`projection destination escapes the canonical artifact root`);
  }
  try {
    const metadata = await lstat(destination);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`projection destination must be a regular file: ${copy.destinationPath}`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await copyFile(canonicalSource, destination);
  const destinationMetadata = await lstat(destination);
  if (!destinationMetadata.isFile() || destinationMetadata.isSymbolicLink()) {
    throw new Error(`projection did not create a regular file: ${copy.destinationPath}`);
  }
  const destinationDigest = createHash('sha256')
    .update(await readFile(destination))
    .digest('hex');
  if (destinationDigest !== copy.sha256) {
    throw new Error(`projected artifact SHA-256 mismatch: ${copy.destinationPath}`);
  }
}

function safeRepositoryPath(root, relativePath) {
  const normalized = relativePath.replaceAll('\\', '/');
  if (isAbsolute(relativePath) || win32.isAbsolute(relativePath) ||
    normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`repository-relative path required: ${relativePath}`);
  }
  const path = resolve(root, ...normalized.split('/'));
  if (!isStrictDescendant(root, path)) {
    throw new Error(`path escapes repository root: ${relativePath}`);
  }
  return path;
}

function isStrictDescendant(root, candidate) {
  const value = relative(root, candidate);
  return value !== '' &&
    !isAbsolute(value) &&
    !win32.isAbsolute(value) &&
    value !== '..' &&
    !value.startsWith('../') &&
    !value.startsWith('..\\');
}

function isSameOrDescendant(root, candidate) {
  return root === candidate || isStrictDescendant(root, candidate);
}

async function pathContainsLink(root, relativePath) {
  let current = root;
  if ((await lstat(current)).isSymbolicLink()) return true;
  if (relativePath === '') return false;
  for (const segment of relativePath.split(/[\\/]/)) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink()) return true;
  }
  return false;
}

async function writeJson(path, value) {
  await writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeText(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value, 'utf8');
}

async function writeRoadmapSummary(path, summary) {
  let existing = '';
  try {
    existing = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const start = existing.indexOf(ROADMAP_START);
  const end = existing.indexOf(ROADMAP_END);
  let updated;
  if (start >= 0 && end >= start) {
    updated = existing.slice(0, start) +
      summary +
      existing.slice(end + ROADMAP_END.length).replace(/^\r?\n?/, '');
  } else {
    const separator = existing.length === 0 || existing.endsWith('\n\n') ? '' : '\n';
    updated = `${existing}${separator}${summary}`;
  }
  await writeText(path, updated);
}

function parseArguments(args) {
  const options = { root: DEFAULT_ROOT, dryRun: false };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--root' && args[index + 1]) {
      options.root = args[index + 1];
      index += 1;
    } else if (args[index] === '--dry-run') {
      options.dryRun = true;
    } else {
      throw new Error(
        'usage: node tools/project-mysql-v1-evidence.mjs [--root PATH] [--dry-run]');
    }
  }
  return options;
}

async function main(args) {
  let options;
  try {
    options = parseArguments(args);
    const root = resolve(options.root);
    const campaign = JSON.parse(await readFile(
      join(root, 'docs', 'release', 'mysql-v1-evidence', 'campaign.json'),
      'utf8'
    ));
    const evidenceRoot = join(root, 'docs', 'release', 'mysql-v1-evidence');
    const violations = mysqlV1EvidenceViolations(campaign, evidenceRoot);
    if (violations.length > 0) {
      throw new Error(
        `MySQL v1 evidence projection refused:\n${violations
          .map((value) => `- ${value}`)
          .join('\n')}`);
    }
    if (options.dryRun) {
      projectMysqlV1Evidence(campaign);
      process.stdout.write('MySQL v1 evidence projections are valid.\n');
      return 0;
    }
    await writeMysqlV1EvidenceProjections(campaign, root);
    process.stdout.write('MySQL v1 evidence projections written.\n');
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
