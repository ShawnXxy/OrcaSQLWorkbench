#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJsonDocument, readFileWithin } from '../shared/release-io.mjs';
import {
  mysqlV1EvidenceViolations,
  projectedEditorScenarioViolations
} from './check-mysql-v1-evidence.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ROADMAP_START = '<!-- mysql-v1-evidence-summary:start -->';
const ROADMAP_END = '<!-- mysql-v1-evidence-summary:end -->';
const SERVER_METRICS_START = '<!-- mysql-v1-evidence-projection:start -->';
const SERVER_METRICS_END = '<!-- mysql-v1-evidence-projection:end -->';
const EDITOR_SCENARIO_MAP = new Map([
  ['editor-retained-state', 'retained-web-state'],
  ['editor-mixed-profile', 'mixed-profile-activation'],
  ['editor-large-grid', 'large-grid-interaction'],
  ['editor-screen-reader', 'screen-reader-order'],
  ['editor-font-scaling', 'font-scaling'],
  ['editor-worker-web-recovery', 'worker-web-recovery']
]);

export function projectMysqlV1Evidence(document) {
  const editorViolations = projectedEditorScenarioViolations(document.runs);
  if (editorViolations.length > 0) {
    throw new Error(
      `MySQL v1 editor projection refused:\n${editorViolations
        .map((value) => `- ${value}`)
        .join('\n')}`);
  }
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
  await pruneStaleProjectedArtifacts(root, projections.artifactCopies);
  for (const copy of projections.artifactCopies) {
    await copyArtifact(root, copy);
  }
  await writeJson(
    root,
    join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'live-compatibility-matrix.json'),
    projections.connector,
    'connector projection'
  );
  await writeJson(
    root,
    join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'matrix.json'),
    projections.editor,
    'editor projection'
  );
  await writeMarkedSection(
    root,
    join(root, 'docs', 'server-metrics', 'evidence.md'),
    projections.serverMetricsMarkdown,
    SERVER_METRICS_START,
    SERVER_METRICS_END
  );
  await writeMarkedSection(
    root,
    join(root, 'docs', 'roadmap.md'),
    projections.roadmapSummaryMarkdown,
    ROADMAP_START,
    ROADMAP_END
  );
  return projections;
}

export async function checkMysqlV1EvidenceProjections(
  document,
  repositoryRoot = DEFAULT_ROOT
) {
  const root = resolve(repositoryRoot);
  const projections = projectMysqlV1Evidence(document);
  const violations = [];
  await compareProjectionFile(
    root,
    join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'live-compatibility-matrix.json'),
    `${JSON.stringify(projections.connector, null, 2)}\n`,
    'connector projection',
    violations
  );
  await compareProjectionFile(
    root,
    join(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'matrix.json'),
    `${JSON.stringify(projections.editor, null, 2)}\n`,
    'editor projection',
    violations
  );
  await compareMarkedProjection(
    root,
    join(root, 'docs', 'server-metrics', 'evidence.md'),
    projections.serverMetricsMarkdown,
    SERVER_METRICS_START,
    SERVER_METRICS_END,
    'server-metrics projection',
    violations
  );
  await compareMarkedProjection(
    root,
    join(root, 'docs', 'roadmap.md'),
    projections.roadmapSummaryMarkdown,
    ROADMAP_START,
    ROADMAP_END,
    'roadmap projection',
    violations
  );
  for (const copy of projections.artifactCopies) {
    await validateProjectedArtifact(root, copy, violations);
  }
  await validateNoUnexpectedProjectedArtifacts(root, projections.artifactCopies, violations);
  return violations;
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
      'release/evidence/mysql-v1/projections/connector/artifacts',
      copies
    );
  }
  return value;
}

function projectEditorRun(run, document, devices, copies) {
  const device = requireDevice(devices, run.deviceFixture);
  const value = {
    runId: `${document.campaignId}-${device.deviceType}`,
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
      : projectEvidence(run, 'release/evidence/mysql-v1/projections/sql-editor/artifacts', copies)
  };
  if (run.verdict === 'blocked') {
    value.blockedReason = run.blockedReason;
  }
  return value;
}

