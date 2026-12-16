#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  realpathSync,
  statSync
} from 'node:fs';
import { isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeProductionSourceFingerprintAtCommit } from '../shared/source-fingerprint.mjs';
import { readMysqlV1ArtifactBytes } from './mysql-v1-evidence-input.mjs';
import { parseJsonDocument } from '../shared/release-io.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ZERO_COMMIT = '0'.repeat(40);
const ZERO_DIGEST = '0'.repeat(64);
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const ID_PATTERN = /^[a-z0-9-]+$/;
const FILE_NAME_PATTERN = /^[^/\\]+$/;
const RELEASE_TAG_PATTERN = /^[A-Za-z0-9._-]+$/;
const APPROVAL_SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/;
const BINARY_CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
const MAX_APPROVAL_BYTES = 1024 * 1024;
const SQL_STATEMENT =
  /(?:^|[\s;])(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|CALL)\s+\S|\bWITH\s+[A-Za-z_][A-Za-z0-9_]*\s+AS\s*\(/i;
const URI_WITH_SCHEME = /(?:^|[^a-z0-9+.$-])[a-z][a-z0-9+.-]*:(?=\S)/i;
const IPV4_ADDRESS = /(?:^|[^\d])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^\d])/;
const HOSTNAME =
  /(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:internal|local|example|invalid|com|net|org)(?:$|[^a-z0-9-])/i;
const PEM_HEADER = /-----BEGIN [A-Z0-9 ]+-----/i;
const CANARY_STRING = /\b(?:ORCASQL|MYSQL)[-_]CANARY(?:[_-][A-Z0-9]+)*\b/i;
const FORBIDDEN_FIELDS = new Set([
  'sql',
  'query',
  'statement',
  'resultvalue',
  'resultvalues',
  'metricvalue',
  'metricvalues',
  'processdetail',
  'processdetails',
  'endpoint',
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
  'schema',
  'database',
  'customer',
  'uri',
  'connectionstring',
  'privatekey',
  'certificatepem',
  'canary'
]);
const FORBIDDEN_TEXT_LABEL = new RegExp(
  `(?:^|[\\s{,;])["']?(${[...FORBIDDEN_FIELDS].join('|')})["']?\\s*[:=]`,
  'im'
);
const STATUSES = new Set(['blocked', 'frozen', 'functional-executed', 'executed']);
const BUILD_MODES = new Set(['pending', 'release']);
const DEVICE_TYPES = new Set(['tablet', '2in1']);
const SERVER_PRODUCTS = new Set(['MySQL', 'MariaDB']);
const VERSION_FAMILIES = new Set([
  'mysql-5.7',
  'mysql-8.0-pre-8.0.22',
  'mysql-8.0.22-plus',
  'mysql-8.4',
  'mysql-9',
  'mariadb-experimental'
]);
const REQUIRED_MYSQL_VERSION_FAMILIES = Object.freeze([
  'mysql-5.7',
  'mysql-8.0-pre-8.0.22',
  'mysql-8.0.22-plus',
  'mysql-8.4',
  'mysql-9'
]);
const REQUIRED_CONNECTOR_DEVICE_TYPES = Object.freeze(['tablet', '2in1']);
const REQUIRED_SYNTHETIC_DATASET_PROFILES = Object.freeze([
  'no-index-no-fk-table',
  'composite-primary-secondary-indexes',
  'composite-foreign-keys',
  'quoted-utf8mb4-identifiers',
  'default-sql-mode',
  'no-backslash-escapes',
  'two-independent-profiles',
  'result-set-10000-rows',
  'result-set-50000-rows',
  'wide-and-multi-result-queries',
  'backup-migration-drafts-history',
  'privacy-canaries'
]);
const EXPECTED_SYNTHETIC_DATASET_INVENTORY_SHA256 =
  syntheticDatasetInventorySha256(REQUIRED_SYNTHETIC_DATASET_PROFILES);
