#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REQUIRED_EDITOR_SCENARIOS = Object.freeze([
  'retained-web-state',
  'mixed-profile-activation',
  'large-grid-interaction',
  'screen-reader-order',
  'font-scaling',
  'worker-web-recovery'
]);

const REQUIRED_SCENARIO_SET = new Set(REQUIRED_EDITOR_SCENARIOS);
const ALLOWED_DEVICE_TYPES = new Set(['tablet', '2in1']);
const ALLOWED_VERDICTS = new Set(['pass', 'fail', 'blocked']);
const DOCUMENT_KEYS = new Set(['schemaVersion', 'rows']);
const ROW_KEYS = new Set([
  'runId',
  'gitCommit',
  'buildMode',
  'deviceFixture',
  'deviceType',
  'osVersion',
  'apiLevel',
  'scenarioId',
  'repetitions',
  'preconditions',
  'steps',
  'expected',
  'observed',
  'verdict',
  'blockedReason',
  'evidence'
]);
const EVIDENCE_KEYS = new Set(['path', 'sha256']);
const FORBIDDEN_FIELDS = new Set([
  'sql',
  'query',
  'statement',
  'resultrow',
  'resultrows',
  'credential',
  'credentials',
  'password',
  'secret',
  'token',
  'username',
  'user',
  'host',
  'hostname',
  'ip',
  'endpoint',
  'schema',
  'database',
  'customer',
  'uri',
  'connectionstring',
  'privatekey',
  'certificatepem'
]);
const FORBIDDEN_TEXT_LABEL = new RegExp(
  `(?:^|[\\s{,;])["']?(${[...FORBIDDEN_FIELDS].join('|')})["']?\\s*[:=]`,
  'im'
);
const SQL_STATEMENT =
  /(?:^|[\s;])(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|CALL)\s+\S|\bWITH\s+[A-Za-z_][A-Za-z0-9_]*\s+AS\s*\(/i;
const URI_WITH_SCHEME = /(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*:(?=\S)/i;
const IPV4_ADDRESS = /(?:^|[^\d])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^\d])/;
const HOSTNAME = /(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:internal|local|example|invalid|com|net|org)(?:$|[^a-z0-9-])/i;
const PEM_HEADER = /-----BEGIN [A-Z0-9 ]+-----/i;
const BINARY_CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ID_PATTERN = /^[a-z0-9-]+$/;
const ZERO_COMMIT = '0000000000000000000000000000000000000000';
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export function editorEvidenceViolations(document, evidenceRoot = defaultEvidenceRoot()) {
  const violations = [];
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return ['document: expected an object'];
  }

  scanForSensitiveContent(document, 'document', violations);
  pushUnexpectedPropertyViolations(document, DOCUMENT_KEYS, 'document', violations);

  if (document.schemaVersion !== 1) {
    violations.push('document: schemaVersion must equal 1');
  }
  if (!Array.isArray(document.rows) || document.rows.length === 0) {
    violations.push('document: rows must be a non-empty array');
    return violations;
  }

  const seenDeviceScenarios = new Set();
  const deviceCampaigns = new Map();
  const root = resolve(evidenceRoot);
  const artifactsRoot = resolve(root, 'artifacts');

  document.rows.forEach((value, index) => {
    const rowPath = `rows[${index}]`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      violations.push(`${rowPath}: row must be an object`);
      return;
    }
    pushUnexpectedPropertyViolations(value, ROW_KEYS, rowPath, violations);

    requireId(value.runId, `${rowPath}.runId`, violations);
    requireCommit(value.gitCommit, `${rowPath}.gitCommit`, violations);
    requireNonEmptyString(value.buildMode, `${rowPath}.buildMode`, violations);
    requireId(value.deviceFixture, `${rowPath}.deviceFixture`, violations);
    if (!ALLOWED_DEVICE_TYPES.has(value.deviceType)) {
      violations.push(`${rowPath}.deviceType: deviceType must be tablet or 2in1`);
    }
    requireNonEmptyString(value.osVersion, `${rowPath}.osVersion`, violations);
    if (!Number.isInteger(value.apiLevel) || value.apiLevel < 1) {
      violations.push(`${rowPath}.apiLevel: apiLevel must be a positive integer`);
    }
    if (!REQUIRED_SCENARIO_SET.has(value.scenarioId)) {
      violations.push(`${rowPath}.scenarioId: scenarioId must be a required editor scenario`);
    }
    if (!Number.isInteger(value.repetitions) || value.repetitions < 1) {
      violations.push(`${rowPath}.repetitions: repetitions must be a positive integer`);
    } else if (value.scenarioId === 'worker-web-recovery' && value.repetitions < 3) {
      violations.push(`${rowPath}: worker-web-recovery requires at least 3 repetitions`);
    }
    requireStringArray(value.preconditions, `${rowPath}.preconditions`, violations);
    requireStringArray(value.steps, `${rowPath}.steps`, violations);
    requireNonEmptyString(value.expected, `${rowPath}.expected`, violations);
    requireNonEmptyString(value.observed, `${rowPath}.observed`, violations);

    if (!ALLOWED_VERDICTS.has(value.verdict)) {
      violations.push(`${rowPath}.verdict: verdict must be pass, fail, or blocked`);
    }
    if (!Array.isArray(value.evidence)) {
      violations.push(`${rowPath}.evidence: evidence must be an array`);
    }

    if (typeof value.deviceFixture === 'string' && value.deviceFixture.length > 0 &&
      REQUIRED_SCENARIO_SET.has(value.scenarioId)) {
      const compositeId = value.deviceFixture + '\u0000' + value.scenarioId;
      if (seenDeviceScenarios.has(compositeId)) {
        violations.push(`${rowPath}: duplicate device scenario ${value.deviceFixture}/${value.scenarioId}`);
      } else {
        seenDeviceScenarios.add(compositeId);
      }
      recordDeviceCampaign(deviceCampaigns, value, rowPath, violations);
    }

    if (value.verdict === 'blocked') {
      requireNonEmptyString(value.blockedReason, `${rowPath}.blockedReason`, violations);
      if (Array.isArray(value.evidence) && value.evidence.length !== 0) {
        violations.push(`${rowPath}: blocked rows must not include evidence artifacts`);
      }
      return;
    }

    if (value.verdict === 'pass' || value.verdict === 'fail') {
      if (value.gitCommit === ZERO_COMMIT) {
        violations.push(`${rowPath}.gitCommit: executed rows require a non-zero gitCommit`);
      }
      if (Object.hasOwn(value, 'blockedReason')) {
        violations.push(`${rowPath}: executed rows must not include blockedReason`);
      }
      if (!Array.isArray(value.evidence) || value.evidence.length === 0) {
        violations.push(`${rowPath}: ${value.verdict} requires evidence`);
        return;
      }
      value.evidence.forEach((artifact, artifactIndex) => {
        validateArtifact(artifact, `${rowPath}.evidence[${artifactIndex}]`,
          root, artifactsRoot, violations);
      });
    }
  });

  for (const [deviceFixture, campaign] of deviceCampaigns) {
    for (const scenarioId of REQUIRED_EDITOR_SCENARIOS) {
      if (!campaign.scenarios.has(scenarioId)) {
        violations.push(`device ${deviceFixture}: missing required scenario ${scenarioId}`);
      }
    }
  }

  return violations;
}

