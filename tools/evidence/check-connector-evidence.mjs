import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ALLOWED_REQUIREMENTS = new Set(['C4', 'C5', 'C9', 'C10']);
const ALLOWED_SSL_MODES = new Set(['disabled', 'preferred', 'required', 'verify_ca', 'verify_identity']);
const ALLOWED_RESULTS = new Set(['success', 'failure']);
const ALLOWED_VERDICTS = new Set(['pass', 'fail', 'blocked']);
const DOCUMENT_KEYS = new Set([
  'schemaVersion',
  'campaignId',
  'gitCommit',
  'buildMode',
  'sdkVersion',
  'apiLevel',
  'cases'
]);
const CASE_KEYS = new Set([
  'caseId',
  'requirements',
  'deviceFixture',
  'serverFixture',
  'sslMode',
  'expectedOutcome',
  'verdict',
  'blockedReason',
  'observation',
  'evidence'
]);
const OBSERVATION_KEYS = new Set([
  'result',
  'serverProduct',
  'serverVersion',
  'tlsActive',
  'errorKind',
  'errorCode',
  'observedAtUtc',
  'authMarker',
  'statementOutcome',
  'cancellationOutcome',
  'synchronizationState',
  'sessionReuseResult',
  'metadataKinds',
  'transactionState'
]);
const EVIDENCE_KEYS = new Set(['path', 'sha256']);
const FORBIDDEN_FIELDS = new Set([
  'host',
  'hostname',
  'ip',
  'endpoint',
  'username',
  'user',
  'password',
  'schema',
  'uri',
  'salt',
  'privatekey',
  'certificatepem',
  'customer'
]);
const PEM_HEADER = /-----BEGIN [A-Z0-9 ]+-----/i;
const URI_WITH_SCHEME = /(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*:(?=\S)/i;
const FORBIDDEN_TEXT_LABEL = new RegExp(
  `(?:^|[\\s{,;])["']?(${[...FORBIDDEN_FIELDS].join('|')})["']?\\s*[:=]`,
  'im'
);
const BINARY_CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CASE_ID_PATTERN = /^[a-z0-9-]+$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export function connectorEvidenceViolations(document, evidenceRoot = defaultEvidenceRoot()) {
  const violations = [];
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return ['document: expected an object'];
  }

  scanForSensitiveContent(document, 'document', violations);
  pushUnexpectedPropertyViolations(document, DOCUMENT_KEYS, 'document', violations);

  if (document.schemaVersion !== 1) {
    violations.push('document: schemaVersion must equal 1');
  }
  if (typeof document.campaignId !== 'string' || document.campaignId.trim() === '') {
    violations.push('document: campaignId must be non-empty');
  }
  if (typeof document.gitCommit !== 'string' || !COMMIT_PATTERN.test(document.gitCommit)) {
    violations.push('document: gitCommit must be exactly 40 lowercase hexadecimal characters');
  }
  if (typeof document.buildMode !== 'string' || document.buildMode.trim() === '') {
    violations.push('document: buildMode must be non-empty');
  }
  if (typeof document.sdkVersion !== 'string' || document.sdkVersion.trim() === '') {
    violations.push('document: sdkVersion must be non-empty');
  }
  if (!Number.isInteger(document.apiLevel)) {
    violations.push('document: apiLevel must be an integer');
  }
  if (!Array.isArray(document.cases) || document.cases.length === 0) {
    violations.push('document: cases must be a non-empty array');
    return violations;
  }

  const seenCaseIds = new Set();
  let hasExecutedCase = false;
  const root = resolve(evidenceRoot);
  const artifactsRoot = resolve(root, 'artifacts');

  document.cases.forEach((value, index) => {
    const casePath = `cases[${index}]`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      violations.push(`${casePath}: case must be an object`);
      return;
    }
    pushUnexpectedPropertyViolations(value, CASE_KEYS, casePath, violations);

    if (typeof value.caseId !== 'string' || !CASE_ID_PATTERN.test(value.caseId)) {
      violations.push(`${casePath}: caseId must match ^[a-z0-9-]+$`);
    } else if (seenCaseIds.has(value.caseId)) {
      violations.push(`${casePath}: duplicate caseId ${value.caseId}`);
    } else {
      seenCaseIds.add(value.caseId);
    }

    if (!Array.isArray(value.requirements) || value.requirements.length === 0 ||
      value.requirements.some((requirement) => !ALLOWED_REQUIREMENTS.has(requirement))) {
      violations.push(`${casePath}: requirements must contain only C4, C5, C9, or C10`);
    }
    if (typeof value.deviceFixture !== 'string' || value.deviceFixture.trim() === '') {
      violations.push(`${casePath}: deviceFixture must be non-empty`);
    }
    if (typeof value.serverFixture !== 'string' || value.serverFixture.trim() === '') {
      violations.push(`${casePath}: serverFixture must be non-empty`);
    }
    if (!ALLOWED_SSL_MODES.has(value.sslMode)) {
      violations.push(`${casePath}: sslMode must be one of disabled, preferred, required, verify_ca, verify_identity`);
    }
    if (!ALLOWED_RESULTS.has(value.expectedOutcome)) {
      violations.push(`${casePath}: expectedOutcome must be success or failure`);
    }
    if (!ALLOWED_VERDICTS.has(value.verdict)) {
      violations.push(`${casePath}: verdict must be pass, fail, or blocked`);
      return;
    }

    if (value.verdict === 'blocked') {
      if (typeof value.blockedReason !== 'string' || value.blockedReason.trim() === '') {
        violations.push(`${casePath}: blocked cases require blockedReason`);
      }
      if (Object.hasOwn(value, 'observation')) {
        violations.push(`${casePath}: blocked cases must not include observation`);
      }
      if (Object.hasOwn(value, 'evidence')) {
        violations.push(`${casePath}: blocked cases must not include evidence`);
      }
      return;
    }

    hasExecutedCase = true;

    if (value.observation === null || typeof value.observation !== 'object' ||
      Array.isArray(value.observation)) {
      violations.push(`${casePath}: ${value.verdict} requires observation`);
    } else {
      pushUnexpectedPropertyViolations(value.observation, OBSERVATION_KEYS,
        `${casePath}.observation`, violations);
      if (!ALLOWED_RESULTS.has(value.observation.result)) {
        violations.push(`${casePath}: observation.result must be success or failure`);
      }
      if (Object.hasOwn(value.observation, 'serverProduct') &&
        typeof value.observation.serverProduct !== 'string') {
        violations.push(`${casePath}.observation.serverProduct: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'serverVersion') &&
        typeof value.observation.serverVersion !== 'string') {
        violations.push(`${casePath}.observation.serverVersion: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'tlsActive') &&
        typeof value.observation.tlsActive !== 'boolean') {
        violations.push(`${casePath}.observation.tlsActive: must be a boolean`);
      }
      if (Object.hasOwn(value.observation, 'errorKind') &&
        typeof value.observation.errorKind !== 'string') {
        violations.push(`${casePath}.observation.errorKind: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'errorCode') &&
        !Number.isInteger(value.observation.errorCode)) {
        violations.push(`${casePath}.observation.errorCode: must be an integer`);
      }
      if (Object.hasOwn(value.observation, 'observedAtUtc') &&
        typeof value.observation.observedAtUtc !== 'string') {
        violations.push(`${casePath}.observation.observedAtUtc: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'authMarker') &&
        typeof value.observation.authMarker !== 'string') {
        violations.push(`${casePath}.observation.authMarker: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'statementOutcome') &&
        typeof value.observation.statementOutcome !== 'string') {
        violations.push(`${casePath}.observation.statementOutcome: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'cancellationOutcome') &&
        typeof value.observation.cancellationOutcome !== 'string') {
        violations.push(`${casePath}.observation.cancellationOutcome: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'synchronizationState') &&
        typeof value.observation.synchronizationState !== 'string') {
        violations.push(`${casePath}.observation.synchronizationState: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'sessionReuseResult') &&
        typeof value.observation.sessionReuseResult !== 'string') {
        violations.push(`${casePath}.observation.sessionReuseResult: must be a string`);
      }
      if (Object.hasOwn(value.observation, 'metadataKinds')) {
        if (!Array.isArray(value.observation.metadataKinds) ||
          value.observation.metadataKinds.some((entry) => typeof entry !== 'string')) {
          violations.push(`${casePath}.observation.metadataKinds: must be an array of strings`);
        }
      }
      if (Object.hasOwn(value.observation, 'transactionState') &&
        typeof value.observation.transactionState !== 'string') {
        violations.push(`${casePath}.observation.transactionState: must be a string`);
      }
      if (ALLOWED_RESULTS.has(value.expectedOutcome) &&
        ALLOWED_RESULTS.has(value.observation.result)) {
        const resultMatchesExpectation = value.observation.result === value.expectedOutcome;
        if (value.verdict === 'pass' && !resultMatchesExpectation) {
          violations.push(`${casePath}: pass requires observation.result to equal expectedOutcome`);
        }
        if (value.verdict === 'fail' && resultMatchesExpectation) {
          violations.push(`${casePath}: fail requires observation.result to differ from expectedOutcome`);
        }
      }
    }

    if (!Array.isArray(value.evidence) || value.evidence.length === 0) {
      violations.push(`${casePath}: ${value.verdict} requires evidence`);
      return;
    }

    value.evidence.forEach((artifact, artifactIndex) => {
      const artifactPath = `${casePath}.evidence[${artifactIndex}]`;
      if (artifact === null || typeof artifact !== 'object' || Array.isArray(artifact)) {
        violations.push(`${artifactPath}: evidence entry must be an object`);
        return;
      }
      pushUnexpectedPropertyViolations(artifact, EVIDENCE_KEYS, artifactPath, violations);
      if (typeof artifact.path !== 'string' || artifact.path.trim() === '') {
        violations.push(`${artifactPath}: artifact path must be non-empty`);
        return;
      }
      if (typeof artifact.sha256 !== 'string' || !SHA256_PATTERN.test(artifact.sha256)) {
        violations.push(`${artifactPath}: sha256 must be 64 lowercase hexadecimal characters`);
      }

      const normalizedPath = artifact.path.replaceAll('\\', '/');
      if (!normalizedPath.startsWith('artifacts/') ||
        isAbsolute(artifact.path) || win32.isAbsolute(artifact.path)) {
        violations.push(`${artifactPath}: artifact path must start with artifacts/`);
        return;
      }

      const resolvedPath = resolve(root, normalizedPath);
      if (!isStrictDescendant(artifactsRoot, resolvedPath)) {
        violations.push(`${artifactPath}: artifact path must stay under release/evidence/mysql-v1/projections/connector/artifacts`);
        return;
      }
      if (!existsSync(resolvedPath)) {
        violations.push(`${artifactPath}: artifact does not exist`);
        return;
      }
      if (!statSync(resolvedPath).isFile()) {
        violations.push(`${artifactPath}: artifact must be a file`);
        return;
      }

      const relativeToArtifacts = relative(artifactsRoot, resolvedPath);
      const hasLinkedSegment = pathContainsLink(artifactsRoot, relativeToArtifacts);
      const canonicalArtifactsRoot = realpathSync.native(artifactsRoot);
      const canonicalArtifactPath = realpathSync.native(resolvedPath);
      const escapesCanonicalRoot = !isStrictDescendant(canonicalArtifactsRoot, canonicalArtifactPath);
      if (hasLinkedSegment) {
        violations.push(`${artifactPath}: artifact path must not contain symbolic links or junctions`);
      }
      if (escapesCanonicalRoot) {
        violations.push(`${artifactPath}: canonical artifact path must stay under the canonical artifacts root`);
      }
      if (hasLinkedSegment || escapesCanonicalRoot) {
        return;
      }

      const content = readFileSync(canonicalArtifactPath);
      scanArtifactContent(content, artifactPath, violations);
      const actualSha = createHash('sha256').update(content).digest('hex');
      if (actualSha !== artifact.sha256) {
        violations.push(`${artifactPath}: sha256 mismatch`);
      }
    });
  });

  if (hasExecutedCase && document.gitCommit === '0000000000000000000000000000000000000000') {
    violations.push('document: zero gitCommit is allowed only while every case is blocked');
  }

  return violations;
}