const REQUIRED_VERSION_SCENARIOS = Object.freeze([
  'connector-tls-auth',
  'connector-cancellation-races',
  'table-metadata-compatibility',
  'server-metrics-overview-processes',
  'server-metrics-innodb',
  'server-metrics-query-activity',
  'server-metrics-replication'
]);
const REQUIRED_DEVICE_SCENARIOS = Object.freeze([
  'table-drilldown-lifecycle',
  'worker-exit-recovery',
  'editor-retained-state',
  'editor-mixed-profile',
  'editor-large-grid',
  'editor-screen-reader',
  'editor-font-scaling',
  'editor-worker-web-recovery',
  'server-metrics-lifecycle',
  'backup-restore-migration',
  'logging-pii-audit'
]);
const EDITOR_SCENARIOS = new Set([
  'editor-retained-state',
  'editor-mixed-profile',
  'editor-large-grid',
  'editor-screen-reader',
  'editor-font-scaling',
  'editor-worker-web-recovery'
]);
const SQL_MODE_PROFILES = new Set(['default', 'no-backslash-escapes']);
const PROCEDURE_PURPOSES = new Set([
  'install-production-hap',
  'install-test-hap',
  'run-device-tests',
  'launch-application',
  'capture-logs',
  'create-backup',
  'restore-backup',
  'migrate-device'
]);
const REQUIREMENT_IDS = new Set([
  'C4', 'C5', 'C9', 'C10', 'O1', 'O2', 'G5', 'G6', 'S1', 'S3', 'M4', 'R9', 'R12'
]);
const SCENARIO_IDS = new Set([
  'connector-tls-auth',
  'connector-negative-tls',
  'connector-rsa-full-auth',
  'connector-cancellation-races',
  'table-metadata-compatibility',
  'table-drilldown-lifecycle',
  'worker-exit-recovery',
  'editor-retained-state',
  'editor-mixed-profile',
  'editor-large-grid',
  'editor-screen-reader',
  'editor-font-scaling',
  'editor-worker-web-recovery',
  'server-metrics-overview-processes',
  'server-metrics-innodb',
  'server-metrics-query-activity',
  'server-metrics-replication',
  'server-metrics-lifecycle',
  'backup-restore-migration',
  'logging-pii-audit',
  'signed-hap-smoke'
]);
const CONNECTOR_SCENARIOS = new Set([
  'connector-tls-auth',
  'connector-negative-tls',
  'connector-rsa-full-auth',
  'connector-cancellation-races',
  'table-metadata-compatibility'
]);
const EXPECTED_REQUIREMENTS_BY_SCENARIO = Object.freeze({
  'connector-tls-auth': ['C4', 'C10'],
  'connector-negative-tls': ['C4', 'C10'],
  'connector-rsa-full-auth': ['C10'],
  'connector-cancellation-races': ['C9', 'C10'],
  'table-metadata-compatibility': ['O2'],
  'table-drilldown-lifecycle': ['O1'],
  'worker-exit-recovery': ['G5'],
  'editor-retained-state': ['S3'],
  'editor-mixed-profile': ['S3'],
  'editor-large-grid': ['S3'],
  'editor-screen-reader': ['S3'],
  'editor-font-scaling': ['S3'],
  'editor-worker-web-recovery': ['S3'],
  'server-metrics-overview-processes': ['M4'],
  'server-metrics-innodb': ['M4'],
  'server-metrics-query-activity': ['M4'],
  'server-metrics-replication': ['M4'],
  'server-metrics-lifecycle': ['M4'],
  'backup-restore-migration': ['S1'],
  'logging-pii-audit': ['G6']
});
const EXPECTED_PROCEDURES_BY_SCENARIO = Object.freeze({
  'connector-tls-auth': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'connector-negative-tls': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'connector-rsa-full-auth': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'connector-cancellation-races': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'table-metadata-compatibility': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'table-drilldown-lifecycle': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'worker-exit-recovery': procedurePolicy(['install-test-hap', 'run-device-tests']),
  'editor-retained-state': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'editor-mixed-profile': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'editor-large-grid': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'editor-screen-reader': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'editor-font-scaling': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'editor-worker-web-recovery': procedurePolicy(['install-test-hap', 'run-device-tests']),
  'server-metrics-overview-processes': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'server-metrics-innodb': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'server-metrics-query-activity': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'server-metrics-replication': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'server-metrics-lifecycle': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests']),
  'backup-restore-migration': procedurePolicy(
    ['install-production-hap', 'launch-application', 'create-backup'],
    ['restore-backup', 'migrate-device']),
  'logging-pii-audit': procedurePolicy(
    ['install-production-hap', 'launch-application', 'capture-logs']),
  'signed-hap-smoke': procedurePolicy(
    ['install-production-hap', 'launch-application', 'run-device-tests'])
});
const EXPECTED_BACKUP_MIGRATION = Object.freeze({
  connectionProfiles: 'restored-without-passwords',
  sqlEditorSettings: 'restored',
  workspaceDrafts: 'absent',
  queryHistory: 'absent',
  documentUriBindings: 'absent',
  results: 'absent',
  sessions: 'absent',
  transactions: 'absent',
  assetStorePasswordsOnDestinationDevice: 'absent'
});
const SSL_MODES = new Set([
  'disabled', 'preferred', 'required', 'verify_ca', 'verify_identity'
]);
const OUTCOMES = new Set(['success', 'failure']);
const VERDICTS = new Set(['pass', 'fail', 'blocked']);
const CAMPAIGN_KEYS = new Set([
  'schemaVersion',
  'campaignId',
  'gitCommit',
  'status',
  'buildMode',
  'sdkVersion',
  'apiLevel',
  'sourceFingerprint',
  'artifacts',
  'devices',
  'servers',
  'syntheticDatasetApproval',
  'procedures',
  'runs',
  'signedRuns',
  'publicationRuns'
]);
const DEVICE_KEYS = new Set([
  'fixtureId', 'deviceType', 'model', 'osVersion', 'osBuild', 'apiLevel', 'approved', 'attestation'
]);
const SERVER_KEYS = new Set([
  'fixtureId',
  'product',
  'version',
  'versionFamily',
  'authProfile',
  'tlsProfile',
  'sqlModeProfile',
  'roleProfile',
  'approved',
  'attestation'
]);
const SYNTHETIC_DATASET_APPROVAL_KEYS = new Set([
  'profileIds', 'inventorySha256', 'approved', 'attestation'
]);
const PROCEDURE_KEYS = new Set([
  'procedureId', 'purpose', 'approved', 'command', 'expectedExitCode', 'references'
]);
const RUN_KEYS = new Set([
  'runId',
  'sourceCaseId',
  'deviceFixture',
  'serverFixture',
  'scenarioId',
  'requirements',
  'releaseBlocking',
  'projectToConnectorMatrix',
  'repetitions',
  'procedureIds',
  'procedureResults',
  'preconditions',
  'steps',
  'expected',
  'observed',
  'connectorCase',
  'backupMigrationCase',
  'verdict',
  'blockedReason',
  'evidence'
]);
const SIGNED_RUN_KEYS = new Set([...RUN_KEYS, 'signedArtifact']);
const ARTIFACT_REF_KEYS = new Set(['path', 'sha256']);
const BINARY_ARTIFACT_KEYS = new Set([
  'role', 'fileName', 'byteLength', 'sha256', 'storageRecordId', 'attestation'
]);
const CAMPAIGN_ARTIFACT_KEYS = new Set(['har', 'hap', 'testHap']);
const SIGNED_ARTIFACT_KEYS = new Set([
  ...BINARY_ARTIFACT_KEYS,
  'releaseTag',
  'sourceCommit',
  'signatureVerification'
]);
const SIGNATURE_VERIFICATION_KEYS = new Set([
  'mechanism',
  'verifier',
  'verdict',
  'releaseTag',
  'sourceCommit',
  'observedAtUtc',
  'evidenceStorageRecordId',
  'evidence'
]);
const PUBLICATION_KEYS = new Set([
  'runId',
  'scenarioId',
  'requirements',
  'releaseBlocking',
  'releaseTag',
  'sourceCommit',
  'signedArtifactSha256',
  'destination',
  'resultIdentifier',
  'resultStatus',
  'observedAtUtc',
  'verdict',
  'evidence'
]);
const CONNECTOR_CASE_KEYS = new Set(['sslMode', 'expectedOutcome', 'observation']);
const CONNECTOR_OBSERVATION_KEYS = new Set([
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
const PROCEDURE_RESULT_KEYS = new Set([
  'procedureId', 'observedExitCode', 'startedAtUtc', 'finishedAtUtc'
]);
const BACKUP_MIGRATION_KEYS = new Set(['observation']);
const BACKUP_OBSERVATION_KEYS = new Set([
  'connectionProfiles',
  'sqlEditorSettings',
  'workspaceDrafts',
  'queryHistory',
  'documentUriBindings',
  'results',
  'sessions',
  'transactions',
  'assetStorePasswordsOnDestinationDevice'
]);
const STORAGE_KEYS = new Set([
  'schemaVersion',
  'approved',
  'provider',
  'authenticationMode',
  'recordIdPattern',
  'uploadCommand',
  'downloadCommand',
  'resolveManifestCommand',
  'manifestLocatorPattern',
  'retentionDays',
  'secretNames',
  'references'
]);
const ACCEPTANCE_KEYS = new Set([
  'schemaVersion',
  'engine',
  'mariaDbStatus',
  'supportedVersionFamilies',
  'requiredConnectorCaseSource',
  'requiredConnectorDeviceTypes',
  'requiredSyntheticDatasetProfiles',
  'connectorFixtureVersionFamilies',
  'requiredScenariosByVersionFamily',
  'requiredScenariosByDeviceType',
  'requiredRequirementsByScenario',
  'requiredProcedurePurposesByScenario',
  'backupMigrationExpected'
]);
const EXPECTED_MANIFEST_LOCATOR_PATTERN =
  '^[A-Za-z0-9._-]+/(har|hap|test-hap)/manifest\\.json$';
const ARTIFACT_UPLOAD_KINDS = new Set([
  'binary', 'attestation', 'signature-evidence', 'manifest'
]);
const STORED_MANIFEST_KEYS = new Set([
  'schemaVersion',
  'releaseTag',
  'sourceCommit',
  'role',
  'binary',
  'attestation',
  'signatureVerification',
  'createdAtUtc'
]);
const STORED_MANIFEST_BINARY_KEYS = new Set([
  'fileName', 'byteLength', 'sha256', 'storageRecordId'
]);
const STORED_MANIFEST_ATTESTATION_KEYS = new Set([
  'fileName', 'sha256', 'storageRecordId'
]);

export function mysqlV1EvidenceViolations(
  document,
  evidenceRoot = defaultEvidenceRoot(),
  options = {}
) {
  const violations = [];
  if (!plainObject(document)) {
    return ['document: expected an object'];
  }
  scanForSensitiveContent(document, 'document', violations);

  const repositoryRoot = resolve(evidenceRoot, '..', '..', '..');
  const acceptance = readJsonContract(
    join(repositoryRoot, 'release', 'contracts', 'mysql-v1-acceptance.json'),
    'acceptance contract',
    violations
  );
  const requiredCasesDocument = readJsonContract(
    join(repositoryRoot, 'release', 'contracts', 'connector-required-cases.json'),
    'required connector cases',
    violations
  );
  const storage = readJsonContract(
    join(repositoryRoot, 'release', 'config', 'artifact-storage.json'),
    'artifact storage contract',
    violations
  );
  const publicationValidationRequested =
    (Array.isArray(document.publicationRuns) && document.publicationRuns.length > 0) ||
    options.requireAppGalleryPublication === true;
  const releasePrerequisites = publicationValidationRequested
    ? readJsonContract(
      join(repositoryRoot, 'release', 'config', 'release-prerequisites.json'),
      'release prerequisites',
      violations,
      MAX_APPROVAL_BYTES
    )
    : {};
  if (acceptance === null || requiredCasesDocument === null ||
    storage === null || releasePrerequisites === null) {
    return violations;
  }

  validateAcceptanceContract(acceptance, violations);
  const storageContract = validateArtifactStorage(storage, violations);

  unexpectedProperties(document, CAMPAIGN_KEYS, 'document', violations);
  requireExact(document.schemaVersion, 1, 'document.schemaVersion', violations);
  requireId(document.campaignId, 'document.campaignId', violations);
  requirePattern(document.gitCommit, COMMIT_PATTERN, 'document.gitCommit',
    'must be exactly 40 lowercase hexadecimal characters', violations);
  if (!STATUSES.has(document.status)) {
    violations.push('document.status: must be blocked, frozen, functional-executed, or executed');
  }
  if (!BUILD_MODES.has(document.buildMode)) {
    violations.push('document.buildMode: must be pending or release');
  }
  if (publicationValidationRequested && document.status !== 'executed') {
    violations.push(
      'document.status: AppGallery publication requires campaign status executed');
  }
  requireExact(document.sdkVersion, '6.1.1(24)', 'document.sdkVersion', violations);
  requireExact(document.apiLevel, 24, 'document.apiLevel', violations);
  requirePattern(document.sourceFingerprint, DIGEST_PATTERN, 'document.sourceFingerprint',
    'must be exactly 64 lowercase hexadecimal characters', violations);
  requireArray(document.devices, 'document.devices', violations);
  requireArray(document.servers, 'document.servers', violations);
  if (!plainObject(document.syntheticDatasetApproval)) {
    violations.push('document.syntheticDatasetApproval: expected an object');
  }
  requireArray(document.procedures, 'document.procedures', violations);
  requireArray(document.runs, 'document.runs', violations);
  requireArray(document.signedRuns, 'document.signedRuns', violations);
  requireArray(document.publicationRuns, 'document.publicationRuns', violations);
  validateGlobalRunIds(document, violations);

  if (document.status === 'blocked') {
    if (document.gitCommit !== ZERO_COMMIT) {
      violations.push('document.gitCommit: blocked campaign requires the zero commit');
    }
    if (document.buildMode !== 'pending') {
      violations.push('document.buildMode: blocked campaign requires pending');
    }
    if (document.sourceFingerprint !== ZERO_DIGEST) {
      violations.push('document.sourceFingerprint: blocked campaign requires the zero digest');
    }
    if (document.artifacts !== null) {
      violations.push('document.artifacts: blocked campaign requires null artifacts');
    }
    if (Array.isArray(document.signedRuns) && document.signedRuns.length !== 0) {
      violations.push('document.signedRuns: blocked campaign requires an empty array');
    }
    if (Array.isArray(document.publicationRuns) && document.publicationRuns.length !== 0) {
      violations.push('document.publicationRuns: blocked campaign requires an empty array');
    }
  } else {
    if (document.gitCommit === ZERO_COMMIT) {
      violations.push('document.gitCommit: frozen or executed campaign requires a non-zero commit');
    }
    if (document.buildMode !== 'release') {
      violations.push('document.buildMode: frozen or executed campaign requires release');
    }
    if (document.sourceFingerprint === ZERO_DIGEST) {
      violations.push(
        'document.sourceFingerprint: frozen or executed campaign requires a non-zero digest');
    }
    if (options.expectedCampaignSourceFingerprint !== undefined &&
      document.sourceFingerprint !== options.expectedCampaignSourceFingerprint) {
      violations.push(
        'document.sourceFingerprint: must match the campaign gitCommit');
    }
  }

  const devices = validateDevices(document.devices, evidenceRoot, violations);
  const servers = validateServers(document.servers, evidenceRoot, violations);
  validateSyntheticDatasetApproval(
    document.syntheticDatasetApproval,
    document.status,
    evidenceRoot,
    violations
  );
  const procedures = validateProcedures(document.procedures, violations);
  const requiredCases = validateRequiredCases(requiredCasesDocument, violations);
  validateCampaignArtifacts(
    document.artifacts,
    document.status,
    evidenceRoot,
    storageContract,
    violations
  );
  validateRuns(
    document,
    devices,
    servers,
    procedures,
    acceptance,
    requiredCases,
    evidenceRoot,
    storageContract,
    violations
  );
  const signedMetadata = validateSignedRuns(
    document,
    devices,
    servers,
    procedures,
    acceptance,
    evidenceRoot,
    storageContract,
    options,
    violations
  );
  validatePublicationRuns(
    document.publicationRuns,
    signedMetadata,
    evidenceRoot,
    storageContract,
    releasePrerequisites.appGallery,
    options,
    violations
  );
  if (Array.isArray(document.signedRuns) &&
    document.signedRuns.length > 0 &&
    options.expectedSourceFingerprint !== undefined &&
    document.sourceFingerprint !== options.expectedSourceFingerprint) {
    violations.push(
      'document.sourceFingerprint: must match the requested signed source commit');
  }
  if (violations.length === 0) {
    validateRequiredCampaignStage(
      document,
      devices,
      servers,
      procedures,
      storageContract,
      options.requiredCampaignStage,
      violations
    );
  }

  return violations;
}

function validateRequiredCampaignStage(
  document,
  devices,
  servers,
  procedures,
  storage,
  requiredStage,
  violations
) {
  if (requiredStage === undefined || requiredStage === null) return;
  if (requiredStage !== 'lab-ready') {
    if (document.status !== requiredStage) {
      violations.push(
        `campaign stage gate requires campaign status ${requiredStage}`);
    }
    return;
  }

  if (document.status !== 'blocked') {
    violations.push('lab-ready gate requires campaign status blocked');
  }
  for (const deviceType of REQUIRED_CONNECTOR_DEVICE_TYPES) {
    if (![...devices.values()].some((device) =>
      device.deviceType === deviceType &&
      device.approved === true &&
      device.attestation !== null)) {
      violations.push(
        `lab-ready gate requires an approved attested ${deviceType} device`);
    }
  }

  const requiredServerFixtures = new Set(document.runs
    .filter((run) => run?.releaseBlocking === true && run.serverFixture !== null)
    .map((run) => run.serverFixture));
  for (const fixtureId of requiredServerFixtures) {
    const server = servers.get(fixtureId);
    if (server?.approved !== true || server.attestation === null) {
      violations.push(
        `lab-ready gate requires approved attested server ${fixtureId}`);
    }
  }

  if (document.syntheticDatasetApproval?.approved !== true ||
    document.syntheticDatasetApproval.attestation === null) {
    violations.push(
      'lab-ready gate requires approved attested synthetic datasets');
  }
  for (const purpose of PROCEDURE_PURPOSES) {
    if (![...procedures.values()].some((procedure) =>
      procedure.purpose === purpose && procedure.approved === true)) {
      violations.push(
        `lab-ready gate requires an approved ${purpose} procedure`);
    }
  }
  if (storage.operational !== true) {
    violations.push(
      'lab-ready gate requires operational artifact storage');
  }
}

function validateGlobalRunIds(document, violations) {
  const seen = new Map();
  for (const collectionName of ['runs', 'signedRuns', 'publicationRuns']) {
    const values = document[collectionName];
    if (!Array.isArray(values)) continue;
    for (const [index, value] of values.entries()) {
      const runId = value?.runId;
      if (typeof runId !== 'string') continue;
      const previous = seen.get(runId);
      if (previous !== undefined) {
        violations.push(
          `${collectionName}[${index}].runId: duplicate run ID ${runId} across runs, ` +
          `signedRuns, and publicationRuns (first used at ${previous})`);
      } else {
        seen.set(runId, `${collectionName}[${index}]`);
      }
    }
  }
}

export function artifactUploadKindViolations(kind, storageDocument) {
  const violations = [];
  const storage = validateArtifactStorage(storageDocument, violations, 'upload');
  requireStorageOperation(storage, 'upload', 'artifact upload', violations);
  if (!ARTIFACT_UPLOAD_KINDS.has(kind)) {
    violations.push(`artifact upload: unknown artifact kind ${String(kind)}`);
  }
  return violations;
}

export function artifactUploadResultViolations(result, storageDocument) {
  const violations = [];
  const storage = validateArtifactStorage(storageDocument, violations, 'upload');
  requireStorageOperation(storage, 'upload', 'artifact upload', violations);
  if (!plainObject(result)) {
    violations.push('artifact upload result: expected an object');
    return violations;
  }
  unexpectedProperties(
    result,
    new Set(['storageRecordId']),
    'artifact upload result',
    violations
  );
  validateStorageRecordId(
    result.storageRecordId,
    'artifact upload result.storageRecordId',
    storage,
    violations
  );
  return violations;
}

export function manifestResolutionResultViolations(
  result,
  storageDocument,
  request = {}
) {
  const violations = [];
  const storage = validateArtifactStorage(storageDocument, violations, 'resolution');
  requireStorageOperation(storage, 'resolution', 'manifest resolution', violations);
  const expectedLocator = validateManifestResolutionRequest(request, violations);
  if (!plainObject(result)) {
    violations.push('manifest resolution result: expected an object');
    return violations;
  }

  unexpectedProperties(
    result,
    new Set(['manifestStorageRecordId']),
    'manifest resolution result',
    violations
  );
  validateStorageRecordId(
    result.manifestStorageRecordId,
    'manifest resolution result.manifestStorageRecordId',
    storage,
    violations
  );
  if (typeof result.manifestStorageRecordId === 'string' &&
    storage.manifestLocatorPattern instanceof RegExp &&
    !storage.manifestLocatorPattern.test(result.manifestStorageRecordId)) {
    violations.push(
      'manifest resolution result.manifestStorageRecordId: must match manifestLocatorPattern');
  }
  if (expectedLocator !== null &&
    result.manifestStorageRecordId !== expectedLocator) {
    violations.push(
      `manifest resolution result.manifestStorageRecordId: must equal ${expectedLocator}`);
  }
  return violations;
}

function validateManifestResolutionRequest(request, violations) {
  if (!plainObject(request)) {
    violations.push('manifest resolution request: expected an object');
    return null;
  }
  unexpectedProperties(
    request,
    new Set(['releaseTag', 'role']),
    'manifest resolution request',
    violations
  );
  if (typeof request.releaseTag !== 'string' ||
    !RELEASE_TAG_PATTERN.test(request.releaseTag)) {
    violations.push(
      'manifest resolution request.releaseTag: must match ^[A-Za-z0-9._-]+$');
  }
  if (!new Set(['har', 'hap', 'test-hap']).has(request.role)) {
    violations.push('manifest resolution request.role: must be har, hap, or test-hap');
  }
  return typeof request.releaseTag === 'string' &&
    RELEASE_TAG_PATTERN.test(request.releaseTag) &&
    new Set(['har', 'hap', 'test-hap']).has(request.role)
    ? `${request.releaseTag}/${request.role}/manifest.json`
    : null;
}

export function artifactDownloadRequestViolations(request, storageDocument) {
  const violations = [];
  const storage = validateArtifactStorage(storageDocument, violations, 'download');
  requireStorageOperation(storage, 'download', 'artifact download', violations);
  if (!plainObject(request)) {
    violations.push('artifact download request: expected an object');
    return violations;
  }
  unexpectedProperties(
    request,
    new Set(['storageRecordId', 'destinationPath']),
    'artifact download request',
    violations
  );
  validateStorageRecordId(
    request.storageRecordId,
    'artifact download request.storageRecordId',
    storage,
    violations
  );
  requireNonEmptyString(
    request.destinationPath,
    'artifact download request.destinationPath',
    violations
  );
  return violations;
}

export function storedArtifactManifestViolations(
  manifest,
  storageDocument,
  evidenceRoot = defaultEvidenceRoot(),
  expectations = {}
) {
  const violations = [];
  const storage = validateArtifactStorage(storageDocument, violations, 'all');
  requireStorageOperation(storage, 'operational', 'stored manifest validation', violations);
  if (!plainObject(manifest)) {
    violations.push('stored manifest: expected an object');
    return violations;
  }
  scanForSensitiveContent(manifest, 'stored manifest', violations);
  unexpectedProperties(manifest, STORED_MANIFEST_KEYS, 'stored manifest', violations);
  requireExact(manifest.schemaVersion, 1, 'stored manifest.schemaVersion', violations);
  if (typeof manifest.releaseTag !== 'string' ||
    !RELEASE_TAG_PATTERN.test(manifest.releaseTag)) {
    violations.push('stored manifest.releaseTag: must match ^[A-Za-z0-9._-]+$');
  }
  requirePattern(manifest.sourceCommit, COMMIT_PATTERN, 'stored manifest.sourceCommit',
    'must be exactly 40 lowercase hexadecimal characters', violations);
  if (manifest.sourceCommit === ZERO_COMMIT) {
    violations.push('stored manifest.sourceCommit: must be non-zero');
  }
  if (!new Set(['har', 'hap', 'test-hap']).has(manifest.role)) {
    violations.push('stored manifest.role: must be har, hap, or test-hap');
  }
  validateStoredManifestExpectations(manifest, expectations, violations);
  validateStoredManifestBinary(manifest.binary, 'stored manifest.binary', storage, violations);
  validateStoredManifestAttestation(
    manifest.attestation,
    'stored manifest.attestation',
    storage,
    violations
  );
  parseUtcTimestamp(manifest.createdAtUtc, 'stored manifest.createdAtUtc', violations);
  if (manifest.role === 'hap') {
    if (!plainObject(manifest.signatureVerification) ||
      !Object.hasOwn(manifest.signatureVerification, 'evidenceStorageRecordId') ||
      typeof manifest.signatureVerification.evidenceStorageRecordId !== 'string' ||
      manifest.signatureVerification.evidenceStorageRecordId.trim() === '') {
      violations.push(
        'stored manifest.signatureVerification: signed HAP requires exactly one signature-evidence storage record');
    }
    validateSignatureVerification(
      manifest.signatureVerification,
      'stored manifest.signatureVerification',
      manifest.releaseTag,
      manifest.sourceCommit,
      evidenceRoot,
      storage,
      violations
    );
  } else if (manifest.signatureVerification !== null) {
    violations.push(
      'stored manifest.signatureVerification: HAR and test-HAP manifests require null');
  }
  return violations;
}

function validateStoredManifestExpectations(manifest, expectations, violations) {
  if (!plainObject(expectations)) {
    violations.push('stored manifest expectations: expected an object');
    return;
  }
  unexpectedProperties(
    expectations,
    new Set(['expectedReleaseTag', 'expectedRole', 'expectedSourceCommit']),
    'stored manifest expectations',
    violations
  );
  if (typeof expectations.expectedReleaseTag !== 'string' ||
    !RELEASE_TAG_PATTERN.test(expectations.expectedReleaseTag)) {
    violations.push(
      'stored manifest expectations.expectedReleaseTag: requested release tag is required');
  } else if (manifest.releaseTag !== expectations.expectedReleaseTag) {
    violations.push('stored manifest.releaseTag: must match the requested release tag');
  }
  if (!new Set(['har', 'hap', 'test-hap']).has(expectations.expectedRole)) {
    violations.push(
      'stored manifest expectations.expectedRole: requested artifact role is required');
  } else if (manifest.role !== expectations.expectedRole) {
    violations.push('stored manifest.role: must match the requested artifact role');
  }
  if (typeof expectations.expectedSourceCommit !== 'string' ||
    !COMMIT_PATTERN.test(expectations.expectedSourceCommit) ||
    expectations.expectedSourceCommit === ZERO_COMMIT) {
    violations.push(
      'stored manifest expectations.expectedSourceCommit: expected source commit is required');
  } else if (manifest.sourceCommit !== expectations.expectedSourceCommit) {
    violations.push('stored manifest.sourceCommit: must match the expected source commit');
  }
}

function validateAcceptanceContract(acceptance, violations) {
  if (!plainObject(acceptance)) {
    violations.push('acceptance contract: expected an object');
    return;
  }
  unexpectedProperties(acceptance, ACCEPTANCE_KEYS, 'acceptance contract', violations);
  requireExact(acceptance.schemaVersion, 1, 'acceptance contract.schemaVersion', violations);
  requireExact(acceptance.engine, 'mysql', 'acceptance contract.engine', violations);
  requireExact(
    acceptance.mariaDbStatus,
    'experimental',
    'acceptance contract.mariaDbStatus',
    violations
  );
  requireExactStringArray(
    acceptance.supportedVersionFamilies,
    REQUIRED_MYSQL_VERSION_FAMILIES,
    'acceptance contract.supportedVersionFamilies',
    violations
  );
  requireExact(
    acceptance.requiredConnectorCaseSource,
    'release/contracts/connector-required-cases.json',
    'acceptance contract.requiredConnectorCaseSource',
    violations
  );
  requireExactStringArray(
    acceptance.requiredConnectorDeviceTypes,
    REQUIRED_CONNECTOR_DEVICE_TYPES,
    'acceptance contract.requiredConnectorDeviceTypes',
    violations
  );
  requireExactStringArray(
    acceptance.requiredSyntheticDatasetProfiles,
    REQUIRED_SYNTHETIC_DATASET_PROFILES,
    'acceptance contract.requiredSyntheticDatasetProfiles',
    violations
  );
  if (!plainObject(acceptance.connectorFixtureVersionFamilies)) {
    violations.push(
      'acceptance contract.connectorFixtureVersionFamilies: is required and must be an object');
  } else {
    for (const [fixtureId, family] of
      Object.entries(acceptance.connectorFixtureVersionFamilies)) {
      if (!ID_PATTERN.test(fixtureId) || !REQUIRED_MYSQL_VERSION_FAMILIES.includes(family)) {
        violations.push(
          `acceptance contract.connectorFixtureVersionFamilies.${fixtureId}: ` +
          'must map to a supported MySQL version family');
      }
    }
  }
  validateScenarioMatrix(
    acceptance.requiredScenariosByVersionFamily,
    REQUIRED_MYSQL_VERSION_FAMILIES,
    REQUIRED_VERSION_SCENARIOS,
    'acceptance contract.requiredScenariosByVersionFamily',
    violations
  );
  validateScenarioMatrix(
    acceptance.requiredScenariosByDeviceType,
    REQUIRED_CONNECTOR_DEVICE_TYPES,
    REQUIRED_DEVICE_SCENARIOS,
    'acceptance contract.requiredScenariosByDeviceType',
    violations
  );
  validateExactMap(
    acceptance.requiredRequirementsByScenario,
    EXPECTED_REQUIREMENTS_BY_SCENARIO,
    'acceptance contract.requiredRequirementsByScenario',
    violations
  );
  validateProcedurePolicyMap(
    acceptance.requiredProcedurePurposesByScenario,
    violations
  );
  if (!plainObject(acceptance.backupMigrationExpected)) {
    violations.push(
      'acceptance contract.backupMigrationExpected: is required and must be an object');
  } else {
    unexpectedProperties(
      acceptance.backupMigrationExpected,
      new Set(Object.keys(EXPECTED_BACKUP_MIGRATION)),
      'acceptance contract.backupMigrationExpected',
      violations
    );
    for (const [field, expected] of Object.entries(EXPECTED_BACKUP_MIGRATION)) {
      requireExact(
        acceptance.backupMigrationExpected[field],
        expected,
        `acceptance contract.backupMigrationExpected.${field}`,
        violations
      );
    }
  }
}

function validateScenarioMatrix(value, keys, scenarios, path, violations) {
  if (!plainObject(value)) {
    violations.push(`${path}: is required and must be an object`);
    return;
  }
  unexpectedProperties(value, new Set(keys), path, violations);
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) {
      violations.push(`${path}.${key}: is required`);
      continue;
    }
    requireExactStringArray(value[key], scenarios, `${path}.${key}`, violations);
  }
}