function recordDeviceCampaign(deviceCampaigns, row, rowPath, violations) {
  let campaign = deviceCampaigns.get(row.deviceFixture);
  if (campaign === undefined) {
    campaign = {
      runId: row.runId,
      gitCommit: row.gitCommit,
      buildMode: row.buildMode,
      deviceType: row.deviceType,
      osVersion: row.osVersion,
      apiLevel: row.apiLevel,
      scenarios: new Set()
    };
    deviceCampaigns.set(row.deviceFixture, campaign);
  } else {
    for (const field of ['runId', 'gitCommit', 'buildMode', 'deviceType', 'osVersion', 'apiLevel']) {
      if (campaign[field] !== row[field]) {
        violations.push(`${rowPath}.${field}: must match the other rows for deviceFixture ${row.deviceFixture}`);
      }
    }
  }
  campaign.scenarios.add(row.scenarioId);
}

function requireId(value, path, violations) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    violations.push(`${path}: must match ^[a-z0-9-]+$`);
  }
}

function requireCommit(value, path, violations) {
  if (typeof value !== 'string' || !COMMIT_PATTERN.test(value)) {
    violations.push(`${path}: gitCommit must be exactly 40 lowercase hexadecimal characters`);
  }
}

function requireNonEmptyString(value, path, violations) {
  const name = path.slice(path.lastIndexOf('.') + 1);
  if (typeof value !== 'string' || value.trim() === '') {
    violations.push(`${path}: ${name} must be non-empty`);
  }
}

function requireStringArray(value, path, violations) {
  const name = path.slice(path.lastIndexOf('.') + 1);
  if (!Array.isArray(value) || value.length === 0 ||
    value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    violations.push(`${path}: ${name} must be a non-empty array of non-empty strings`);
  }
}