function projectEvidence(run, destinationRoot, copies) {
  return run.evidence.map((artifact) => {
    const normalized = artifact.path.replaceAll('\\', '/');
    const sourceRelativePath = normalized.slice('artifacts/'.length);
    const relativeArtifactPath = `artifacts/${run.runId}/${sourceRelativePath}`;
    copies.push({
      sourcePath: `release/evidence/mysql-v1/${normalized}`,
      destinationPath: `${destinationRoot}/${run.runId}/${sourceRelativePath}`,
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
    SERVER_METRICS_START,
    '## Unified MySQL v1 campaign projection',
    '',
    'Generated from `release/evidence/mysql-v1/campaign.json`. ' +
    'The summary intentionally excludes observations, artifact text, device models, server versions, ' +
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
  lines.push(SERVER_METRICS_END, '');
  return `${lines.join('\n')}`;
}

function projectRoadmapSummary(document) {
  const states = new Map();
  const approvedDevices = document.devices
    .filter((device) => device.approved === true)
    .map((device) => device.fixtureId);
  const passingSignedDevices = new Set(document.signedRuns
    .filter((run) => run.verdict === 'pass')
    .map((run) => run.deviceFixture));
  const signedSmokeComplete =
    approvedDevices.length > 0 &&
    approvedDevices.every((fixtureId) => passingSignedDevices.has(fixtureId));
  if (!signedSmokeComplete) {
    states.set('R9', ['blocked']);
  }
  if (document.publicationRuns.length === 0) {
    states.set('R12', ['blocked']);
  }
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
  const sourceRoot = resolve(root, 'release', 'evidence', 'mysql-v1', 'artifacts');
  await assertSafeProjectionRoot(root, sourceRoot);
  const source = safeRepositoryPath(root, copy.sourcePath);
  if (!isStrictDescendant(sourceRoot, source)) {
    throw new Error(`projection source must stay under ${relative(root, sourceRoot)}`);
  }
  const sourceMetadata = await lstat(source);
  if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
    throw new Error(`projection source must be a regular file: ${copy.sourcePath}`);
  }
  if (sourceMetadata.nlink !== 1) {
    throw new Error(`projection source must not have multiple hard links: ${copy.sourcePath}`);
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
    resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'artifacts'),
    resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'artifacts')
  ];
  const allowedRoot = allowedDestinationRoots.find((allowed) =>
    isStrictDescendant(allowed, destination));
  if (allowedRoot === undefined) {
    throw new Error(`projection destination is outside a canonical artifact root`);
  }
  await assertSafeProjectionRoot(root, allowedRoot);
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
    if (metadata.nlink !== 1) {
      throw new Error(
        `projection destination must not have multiple hard links: ${copy.destinationPath}`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await copyFile(canonicalSource, destination);
  const destinationMetadata = await lstat(destination);
  if (!destinationMetadata.isFile() || destinationMetadata.isSymbolicLink()) {
    throw new Error(`projection did not create a regular file: ${copy.destinationPath}`);
  }
  if (destinationMetadata.nlink !== 1) {
    throw new Error(
      `projection destination must not have multiple hard links: ${copy.destinationPath}`);
  }
  const destinationDigest = createHash('sha256')
    .update(await readFile(destination))
    .digest('hex');
  if (destinationDigest !== copy.sha256) {
    throw new Error(`projected artifact SHA-256 mismatch: ${copy.destinationPath}`);
  }
}

async function validateProjectedArtifact(root, copy, violations) {
  let sourceBytes;
  try {
    sourceBytes = await readContainedRegularFile(
      root,
      copy.sourcePath,
      resolve(root, 'release', 'evidence', 'mysql-v1', 'artifacts'),
      'projection source'
    );
  } catch (error) {
    violations.push(error instanceof Error ? error.message : String(error));
    return;
  }

  const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
  if (sourceDigest !== copy.sha256) {
    violations.push(`projection source SHA-256 mismatch: ${copy.sourcePath}`);
    return;
  }

  let destinationBytes;
  try {
    const destination = safeRepositoryPath(root, copy.destinationPath);
    const allowedRoots = [
      resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'artifacts'),
      resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'artifacts')
    ];
    const allowedRoot = allowedRoots.find((value) =>
      isStrictDescendant(value, destination));
    if (allowedRoot === undefined) {
      throw new Error(
        `projection destination is outside a canonical artifact root: ${copy.destinationPath}`);
    }
    destinationBytes = await readContainedRegularFile(
      root,
      copy.destinationPath,
      allowedRoot,
      'projection destination'
    );
  } catch (error) {
    violations.push(error instanceof Error ? error.message : String(error));
    return;
  }
  const destinationDigest = createHash('sha256').update(destinationBytes).digest('hex');
  if (destinationDigest !== copy.sha256) {
    violations.push(`projected artifact SHA-256 mismatch: ${copy.destinationPath}`);
  } else if (!sourceBytes.equals(destinationBytes)) {
    violations.push(`projected artifact bytes differ from source: ${copy.destinationPath}`);
  }
}

async function validateNoUnexpectedProjectedArtifacts(root, copies, violations) {
  for (const artifactRoot of projectionArtifactRoots(root)) {
    try {
      await assertSafeProjectionRoot(root, artifactRoot);
    } catch (error) {
      violations.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    const expected = new Set(copies
      .map((copy) => safeRepositoryPath(root, copy.destinationPath))
      .filter((path) => isStrictDescendant(artifactRoot, path)));
    const { files } = await artifactTreeEntries(artifactRoot);
    for (const path of files) {
      if (!expected.has(path)) {
        violations.push(
          `unexpected projected artifact: ${relative(root, path).replaceAll('\\', '/')}`);
      }
    }
  }
}

async function pruneStaleProjectedArtifacts(root, copies) {
  for (const artifactRoot of projectionArtifactRoots(root)) {
    await assertSafeProjectionRoot(root, artifactRoot);
    const expected = new Set(copies
      .map((copy) => safeRepositoryPath(root, copy.destinationPath))
      .filter((path) => isStrictDescendant(artifactRoot, path)));
    const { files, directories } = await artifactTreeEntries(artifactRoot);
    for (const path of files) {
      if (!expected.has(path)) {
        await unlink(path);
      }
    }
    for (const path of directories.sort((left, right) => right.length - left.length)) {
      try {
        await rmdir(path);
      } catch (error) {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error;
      }
    }
  }
}

function projectionArtifactRoots(root) {
  return [
    resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'connector', 'artifacts'),
    resolve(root, 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor', 'artifacts')
  ];
}

async function artifactTreeEntries(root) {
  const files = [];
  const directories = [];
  let rootMetadata;
  try {
    rootMetadata = await lstat(root);
  } catch (error) {
    if (error.code === 'ENOENT') return { files, directories };
    throw error;
  }
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    throw new Error(`projection artifact root must be a regular directory: ${root}`);
  }

  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        directories.push(child);
        await visit(child);
      } else {
        files.push(child);
      }
    }
  }

  await visit(root);
  return { files, directories };
}