function validateExactMap(value, expectedMap, path, violations) {
  if (!plainObject(value)) {
    violations.push(`${path}: is required and must be an object`);
    return;
  }
  unexpectedProperties(value, new Set(Object.keys(expectedMap)), path, violations);
  for (const [key, expected] of Object.entries(expectedMap)) {
    if (!Object.hasOwn(value, key)) {
      violations.push(`${path}.${key}: is required`);
      continue;
    }
    requireExactStringArray(value[key], expected, `${path}.${key}`, violations);
  }
}

function validateProcedurePolicyMap(value, violations) {
  const path = 'acceptance contract.requiredProcedurePurposesByScenario';
  if (!plainObject(value)) {
    violations.push(`${path}: is required and must be an object`);
    return;
  }
  unexpectedProperties(
    value,
    new Set(Object.keys(EXPECTED_PROCEDURES_BY_SCENARIO)),
    path,
    violations
  );
  for (const [scenarioId, expected] of Object.entries(EXPECTED_PROCEDURES_BY_SCENARIO)) {
    const policy = value[scenarioId];
    const policyPath = `${path}.${scenarioId}`;
    if (!plainObject(policy)) {
      violations.push(`${policyPath}: is required and must be an object`);
      continue;
    }
    unexpectedProperties(policy, new Set(['allOf', 'oneOf']), policyPath, violations);
    requireExactStringArray(policy.allOf, expected.allOf, `${policyPath}.allOf`, violations);
    requireExactStringArray(policy.oneOf, expected.oneOf, `${policyPath}.oneOf`, violations);
  }
}

function procedurePolicy(allOf, oneOf = []) {
  return Object.freeze({
    allOf: Object.freeze([...allOf]),
    oneOf: Object.freeze([...oneOf])
  });
}

function validateArtifactStorage(storage, violations, requiredOperation = 'all') {
  if (!plainObject(storage)) {
    violations.push('artifact storage contract: expected an object');
    return unavailableStorageContract();
  }
  unexpectedProperties(storage, STORAGE_KEYS, 'artifact storage contract', violations);
  requireExact(storage.schemaVersion, 1, 'artifact storage contract.schemaVersion', violations);
  if (typeof storage.approved !== 'boolean') {
    violations.push('artifact storage contract.approved: must be a boolean');
  }
  requireExact(
    storage.manifestLocatorPattern,
    EXPECTED_MANIFEST_LOCATOR_PATTERN,
    'artifact storage contract.manifestLocatorPattern',
    violations
  );
  requireStringArray(storage.secretNames, 'artifact storage contract.secretNames', violations, true);
  requireStringArray(storage.references, 'artifact storage contract.references', violations, true);

  if (storage.approved !== true) {
    for (const field of [
      'provider',
      'authenticationMode',
      'recordIdPattern',
      'uploadCommand',
      'downloadCommand',
      'resolveManifestCommand',
      'retentionDays'
    ]) {
      if (storage[field] !== null) {
        violations.push(`artifact storage contract.${field}: unapproved storage requires null`);
      }
    }
    if (Array.isArray(storage.secretNames) && storage.secretNames.length !== 0) {
      violations.push('artifact storage contract.secretNames: unapproved storage requires []');
    }
    if (Array.isArray(storage.references) && storage.references.length !== 0) {
      violations.push('artifact storage contract.references: unapproved storage requires []');
    }
    return unavailableStorageContract();
  }

  requireNonEmptyString(storage.provider, 'artifact storage contract.provider', violations);
  if (!new Set(['none', 'github-token', 'repository-secrets'])
    .has(storage.authenticationMode)) {
    violations.push(
      'artifact storage contract.authenticationMode: must be none, github-token, or repository-secrets');
  }
  requireNonEmptyString(
    storage.recordIdPattern,
    'artifact storage contract.recordIdPattern',
    violations
  );
  let recordIdPattern = null;
  if (typeof storage.recordIdPattern === 'string') {
    try {
      recordIdPattern = new RegExp(storage.recordIdPattern);
    } catch {
      violations.push('artifact storage contract.recordIdPattern: must be a valid regular expression');
    }
  }
  let manifestLocatorPattern = null;
  if (typeof storage.manifestLocatorPattern === 'string') {
    try {
      manifestLocatorPattern = new RegExp(storage.manifestLocatorPattern);
    } catch {
      violations.push(
        'artifact storage contract.manifestLocatorPattern: must be a valid regular expression');
    }
  }
  for (const [operation, field, requiredVariables] of [
    ['upload', 'uploadCommand', [
      'MYSQL_V1_ARTIFACT_PATH',
      'MYSQL_V1_ARTIFACT_KIND',
      'MYSQL_V1_ARTIFACT_ROLE',
      'MYSQL_V1_RELEASE_TAG'
    ]],
    ['download', 'downloadCommand', [
      'MYSQL_V1_STORAGE_RECORD_ID',
      'MYSQL_V1_DESTINATION_PATH'
    ]],
    ['resolution', 'resolveManifestCommand', [
      'MYSQL_V1_RELEASE_TAG',
      'MYSQL_V1_ARTIFACT_ROLE'
    ]]
  ]) {
    const validateCommand = requiredOperation === 'all' || requiredOperation === operation;
    if (validateCommand) {
      requireNonEmptyString(storage[field], `artifact storage contract.${field}`, violations);
    }
    if (validateCommand && typeof storage[field] === 'string') {
      scanTextForSensitiveMarkers(
        storage[field],
        `artifact storage contract.${field}`,
        'command',
        violations
      );
      for (const variable of requiredVariables) {
        if (!storage[field].includes(`$env:${variable}`)) {
          violations.push(
            `artifact storage contract.${field}: must reference $env:${variable}`);
        }
      }
    }
  }
  if (!Number.isSafeInteger(storage.retentionDays) || storage.retentionDays < 1) {
    violations.push('artifact storage contract.retentionDays: must be a positive safe integer');
  }
  if (!Array.isArray(storage.references) || storage.references.length === 0) {
    violations.push('artifact storage contract.references: approved storage requires references');
  }
  if (storage.authenticationMode === 'repository-secrets') {
    if (!Array.isArray(storage.secretNames) || storage.secretNames.length === 0) {
      violations.push(
        'artifact storage contract.secretNames: repository-secrets requires secret names');
    }
  } else if (Array.isArray(storage.secretNames) && storage.secretNames.length !== 0) {
    violations.push(
      'artifact storage contract.secretNames: only repository-secrets may declare secret names');
  }
  if (Array.isArray(storage.secretNames) &&
    storage.secretNames.some((value) =>
      typeof value !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(value))) {
    violations.push(
      'artifact storage contract.secretNames: values must be environment-variable names');
  }
  const authenticationReady =
    new Set(['none', 'github-token', 'repository-secrets']).has(storage.authenticationMode) &&
    ((storage.authenticationMode === 'repository-secrets' &&
      Array.isArray(storage.secretNames) &&
      storage.secretNames.length > 0) ||
      (storage.authenticationMode !== 'repository-secrets' &&
        Array.isArray(storage.secretNames) &&
        storage.secretNames.length === 0));
  const commonReady =
    storage.schemaVersion === 1 &&
    storage.approved === true &&
    nonEmptyString(storage.provider) &&
    authenticationReady &&
    recordIdPattern !== null &&
    manifestLocatorPattern !== null &&
    storage.manifestLocatorPattern === EXPECTED_MANIFEST_LOCATOR_PATTERN &&
    Number.isSafeInteger(storage.retentionDays) &&
    storage.retentionDays > 0 &&
    Array.isArray(storage.references) &&
    storage.references.length > 0 &&
    Array.isArray(storage.secretNames) &&
    storage.secretNames.every((value) =>
      typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value));
  const uploadReady = commonReady && commandContainsVariables(
    storage.uploadCommand,
    [
      'MYSQL_V1_ARTIFACT_PATH',
      'MYSQL_V1_ARTIFACT_KIND',
      'MYSQL_V1_ARTIFACT_ROLE',
      'MYSQL_V1_RELEASE_TAG'
    ]
  );
  const downloadReady = commonReady && commandContainsVariables(
    storage.downloadCommand,
    ['MYSQL_V1_STORAGE_RECORD_ID', 'MYSQL_V1_DESTINATION_PATH']
  );
  const resolutionReady = commonReady && commandContainsVariables(
    storage.resolveManifestCommand,
    ['MYSQL_V1_RELEASE_TAG', 'MYSQL_V1_ARTIFACT_ROLE']
  );
  return {
    approved: true,
    recordIdPattern,
    manifestLocatorPattern,
    uploadReady,
    downloadReady,
    resolutionReady,
    operational: uploadReady && downloadReady && resolutionReady
  };
}