function validateArtifact(artifact, artifactPath, root, artifactsRoot, violations) {
  if (artifact === null || typeof artifact !== 'object' || Array.isArray(artifact)) {
    violations.push(`${artifactPath}: evidence entry must be an object`);
    return;
  }
  pushUnexpectedPropertyViolations(artifact, EVIDENCE_KEYS, artifactPath, violations);
  if (typeof artifact.path !== 'string' || artifact.path.trim() === '') {
    violations.push(`${artifactPath}.path: artifact path must be non-empty`);
    return;
  }
  if (typeof artifact.sha256 !== 'string' || !SHA256_PATTERN.test(artifact.sha256)) {
    violations.push(`${artifactPath}.sha256: sha256 must be 64 lowercase hexadecimal characters`);
  }

  const normalizedPath = artifact.path.replaceAll('\\', '/');
  if (!normalizedPath.startsWith('artifacts/') ||
    isAbsolute(artifact.path) || win32.isAbsolute(artifact.path)) {
    violations.push(`${artifactPath}.path: artifact path must start with artifacts/`);
    return;
  }
  const resolvedPath = resolve(root, normalizedPath);
  if (!isStrictDescendant(artifactsRoot, resolvedPath)) {
    violations.push(`${artifactPath}.path: artifact path must stay under release/evidence/mysql-v1/projections/sql-editor/artifacts`);
    return;
  }
  if (!existsSync(resolvedPath)) {
    violations.push(`${artifactPath}.path: artifact does not exist`);
    return;
  }
  if (!statSync(resolvedPath).isFile()) {
    violations.push(`${artifactPath}.path: artifact must be a file`);
    return;
  }

  const relativeToArtifacts = relative(artifactsRoot, resolvedPath);
  const hasLinkedSegment = pathContainsLink(artifactsRoot, relativeToArtifacts);
  const canonicalArtifactsRoot = realpathSync.native(artifactsRoot);
  const canonicalArtifactPath = realpathSync.native(resolvedPath);
  const escapesCanonicalRoot = !isStrictDescendant(canonicalArtifactsRoot, canonicalArtifactPath);
  if (hasLinkedSegment) {
    violations.push(`${artifactPath}.path: artifact path must not contain symbolic links or junctions`);
  }
  if (escapesCanonicalRoot) {
    violations.push(`${artifactPath}.path: canonical artifact path must stay under the canonical artifacts root`);
  }
  if (hasLinkedSegment || escapesCanonicalRoot) return;

  const content = readFileSync(canonicalArtifactPath);
  scanArtifactContent(content, artifactPath, violations);
  const actualSha = createHash('sha256').update(content).digest('hex');
  if (actualSha !== artifact.sha256) {
    violations.push(`${artifactPath}.sha256: sha256 mismatch`);
  }
}

function scanForSensitiveContent(value, path, violations) {
  if (typeof value === 'string') {
    scanTextForSensitiveMarkers(value, path, 'text', violations);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => scanForSensitiveContent(entry, `${path}[${index}]`, violations));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(key.toLowerCase())) {
      violations.push(`${path}.${key}: forbidden sensitive field ${key}`);
    }
    scanForSensitiveContent(child, `${path}.${key}`, violations);
  }
}

function scanArtifactContent(content, path, violations) {
  let text;
  try {
    text = UTF8_DECODER.decode(content);
  } catch {
    violations.push(`${path}: artifact must contain valid UTF-8 text`);
    return;
  }
  if (BINARY_CONTROL_CHARACTER.test(text)) {
    violations.push(`${path}: artifact must contain UTF-8 text without binary control characters`);
  }
  scanTextForSensitiveMarkers(text, path, 'artifact text', violations);
}

function scanTextForSensitiveMarkers(value, path, subject, violations) {
  if (SQL_STATEMENT.test(value)) {
    violations.push(`${path}: ${subject} must not contain a SQL statement`);
  }
  const forbiddenLabel = FORBIDDEN_TEXT_LABEL.exec(value);
  if (forbiddenLabel !== null) {
    violations.push(`${path}: ${subject} contains forbidden sensitive label ${forbiddenLabel[1]}`);
  }
  if (URI_WITH_SCHEME.test(value)) {
    violations.push(`${path}: ${subject} must not contain a URI with a scheme`);
  }
  if (IPV4_ADDRESS.test(value)) {
    violations.push(`${path}: ${subject} must not contain an IP address`);
  }
  if (HOSTNAME.test(value)) {
    violations.push(`${path}: ${subject} must not contain a hostname`);
  }
  if (PEM_HEADER.test(value)) {
    violations.push(`${path}: ${subject} must not contain a PEM header`);
  }
}

function isStrictDescendant(root, candidate) {
  const relativePath = relative(root, candidate);
  return relativePath !== '' &&
    !isAbsolute(relativePath) &&
    !win32.isAbsolute(relativePath) &&
    relativePath !== '..' &&
    !relativePath.startsWith('../') &&
    !relativePath.startsWith('..\\');
}

function pathContainsLink(artifactsRoot, relativePath) {
  let current = artifactsRoot;
  if (lstatSync(current).isSymbolicLink()) return true;
  for (const segment of relativePath.split(/[\\/]/)) {
    current = join(current, segment);
    if (lstatSync(current).isSymbolicLink()) return true;
  }
  return false;
}

function pushUnexpectedPropertyViolations(value, allowedKeys, path, violations) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      violations.push(`${path}.${key}: unexpected property ${key}`);
    }
  }
}

function defaultEvidenceRoot() {
  return join(defaultRepositoryRoot(), 'release', 'evidence', 'mysql-v1', 'projections', 'sql-editor');
}

function defaultRepositoryRoot() {
  return fileURLToPath(new URL('../..', import.meta.url));
}

if (process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const matrixPath = join(defaultEvidenceRoot(), 'matrix.json');
  const document = JSON.parse(readFileSync(matrixPath, 'utf8'));
  const violations = editorEvidenceViolations(document);
  if (violations.length > 0) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('SQL editor device evidence passed.');
  }
}