async function readContainedRegularFile(root, relativePath, allowedRoot, label) {
  await assertSafeProjectionRoot(root, allowedRoot);
  const path = safeRepositoryPath(root, relativePath);
  if (!isStrictDescendant(allowedRoot, path)) {
    throw new Error(`${label} is outside its canonical root: ${relativePath}`);
  }
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file: ${relativePath}`);
  }
  if (metadata.nlink !== 1) {
    throw new Error(`${label} must not have multiple hard links: ${relativePath}`);
  }
  const parent = dirname(path);
  if (await pathContainsLink(allowedRoot, relative(allowedRoot, parent))) {
    throw new Error(`${label} path must not contain symbolic links or junctions: ${relativePath}`);
  }
  const canonicalRoot = await realpath(allowedRoot);
  const canonicalPath = await realpath(path);
  if (!isStrictDescendant(canonicalRoot, canonicalPath)) {
    throw new Error(`${label} escapes its canonical root: ${relativePath}`);
  }
  return readFile(canonicalPath);
}

async function assertSafeProjectionRoot(repositoryRoot, artifactRoot) {
  if (!isStrictDescendant(repositoryRoot, artifactRoot)) {
    throw new Error(`projection artifact root is outside the repository`);
  }
  let current = repositoryRoot;
  let metadata = await lstat(current);
  if (metadata.isSymbolicLink()) {
    throw new Error(
      `projection artifact root path must not contain symbolic links or junctions`);
  }
  const relativeRoot = relative(repositoryRoot, artifactRoot);
  for (const segment of relativeRoot.split(/[\\/]/)) {
    current = join(current, segment);
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (metadata.isSymbolicLink()) {
      throw new Error(
        `projection artifact root path must not contain symbolic links or junctions`);
    }
    if (!metadata.isDirectory()) {
      throw new Error(`projection artifact root path must contain only directories`);
    }
  }
  const canonicalRepositoryRoot = await realpath(repositoryRoot);
  const canonicalArtifactRoot = await realpath(artifactRoot);
  if (!isStrictDescendant(canonicalRepositoryRoot, canonicalArtifactRoot)) {
    throw new Error(`projection artifact root escapes the canonical repository root`);
  }
}

async function assertSafeProjectionOutput(
  repositoryRoot,
  outputPath,
  label,
  mustExist
) {
  if (!isStrictDescendant(repositoryRoot, outputPath)) {
    throw new Error(`${label} is outside the repository`);
  }
  const canonicalRepositoryRoot = await realpath(repositoryRoot);
  let current = repositoryRoot;
  let metadata = await lstat(current);
  if (metadata.isSymbolicLink()) {
    throw new Error(`${label} path must not contain symbolic links or junctions`);
  }
  let lastExisting = current;
  const segments = relative(repositoryRoot, outputPath).split(/[\\/]/);
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]);
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (mustExist) {
        throw new Error(`${label} is missing`);
      }
      const canonicalExisting = await realpath(lastExisting);
      if (!isSameOrDescendant(canonicalRepositoryRoot, canonicalExisting)) {
        throw new Error(`${label} escapes the canonical repository root`);
      }
      return;
    }
    if (metadata.isSymbolicLink()) {
      throw new Error(`${label} path must not contain symbolic links or junctions`);
    }
    const final = index === segments.length - 1;
    if (!final && !metadata.isDirectory()) {
      throw new Error(`${label} path must contain only directories before the output file`);
    }
    if (final && !metadata.isFile()) {
      throw new Error(`${label} must be a regular file`);
    }
    if (final && metadata.nlink !== 1) {
      throw new Error(`${label} must not have multiple hard links`);
    }
    lastExisting = current;
  }
  const canonicalOutput = await realpath(outputPath);
  if (!isStrictDescendant(canonicalRepositoryRoot, canonicalOutput)) {
    throw new Error(`${label} escapes the canonical repository root`);
  }
}

async function compareProjectionFile(repositoryRoot, path, expected, label, violations) {
  let actual;
  try {
    await assertSafeProjectionOutput(repositoryRoot, path, label, true);
    actual = await readFile(path, 'utf8');
  } catch (error) {
    violations.push(`${label} is missing: ${error.message}`);
    return;
  }
  const canonicalActual = canonicalProjectionText(actual);
  if (canonicalActual === null || canonicalActual !== expected) {
    violations.push(`${label} is stale`);
  }
}

async function compareMarkedProjection(
  repositoryRoot,
  path,
  section,
  startMarker,
  endMarker,
  label,
  violations
) {
  let actual;
  try {
    await assertSafeProjectionOutput(repositoryRoot, path, label, true);
    actual = await readFile(path, 'utf8');
  } catch (error) {
    violations.push(`${label} is missing: ${error.message}`);
    return;
  }
  const canonicalActual = canonicalProjectionText(actual);
  if (canonicalActual === null) {
    violations.push(`${label} is stale`);
    return;
  }
  let expected;
  try {
    expected = replaceMarkedSection(canonicalActual, section, startMarker, endMarker);
  } catch (error) {
    violations.push(`${label}: ${error.message}`);
    return;
  }
  if (canonicalActual !== expected) {
    violations.push(`${label} is stale`);
  }
}

function canonicalProjectionText(value) {
  const normalized = value.replaceAll('\r\n', '\n');
  return normalized.includes('\r') ? null : normalized;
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

async function writeJson(repositoryRoot, path, value, label) {
  await writeText(
    repositoryRoot,
    path,
    `${JSON.stringify(value, null, 2)}\n`,
    label
  );
}

async function writeText(repositoryRoot, path, value, label) {
  await assertSafeProjectionOutput(repositoryRoot, path, label, false);
  await mkdir(dirname(path), { recursive: true });
  await assertSafeProjectionOutput(repositoryRoot, path, label, false);
  await writeFile(path, value, 'utf8');
}

async function writeMarkedSection(
  repositoryRoot,
  path,
  summary,
  startMarker,
  endMarker
) {
  const label = path.endsWith('roadmap.md')
    ? 'roadmap projection'
    : 'server-metrics projection';
  await assertSafeProjectionOutput(repositoryRoot, path, label, false);
  let existing = '';
  try {
    existing = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await writeText(
    repositoryRoot,
    path,
    replaceMarkedSection(existing, summary, startMarker, endMarker),
    label
  );
}

function replaceMarkedSection(existing, section, startMarker, endMarker) {
  const start = existing.indexOf(startMarker);
  const end = existing.indexOf(endMarker);
  const repeatedStart =
    start >= 0 && existing.indexOf(startMarker, start + startMarker.length) >= 0;
  const repeatedEnd =
    end >= 0 && existing.indexOf(endMarker, end + endMarker.length) >= 0;
  if (repeatedStart || repeatedEnd) {
    throw new Error(`projection markers must occur exactly once`);
  }
  if ((start >= 0) !== (end >= 0) || (start >= 0 && end < start)) {
    throw new Error(`projection markers are incomplete or out of order`);
  }
  if (start >= 0) {
    return existing.slice(0, start) +
      section +
      existing.slice(end + endMarker.length).replace(/^\r?\n?/, '');
  }
  const separator = existing.length === 0 || existing.endsWith('\n\n') ? '' : '\n';
  return `${existing}${separator}${section}`;
}

function parseArguments(args) {
  const options = { root: DEFAULT_ROOT, dryRun: false, check: false };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--root' && args[index + 1]) {
      options.root = args[index + 1];
      index += 1;
    } else if (args[index] === '--dry-run') {
      options.dryRun = true;
    } else if (args[index] === '--check') {
      options.check = true;
    } else {
      throw new Error(
        'usage: node tools/evidence/project-mysql-v1-evidence.mjs [--root PATH] [--dry-run|--check]');
    }
  }
  if (options.dryRun && options.check) {
    throw new Error('--dry-run and --check are mutually exclusive');
  }
  return options;
}

async function main(args) {
  let options;
  try {
    options = parseArguments(args);
    const root = resolve(options.root);
    const { bytes } = await readFileWithin(root, 'release/evidence/mysql-v1/campaign.json', 4 * 1024 * 1024);
    const campaign = parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'campaign');
    const evidenceRoot = join(root, 'release', 'evidence', 'mysql-v1');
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
    if (options.check) {
      const projectionViolations = await checkMysqlV1EvidenceProjections(campaign, root);
      if (projectionViolations.length > 0) {
        throw new Error(
          `MySQL v1 evidence projections are stale:\n${projectionViolations
            .map((value) => `- ${value}`)
            .join('\n')}`);
      }
      process.stdout.write('MySQL v1 evidence projections are current.\n');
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