function unavailableStorageContract() {
  return {
    approved: false,
    recordIdPattern: null,
    manifestLocatorPattern: null,
    uploadReady: false,
    downloadReady: false,
    resolutionReady: false,
    operational: false
  };
}

function commandContainsVariables(command, variables) {
  return typeof command === 'string' &&
    command.trim() !== '' &&
    variables.every((variable) => command.includes(`$env:${variable}`));
}

function requireStorageOperation(storage, operation, label, violations) {
  if (storage.approved !== true) {
    violations.push(`${label}: requires approved artifact storage`);
    return;
  }
  if (!(storage.recordIdPattern instanceof RegExp)) {
    violations.push(`${label}: requires a valid recordIdPattern`);
  }
  if (operation === 'upload' && storage.uploadReady !== true) {
    violations.push(`${label}: requires a valid uploadCommand`);
  }
  if (operation === 'download' && storage.downloadReady !== true) {
    violations.push(`${label}: requires a valid downloadCommand`);
  }
  if (operation === 'resolution' && storage.resolutionReady !== true) {
    violations.push(`${label}: requires a valid resolveManifestCommand`);
  }
  if (operation === 'operational' && storage.operational !== true) {
    violations.push(`${label}: requires an operational artifact storage contract`);
  }
}

function validateDevices(values, evidenceRoot, violations) {
  const devices = new Map();
  if (!Array.isArray(values)) return devices;
  for (const [index, value] of values.entries()) {
    const path = `devices[${index}]`;
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      continue;
    }
    unexpectedProperties(value, DEVICE_KEYS, path, violations);
    requireId(value.fixtureId, `${path}.fixtureId`, violations);
    if (devices.has(value.fixtureId)) {
      violations.push(`${path}.fixtureId: duplicate fixture ${value.fixtureId}`);
    } else {
      devices.set(value.fixtureId, value);
    }
    if (!DEVICE_TYPES.has(value.deviceType)) {
      violations.push(`${path}.deviceType: must be tablet or 2in1`);
    }
    for (const field of ['model', 'osVersion', 'osBuild']) {
      requireNonEmptyString(value[field], `${path}.${field}`, violations);
    }
    requireExact(value.apiLevel, 24, `${path}.apiLevel`, violations);
    if (typeof value.approved !== 'boolean') {
      violations.push(`${path}.approved: must be a boolean`);
    }
    if (value.approved === true) {
      if (value.attestation === null) {
        violations.push(`${path}.attestation: approved device requires an attestation`);
      } else {
        const text = validateArtifactRef(value.attestation, `${path}.attestation`, evidenceRoot, violations);
        if (text !== null) {
          try {
            mysqlV1DeviceSelectorApproval(text, value);
          } catch (error) {
            violations.push(`${path}.attestation: ${error.message}`);
          }
        }
      }
    } else if (value.attestation !== null) {
      violations.push(`${path}.attestation: unapproved device requires null`);
    }
  }
  for (const deviceType of DEVICE_TYPES) {
    if (![...devices.values()].some((device) => device.deviceType === deviceType)) {
      violations.push(`document.devices: missing required device type ${deviceType}`);
    }
  }
  return devices;
}

export function mysqlV1HdcSelectorSha256(fixtureId, selector) {
  if (typeof fixtureId !== 'string' || !ID_PATTERN.test(fixtureId) ||
    typeof selector !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(selector) ||
    ['any', 'all'].includes(selector.toLowerCase())) {
    throw new Error('A canonical fixture ID and exact single-device HDC selector are required.');
  }
  return createHash('sha256')
    .update('orcasql-mysql-v1-hdc-selector-v1\0', 'utf8')
    .update(fixtureId, 'utf8').update('\0', 'utf8').update(selector, 'utf8').digest('hex');
}

export function mysqlV1DeviceSelectorApproval(text, device) {
  if (typeof text !== 'string' || !plainObject(device) || device.approved !== true ||
    typeof device.fixtureId !== 'string' || !ID_PATTERN.test(device.fixtureId) ||
    !DEVICE_TYPES.has(device.deviceType) || device.apiLevel !== 24) {
    throw new Error('Device selector approval requires an approved canonical device fixture.');
  }
  const normalized = text.replaceAll('\r\n', '\n');
  const lines = (normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized).split('\n');
  const prefix = [
    'format=mysql-v1-hdc-install-approval-v2',
    'status=approved',
    `fixtureId=${device.fixtureId}`,
    `deviceType=${device.deviceType}`,
    `apiLevel=${device.apiLevel}`
  ];
  if (lines.length !== 9 || !prefix.every((line, index) => lines[index] === line) ||
    !lines[5].startsWith('hdcTargetSha256=') || !lines[6].startsWith('hdcToolSha256=') ||
    !lines[7].startsWith('approvalSource=') || !lines[8].startsWith('approvalDate=')) {
    throw new Error('Device selector approval must match the nine-line reviewed selector and tool contract.');
  }
  const hdcTargetSha256 = lines[5].slice('hdcTargetSha256='.length);
  const hdcToolSha256 = lines[6].slice('hdcToolSha256='.length);
  const approvalSource = lines[7].slice('approvalSource='.length);
  const approvalDate = lines[8].slice('approvalDate='.length);
  if (!DIGEST_PATTERN.test(hdcTargetSha256) || hdcTargetSha256 === ZERO_DIGEST) {
    throw new Error('Device selector approval requires a nonzero lowercase SHA-256 target digest.');
  }
  if (!DIGEST_PATTERN.test(hdcToolSha256) || hdcToolSha256 === ZERO_DIGEST) {
    throw new Error('Device selector approval requires a nonzero lowercase SHA-256 HDC tool digest.');
  }
  if (!APPROVAL_SOURCE_PATTERN.test(approvalSource) || !validCalendarDate(approvalDate)) {
    throw new Error('Device selector approval requires a sanitized approval source and valid calendar date.');
  }
  return { hdcTargetSha256, hdcToolSha256, approvalSource, approvalDate };
}

function validateServers(values, evidenceRoot, violations) {
  const servers = new Map();
  if (!Array.isArray(values)) return servers;
  for (const [index, value] of values.entries()) {
    const path = `servers[${index}]`;
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      continue;
    }
    unexpectedProperties(value, SERVER_KEYS, path, violations);
    requireId(value.fixtureId, `${path}.fixtureId`, violations);
    if (servers.has(value.fixtureId)) {
      violations.push(`${path}.fixtureId: duplicate fixture ${value.fixtureId}`);
    } else {
      servers.set(value.fixtureId, value);
    }
    if (!SERVER_PRODUCTS.has(value.product)) {
      violations.push(`${path}.product: must be MySQL or MariaDB`);
    }
    requireNonEmptyString(value.version, `${path}.version`, violations);
    if (!VERSION_FAMILIES.has(value.versionFamily)) {
      violations.push(`${path}.versionFamily: unsupported version family`);
    }
    if (value.versionFamily === 'mariadb-experimental' && value.product !== 'MariaDB') {
      violations.push(`${path}: mariadb-experimental requires product MariaDB`);
    }
    if (value.versionFamily !== 'mariadb-experimental' && value.product !== 'MySQL') {
      violations.push(`${path}: MySQL version families require product MySQL`);
    }
    for (const field of ['authProfile', 'tlsProfile', 'roleProfile']) {
      requireNonEmptyString(value[field], `${path}.${field}`, violations);
    }
    if (!SQL_MODE_PROFILES.has(value.sqlModeProfile)) {
      violations.push(`${path}.sqlModeProfile: must be default or no-backslash-escapes`);
    }
    if (typeof value.approved !== 'boolean') {
      violations.push(`${path}.approved: must be a boolean`);
    }
    if (value.approved === true) {
      if (value.attestation === null) {
        violations.push(`${path}.attestation: approved server requires an attestation`);
      } else {
        validateArtifactRef(value.attestation, `${path}.attestation`, evidenceRoot, violations);
      }
    } else if (value.attestation !== null) {
      violations.push(`${path}.attestation: unapproved server requires null`);
    }
  }
  return servers;
}

function validateSyntheticDatasetApproval(value, status, evidenceRoot, violations) {
  const path = 'document.syntheticDatasetApproval';
  if (!plainObject(value)) return;
  unexpectedProperties(value, SYNTHETIC_DATASET_APPROVAL_KEYS, path, violations);
  requireExactStringArray(
    value.profileIds,
    REQUIRED_SYNTHETIC_DATASET_PROFILES,
    `${path}.profileIds`,
    violations
  );
  requirePattern(
    value.inventorySha256,
    DIGEST_PATTERN,
    `${path}.inventorySha256`,
    'must be exactly 64 lowercase hexadecimal characters',
    violations
  );
  if (value.inventorySha256 !== EXPECTED_SYNTHETIC_DATASET_INVENTORY_SHA256) {
    violations.push(
      `${path}.inventorySha256: must match the canonical synthetic dataset inventory`);
  }
  if (typeof value.approved !== 'boolean') {
    violations.push(`${path}.approved: must be a boolean`);
  }
  if (value.approved === true) {
    if (value.attestation === null) {
      violations.push(`${path}.attestation: approved synthetic datasets require an attestation`);
    } else {
      const attestationText = validateArtifactRef(
        value.attestation,
        `${path}.attestation`,
        evidenceRoot,
        violations
      );
      if (attestationText !== null) {
        validateSyntheticDatasetAttestation(attestationText, value, path, violations);
      }
    }
  } else if (value.attestation !== null) {
    violations.push(`${path}.attestation: unapproved synthetic datasets require null`);
  }
  if (status !== 'blocked' &&
    (value.approved !== true || value.attestation === null)) {
    violations.push(
      `${path}: frozen or executed campaign requires approved attested synthetic datasets`);
  }
}

function validateSyntheticDatasetAttestation(text, approval, path, violations) {
  const normalized = text.replaceAll('\r\n', '\n');
  const lines = normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n');
  const expected = [
    'status=approved',
    `profileCount=${REQUIRED_SYNTHETIC_DATASET_PROFILES.length}`,
    `inventorySha256=${approval.inventorySha256}`
  ];
  if (lines.length !== 5 ||
    !expected.every((line, index) => lines[index] === line)) {
    violations.push(
      `${path}.attestation: metadata must match the five-line synthetic dataset ` +
      'approval attestation');
    return;
  }

  const approvalSource = lines[3].startsWith('approvalSource=')
    ? lines[3].slice('approvalSource='.length)
    : '';
  if (!APPROVAL_SOURCE_PATTERN.test(approvalSource)) {
    violations.push(
      `${path}.attestation.approvalSource: must be a sanitized identifier`);
  }

  const approvalDate = lines[4].startsWith('approvalDate=')
    ? lines[4].slice('approvalDate='.length)
    : '';
  if (!validCalendarDate(approvalDate)) {
    violations.push(
      `${path}.attestation.approvalDate: must be a valid YYYY-MM-DD calendar date`);
  }
}

function syntheticDatasetInventorySha256(profileIds) {
  return createHash('sha256')
    .update(`${profileIds.join('\n')}\n`, 'utf8')
    .digest('hex');
}

function validCalendarDate(value) {
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const [, yearText, monthText, dayText] = match;
  const expected = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText)
  };
  const date = new Date(0);
  date.setUTCFullYear(expected.year, expected.month - 1, expected.day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCFullYear() === expected.year &&
    date.getUTCMonth() === expected.month - 1 &&
    date.getUTCDate() === expected.day;
}

function validateProcedures(values, violations) {
  const procedures = new Map();
  const seen = new Set();
  if (!Array.isArray(values)) return procedures;
  for (const [index, value] of values.entries()) {
    const path = `procedures[${index}]`;
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      continue;
    }
    unexpectedProperties(value, PROCEDURE_KEYS, path, violations);
    requireId(value.procedureId, `${path}.procedureId`, violations);
    if (seen.has(value.procedureId)) {
      violations.push(`${path}.procedureId: duplicate procedure ${value.procedureId}`);
    }
    seen.add(value.procedureId);
    procedures.set(value.procedureId, value);
    if (!PROCEDURE_PURPOSES.has(value.purpose)) {
      violations.push(`${path}.purpose: unsupported procedure purpose`);
    }
    if (typeof value.approved !== 'boolean') {
      violations.push(`${path}.approved: must be a boolean`);
    }
    if (typeof value.command !== 'string') {
      violations.push(`${path}.command: must be a string`);
    }
    if (!Number.isSafeInteger(value.expectedExitCode)) {
      violations.push(`${path}.expectedExitCode: must be a safe integer`);
    }
    requireStringArray(value.references, `${path}.references`, violations, true);
    if (!value.approved &&
      (value.command !== '' ||
        (Array.isArray(value.references) && value.references.length !== 0))) {
      violations.push(`${path}: unapproved procedures require an empty command and references`);
    }
    if (value.approved) {
      requireNonEmptyString(value.command, `${path}.command`, violations);
      if (typeof value.command === 'string' &&
        !value.command.includes('$env:MYSQL_V1_')) {
        violations.push(
          `${path}.command: approved procedures must use MYSQL_V1 environment variables`);
      }
      if (!Array.isArray(value.references) || value.references.length === 0) {
        violations.push(`${path}.references: approved procedure requires references`);
      }
    }
  }
  return procedures;
}