function defaultEvidenceRoot() {
  return join(defaultRepositoryRoot(), 'release', 'evidence', 'mysql-v1', 'projections', 'connector');
}

function defaultRepositoryRoot() {
  return fileURLToPath(new URL('../..', import.meta.url));
}

function scanForSensitiveContent(value, path, violations) {
  if (typeof value === 'string') {
    scanTextForSensitiveMarkers(value, path, 'strings', violations);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => scanForSensitiveContent(entry, `${path}[${index}]`, violations));
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(key.toLowerCase())) {
      violations.push(`${path}.${key}: forbidden field ${key}`);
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
  if (PEM_HEADER.test(value)) {
    violations.push(`${path}: ${subject} must not contain a PEM header`);
  }
  if (URI_WITH_SCHEME.test(value)) {
    violations.push(`${path}: ${subject} must not contain a URI with a scheme`);
  }
  const forbiddenLabel = FORBIDDEN_TEXT_LABEL.exec(value);
  if (forbiddenLabel !== null) {
    violations.push(`${path}: ${subject} must not contain forbidden label ${forbiddenLabel[1]}`);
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
  if (lstatSync(current).isSymbolicLink()) {
    return true;
  }
  for (const segment of relativePath.split(/[\\/]/)) {
    current = join(current, segment);
    if (lstatSync(current).isSymbolicLink()) {
      return true;
    }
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

if (process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const matrixPath = join(defaultEvidenceRoot(), 'live-compatibility-matrix.json');
  const document = JSON.parse(readFileSync(matrixPath, 'utf8'));
  const violations = connectorEvidenceViolations(document);
  if (violations.length > 0) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Connector evidence passed.');
  }
}