function validateRequiredCases(document, violations) {
  const result = new Map();
  if (!plainObject(document) || document.schemaVersion !== 1 || !Array.isArray(document.cases)) {
    violations.push('required connector cases: expected schemaVersion 1 and a cases array');
    return result;
  }
  const keys = new Set(['caseId', 'requirements', 'serverFixture', 'sslMode', 'expectedOutcome']);
  for (const [index, value] of document.cases.entries()) {
    const path = `required connector cases.cases[${index}]`;
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      continue;
    }
    unexpectedProperties(value, keys, path, violations);
    requireId(value.caseId, `${path}.caseId`, violations);
    validateRequirements(value.requirements, `${path}.requirements`, violations);
    requireNonEmptyString(value.serverFixture, `${path}.serverFixture`, violations);
    if (!SSL_MODES.has(value.sslMode)) {
      violations.push(`${path}.sslMode: unsupported SSL mode`);
    }
    if (!OUTCOMES.has(value.expectedOutcome)) {
      violations.push(`${path}.expectedOutcome: must be success or failure`);
    }
    if (result.has(value.caseId)) {
      violations.push(`${path}.caseId: duplicate canonical case ${value.caseId}`);
    } else {
      result.set(value.caseId, value);
    }
  }
  return result;
}

function validateCampaignArtifacts(artifacts, status, evidenceRoot, storage, violations) {
  if (status === 'blocked') return;
  if (!storage.operational) {
    violations.push(
      'document.artifacts: frozen or executed evidence requires approved artifact storage ' +
      'with a valid recordIdPattern and commands');
  }
  if (!plainObject(artifacts)) {
    violations.push('document.artifacts: frozen or executed campaign requires all build artifacts');
    return;
  }
  unexpectedProperties(artifacts, CAMPAIGN_ARTIFACT_KEYS, 'document.artifacts', violations);
  validateBinaryArtifact(
    artifacts.har,
    'har',
    'document.artifacts.har',
    evidenceRoot,
    storage,
    violations
  );
  validateBinaryArtifact(
    artifacts.hap,
    'hap',
    'document.artifacts.hap',
    evidenceRoot,
    storage,
    violations
  );
  validateBinaryArtifact(
    artifacts.testHap,
    'test-hap',
    'document.artifacts.testHap',
    evidenceRoot,
    storage,
    violations
  );
}

function validateBinaryArtifact(
  value,
  expectedRole,
  path,
  evidenceRoot,
  storage,
  violations,
  allowSignedFields = false
) {
  if (!plainObject(value)) {
    violations.push(`${path}: expected a binary artifact object`);
    return;
  }
  unexpectedProperties(
    value,
    allowSignedFields ? SIGNED_ARTIFACT_KEYS : BINARY_ARTIFACT_KEYS,
    path,
    violations
  );
  if (value.role !== expectedRole) {
    violations.push(`${path}.role: must equal ${expectedRole}`);
  }
  if (typeof value.fileName !== 'string' ||
    !FILE_NAME_PATTERN.test(value.fileName) ||
    value.fileName === '.' ||
    value.fileName === '..') {
    violations.push(`${path}.fileName: must be a base file name`);
  }
  if (!Number.isSafeInteger(value.byteLength) || value.byteLength < 1) {
    violations.push(`${path}.byteLength: must be a positive safe integer`);
  }
  requirePattern(value.sha256, DIGEST_PATTERN, `${path}.sha256`,
    'must be exactly 64 lowercase hexadecimal characters', violations);
  if (value.sha256 === ZERO_DIGEST) {
    violations.push(`${path}.sha256: must be non-zero`);
  }
  validateStorageRecordId(value.storageRecordId, `${path}.storageRecordId`, storage, violations);
  const attestationText = validateArtifactRef(
    value.attestation,
    `${path}.attestation`,
    evidenceRoot,
    violations
  );
  if (attestationText !== null) {
    const expected = [
      `role=${value.role}`,
      `fileName=${value.fileName}`,
      `byteLength=${value.byteLength}`,
      `sha256=${value.sha256}`,
      `storageRecordId=${value.storageRecordId}`
    ];
    const normalizedAttestation = attestationText.replaceAll('\r\n', '\n');
    const lines = normalizedAttestation.endsWith('\n')
      ? normalizedAttestation.slice(0, -1).split('\n')
      : normalizedAttestation.split('\n');
    if (lines.length !== 5 || !lines.every((line, index) => line === expected[index])) {
      violations.push(`${path}.attestation: metadata must match the five-line binary attestation`);
    }
  }
}

export function projectedEditorScenarioViolations(runs) {
  const violations = [];
  if (!Array.isArray(runs)) return violations;
  const scenariosByFixture = new Map();

  for (const [index, run] of runs.entries()) {
    if (!EDITOR_SCENARIOS.has(run?.scenarioId) ||
      typeof run.deviceFixture !== 'string' ||
      run.deviceFixture.length === 0) {
      continue;
    }
    let scenarios = scenariosByFixture.get(run.deviceFixture);
    if (scenarios === undefined) {
      scenarios = new Set();
      scenariosByFixture.set(run.deviceFixture, scenarios);
    }
    if (scenarios.has(run.scenarioId)) {
      violations.push(
        `runs[${index}]: duplicate projected editor scenario ` +
        `${run.deviceFixture}/${run.scenarioId}`);
    }
    scenarios.add(run.scenarioId);
  }

  for (const [fixtureId, scenarios] of scenariosByFixture) {
    for (const scenarioId of EDITOR_SCENARIOS) {
      if (!scenarios.has(scenarioId)) {
        violations.push(
          `device fixture ${fixtureId}: missing projected editor scenario ${scenarioId}`);
      }
    }
  }
  return violations;
}

function validateRuns(
  document,
  devices,
  servers,
  procedures,
  acceptance,
  requiredCases,
  evidenceRoot,
  storage,
  violations
) {
  if (!Array.isArray(document.runs)) return;
  const seenRunIds = new Set();
  const projectedSourceDevice = new Set();
  const versionScenario = new Set();
  const deviceScenario = new Set();

  for (const [index, value] of document.runs.entries()) {
    const path = `runs[${index}]`;
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      continue;
    }
    unexpectedProperties(value, RUN_KEYS, path, violations);
    requireId(value.runId, `${path}.runId`, violations);
    if (seenRunIds.has(value.runId)) {
      violations.push(`${path}.runId: duplicate run ID ${value.runId}`);
    }
    seenRunIds.add(value.runId);
    if (typeof value.sourceCaseId !== 'string' && value.sourceCaseId !== null) {
      violations.push(`${path}.sourceCaseId: must be a string or null`);
    }
    requireId(value.deviceFixture, `${path}.deviceFixture`, violations);
    if (!devices.has(value.deviceFixture)) {
      violations.push(`${path}.deviceFixture: unknown device fixture ${value.deviceFixture}`);
    }
    if (value.serverFixture !== null &&
      (typeof value.serverFixture !== 'string' || !servers.has(value.serverFixture))) {
      violations.push(`${path}.serverFixture: must reference a known server fixture or be null`);
    }
    const referencedServer = servers.get(value.serverFixture);
    if (!SCENARIO_IDS.has(value.scenarioId) || value.scenarioId === 'signed-hap-smoke') {
      violations.push(`${path}.scenarioId: unsupported functional scenario`);
    }
    validateRequirements(value.requirements, `${path}.requirements`, violations);
    const includesC5 = value.requirements?.includes('C5') === true;
    const experimentalMariaDb =
      includesC5 &&
      referencedServer?.product === 'MariaDB' &&
      referencedServer.versionFamily === 'mariadb-experimental';
    const expectedRequirements =
      acceptance.requiredRequirementsByScenario?.[value.scenarioId];
    const requirementsMatchAcceptance =
      experimentalMariaDb ||
      (Array.isArray(expectedRequirements) &&
        sameStringArray(value.requirements, expectedRequirements));
    if (!experimentalMariaDb && !requirementsMatchAcceptance) {
      violations.push(
        `${path}.requirements: must match the acceptance mapping for ${value.scenarioId}`);
    }
    if (referencedServer?.versionFamily === 'mariadb-experimental' && !includesC5) {
      violations.push(`${path}.requirements: MariaDB experimental runs must include C5`);
    }
    if (includesC5 && !experimentalMariaDb) {
      violations.push(
        `${path}.requirements: C5 may only classify valid MariaDB experimental runs`);
    }
    if (typeof value.releaseBlocking !== 'boolean') {
      violations.push(`${path}.releaseBlocking: must be a boolean`);
    }
    if (experimentalMariaDb && value.releaseBlocking !== false) {
      violations.push(`${path}.releaseBlocking: C5 MariaDB runs must be non-blocking`);
    } else if (!experimentalMariaDb && value.releaseBlocking !== true) {
      violations.push(
        `${path}.releaseBlocking: only valid MariaDB experimental runs may be non-blocking; ` +
        'non-C5 MySQL acceptance runs must be release-blocking');
    }
    if (typeof value.projectToConnectorMatrix !== 'boolean') {
      violations.push(`${path}.projectToConnectorMatrix: must be a boolean`);
    }
    if (!Number.isSafeInteger(value.repetitions) || value.repetitions < 1) {
      violations.push(`${path}.repetitions: must be a positive safe integer`);
    }
    if (value.scenarioId === 'editor-worker-web-recovery' && value.repetitions < 3) {
      violations.push(`${path}: editor-worker-web-recovery requires at least 3 repetitions`);
    }
    requireStringArray(value.procedureIds, `${path}.procedureIds`, violations, true);
    requireArray(value.procedureResults, `${path}.procedureResults`, violations);
    requireStringArray(value.preconditions, `${path}.preconditions`, violations);
    requireStringArray(value.steps, `${path}.steps`, violations);
    requireNonEmptyString(value.expected, `${path}.expected`, violations);
    requireNonEmptyString(value.observed, `${path}.observed`, violations);
    if (!VERDICTS.has(value.verdict)) {
      violations.push(`${path}.verdict: must be pass, fail, or blocked`);
    }
    if (typeof value.blockedReason !== 'string') {
      violations.push(`${path}.blockedReason: must be a string`);
    }
    requireArray(value.evidence, `${path}.evidence`, violations);

    const connectorScenario = CONNECTOR_SCENARIOS.has(value.scenarioId);
    if (connectorScenario) {
      validateConnectorCase(value.connectorCase, `${path}.connectorCase`, value.verdict, violations);
    } else if (value.connectorCase !== null) {
      violations.push(`${path}.connectorCase: non-connector scenarios require null`);
    }
    if (value.scenarioId === 'backup-restore-migration') {
      if (!plainObject(value.backupMigrationCase) ||
        !Object.hasOwn(value.backupMigrationCase, 'observation')) {
        violations.push(`${path}.backupMigrationCase: migration scenario requires an observation record`);
      } else {
        unexpectedProperties(
          value.backupMigrationCase,
          BACKUP_MIGRATION_KEYS,
          `${path}.backupMigrationCase`,
          violations
        );
      }
    } else if (value.backupMigrationCase !== null) {
      violations.push(`${path}.backupMigrationCase: non-migration scenarios require null`);
    }

    if (value.verdict === 'blocked') {
      requireNonEmptyString(value.blockedReason, `${path}.blockedReason`, violations);
      if (Array.isArray(value.procedureResults) && value.procedureResults.length !== 0) {
        violations.push(`${path}: blocked runs must not include procedure results`);
      }
      if (Array.isArray(value.evidence) && value.evidence.length !== 0) {
        violations.push(`${path}: blocked runs must not include evidence`);
      }
      if (value.connectorCase?.observation !== null && connectorScenario) {
        violations.push(`${path}.connectorCase.observation: blocked connector runs require null`);
      }
      if (value.backupMigrationCase?.observation !== null &&
        value.scenarioId === 'backup-restore-migration') {
        violations.push(`${path}.backupMigrationCase.observation: blocked migration runs require null`);
      }
      if (document.status !== 'blocked' &&
        Array.isArray(value.procedureIds) &&
        value.procedureIds.length > 0) {
        validateProcedureReferences(value.procedureIds, path, procedures, violations);
      }
    } else if (value.verdict === 'pass' || value.verdict === 'fail') {
      if (document.gitCommit === ZERO_COMMIT) {
        violations.push(`${path}: executed runs require a non-zero campaign commit`);
      }
      if (value.blockedReason !== '') {
        violations.push(`${path}.blockedReason: executed runs require an empty string`);
      }
      const device = devices.get(value.deviceFixture);
      if (device?.approved !== true || device.attestation === null) {
        violations.push(`${path}.deviceFixture: executed run requires an approved attested device`);
      }
      if (value.serverFixture !== null) {
        const server = servers.get(value.serverFixture);
        if (server?.approved !== true || server.attestation === null) {
          violations.push(`${path}.serverFixture: executed run requires an approved attested server`);
        }
      }
      validateProcedureExecution(value, path, procedures, violations);
      validateProcedurePurposes(
        value,
        path,
        procedures,
        acceptance.requiredProcedurePurposesByScenario,
        violations
      );
      if (!Array.isArray(value.evidence) || value.evidence.length === 0) {
        violations.push(`${path}.evidence: pass/fail requires artifacts`);
      } else {
        for (const [artifactIndex, artifact] of value.evidence.entries()) {
          validateArtifactRef(
            artifact,
            `${path}.evidence[${artifactIndex}]`,
            evidenceRoot,
            violations
          );
        }
      }
      if (connectorScenario) {
        validateConnectorObservation(value, path, violations);
      }
      if (value.scenarioId === 'backup-restore-migration') {
        validateBackupMigrationObservation(
          value,
          path,
          acceptance.backupMigrationExpected,
          violations
        );
      }
    }
    if (document.status === 'blocked' && value.verdict !== 'blocked') {
      violations.push(`${path}.verdict: blocked campaign permits only blocked runs`);
    }
    validateProjectionMapping(value, path, devices, servers, requiredCases,
      projectedSourceDevice, acceptance, violations);

    if (referencedServer !== undefined &&
      value.releaseBlocking === true &&
      requirementsMatchAcceptance) {
      versionScenario.add(`${referencedServer.versionFamily}\0${value.scenarioId}`);
    }
    const device = devices.get(value.deviceFixture);
    if (device !== undefined &&
      value.releaseBlocking === true &&
      requirementsMatchAcceptance) {
      deviceScenario.add(`${device.deviceType}\0${value.scenarioId}`);
    }
  }

  violations.push(...projectedEditorScenarioViolations(document.runs));
  for (const family of acceptance.supportedVersionFamilies ?? []) {
    if (![...servers.values()].some((server) => server.versionFamily === family)) {
      violations.push(`document.servers: missing required MySQL version family ${family}`);
    }
    for (const scenario of acceptance.requiredScenariosByVersionFamily?.[family] ?? []) {
      if (!versionScenario.has(`${family}\0${scenario}`)) {
        violations.push(`document.runs: missing ${family}/${scenario} coverage`);
      }
    }
  }
  for (const deviceType of acceptance.requiredConnectorDeviceTypes ?? []) {
    for (const scenario of acceptance.requiredScenariosByDeviceType?.[deviceType] ?? []) {
      if (!deviceScenario.has(`${deviceType}\0${scenario}`)) {
        violations.push(`document.runs: missing ${deviceType}/${scenario} coverage`);
      }
    }
  }
  for (const source of requiredCases.values()) {
    for (const deviceType of acceptance.requiredConnectorDeviceTypes ?? []) {
      if (!projectedSourceDevice.has(`${source.caseId}\0${deviceType}`)) {
        violations.push(
          `document.runs: missing connector source case ${source.caseId} for ${deviceType}`);
      }
    }
  }
  const releaseBlockingRuns = document.runs.filter((run) => run?.releaseBlocking === true);
  if (document.status === 'functional-executed') {
    if (releaseBlockingRuns.some((run) =>
      run.scenarioId !== 'logging-pii-audit' && run.verdict !== 'pass')) {
      violations.push(
        'document.status: functional-executed requires every non-logging release-blocking run to pass');
    }
    if (releaseBlockingRuns.some((run) =>
      run.scenarioId === 'logging-pii-audit' && run.verdict !== 'blocked')) {
      violations.push(
        'document.status: functional-executed requires logging-pii-audit to remain blocked');
    }
  }
  if (document.status === 'executed' &&
    releaseBlockingRuns.some((run) => run.verdict !== 'pass')) {
    violations.push(
      'document.status: executed requires every release-blocking functional run to pass');
  }
}

function validateProcedureExecution(run, path, procedures, violations) {
  if (!Array.isArray(run.procedureIds) || run.procedureIds.length === 0) {
    violations.push(`${path}.procedureIds: executed run requires approved procedures`);
    return;
  }
  validateProcedureReferences(run.procedureIds, path, procedures, violations);
  if (!Array.isArray(run.procedureResults) ||
    run.procedureResults.length !== run.procedureIds.length) {
    violations.push(`${path}.procedureResults: IDs must exactly match procedureIds`);
    return;
  }
  for (const [index, result] of run.procedureResults.entries()) {
    const resultPath = `${path}.procedureResults[${index}]`;
    if (!plainObject(result)) {
      violations.push(`${resultPath}: expected an object`);
      continue;
    }
    unexpectedProperties(result, PROCEDURE_RESULT_KEYS, resultPath, violations);
    const expectedId = run.procedureIds[index];
    if (result.procedureId !== expectedId) {
      violations.push(`${resultPath}.procedureId: must exactly match procedureIds order`);
    }
    const procedure = procedures.get(result.procedureId);
    if (!Number.isSafeInteger(result.observedExitCode)) {
      violations.push(`${resultPath}.observedExitCode: must be a safe integer`);
    } else if (procedure !== undefined &&
      result.observedExitCode !== procedure.expectedExitCode) {
      violations.push(`${resultPath}.observedExitCode: must match approved expectedExitCode`);
    }
    const started = parseUtcTimestamp(result.startedAtUtc, `${resultPath}.startedAtUtc`, violations);
    const finished = parseUtcTimestamp(
      result.finishedAtUtc,
      `${resultPath}.finishedAtUtc`,
      violations
    );
    if (started !== null && finished !== null && finished < started) {
      violations.push(`${resultPath}: finishedAtUtc must not precede startedAtUtc`);
    }
  }
}

function validateProcedureReferences(procedureIds, path, procedures, violations) {
  const seen = new Set();
  for (const procedureId of procedureIds) {
    if (seen.has(procedureId)) {
      violations.push(`${path}.procedureIds: duplicate procedure ID ${procedureId}`);
    }
    seen.add(procedureId);
    const procedure = procedures.get(procedureId);
    if (procedure === undefined) {
      violations.push(`${path}.procedureIds: unknown procedure ${procedureId}`);
    } else if (procedure.approved !== true) {
      violations.push(`${path}.procedureIds: procedure ${procedureId} is not approved`);
    }
  }
}

function validateProcedurePurposes(run, path, procedures, policies, violations) {
    const policy = policies?.[run.scenarioId];
    if (!plainObject(policy)) {
      violations.push(
        `${path}.procedureIds: missing procedure-purpose acceptance for ${run.scenarioId}`);
      return;
    }
    const purposes = new Set(run.procedureIds
      .map((procedureId) => procedures.get(procedureId)?.purpose)
      .filter((purpose) => typeof purpose === 'string'));
    const requiredPurposes = Array.isArray(policy.allOf) ? policy.allOf : [];
    const alternativePurposes = Array.isArray(policy.oneOf) ? policy.oneOf : [];
    for (const purpose of requiredPurposes) {
      if (!purposes.has(purpose)) {
        violations.push(
          `${path}.procedureIds: ${run.scenarioId} requires procedure purpose ${purpose}`);
      }
    }
    if (alternativePurposes.length > 0 &&
      !alternativePurposes.some((purpose) => purposes.has(purpose))) {
      violations.push(
        `${path}.procedureIds: ${run.scenarioId} requires one procedure purpose from ` +
        alternativePurposes.join(', '));
    }
}

function validateConnectorObservation(run, path, violations) {
  const connectorCase = run.connectorCase;
  const observation = connectorCase?.observation;
  if (!plainObject(observation)) {
    violations.push(`${path}.connectorCase.observation: executed connector run requires an object`);
    return;
  }
  unexpectedProperties(
    observation,
    CONNECTOR_OBSERVATION_KEYS,
    `${path}.connectorCase.observation`,
    violations
  );
  if (!OUTCOMES.has(observation.result)) {
    violations.push(`${path}.connectorCase.observation.result: must be success or failure`);
    return;
  }
  for (const field of [
    'serverProduct',
    'serverVersion',
    'errorKind',
    'authMarker',
    'statementOutcome',
    'cancellationOutcome',
    'synchronizationState',
    'sessionReuseResult',
    'transactionState'
  ]) {
    if (Object.hasOwn(observation, field) && typeof observation[field] !== 'string') {
      violations.push(`${path}.connectorCase.observation.${field}: must be a string`);
    }
  }
  if (Object.hasOwn(observation, 'tlsActive') && typeof observation.tlsActive !== 'boolean') {
    violations.push(`${path}.connectorCase.observation.tlsActive: must be a boolean`);
  }
  if (Object.hasOwn(observation, 'errorCode') && !Number.isSafeInteger(observation.errorCode)) {
    violations.push(`${path}.connectorCase.observation.errorCode: must be a safe integer`);
  }
  if (Object.hasOwn(observation, 'observedAtUtc')) {
    parseUtcTimestamp(
      observation.observedAtUtc,
      `${path}.connectorCase.observation.observedAtUtc`,
      violations
    );
  }
  if (Object.hasOwn(observation, 'metadataKinds') &&
    (!Array.isArray(observation.metadataKinds) ||
      observation.metadataKinds.some((value) => typeof value !== 'string'))) {
    violations.push(`${path}.connectorCase.observation.metadataKinds: must be an array of strings`);
  }
  const matches = observation.result === connectorCase.expectedOutcome;
  if (run.verdict === 'pass' && !matches) {
    violations.push(`${path}.verdict: pass requires observation.result to equal expectedOutcome`);
  }
  if (run.verdict === 'fail' && matches) {
    violations.push(`${path}.verdict: fail requires observation.result to differ from expectedOutcome`);
  }
}

function validateBackupMigrationObservation(run, path, expected, violations) {
  const observation = run.backupMigrationCase?.observation;
  if (!plainObject(observation)) {
    violations.push(
      `${path}.backupMigrationCase.observation: executed migration run requires an object`);
    return;
  }
  unexpectedProperties(
    observation,
    BACKUP_OBSERVATION_KEYS,
    `${path}.backupMigrationCase.observation`,
    violations
  );
  const allowed = {
    connectionProfiles: new Set([
      'restored-without-passwords', 'restored-with-passwords', 'absent'
    ]),
    sqlEditorSettings: new Set(['restored', 'absent']),
    workspaceDrafts: new Set(['present', 'absent']),
    queryHistory: new Set(['present', 'absent']),
    documentUriBindings: new Set(['present', 'absent']),
    results: new Set(['present', 'absent']),
    sessions: new Set(['present', 'absent']),
    transactions: new Set(['present', 'absent']),
    assetStorePasswordsOnDestinationDevice: new Set(['present', 'absent'])
  };
  for (const [field, values] of Object.entries(allowed)) {
    if (!values.has(observation[field])) {
      violations.push(`${path}.backupMigrationCase.observation.${field}: unsupported value`);
    }
  }
  if (run.verdict === 'pass' &&
    (!plainObject(expected) ||
      [...BACKUP_OBSERVATION_KEYS].some((field) => observation[field] !== expected[field]) ||
      Object.keys(observation).length !== BACKUP_OBSERVATION_KEYS.size)) {
    violations.push(
      `${path}: passing migration observation must exactly match mysql-v1-acceptance.json`);
  }
}

function validateSignedRuns(
    document,
    devices,
    servers,
    procedures,
    acceptance,
    evidenceRoot,
    storage,
    options,
    violations
  ) {
    if (!Array.isArray(document.signedRuns)) return null;
    if (document.signedRuns.length > 0) {
      requireStorageOperation(
        storage,
        'operational',
        'signed smoke validation',
        violations
      );
    }
    const mainRunIds = new Set(
      Array.isArray(document.runs) ? document.runs.map((run) => run?.runId) : []
    );
    const signedRunIds = new Set();
    const passingByDevice = new Map();
    let canonicalMetadata = null;

    for (const [index, run] of document.signedRuns.entries()) {
      const path = `signedRuns[${index}]`;
      if (!plainObject(run)) {
        violations.push(`${path}: expected an object`);
        continue;
      }
      unexpectedProperties(run, SIGNED_RUN_KEYS, path, violations);
      requireId(run.runId, `${path}.runId`, violations);
      if (mainRunIds.has(run.runId) || signedRunIds.has(run.runId)) {
        violations.push(`${path}.runId: duplicate run ID ${run.runId}`);
      }
      signedRunIds.add(run.runId);
      requireExact(run.scenarioId, 'signed-hap-smoke', `${path}.scenarioId`, violations);
      if (!sameStringArray(run.requirements, ['R9'])) {
        violations.push(`${path}.requirements: signed smoke requires exactly R9`);
      }
      requireExact(run.releaseBlocking, true, `${path}.releaseBlocking`, violations);
      requireExact(run.projectToConnectorMatrix, false,
        `${path}.projectToConnectorMatrix`, violations);
      requireExact(run.sourceCaseId, null, `${path}.sourceCaseId`, violations);
      requireId(run.deviceFixture, `${path}.deviceFixture`, violations);
      const device = devices.get(run.deviceFixture);
      if (device?.approved !== true || device.attestation === null) {
        violations.push(`${path}.deviceFixture: signed smoke requires an approved attested device`);
      }
      if (run.serverFixture !== null) {
        const server = servers.get(run.serverFixture);
        if (server?.approved !== true || server.attestation === null) {
          violations.push(`${path}.serverFixture: signed smoke requires an approved attested server`);
        }
      }
      if (!Number.isSafeInteger(run.repetitions) || run.repetitions < 1) {
        violations.push(`${path}.repetitions: must be a positive safe integer`);
      }
      requireStringArray(run.procedureIds, `${path}.procedureIds`, violations, true);
      requireArray(run.procedureResults, `${path}.procedureResults`, violations);
      requireStringArray(run.preconditions, `${path}.preconditions`, violations);
      requireStringArray(run.steps, `${path}.steps`, violations);
      requireNonEmptyString(run.expected, `${path}.expected`, violations);
      requireNonEmptyString(run.observed, `${path}.observed`, violations);
      requireArray(run.evidence, `${path}.evidence`, violations);
      requireExact(run.connectorCase, null, `${path}.connectorCase`, violations);
      requireExact(run.backupMigrationCase, null, `${path}.backupMigrationCase`, violations);
      if (!VERDICTS.has(run.verdict)) {
        violations.push(`${path}.verdict: must be pass, fail, or blocked`);
      }
      if (typeof run.blockedReason !== 'string') {
        violations.push(`${path}.blockedReason: must be a string`);
      }
      if (run.verdict === 'blocked') {
        requireNonEmptyString(run.blockedReason, `${path}.blockedReason`, violations);
        if (Array.isArray(run.procedureResults) && run.procedureResults.length !== 0) {
          violations.push(`${path}.procedureResults: blocked signed smoke requires an empty array`);
        }
        if (Array.isArray(run.evidence) && run.evidence.length !== 0) {
          violations.push(`${path}.evidence: blocked signed smoke must not include artifacts`);
        }
      } else {
        if (run.blockedReason !== '') {
          violations.push(`${path}.blockedReason: executed signed smoke requires an empty string`);
        }
        validateProcedureExecution(run, path, procedures, violations);
        validateProcedurePurposes(
          run,
          path,
          procedures,
          acceptance.requiredProcedurePurposesByScenario,
          violations
        );
        if (!Array.isArray(run.evidence) || run.evidence.length === 0) {
          violations.push(`${path}.evidence: pass/fail requires artifacts`);
        } else {
          for (const [artifactIndex, artifact] of run.evidence.entries()) {
            validateArtifactRef(
              artifact,
              `${path}.evidence[${artifactIndex}]`,
              evidenceRoot,
              violations
            );
          }
        }
      }

      const metadata = validateSignedArtifact(
        run.signedArtifact,
        `${path}.signedArtifact`,
        evidenceRoot,
        storage,
        options,
        violations
      );
      if (metadata !== null) {
        if (canonicalMetadata === null) {
          canonicalMetadata = metadata;
        } else if (!sameSignedMetadata(canonicalMetadata, metadata)) {
          violations.push(`${path}: signed smoke rows must reference identical HAP metadata`);
        }
      }
      if (run.verdict === 'pass' && device !== undefined) {
        passingByDevice.set(
          run.deviceFixture,
          (passingByDevice.get(run.deviceFixture) ?? 0) + 1
        );
      }
    }

    if (options.requireSignedSmoke === true ||
      options.requireAppGalleryPublication === true ||
      document.publicationRuns.length > 0) {
      if (document.signedRuns.length === 0) {
        violations.push('document.signedRuns: signed-HAP smoke evidence is required');
      }
      for (const device of devices.values()) {
        if (device.approved === true && (passingByDevice.get(device.fixtureId) ?? 0) < 1) {
          violations.push(
            `document.signedRuns: missing passing signed-HAP smoke for ${device.fixtureId}`);
        }
      }
    }
    return canonicalMetadata;
  }

function validateSignedArtifact(value, path, evidenceRoot, storage, options, violations) {
    if (!plainObject(value)) {
      violations.push(`${path}: signedArtifact is required`);
      return null;
    }
    unexpectedProperties(value, SIGNED_ARTIFACT_KEYS, path, violations);
    validateBinaryArtifact(value, 'hap', path, evidenceRoot, storage, violations, true);
    if (typeof value.releaseTag !== 'string' || !RELEASE_TAG_PATTERN.test(value.releaseTag)) {
      violations.push(`${path}.releaseTag: must match ^[A-Za-z0-9._-]+$`);
    }
    requirePattern(value.sourceCommit, COMMIT_PATTERN, `${path}.sourceCommit`,
      'must be exactly 40 lowercase hexadecimal characters', violations);
    if (value.sourceCommit === ZERO_COMMIT) {
      violations.push(`${path}.sourceCommit: must be non-zero`);
    }
    if (options.expectedReleaseTag !== undefined &&
      value.releaseTag !== options.expectedReleaseTag) {
      violations.push(`${path}.releaseTag: must match the requested release tag`);
    }
    if (options.approvedTagPattern instanceof RegExp &&
      !options.approvedTagPattern.test(value.releaseTag)) {
      violations.push(`${path}.releaseTag: must match the approved tag policy`);
    }
    if (options.expectedSourceCommit !== undefined &&
      value.sourceCommit !== options.expectedSourceCommit) {
      violations.push(`${path}.sourceCommit: must match the peeled annotated-tag commit`);
    }
    validateSignatureVerification(
      value.signatureVerification,
      `${path}.signatureVerification`,
      value.releaseTag,
      value.sourceCommit,
      evidenceRoot,
      storage,
      violations
    );
    return {
      fileName: value.fileName,
      role: value.role,
      byteLength: value.byteLength,
      sha256: value.sha256,
      storageRecordId: value.storageRecordId,
      releaseTag: value.releaseTag,
      sourceCommit: value.sourceCommit
    };
  }

function validateSignatureVerification(
    value,
    path,
    releaseTag,
    sourceCommit,
    evidenceRoot,
    storage,
    violations
  ) {
    if (!plainObject(value)) {
      violations.push(`${path}: signatureVerification is required`);
      return;
    }
    unexpectedProperties(value, SIGNATURE_VERIFICATION_KEYS, path, violations);
    requireNonEmptyString(value.mechanism, `${path}.mechanism`, violations);
    requireNonEmptyString(value.verifier, `${path}.verifier`, violations);
    requireExact(value.verdict, 'pass', `${path}.verdict`, violations);
    requireExact(value.releaseTag, releaseTag, `${path}.releaseTag`, violations);
    requireExact(value.sourceCommit, sourceCommit, `${path}.sourceCommit`, violations);
    parseUtcTimestamp(value.observedAtUtc, `${path}.observedAtUtc`, violations);
    validateStorageRecordId(
      value.evidenceStorageRecordId,
      `${path}.evidenceStorageRecordId`,
      storage,
      violations
    );
    validateArtifactRef(value.evidence, `${path}.evidence`, evidenceRoot, violations);
  }

function sameSignedMetadata(left, right) {
    return left.role === right.role &&
      left.fileName === right.fileName &&
      left.byteLength === right.byteLength &&
      left.sha256 === right.sha256 &&
      left.storageRecordId === right.storageRecordId &&
      left.releaseTag === right.releaseTag &&
      left.sourceCommit === right.sourceCommit;
  }

function validatePublicationRuns(
  values,
  signedMetadata,
  evidenceRoot,
  storage,
  appGallery,
  options,
  violations
) {
    if (!Array.isArray(values)) return;
    const publicationRequired =
      values.length > 0 || options.requireAppGalleryPublication === true;
    if (publicationRequired) {
      requireStorageOperation(
        storage,
        'operational',
        'publication validation',
        violations
      );
      validateAppGalleryPublicationContract(appGallery, signedMetadata, violations);
    }
    const seenRunIds = new Set();
    for (const [index, value] of values.entries()) {
      const path = `publicationRuns[${index}]`;
      if (!plainObject(value)) {
        violations.push(`${path}: expected an object`);
        continue;
      }
      unexpectedProperties(value, PUBLICATION_KEYS, path, violations);
      requireId(value.runId, `${path}.runId`, violations);
      if (seenRunIds.has(value.runId)) {
        violations.push(`${path}.runId: duplicate publication run ID ${value.runId}`);
      }
      seenRunIds.add(value.runId);
      requireExact(value.scenarioId, 'appgallery-publication', `${path}.scenarioId`, violations);
      if (!sameStringArray(value.requirements, ['R12'])) {
        violations.push(`${path}.requirements: publication requires exactly R12`);
      }
      requireExact(value.releaseBlocking, true, `${path}.releaseBlocking`, violations);
      if (typeof value.releaseTag !== 'string' || !RELEASE_TAG_PATTERN.test(value.releaseTag)) {
        violations.push(`${path}.releaseTag: must match ^[A-Za-z0-9._-]+$`);
      }
      requirePattern(value.sourceCommit, COMMIT_PATTERN, `${path}.sourceCommit`,
        'must be exactly 40 lowercase hexadecimal characters', violations);
      requirePattern(value.signedArtifactSha256, DIGEST_PATTERN, `${path}.signedArtifactSha256`,
        'must be exactly 64 lowercase hexadecimal characters', violations);
      for (const field of ['destination', 'resultIdentifier', 'resultStatus']) {
        requireNonEmptyString(value[field], `${path}.${field}`, violations);
      }
      if (plainObject(appGallery) && appGallery.approved === true) {
        if (value.destination !== appGallery.destination) {
          violations.push(
            `${path}.destination: must match the approved AppGallery destination`);
        }
        if (value.resultStatus !== appGallery.successStatus) {
          violations.push(
            `${path}.resultStatus: must equal the approved success status ` +
            `${String(appGallery.successStatus)}`);
        }
      }
      parseUtcTimestamp(value.observedAtUtc, `${path}.observedAtUtc`, violations);
      requireExact(value.verdict, 'pass', `${path}.verdict`, violations);
      if (!Array.isArray(value.evidence) || value.evidence.length === 0) {
        violations.push(`${path}.evidence: publication requires artifacts`);
      } else {
        for (const [artifactIndex, artifact] of value.evidence.entries()) {
          validateArtifactRef(
            artifact,
            `${path}.evidence[${artifactIndex}]`,
            evidenceRoot,
            violations
          );
        }
      }

      if (signedMetadata === null) {
        violations.push(`${path}: publication requires signed-HAP smoke metadata`);
      } else {
        if (value.releaseTag !== signedMetadata.releaseTag) {
          violations.push(`${path}.releaseTag: publication tag must match signed smoke`);
        }
        if (value.sourceCommit !== signedMetadata.sourceCommit) {
          violations.push(`${path}.sourceCommit: publication commit must match signed smoke`);
        }
        if (value.signedArtifactSha256 !== signedMetadata.sha256) {
          violations.push(`${path}: publication signed HAP hash must match signed smoke`);
        }
      }
      if (options.expectedReleaseTag !== undefined &&
        value.releaseTag !== options.expectedReleaseTag) {
        violations.push(`${path}.releaseTag: must match the requested release tag`);
      }
      if (options.approvedTagPattern instanceof RegExp &&
        !options.approvedTagPattern.test(value.releaseTag)) {
        violations.push(`${path}.releaseTag: must match the approved tag policy`);
      }
      if (options.expectedSourceCommit !== undefined &&
        value.sourceCommit !== options.expectedSourceCommit) {
        violations.push(`${path}.sourceCommit: must match the peeled annotated-tag commit`);
      }
    }
    if (options.requireAppGalleryPublication === true) {
      if (values.length === 0) {
        violations.push('document.publicationRuns: AppGallery publication evidence is required');
      } else if (values.length !== 1) {
        violations.push(
          'document.publicationRuns: exactly one AppGallery publication record is required');
      }
    }
}

function validateAppGalleryPublicationContract(appGallery, signedMetadata, violations) {
  if (!plainObject(appGallery) || appGallery.approved !== true) {
    violations.push('publication validation requires an approved AppGallery contract');
    return;
  }
  requireNonEmptyString(
    appGallery.destination,
    'AppGallery contract.destination',
    violations
  );
  requireNonEmptyString(
    appGallery.successStatus,
    'AppGallery contract.successStatus',
    violations
  );
  requireNonEmptyString(
    appGallery.successVerification,
    'AppGallery contract.successVerification',
    violations
  );
  requireNonEmptyString(
    appGallery.acceptedArtifactType,
    'AppGallery contract.acceptedArtifactType',
    violations
  );
  if (signedMetadata !== null &&
    appGallery.acceptedArtifactType !== signedMetadata.role) {
    violations.push(
      'AppGallery contract.acceptedArtifactType: must accept the signed HAP role');
  }
  if (!Number.isSafeInteger(appGallery.artifactSizeLimitBytes) ||
    appGallery.artifactSizeLimitBytes < 1) {
    violations.push(
      'AppGallery contract.artifactSizeLimitBytes: must be a positive safe integer');
  } else if (signedMetadata !== null &&
    signedMetadata.byteLength > appGallery.artifactSizeLimitBytes) {
    violations.push('publication validation: signed HAP exceeds artifactSizeLimitBytes');
  }
}

function validateStoredManifestBinary(value, path, storage, violations) {
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      return;
    }
    unexpectedProperties(value, STORED_MANIFEST_BINARY_KEYS, path, violations);
    if (typeof value.fileName !== 'string' || !FILE_NAME_PATTERN.test(value.fileName)) {
      violations.push(`${path}.fileName: must be a base file name`);
    }
    if (!Number.isSafeInteger(value.byteLength) || value.byteLength < 1) {
      violations.push(`${path}.byteLength: must be a positive safe integer`);
    }
    requirePattern(value.sha256, DIGEST_PATTERN, `${path}.sha256`,
      'must be exactly 64 lowercase hexadecimal characters', violations);
    validateStorageRecordId(value.storageRecordId, `${path}.storageRecordId`, storage, violations);
}

function validateStoredManifestAttestation(value, path, storage, violations) {
    if (!plainObject(value)) {
      violations.push(`${path}: expected an object`);
      return;
    }
    unexpectedProperties(value, STORED_MANIFEST_ATTESTATION_KEYS, path, violations);
    if (typeof value.fileName !== 'string' || !FILE_NAME_PATTERN.test(value.fileName)) {
      violations.push(`${path}.fileName: must be a base file name`);
    }
    requirePattern(value.sha256, DIGEST_PATTERN, `${path}.sha256`,
      'must be exactly 64 lowercase hexadecimal characters', violations);
    validateStorageRecordId(value.storageRecordId, `${path}.storageRecordId`, storage, violations);
}

function validateProjectionMapping(
  run,
  path,
  devices,
  servers,
  requiredCases,
  projectedSourceDevice,
  acceptance,
  violations
) {
  if (run.projectToConnectorMatrix !== true) {
    if (run.sourceCaseId !== null) {
      violations.push(`${path}.sourceCaseId: non-projected runs require null`);
    }
    return;
  }
  if (typeof run.sourceCaseId !== 'string' || !requiredCases.has(run.sourceCaseId)) {
    violations.push(`${path}.sourceCaseId: projected run requires a known canonical case`);
    return;
  }
  const source = requiredCases.get(run.sourceCaseId);
  const deviceType = devices.get(run.deviceFixture)?.deviceType;
  const key = `${source.caseId}\0${deviceType}`;
  if (projectedSourceDevice.has(key)) {
    violations.push(`${path}.sourceCaseId: duplicate projected case for device type`);
  }
  projectedSourceDevice.add(key);
  if (run.serverFixture !== source.serverFixture) {
    violations.push(`${path}.serverFixture: must match canonical connector case`);
  }
  if (!sameStringArray(run.requirements, source.requirements)) {
    violations.push(`${path}.requirements: must match canonical connector case`);
  }
  if (run.connectorCase?.sslMode !== source.sslMode) {
    violations.push(`${path}.connectorCase.sslMode: must match canonical connector case`);
  }
  if (run.connectorCase?.expectedOutcome !== source.expectedOutcome) {
    violations.push(`${path}.connectorCase.expectedOutcome: must match canonical connector case`);
  }
  if (!source.requirements.includes('C5')) {
    const expectedScenario = canonicalScenario(source);
    if (run.scenarioId !== expectedScenario) {
      violations.push(`${path}.scenarioId: canonical case requires ${expectedScenario}`);
    }
    const expectedFamily = acceptance.connectorFixtureVersionFamilies?.[source.serverFixture];
    if (typeof expectedFamily !== 'string') {
      violations.push(`${path}.serverFixture: canonical case lacks a version-family mapping`);
    } else if (servers.get(run.serverFixture)?.versionFamily !== expectedFamily) {
      violations.push(
        `${path}.serverFixture: server version family must match mysql-v1-acceptance.json`);
    }
  }
}

function canonicalScenario(source) {
  if (source.requirements.includes('C9')) return 'connector-cancellation-races';
  if (source.caseId === 'rsa-full-auth-plaintext') return 'connector-rsa-full-auth';
  if (source.requirements.includes('C4') && source.expectedOutcome === 'failure') {
    return 'connector-negative-tls';
  }
  return 'connector-tls-auth';
}

function validateConnectorCase(value, path, verdict, violations) {
  if (!plainObject(value)) {
    violations.push(`${path}: connector scenario requires an object`);
    return;
  }
  unexpectedProperties(value, CONNECTOR_CASE_KEYS, path, violations);
  if (!SSL_MODES.has(value.sslMode)) {
    violations.push(`${path}.sslMode: unsupported SSL mode`);
  }
  if (!OUTCOMES.has(value.expectedOutcome)) {
    violations.push(`${path}.expectedOutcome: must be success or failure`);
  }
  if (verdict === 'blocked' && value.observation !== null) {
    violations.push(`${path}.observation: blocked connector runs require null`);
  }
}

function validateArtifactRef(value, path, evidenceRoot, violations) {
  if (!plainObject(value)) {
    violations.push(`${path}: expected an artifact reference`);
    return null;
  }
  unexpectedProperties(value, ARTIFACT_REF_KEYS, path, violations);
  if (typeof value.path !== 'string' || value.path.trim() === '') {
    violations.push(`${path}.path: must be non-empty`);
    return null;
  }
  requirePattern(value.sha256, DIGEST_PATTERN, `${path}.sha256`,
    'must be exactly 64 lowercase hexadecimal characters', violations);
  const normalizedPath = value.path.replaceAll('\\', '/');
  if (!normalizedPath.startsWith('artifacts/') ||
    isAbsolute(value.path) ||
    win32.isAbsolute(value.path)) {
    violations.push(`${path}.path: must start with artifacts/`);
    return null;
  }
  const root = resolve(evidenceRoot);
  const artifactsRoot = resolve(root, 'artifacts');
  const resolvedPath = resolve(root, normalizedPath);
  if (!isStrictDescendant(artifactsRoot, resolvedPath)) {
    violations.push(`${path}.path: must stay under the MySQL v1 evidence artifacts root`);
    return null;
  }
  if (!existsSync(resolvedPath)) {
    violations.push(`${path}.path: artifact does not exist`);
    return null;
  }
  if (!statSync(resolvedPath).isFile()) {
    violations.push(`${path}.path: artifact must be a file`);
    return null;
  }
  const relativePath = relative(artifactsRoot, resolvedPath);
  const linked = pathContainsLink(artifactsRoot, relativePath);
  const canonicalArtifactsRoot = realpathSync.native(artifactsRoot);
  const canonicalPath = realpathSync.native(resolvedPath);
  const escaped = !isStrictDescendant(canonicalArtifactsRoot, canonicalPath);
  if (linked) {
    violations.push(`${path}.path: artifact path must not contain symbolic links or junctions`);
  }
  if (escaped) {
    violations.push(`${path}.path: canonical artifact path must stay under the canonical root`);
  }
  if (linked || escaped) return null;
  let bytes;
  try {
    bytes = readMysqlV1ArtifactBytes(resolvedPath, MAX_ARTIFACT_BYTES);
  } catch {
    violations.push(`${path}: artifact must be a bounded, link-free, single-link file with stable identity`);
    return null;
  }
  let text = null;
  try {
    text = UTF8_DECODER.decode(bytes);
  } catch {
    violations.push(`${path}: artifact must contain valid UTF-8 text`);
  }
  if (text !== null && BINARY_CONTROL_CHARACTER.test(text)) {
    violations.push(`${path}: artifact must contain UTF-8 text without binary control characters`);
  }
  if (text !== null) {
    scanTextForSensitiveMarkers(text, path, 'artifact text', violations);
  }
  const actualDigest = createHash('sha256').update(bytes).digest('hex');
  if (actualDigest !== value.sha256) {
    violations.push(`${path}.sha256: sha256 mismatch`);
  }
  return text;
}

function validateStorageRecordId(value, path, storage, violations) {
  if (typeof value !== 'string' || value.trim() === '') {
    violations.push(`${path}: must be a non-empty opaque storage record ID`);
    return;
  }
  if (storage.recordIdPattern !== null && !storage.recordIdPattern.test(value)) {
    violations.push(`${path}: must match the approved recordIdPattern`);
  }
}

function parseUtcTimestamp(value, path, violations) {
  const match = typeof value === 'string'
    ? RFC3339_UTC_PATTERN.exec(value)
    : null;
  if (match === null) {
    violations.push(`${path}: must be an RFC 3339 UTC timestamp`);
    return null;
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const expected = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText),
    hour: Number(hourText),
    minute: Number(minuteText),
    second: Number(secondText)
  };
  const roundTrip = new Date(0);
  roundTrip.setUTCFullYear(expected.year, expected.month - 1, expected.day);
  roundTrip.setUTCHours(expected.hour, expected.minute, expected.second, 0);
  if (roundTrip.getUTCFullYear() !== expected.year ||
    roundTrip.getUTCMonth() !== expected.month - 1 ||
    roundTrip.getUTCDate() !== expected.day ||
    roundTrip.getUTCHours() !== expected.hour ||
    roundTrip.getUTCMinutes() !== expected.minute ||
    roundTrip.getUTCSeconds() !== expected.second) {
    violations.push(`${path}: must be a valid RFC 3339 UTC timestamp`);
    return null;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    violations.push(`${path}: must be a valid RFC 3339 UTC timestamp`);
    return null;
  }
  return timestamp;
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

function pathContainsLink(root, relativePath) {
  let current = root;
  if (lstatSync(current).isSymbolicLink()) return true;
  for (const segment of relativePath.split(/[\\/]/)) {
    current = join(current, segment);
    if (lstatSync(current).isSymbolicLink()) return true;
  }
  return false;
}

function scanForSensitiveContent(value, path, violations) {
  if (typeof value === 'string') {
    scanTextForSensitiveMarkers(value, path, 'text', violations);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanForSensitiveContent(entry, `${path}[${index}]`, violations));
    return;
  }
  if (!plainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(key.toLowerCase())) {
      violations.push(`${path}.${key}: forbidden sensitive field ${key}`);
    }
    scanForSensitiveContent(child, `${path}.${key}`, violations);
  }
}

function scanTextForSensitiveMarkers(value, path, subject, violations) {
  const commandSafeValue = value.replaceAll(/\$env:[A-Z0-9_]+/gi, '$ENVIRONMENT_VARIABLE');
  if (SQL_STATEMENT.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain a SQL statement`);
  }
  const forbiddenLabel = FORBIDDEN_TEXT_LABEL.exec(commandSafeValue);
  if (forbiddenLabel !== null) {
    violations.push(
      `${path}: ${subject} contains forbidden sensitive label ${forbiddenLabel[1]}`);
  }
  if (URI_WITH_SCHEME.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain a URI with a scheme`);
  }
  if (IPV4_ADDRESS.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain an IP address`);
  }
  if (HOSTNAME.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain a hostname`);
  }
  if (PEM_HEADER.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain a PEM header`);
  }
  if (CANARY_STRING.test(commandSafeValue)) {
    violations.push(`${path}: ${subject} must not contain a canary string`);
  }
}

function validateRequirements(value, path, violations) {
  if (!Array.isArray(value) || value.length === 0) {
    violations.push(`${path}: must be a non-empty array`);
    return;
  }
  const seen = new Set();
  for (const requirement of value) {
    if (!REQUIREMENT_IDS.has(requirement)) {
      violations.push(`${path}: unknown requirement ID ${requirement}`);
    }
    if (seen.has(requirement)) {
      violations.push(`${path}: duplicate requirement ID ${requirement}`);
    }
    seen.add(requirement);
  }
}

function readRepositoryJson(path, label, maximumBytes = MAX_ARTIFACT_BYTES) {
  return parseJsonDocument(UTF8_DECODER.decode(readMysqlV1ArtifactBytes(path, maximumBytes)), label);
}

function readJsonContract(path, label, violations, maximumBytes = MAX_ARTIFACT_BYTES) {
  try {
    return readRepositoryJson(path, label, maximumBytes);
  } catch (error) {
    violations.push(error instanceof SyntaxError ? error.message :
      `${label}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function requireExact(actual, expected, path, violations) {
  if (actual !== expected) {
    violations.push(`${path}: must equal ${JSON.stringify(expected)}`);
  }
}

function requireId(value, path, violations) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    violations.push(`${path}: must match ^[a-z0-9-]+$`);
  }
}

function requirePattern(value, pattern, path, message, violations) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    violations.push(`${path}: ${message}`);
  }
}

function requireNonEmptyString(value, path, violations) {
  if (typeof value !== 'string' || value.trim() === '') {
    violations.push(`${path}: must be a non-empty string`);
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function requireStringArray(value, path, violations, allowEmpty = false) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) ||
    value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    violations.push(
      `${path}: must be ${allowEmpty ? 'an' : 'a non-empty'} array of non-empty strings`);
  }
}

function requireArray(value, path, violations) {
  if (!Array.isArray(value)) {
    violations.push(`${path}: must be an array`);
  }
}

function sameStringArray(left, right) {
  return Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function requireExactStringArray(value, expected, path, violations) {
  if (!Array.isArray(value)) {
    violations.push(`${path}: is required and must equal ${expected.join(', ')}`);
    return;
  }
  if (!sameStringArray(value, expected)) {
    violations.push(`${path}: must equal ${expected.join(', ')}`);
  }
}

function unexpectedProperties(value, allowed, path, violations) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      violations.push(`${path}.${key}: unexpected property ${key}`);
    }
  }
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultEvidenceRoot() {
  return join(DEFAULT_ROOT, 'release', 'evidence', 'mysql-v1');
}

function parseArguments(args) {
  const options = {
    root: DEFAULT_ROOT,
    requireSignedSmoke: false,
    requireAppGalleryPublication: false,
    requiredCampaignStage: null
  };
  const stageFlags = new Map([
    ['--require-lab-ready', 'lab-ready'],
    ['--require-frozen', 'frozen'],
    ['--require-functional-executed', 'functional-executed'],
    ['--require-executed', 'executed']
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--root' && args[index + 1]) {
      options.root = args[index + 1];
      index += 1;
    } else if (argument === '--expected-release-tag-object' &&
      /^[0-9a-f]{40}$/.test(args[index + 1] ?? '')) {
      options.expectedReleaseTagObject = args[index + 1];
      index += 1;
    } else if (argument === '--require-signed-smoke') {
      options.requireSignedSmoke = true;
    } else if (argument === '--require-appgallery-publication') {
      options.requireAppGalleryPublication = true;
    } else if (stageFlags.has(argument)) {
      if (options.requiredCampaignStage !== null) {
        throw new Error('campaign stage flags are mutually exclusive');
      }
      options.requiredCampaignStage = stageFlags.get(argument);
    } else {
      throw new Error(
        'usage: node tools/evidence/check-mysql-v1-evidence.mjs [--root PATH] ' +
        '[--require-lab-ready|--require-frozen|--require-functional-executed|' +
        '--require-executed] [--require-signed-smoke] ' +
        '[--require-appgallery-publication] [--expected-release-tag-object SHA]');
    }
  }
  return options;
}

function main(args) {
  let options;
  try {
    options = parseArguments(args);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  const evidenceRoot = join(resolve(options.root), 'release', 'evidence', 'mysql-v1');
  let document;
  try {
    document = readRepositoryJson(join(evidenceRoot, 'campaign.json'), 'campaign');
  } catch (error) {
    const message = error instanceof SyntaxError ? error.message : `campaign: ${error.message}`;
    process.stderr.write(`MySQL v1 evidence failed:\n- ${message}\n`);
    return 1;
  }
  if (document.status !== 'blocked') {
    try {
      options.expectedCampaignSourceFingerprint =
        computeProductionSourceFingerprintAtCommit(
          resolve(options.root),
          document.gitCommit
        );
    } catch {
      process.stderr.write(
        `MySQL v1 evidence failed:\n- unable to fingerprint campaign commit ` +
        `${String(document.gitCommit)}\n`);
      return 1;
    }
  }
  if ((options.requireSignedSmoke || options.requireAppGalleryPublication) &&
    Array.isArray(document.signedRuns) &&
    document.signedRuns.length > 0) {
    const releaseTag = process.env.MYSQL_V1_TAG;
    if (typeof releaseTag !== 'string' || releaseTag.trim() === '') {
      process.stderr.write(
        'MySQL v1 evidence failed:\n- MYSQL_V1_TAG is required for signed release evidence\n');
      return 1;
    }
    options.expectedReleaseTag = releaseTag;
    try {
      const tagObject = execFileSync(
        'git',
        ['rev-parse', '--verify', `refs/tags/${releaseTag}^{tag}`],
        { cwd: resolve(options.root), encoding: 'utf8', windowsHide: true }
      ).trim();
      if (options.expectedReleaseTagObject !== undefined &&
        tagObject !== options.expectedReleaseTagObject) {
        throw new Error('release tag does not match the pinned delivery tag object');
      }
      options.expectedSourceCommit = execFileSync(
        'git',
        ['rev-parse', '--verify', `${tagObject}^{commit}`],
        { cwd: resolve(options.root), encoding: 'utf8', windowsHide: true }
      ).trim();
      options.expectedSourceFingerprint = computeProductionSourceFingerprintAtCommit(
        resolve(options.root),
        options.expectedSourceCommit
      );
    } catch (error) {
      process.stderr.write(
        `MySQL v1 evidence failed:\n- unable to resolve annotated tag ${releaseTag}: ` +
        `${error.message}\n`);
      return 1;
    }
    try {
      const prerequisites = readRepositoryJson(
        join(resolve(options.root), 'release', 'config', 'release-prerequisites.json'),
        'release prerequisites', MAX_APPROVAL_BYTES);
      if (prerequisites.tagVersionPolicy?.approved === true &&
        typeof prerequisites.tagVersionPolicy.tagPattern === 'string') {
        options.approvedTagPattern = new RegExp(prerequisites.tagVersionPolicy.tagPattern);
      }
    } catch {
      process.stderr.write(
        'MySQL v1 evidence failed:\n- unable to load the approved tag/version policy\n');
      return 1;
    }
  }
  const violations = mysqlV1EvidenceViolations(document, evidenceRoot, options);
  if (violations.length > 0) {
    process.stderr.write(
      `MySQL v1 evidence failed:\n${violations.map((value) => `- ${value}`).join('\n')}\n`);
    return 1;
  }
  process.stdout.write('MySQL v1 evidence passed.\n');
  return 0;
}

if (process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
