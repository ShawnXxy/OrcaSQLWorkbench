#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, unlinkSync, writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { mysqlV1DeviceSelectorApproval, mysqlV1EvidenceViolations } from './check-mysql-v1-evidence.mjs';
import { evidenceTimestamp } from './mysql-v1-evidence-input.mjs';
import { parseJsonDocument } from '../shared/release-io.mjs';
import { checkMysqlV1EvidenceProjections } from './project-mysql-v1-evidence.mjs';
import {
  computeProductionSourceFingerprint, computeProductionSourceFingerprintAtCommit
} from '../shared/source-fingerprint.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EVIDENCE = 'release/evidence/mysql-v1';
const CAMPAIGN = `${EVIDENCE}/campaign.json`;
const INPUTS = [
  CAMPAIGN,
  'release/contracts/mysql-v1-acceptance.json',
  'release/contracts/connector-required-cases.json',
  'release/config/artifact-storage.json'
];
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 256 * 1024;
const DECODER = new TextDecoder('utf-8', { fatal: true });
const PURPOSE_PORTS = Object.freeze({
  'install-production-hap': 'installProductionHap',
  'install-test-hap': 'installTestHap',
  'launch-application': 'launchApplication',
  'run-device-tests': 'runDeviceTests',
  'capture-logs': 'captureLogs',
  'create-backup': 'createBackup',
  'restore-backup': 'restoreBackup',
  'migrate-device': 'migrateDevice'
});
const NATIVE_ROOT = 'entry/src/ohosTest/ets/test/sql-editor';
const RECOVERY_SUPPORT = {
  file: `${NATIVE_ROOT}/CampaignRecoveryDevice.test.ets`,
  registry: `${NATIVE_ROOT}/List.test.ets`,
  registration: 'campaignRecoveryDeviceTest',
  suite: 'MysqlV1CampaignRecoveryDevice',
  cases: [
    'settlesPendingWorkAcrossTerminalFaults',
    'rejectsLateChunksAndRequiresFreshClient',
    'restoresLatestDraftWithoutRestoringRuntime',
    'repeatsSnapshotReactivationWithoutAutomaticExecution'
  ],
  assertionIds: ['pending-work-settled', 'stale-callbacks-dropped', 'explicit-reconnect',
    'draft-snapshot-preserved', 'no-automatic-replay']
};
const WORKSPACE_SUPPORT = {
  file: `${NATIVE_ROOT}/WorkspaceDevice.test.ets`,
  registry: `${NATIVE_ROOT}/List.test.ets`,
  registration: 'workspaceDeviceTest',
  suite: 'SqlEditorWorkspaceDevice',
  cases: ['retainsIndependentTabStateAcrossActivation',
    'recoversDurableWorkspaceFromTheAppSandboxWithAFreshStore'],
  assertionIds: ['independent-bindings', 'draft-snapshot-preserved']
};
const INVENTORY = [
  scenario('connector-tls-auth', ['production-connection-path', 'tls-mode-honored',
    'authentication-path', 'canonical-outcome'], 'connector'),
  scenario('connector-negative-tls', ['production-connection-path', 'expected-tls-rejection',
    'no-security-downgrade', 'canonical-outcome'], 'connector'),
  scenario('connector-rsa-full-auth', ['production-connection-path', 'rsa-full-authentication',
    'canonical-outcome'], 'connector'),
  scenario('connector-cancellation-races', ['cancellation-classification', 'protocol-synchronized',
    'session-reuse', 'transaction-state', 'canonical-outcome'], 'connector'),
  scenario('table-metadata-compatibility', ['column-shape', 'index-shape', 'foreign-key-shape',
    'quoted-identifiers', 'sql-mode-compatibility'], 'connector'),
  scenario('table-drilldown-lifecycle', ['expand-refresh-collapse', 'reconnect',
    'profile-edit-delete', 'stale-callbacks-dropped']),
  scenario('worker-exit-recovery', ['pending-work-settled', 'timers-cleared', 'sessions-disconnected',
    'stale-callbacks-dropped', 'explicit-reconnect', 'no-automatic-replay'], 'assertions',
  [RECOVERY_SUPPORT]),
  scenario('editor-retained-state', ['independent-bindings', 'draft-snapshot-preserved',
    'selection-scroll', 'undo-history', 'dirty-state', 'theme-keymap'], 'assertions',
  [WORKSPACE_SUPPORT]),
  scenario('editor-mixed-profile', ['independent-bindings', 'independent-sessions',
    'transaction-isolation', 'background-execution', 'explicit-history-destination'], 'assertions',
  [WORKSPACE_SUPPORT]),
  scenario('editor-large-grid', ['bounded-loaded-rows', 'wide-multiple-results',
    'interactive-navigation', 'explicit-truncation', 'loaded-only-export', 'retention-pressure'],
  'assertions', [{
    file: `${NATIVE_ROOT}/LargeGridDevice.test.ets`,
    registry: `${NATIVE_ROOT}/List.test.ets`,
    registration: 'largeGridDeviceTest',
    suite: 'SqlEditorLargeGridDevice',
    cases: ['navigatesTheBoundedRowLimitThroughTheArkUIDataSource'],
    assertionIds: ['bounded-loaded-rows']
  }]),
  scenario('editor-screen-reader', ['ordered-focus', 'specific-announcements',
    'interruptible-announcements', 'sensitive-content-absent']),
  scenario('editor-font-scaling', ['approved-font-scales', 'no-clipping',
    'no-overlap', 'controls-accessible']),
  scenario('editor-worker-web-recovery', ['draft-snapshot-preserved', 'decoded-results-preserved',
    'stale-callbacks-dropped', 'explicit-reconnect', 'no-automatic-replay',
    'web-render-recovery'], 'assertions', [RECOVERY_SUPPORT], 3),
  scenario('server-metrics-overview-processes', ['version-availability', 'bounded-processes',
    'permission-handling']),
  scenario('server-metrics-innodb', ['version-availability', 'units-rates',
    'counter-reset', 'permission-handling']),
  scenario('server-metrics-query-activity', ['version-availability', 'units-rates',
    'counter-reset', 'permission-handling']),
  scenario('server-metrics-replication', ['replication-source', 'empty-disabled-state',
    'bounded-channels', 'permission-handling']),
  scenario('server-metrics-lifecycle', ['pause-resume', 'disconnect-reconnect',
    'stale-callbacks-dropped', 'bounded-memory']),
  scenario('backup-restore-migration', ['approved-backup', 'distinct-destination',
    'migration-acceptance'], 'migration'),
  scenario('logging-pii-audit', ['active-and-rolled-coverage', 'required-canary-coverage',
    'sensitive-content-absent', 'native-hilog-coverage'], 'logs')
];

function scenario(scenarioId, assertionIds, observationKind = 'assertions',
  deterministicSupport = [], minimumRepetitions = 1) {
  const value = {
    scenarioId, assertionIds, observationKind, minimumRepetitions,
    physicalExecutionRequired: true,
    defaultRunnerAvailable: false,
    supportedDefaultProcedurePurposes: [
      ['worker-exit-recovery', 'editor-worker-web-recovery'].includes(scenarioId)
        ? 'install-test-hap' : 'install-production-hap'
    ],
    implementationBlockers: ['reviewed-default-runner'],
    deterministicSupport,
    physicalOnlyAssertions: assertionIds.filter((id) =>
      !deterministicSupport.some((support) => support.assertionIds.includes(id)))
  };
  if (observationKind === 'logs') {
    value.implementationBlockers.push('native-hilog-contract');
    value.evidenceSources = {
      requiredSources: ['main-file', 'engine-file', 'native-hilog'],
      supportedSources: ['main-file', 'engine-file'],
      unsupportedSources: ['native-hilog'],
      complete: false
    };
  }
  return value;
}

export function campaignScenarioInventory() {
  return structuredClone(INVENTORY);
}

export class CampaignExecutionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CampaignExecutionError';
    this.code = code;
  }
}

export async function assessMysqlV1Campaign({
  root = DEFAULT_ROOT, runIds, phase = 'functional', ports, migrationDestinations = {}
} = {}) {
  const snapshot = loadSnapshot(root);
  const { campaign } = snapshot;
  const violations = mysqlV1EvidenceViolations(campaign, snapshot.evidenceRoot);
  const phaseValid = phase === 'functional' || phase === 'logging';
  if (!phaseValid) violations.push('phase must be functional or logging');
  const requiredStatus = phase === 'logging' ? 'functional-executed' : 'frozen';
  if (campaign.status !== requiredStatus) {
    violations.push(`campaign execution requires status ${requiredStatus}`);
  }
  if (violations.length === 0 || campaign.status === 'blocked') {
    violations.push(...mysqlV1EvidenceViolations(
      labReadyView(campaign), snapshot.evidenceRoot, { requiredCampaignStage: 'lab-ready' }));
  }
  const rows = Array.isArray(campaign.runs) ? campaign.runs : [];
  if (rows.length > 256) violations.push('campaign exceeds the bounded run inventory');
  const scenarioIds = INVENTORY.map((entry) => entry.scenarioId).sort();
  if (!isDeepStrictEqual(scenarioIds,
    Object.keys(snapshot.acceptance.requiredRequirementsByScenario ?? {}).sort())) {
    violations.push('executor scenario inventory does not match the acceptance contract');
  }
  const available = rows.filter((row) => row.releaseBlocking && row.verdict === 'blocked' &&
    (phase === 'logging') === (row.scenarioId === 'logging-pii-audit'));
  let selected = available;
  if (runIds !== undefined) {
    if (!Array.isArray(runIds) || runIds.length === 0 ||
      runIds.some((id) => typeof id !== 'string') || new Set(runIds).size !== runIds.length) {
      violations.push('runIds must be a nonempty array of unique run IDs');
      selected = [];
    } else {
      selected = runIds.map((id) => rows.find((row) => row.runId === id)).filter(Boolean);
      if (selected.length !== runIds.length) violations.push('runIds contains an unknown run ID');
      if (selected.some((row) => row.verdict !== 'blocked' ||
        (phase === 'logging') !== (row.scenarioId === 'logging-pii-audit'))) {
        violations.push('selected rows must be blocked and belong to the requested phase');
      }
    }
  }
  if (selected.length === 0) violations.push('no blocked runs selected');
  for (const row of selected) {
    const definition = INVENTORY.find((entry) => entry.scenarioId === row.scenarioId);
    if (!definition || !Number.isSafeInteger(row.repetitions) ||
      row.repetitions < definition.minimumRepetitions || row.repetitions > 32) {
      violations.push('selected scenario is unsupported or exceeds bounded repetitions');
    }
    if (!campaign.devices.some((device) =>
      device.fixtureId === row.deviceFixture && device.approved === true && device.attestation) ||
      (row.serverFixture !== null && !campaign.servers.some((server) =>
        server.fixtureId === row.serverFixture && server.approved === true && server.attestation))) {
      violations.push('selected run requires its own approved attested fixtures');
    }
  }
  if (violations.length === 0) {
    const fingerprint = computeProductionSourceFingerprintAtCommit(snapshot.root, campaign.gitCommit);
    if (fingerprint !== campaign.sourceFingerprint ||
      computeProductionSourceFingerprint(snapshot.root) !== fingerprint) {
      violations.push('campaign source identity does not match the exact commit and working tree');
    }
    violations.push(...await checkMysqlV1EvidenceProjections(campaign, snapshot.root));
  }
  const contractReady = violations.length === 0;
  const implementationBlockers = new Set(selected.flatMap((row) =>
    INVENTORY.find((entry) => entry.scenarioId === row.scenarioId)?.implementationBlockers ?? []));
  if (contractReady && ports !== undefined) {
    try {
      for (const row of selected) prepareRun(snapshot, row, ports, migrationDestinations);
      implementationBlockers.delete('reviewed-default-runner');
    } catch (error) {
      implementationBlockers.add(error instanceof CampaignExecutionError ? error.code : 'procedure-bindings');
    }
  }
  assertDirectoryCustody(snapshot.directories);
  return {
    schemaVersion: 1,
    ready: contractReady && implementationBlockers.size === 0,
    contractReady,
    defaultRunnerAvailable: false,
    implementationBlockers: [...implementationBlockers],
    campaignId: campaign.campaignId,
    status: campaign.status,
    phase,
    inputSha256: snapshotDigest(snapshot),
    coverage: {
      planned: rows.length,
      required: rows.filter((row) => row.releaseBlocking).length,
      passed: rows.filter((row) => row.releaseBlocking && row.verdict === 'pass').length,
      selected: selected.length
    },
    selectedRunIds: selected.map((row) => row.runId),
    violations: [...new Set(violations)]
  };
}

export async function executeMysqlV1Campaign({
  root = DEFAULT_ROOT, runIds, phase = 'functional', ports, signal,
  stepTimeoutMs = 120000, shutdownTimeoutMs = 5000, totalTimeoutMs = 3600000,
  migrationDestinations = {}, persist = false
} = {}) {
  const snapshot = loadSnapshot(root);
  const assessment = await assessMysqlV1Campaign({ root, runIds, phase, ports, migrationDestinations });
  assertDirectoryCustody(snapshot.directories);
  if (!assessment.ready || assessment.inputSha256 !== snapshotDigest(snapshot)) {
    throw new CampaignExecutionError('preflight', 'Approved, current campaign prerequisites are required.');
  }
  for (const [value, maximum] of [
    [stepTimeoutMs, 600000], [shutdownTimeoutMs, 30000], [totalTimeoutMs, 7200000]
  ]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new CampaignExecutionError('limits', 'Execution deadlines must be positive bounded integers.');
    }
  }
  if (typeof persist !== 'boolean') {
    throw new CampaignExecutionError('persistence', 'Candidate persistence must be explicitly true or false.');
  }
  const plans = assessment.selectedRunIds.map((id) => prepareRun(
    snapshot, snapshot.campaign.runs.find((row) => row.runId === id), ports, migrationDestinations));
  if (plans.reduce((sum, plan) => sum + plan.row.repetitions * plan.procedures.length, 0) > 4096) {
    throw new CampaignExecutionError('limits', 'The selected campaign exceeds its bounded step count.');
  }
  for (const plan of plans) plan.verify = await resolveVerifier(plan.definition.observationKind, ports);
  throwIfAborted(signal);
  assertFresh(snapshot);
  const attemptId = randomUUID();
  const releaseLock = acquireLock(snapshot, attemptId);
  const deadline = performance.now() + totalTimeoutMs;
  let terminationUnconfirmed = false;
  try {
    const campaign = structuredClone(snapshot.campaign);
    for (const plan of plans) {
      const row = campaign.runs.find((value) => value.runId === plan.row.runId);
      row.procedureIds = plan.procedures.map(({ procedure }) => procedure.procedureId);
      row.procedureResults = [];
      row.evidence = [];
      for (let repetition = 1; repetition <= row.repetitions; repetition++) {
        const repetitionStartedAtUtc = new Date().toISOString();
        for (const step of plan.procedures) {
          throwIfAborted(signal);
          assertFresh(snapshot);
          const budget = Math.min(stepTimeoutMs, deadline - performance.now());
          if (budget <= 0) throw new CampaignExecutionError('timeout', 'Campaign deadline expired.');
          const request = createRequest(
            snapshot, plan, step, attemptId, repetition, repetitionStartedAtUtc);
          const result = await invokeBounded(
            step.port.invoke, request, signal, budget, shutdownTimeoutMs,
            () => assertDirectoryCustody(snapshot.directories));
          assertDirectoryCustody(snapshot.directories);
          const receipt = validateReceipt(snapshot, request, step.procedure, result);
          if (request.measurement && ['migration', 'logs'].includes(plan.definition.observationKind)) {
            const remaining = Math.min(stepTimeoutMs, deadline - performance.now());
            if (remaining <= 0) throw new CampaignExecutionError('timeout', 'Campaign deadline expired.');
            const verified = await verifyPrivateBundle(snapshot, plan, request, receipt, result,
              signal, remaining, shutdownTimeoutMs);
            if (row.backupMigrationCase !== null) {
              row.backupMigrationCase.observation = verified.observation;
            }
          }
          recordStep(row, receipt, result.receipt);
          if (request.measurement && row.connectorCase !== null) {
            row.connectorCase.observation = receipt.connectorObservation;
          }
        }
      }
      row.verdict = 'pass';
      row.blockedReason = '';
      row.observed = `All required assertions passed in ${row.repetitions} bound repetitions.`;
      if (plan.verify) row.observed += ' The independently bound offline verifier passed.';
    }
    throwIfAborted(signal);
    assertFresh(snapshot);
    validateCandidate(snapshot, campaign);
    if (performance.now() >= deadline) {
      throw new CampaignExecutionError('timeout', 'Campaign deadline expired before candidate creation.');
    }
    const candidatePath = persist ? persistCandidate(snapshot, attemptId, campaign, signal) : null;
    return { status: 'candidate', attemptId, campaign, candidatePath };
  } catch (error) {
    terminationUnconfirmed = error instanceof CampaignExecutionError &&
      error.code === 'termination-unconfirmed';
    throw error;
  } finally {
    // An uncooperative port may still own hardware. A later run must not overlap it.
    if (!terminationUnconfirmed) releaseLock();
  }
}

export async function admitMysqlV1InstallProcedure(request, { root = DEFAULT_ROOT } = {}) {
  let input;
  try {
    const binding = request?.binding;
    input = {
      runId: binding?.runId,
      procedureId: binding?.procedureId,
      procedurePurpose: binding?.procedurePurpose,
      attemptId: binding?.attemptId,
      repetition: binding?.repetition,
      startedAtUtc: binding?.startedAtUtc,
      operationStartedAtUtc: request?.operationStartedAtUtc
    };
  } catch {
    throw new CampaignExecutionError('install-binding', 'Install request fields could not be read.');
  }
  const { runId } = input;
  const snapshot = loadSnapshot(root);
  const row = Array.isArray(snapshot.campaign?.runs)
    ? snapshot.campaign.runs.find((value) => typeof runId === 'string' && value?.runId === runId)
    : undefined;
  if (!row) {
    throw new CampaignExecutionError('preflight', 'Install requires a canonical campaign run.');
  }
  const phase = row.scenarioId === 'logging-pii-audit' ? 'logging' : 'functional';
  const assessment = await assessMysqlV1Campaign({ root, runIds: [runId], phase });
  assertDirectoryCustody(snapshot.directories);
  if (!assessment.contractReady) {
    throw new CampaignExecutionError('preflight', 'Install requires current approved campaign contracts.');
  }
  const procedure = snapshot.campaign.procedures.find((value) =>
    value.procedureId === input.procedureId &&
    value.purpose === input.procedurePurpose);
  const purpose = procedure?.purpose;
  const policy = snapshot.acceptance.requiredProcedurePurposesByScenario[row.scenarioId];
  if (procedure === undefined || !['install-production-hap', 'install-test-hap'].includes(purpose) ||
    !policy.allOf.includes(purpose) || procedure.approved !== true ||
    typeof input.attemptId !== 'string' || !/^[0-9a-f-]{36}$/.test(input.attemptId) ||
    !Number.isSafeInteger(input.repetition) || input.repetition < 1 ||
    input.repetition > row.repetitions ||
    typeof input.startedAtUtc !== 'string' || typeof input.operationStartedAtUtc !== 'string') {
    throw new CampaignExecutionError('install-binding', 'Only the bound approved install purpose is allowed.');
  }
  let started;
  let repetitionStarted;
  try {
    repetitionStarted = evidenceTimestamp(input.startedAtUtc, 'install.repetitionStart');
    started = evidenceTimestamp(input.operationStartedAtUtc, 'install.operationStart');
  } catch {
    throw new CampaignExecutionError('install-binding', 'Install request differs from the approved invocation.');
  }
  const expected = createRequest(snapshot,
    { row, definition: INVENTORY.find((entry) => entry.scenarioId === row.scenarioId) },
    { procedure }, input.attemptId, input.repetition, input.startedAtUtc);
  const observedStart = input.operationStartedAtUtc;
  const admittedRequest = deepFreeze({ ...expected, operationStartedAtUtc: observedStart });
  let matches;
  try {
    matches = isDeepStrictEqual(admittedRequest, request);
  } catch {
    throw new CampaignExecutionError('install-binding', 'Install request fields could not be verified.');
  }
  if (!matches ||
    started > Date.now() || started < repetitionStarted ||
    assessment.inputSha256 !== snapshotDigest(snapshot)) {
    throw new CampaignExecutionError('install-binding', 'Install request differs from the approved invocation.');
  }
  return {
    root: snapshot.root,
    procedure: structuredClone(procedure),
    artifact: structuredClone(snapshot.campaign.artifacts[purpose === 'install-test-hap' ? 'testHap' : 'hap']),
    deviceApproval: expected.deviceApproval,
    request: admittedRequest,
    revalidateCustody: () => assertDirectoryCustody(snapshot.directories)
  };
}

async function resolveVerifier(kind, ports) {
  if (!['migration', 'logs'].includes(kind)) return null;
  const injected = kind === 'migration' ? ports.verifyMigration : ports.auditLogs;
  if (injected !== undefined) {
    if (typeof injected !== 'function') {
      throw new CampaignExecutionError('verifier', 'A named offline verifier function is required.');
    }
    return injected;
  }
  try {
    return kind === 'migration'
      ? (await import('./verify-mysql-v1-migration.mjs')).verifyMysqlV1Migration
      : (await import('./audit-mysql-v1-logs.mjs')).auditMysqlV1Logs;
  } catch {
    throw new CampaignExecutionError('verifier-unavailable',
      'The named offline verifier must be installed before any campaign operation.');
  }
}

async function verifyPrivateBundle(snapshot, plan, request, receipt, result,
  signal, timeoutMs, shutdownTimeoutMs) {
  requireKeys(result.privateBundle, ['inputRoot', 'manifestPath']);
  const { inputRoot, manifestPath } = result.privateBundle;
  if (typeof inputRoot !== 'string' || !isAbsolute(inputRoot) || /^[/\\]{2}/.test(inputRoot) ||
    typeof manifestPath !== 'string' || manifestPath.length === 0) {
    throw new CampaignExecutionError('private-bundle', 'Verifier inputs must use an explicit local private bundle.');
  }
  const fromRepository = relative(snapshot.root, resolve(inputRoot));
  if (fromRepository === '' || (!isAbsolute(fromRepository) && fromRepository !== '..' &&
    !fromRepository.startsWith('../') && !fromRepository.startsWith('..\\'))) {
    throw new CampaignExecutionError('private-bundle', 'Raw verifier bundles must stay outside the repository.');
  }
  const expectedBinding = deepFreeze({
    ...request.binding, finishedAtUtc: receipt.binding.finishedAtUtc
  });
  const verified = await invokeBounded(plan.verify,
    deepFreeze({ inputRoot, manifestPath, expectedBinding }), signal, timeoutMs, shutdownTimeoutMs,
    () => assertDirectoryCustody(snapshot.directories));
  requireKeys(verified, ['passed', 'violations', 'binding', 'observation', 'summary']);
  if (verified.passed !== true || !Array.isArray(verified.violations) || verified.violations.length !== 0 ||
    !isDeepStrictEqual(verified.binding, expectedBinding)) {
    throw new CampaignExecutionError('verification-failed',
      'The offline verifier did not independently confirm the complete bound capture.');
  }
  if (plan.definition.observationKind === 'migration') {
    if (!isDeepStrictEqual(verified.observation, snapshot.acceptance.backupMigrationExpected)) {
      throw new CampaignExecutionError('verification-failed', 'Migration differs from the acceptance contract.');
    }
  } else if (verified.observation !== null) {
    throw new CampaignExecutionError('verification-failed', 'Log auditing must not emit data observations.');
  }
  return verified;
}

function prepareRun(snapshot, row, ports, migrationDestinations) {
  const definition = INVENTORY.find((entry) => entry.scenarioId === row.scenarioId);
  const policy = snapshot.acceptance.requiredProcedurePurposesByScenario[row.scenarioId];
  if (!ports || typeof ports !== 'object' || !definition || !policy) {
    throw new CampaignExecutionError('ports', 'Reviewed procedure-bound runner ports are required.');
  }
  const alternatives = policy.oneOf.filter((purpose) => ports[PURPOSE_PORTS[purpose]] !== undefined);
  if (policy.oneOf.length > 0 && alternatives.length !== 1) {
    throw new CampaignExecutionError('ports', 'Select exactly one approved alternative procedure.');
  }
  const procedures = [...policy.allOf, ...alternatives].map((purpose) => {
    const port = ports[PURPOSE_PORTS[purpose]];
    const procedure = snapshot.campaign.procedures.find((value) =>
      value.procedureId === port?.procedureId && value.purpose === purpose);
    if (!procedure || procedure.approved !== true || typeof port.invoke !== 'function' ||
      port.commandSha256 !== digest(procedure.command)) {
      throw new CampaignExecutionError('ports',
        'Each runner port must bind its exact approved procedure and command digest.');
    }
    return { procedure, port };
  });
  if (row.procedureIds.length > 0 &&
    !isDeepStrictEqual(row.procedureIds, procedures.map(({ procedure }) => procedure.procedureId))) {
    throw new CampaignExecutionError('procedure-selection', 'Approved row procedure selection differs.');
  }
  let destinationDeviceFixture = null;
  if (definition.observationKind === 'migration') {
    destinationDeviceFixture = migrationDestinations[row.runId];
    if (destinationDeviceFixture === row.deviceFixture ||
      !snapshot.campaign.devices.some((device) => device.fixtureId === destinationDeviceFixture &&
        device.approved === true && device.attestation !== null)) {
      throw new CampaignExecutionError('migration-destination',
        'Migration requires a distinct approved attested destination before execution.');
    }
  }
  return { row, definition, procedures, destinationDeviceFixture };
}

function createRequest(snapshot, plan, step, attemptId, repetition, repetitionStartedAtUtc) {
  const { campaign } = snapshot;
  const { row, definition } = plan;
  const purpose = step.procedure.purpose;
  const measurement = ['run-device-tests', 'capture-logs', 'restore-backup', 'migrate-device']
    .includes(purpose);
  const binding = {
    campaignId: campaign.campaignId,
    runId: row.runId,
    scenarioId: row.scenarioId,
    deviceFixture: row.deviceFixture,
    sourceCommit: campaign.gitCommit,
    sourceFingerprint: campaign.sourceFingerprint,
    productionHapSha256: campaign.artifacts.hap.sha256,
    testHapSha256: campaign.artifacts.testHap.sha256,
    attemptId, repetition,
    procedureId: step.procedure.procedureId,
    procedurePurpose: purpose,
    startedAtUtc: repetitionStartedAtUtc
  };
  if (definition.observationKind === 'migration' && measurement) {
    binding.destinationDeviceFixture = plan.destinationDeviceFixture;
    binding.backupProcedureId = plan.procedures.find(({ procedure }) =>
      procedure.purpose === 'create-backup').procedure.procedureId;
  }
  return deepFreeze({
    binding,
    sourceCaseId: row.sourceCaseId,
    serverFixture: row.serverFixture,
    inputSha256: snapshotDigest(snapshot),
    operationStartedAtUtc: new Date().toISOString(),
    procedureCommandSha256: digest(step.procedure.command),
    deviceApproval: approvedDeviceSelector(snapshot, row.deviceFixture),
    artifactIdentity: {
      harSha256: campaign.artifacts.har.sha256,
      productionHapSha256: campaign.artifacts.hap.sha256,
      testHapSha256: campaign.artifacts.testHap.sha256
    },
    measurement,
    assertionIds: measurement ? [...definition.assertionIds] : [],
    observationKind: definition.observationKind,
    expectedOutcome: row.connectorCase?.expectedOutcome ?? null,
    sslMode: row.connectorCase?.sslMode ?? null
  });
}

function approvedDeviceSelector(snapshot, fixtureId) {
  const device = snapshot.campaign.devices.find((value) => value.fixtureId === fixtureId);
  if (device?.approved !== true || !device.attestation) {
    throw new CampaignExecutionError('device-target-binding', 'A reviewed fixture selector approval is required.');
  }
  const bytes = safeRead(snapshot.root, `${EVIDENCE}/${device.attestation.path}`,
    MAX_FILE_BYTES, snapshot.directories);
  if (digest(bytes) !== device.attestation.sha256) {
    throw new CampaignExecutionError('device-target-binding', 'Reviewed fixture selector evidence changed.');
  }
  let approval;
  try {
    approval = mysqlV1DeviceSelectorApproval(DECODER.decode(bytes), device);
  } catch {
    throw new CampaignExecutionError('device-target-binding', 'Reviewed fixture selector approval is invalid.');
  }
  return {
    kind: 'hdc-selector-tool-sha256-v2',
    fixtureId: device.fixtureId,
    attestationSha256: device.attestation.sha256,
    targetSha256: approval.hdcTargetSha256,
    toolSha256: approval.hdcToolSha256,
    physicalDeviceIdentityVerified: false
  };
}

function validateReceipt(snapshot, request, procedure, result) {
  requireKeys(result, ['receipt'], ['privateBundle']);
  if (Object.hasOwn(result, 'privateBundle') &&
    (!request.measurement || !['migration', 'logs'].includes(request.observationKind))) {
    throw new CampaignExecutionError('private-bundle', 'Only capture verification can supply a private bundle.');
  }
  requireKeys(result.receipt, ['path', 'sha256']);
  if (!/^[0-9a-f]{64}$/.test(result.receipt.sha256) ||
    typeof result.receipt.path !== 'string' ||
    !result.receipt.path.replaceAll('\\', '/').startsWith('artifacts/')) {
    throw new CampaignExecutionError('receipt', 'A contained receipt with a SHA-256 digest is required.');
  }
  const bytes = safeRead(snapshot.root, `${EVIDENCE}/${result.receipt.path}`,
    MAX_RECEIPT_BYTES, snapshot.directories);
  if (digest(bytes) !== result.receipt.sha256) {
    throw new CampaignExecutionError('receipt-digest', 'Receipt digest differs from captured bytes.');
  }
  let receipt;
  try {
    receipt = parseJsonDocument(DECODER.decode(bytes), 'receipt');
  } catch {
    throw new CampaignExecutionError('receipt', 'Receipt must be bounded UTF-8 JSON.');
  }
  requireKeys(receipt, ['schemaVersion', 'binding', 'sourceCaseId', 'serverFixture', 'inputSha256',
    'procedureCommandSha256', 'artifactIdentity', 'evidenceKind', 'observedExitCode',
    'assertions', 'connectorObservation', 'procedureWindow', 'deviceApproval']);
  requireKeys(receipt.binding, [...Object.keys(request.binding), 'finishedAtUtc']);
  requireKeys(receipt.procedureWindow, ['startedAtUtc', 'finishedAtUtc']);
  const finished = Date.parse(receipt.binding.finishedAtUtc);
  if (!Number.isFinite(finished) ||
    new Date(finished).toISOString() !== receipt.binding.finishedAtUtc ||
    finished < Date.parse(request.operationStartedAtUtc) || finished > Date.now() ||
    receipt.procedureWindow.startedAtUtc !== request.operationStartedAtUtc ||
    receipt.procedureWindow.finishedAtUtc !== receipt.binding.finishedAtUtc) {
    throw new CampaignExecutionError('receipt-time', 'Receipt timestamps fall outside this invocation.');
  }
  if (receipt.schemaVersion !== 1 ||
    !isDeepStrictEqual(receipt.binding, { ...request.binding, finishedAtUtc: receipt.binding.finishedAtUtc }) ||
    ['sourceCaseId', 'serverFixture', 'inputSha256', 'procedureCommandSha256', 'artifactIdentity', 'deviceApproval']
      .some((key) => !isDeepStrictEqual(receipt[key], request[key]))) {
    throw new CampaignExecutionError('receipt-binding',
      'Receipt must match the fresh invocation, case, fixtures, procedure, source and artifacts.');
  }
  if (receipt.observedExitCode !== procedure.expectedExitCode) {
    throw new CampaignExecutionError('procedure-failed', 'Procedure did not reach its approved exit state.');
  }
  if (receipt.evidenceKind !== (request.measurement ? 'physical-scenario' : 'procedure')) {
    throw new CampaignExecutionError('receipt-kind', 'Deterministic tests are not physical campaign evidence.');
  }
  if (!Array.isArray(receipt.assertions) || receipt.assertions.length !== request.assertionIds.length) {
    throw new CampaignExecutionError('assertions', 'Scenario requires every declared assertion.');
  }
  const seen = new Set();
  for (const assertion of receipt.assertions) {
    requireKeys(assertion, ['id', 'passed']);
    if (!request.assertionIds.includes(assertion.id) || seen.has(assertion.id) || assertion.passed !== true) {
      throw new CampaignExecutionError('assertions',
        'Missing, duplicate, unknown, skipped or failed scenario assertions cannot pass.');
    }
    seen.add(assertion.id);
  }
  if (request.measurement && request.observationKind === 'connector') {
    if (receipt.connectorObservation?.result !== request.expectedOutcome) {
      throw new CampaignExecutionError('scenario-failed', 'Connector outcome differs from its immutable case.');
    }
    const observed = Date.parse(receipt.connectorObservation.observedAtUtc);
    if (!Number.isFinite(observed) ||
      new Date(observed).toISOString() !== receipt.connectorObservation.observedAtUtc ||
      observed < Date.parse(request.operationStartedAtUtc) || observed > finished) {
      throw new CampaignExecutionError('observation-time',
        'Connector observations must belong to the current procedure interval.');
    }
  } else if (receipt.connectorObservation !== null) {
    throw new CampaignExecutionError('receipt', 'This step must not supply a connector observation.');
  }
  return receipt;
}

function recordStep(row, receipt, ref) {
  const { binding } = receipt;
  const previous = row.procedureResults.find((value) => value.procedureId === binding.procedureId);
  if (previous) {
    previous.finishedAtUtc = binding.finishedAtUtc;
  } else {
    row.procedureResults.push({
      procedureId: binding.procedureId,
      observedExitCode: receipt.observedExitCode,
      startedAtUtc: receipt.procedureWindow.startedAtUtc,
      finishedAtUtc: binding.finishedAtUtc
    });
  }
  if (row.evidence.some((value) => value.path === ref.path)) {
    throw new CampaignExecutionError('receipt-reuse', 'Every step requires its own immutable receipt.');
  }
  row.evidence.push(structuredClone(ref));
}

async function invokeBounded(invoke, request, signal, timeoutMs, shutdownTimeoutMs, revalidateCustody) {
  const controller = new AbortController();
  let abort;
  const interrupted = new Promise((resolveAbort) => { abort = resolveAbort; });
  const cancel = () => {
    controller.abort();
    abort({ interrupted: true });
  };
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  const operation = Promise.resolve().then(() => {
    throwIfAborted(signal);
    revalidateCustody();
    return invoke(request, { signal: controller.signal, revalidateCustody });
  }).then((value) => ({ value }), (error) => ({
    failed: true,
    terminationUnconfirmed: error instanceof CampaignExecutionError && error.code === 'termination-unconfirmed',
    custodyChanged: error instanceof CampaignExecutionError && error.code === 'directory-custody'
  }));
  try {
    const outcome = await Promise.race([operation, interrupted]);
    if (outcome.interrupted || signal?.aborted || controller.signal.aborted) {
      cancel();
      let drainTimer;
      const drained = await Promise.race([operation,
        new Promise((resolveDrain) => {
          drainTimer = setTimeout(() => resolveDrain(null), shutdownTimeoutMs);
        })]);
      clearTimeout(drainTimer);
      if (drained === null || drained.terminationUnconfirmed) {
        throw new CampaignExecutionError('termination-unconfirmed',
          'Runner did not settle after cancellation; the execution lock is retained.');
      }
      throw new CampaignExecutionError(signal?.aborted ? 'cancelled' : 'timeout',
        'Runner settled after cancellation; no candidate was produced.');
    }
    if (outcome.terminationUnconfirmed) {
      throw new CampaignExecutionError('termination-unconfirmed',
        'Runner cannot confirm remote termination; the execution lock is retained.');
    }
    if (outcome.custodyChanged) {
      throw new CampaignExecutionError('directory-custody',
        'Campaign directory custody changed during the operation; no output was accepted.');
    }
    if (outcome.failed) {
      throw new CampaignExecutionError('procedure-failed', 'Runner failed; private diagnostics were not copied.');
    }
    return outcome.value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new CampaignExecutionError('cancelled', 'Campaign execution was cancelled.');
}

function assertFresh(snapshot) {
  assertDirectoryCustody(snapshot.directories);
  for (const [path, expected] of snapshot.files) {
    if (digest(safeRead(snapshot.root, path, MAX_FILE_BYTES, snapshot.directories)) !== expected) {
      throw new CampaignExecutionError('stale-input', 'Campaign inputs changed; repeat preflight.');
    }
  }
  if (computeProductionSourceFingerprint(snapshot.root) !== snapshot.campaign.sourceFingerprint) {
    throw new CampaignExecutionError('stale-source', 'Production source changed; repeat the approved freeze.');
  }
  assertDirectoryCustody(snapshot.directories);
}

function acquireLock(snapshot, attemptId) {
  safePath(snapshot.root, EVIDENCE, snapshot.directories);
  const path = `${EVIDENCE}/.campaign-execution.lock`;
  const contents = `${attemptId}\n${snapshotDigest(snapshot)}\n`;
  let fd;
  try {
    fd = openSync(join(snapshot.root, path), 'wx', 0o600);
  } catch {
    throw new CampaignExecutionError('execution-lock', 'Campaign execution lock is unavailable.');
  }
  let owned;
  try {
    try {
      owned = fstatSync(fd, { bigint: true });
      safePath(snapshot.root, EVIDENCE, snapshot.directories);
      writeFileSync(fd, contents);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (owned !== undefined) {
      try {
        removeOwnedFile(snapshot.root, path, owned, snapshot.directories);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
    }
    throw error;
  }
  return () => {
    const current = lstatSync(safePath(snapshot.root, path, snapshot.directories), { bigint: true });
    if (current.dev !== owned.dev || current.ino !== owned.ino) {
      throw new CampaignExecutionError('execution-lock', 'Execution lock file identity changed; it was not removed.');
    }
    if (digest(safeRead(snapshot.root, path, 1024, snapshot.directories)) !== digest(contents)) {
      throw new CampaignExecutionError('execution-lock', 'Execution lock ownership changed; it was not removed.');
    }
    unlinkSync(safePath(snapshot.root, path, snapshot.directories));
  };
}

function validateCandidate(snapshot, campaign) {
  assertDirectoryCustody(snapshot.directories);
  for (const ref of artifactReferences(campaign)) {
    const bytes = safeRead(snapshot.root, `${EVIDENCE}/${ref.path}`, MAX_FILE_BYTES, snapshot.directories);
    if (digest(bytes) !== ref.sha256) {
      throw new CampaignExecutionError('receipt-digest', 'Evidence changed after capture.');
    }
  }
  const violations = mysqlV1EvidenceViolations(campaign, snapshot.evidenceRoot,
    { expectedCampaignSourceFingerprint: snapshot.campaign.sourceFingerprint });
  if (violations.length !== 0) {
    throw new CampaignExecutionError('invalid-evidence',
      'Candidate evidence failed the canonical shape, provenance, or privacy checks.');
  }
  assertDirectoryCustody(snapshot.directories);
}

function persistCandidate(snapshot, attemptId, campaign, signal) {
  safePath(snapshot.root, EVIDENCE, snapshot.directories);
  const directory = `${EVIDENCE}/candidates`;
  if (!existsSync(join(snapshot.root, directory))) {
    mkdirSync(join(snapshot.root, directory));
  }
  if (!lstatSync(safePath(snapshot.root, directory, snapshot.directories)).isDirectory()) {
    throw new CampaignExecutionError('unsafe-path', 'Candidate output requires a regular directory.');
  }
  const target = `${directory}/${attemptId}.json`;
  const temporary = `${directory}/.${attemptId}.tmp`;
  if (existsSync(join(snapshot.root, target))) {
    throw new CampaignExecutionError('candidate-exists', 'An existing candidate must not be overwritten.');
  }
  const bytes = Buffer.from(`${JSON.stringify(campaign, null, 2)}\n`);
  if (bytes.length > MAX_FILE_BYTES) {
    throw new CampaignExecutionError('limits', 'Candidate exceeds the bounded document size.');
  }
  const fd = openSync(join(snapshot.root, temporary), 'wx', 0o600);
  const owned = fstatSync(fd, { bigint: true });
  let linked = false;
  let complete = false;
  try {
    try {
      safePath(snapshot.root, directory, snapshot.directories);
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    throwIfAborted(signal);
    assertFresh(snapshot);
    validateCandidate(snapshot, campaign);
    safePath(snapshot.root, directory, snapshot.directories);
    // link is atomic and exclusive, unlike rename which can replace an existing attempt.
    try {
      linkSync(safePath(snapshot.root, temporary, snapshot.directories), join(snapshot.root, target));
      linked = true;
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new CampaignExecutionError('candidate-exists', 'An existing candidate must not be overwritten.');
      }
      throw new CampaignExecutionError('candidate-write', 'Exclusive candidate publication failed.');
    }
    unlinkSync(safePath(snapshot.root, temporary, snapshot.directories));
    if (digest(safeRead(snapshot.root, target, MAX_FILE_BYTES, snapshot.directories)) !== digest(bytes)) {
      throw new CampaignExecutionError('candidate-write', 'Persisted candidate differs from validated bytes.');
    }
    complete = true;
    return target;
  } finally {
    if (existsSync(join(snapshot.root, temporary))) {
      removeOwnedFile(snapshot.root, temporary, owned, snapshot.directories);
    }
    if (linked && !complete) removeOwnedFile(snapshot.root, target, owned, snapshot.directories);
  }
}

function removeOwnedFile(root, path, owned, directories) {
  const absolute = safePath(root, path, directories);
  const current = lstatSync(absolute, { bigint: true });
  if (current.ino !== owned.ino || current.dev !== owned.dev || !current.isFile()) {
    throw new CampaignExecutionError('cleanup-ownership', 'Output ownership changed; cleanup was refused.');
  }
  unlinkSync(safePath(root, path, directories));
}

function snapshotDigest(snapshot) {
  return digest([...snapshot.files].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([path, hash]) => `${path}\0${hash}\n`).join(''));
}

function requireKeys(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) {
    throw new CampaignExecutionError('result-shape', 'Structured receipt fields are missing or unexpected.');
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function labReadyView(campaign) {
  const value = structuredClone(campaign);
  value.status = 'blocked';
  value.gitCommit = '0'.repeat(40);
  value.buildMode = 'pending';
  value.sourceFingerprint = '0'.repeat(64);
  value.artifacts = null;
  value.signedRuns = [];
  value.publicationRuns = [];
  for (const row of value.runs ?? []) {
    row.verdict = 'blocked';
    row.blockedReason = 'Execution admission only; no observations.';
    row.procedureResults = [];
    row.evidence = [];
    if (row.connectorCase) row.connectorCase.observation = null;
    if (row.backupMigrationCase) row.backupMigrationCase.observation = null;
  }
  return value;
}

function loadSnapshot(root) {
  const canonicalRoot = resolve(root);
  const directories = new Map();
  const files = new Map();
  const documents = INPUTS.map((path) => {
    const bytes = safeRead(canonicalRoot, path, MAX_FILE_BYTES, directories);
    files.set(path, digest(bytes));
    return parseJsonDocument(DECODER.decode(bytes), 'campaign input');
  });
  const [campaign, acceptance, requiredCases, storage] = documents;
  for (const ref of artifactReferences(campaign)) {
    const normalized = ref.path.replaceAll('\\', '/');
    if (!normalized.startsWith('artifacts/')) {
      throw new CampaignExecutionError('unsafe-artifact', 'Evidence must stay in the artifact root.');
    }
    const path = `${EVIDENCE}/${normalized}`;
    const bytes = safeRead(canonicalRoot, path, MAX_FILE_BYTES, directories);
    files.set(path, digest(bytes));
  }
  const candidates = `${EVIDENCE}/candidates`;
  let candidatesExist = true;
  try {
    lstatSync(join(canonicalRoot, candidates), { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new CampaignExecutionError('directory-custody', 'Candidate directory custody is unavailable.');
    }
    candidatesExist = false;
  }
  if (candidatesExist) {
    pinDirectory(safePath(canonicalRoot, candidates, directories), directories);
  }
  assertDirectoryCustody(directories);
  return {
    root: canonicalRoot,
    evidenceRoot: join(canonicalRoot, EVIDENCE),
    campaign, acceptance, requiredCases, storage, files, directories
  };
}

function artifactReferences(value) {
  if (value === null || typeof value !== 'object') return [];
  if (!Array.isArray(value) && typeof value.path === 'string' && typeof value.sha256 === 'string') {
    return [value];
  }
  return Object.values(value).flatMap(artifactReferences);
}

function safeRead(root, path, maxBytes = MAX_FILE_BYTES, directories = new Map()) {
  const absolute = safePath(root, path, directories);
  const before = lstatSync(absolute, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maxBytes)) {
    throw new CampaignExecutionError('unsafe-file', 'Input must be a bounded, unlinked regular file.');
  }
  const fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink !== 1n ||
      !opened.isFile() || opened.size !== before.size || opened.size > BigInt(maxBytes) ||
      opened.mtimeNs !== before.mtimeNs) {
      throw new CampaignExecutionError('changed-file', 'Input changed during its safety check.');
    }
    const byteLength = Number(opened.size);
    const buffer = Buffer.alloc(byteLength + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    const after = fstatSync(fd, { bigint: true });
    const current = lstatSync(safePath(root, path, directories), { bigint: true });
    if (length !== byteLength || after.size !== opened.size || after.nlink !== 1n ||
      after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs ||
      current.ino !== opened.ino || current.dev !== opened.dev || current.nlink !== 1n) {
      throw new CampaignExecutionError('changed-file', 'Input changed while being read.');
    }
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function safePath(root, path, directories = new Map()) {
  const segments = typeof path === 'string' ? path.split(/[\\/]/) : [];
  if (segments.length === 0 || isAbsolute(path) || win32.isAbsolute(path) ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..' ||
      /[:\u0000-\u001f]/.test(segment))) {
    throw new CampaignExecutionError('unsafe-path', 'Input path must be a contained relative path.');
  }
  const ancestors = [];
  for (let current = root; ; current = dirname(current)) {
    ancestors.push(current);
    if (dirname(current) === current) break;
  }
  for (const directory of ancestors.reverse()) pinDirectory(directory, directories);
  if (relative(root, realpathSync(root)) !== '') {
    throw new CampaignExecutionError('unsafe-root', 'Repository root must not have linked ancestors.');
  }
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    if (index < segments.length - 1 || directories.has(current)) {
      pinDirectory(current, directories);
      continue;
    }
    const metadata = lstatSync(current, { bigint: true });
    if (metadata.isSymbolicLink()) {
      throw new CampaignExecutionError('unsafe-path', 'Input path must not contain links.');
    }
    if (metadata.isDirectory()) pinDirectory(current, directories);
  }
  const canonical = realpathSync(current);
  const child = relative(root, canonical);
  if (child === '' || child === '..' || child.startsWith(`..\\`) ||
    child.startsWith('../') || isAbsolute(child)) {
    throw new CampaignExecutionError('unsafe-path', 'Input escapes the repository root.');
  }
  return current;
}

function pinDirectory(path, directories) {
  let metadata;
  try {
    metadata = lstatSync(path, { bigint: true });
  } catch (error) {
    throw new CampaignExecutionError(directories.has(path) ? 'directory-custody' : error?.code ?? 'directory-custody',
      'Campaign directory custody is unavailable; no path was followed or removed.');
  }
  const expected = directories.get(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory() ||
    (expected !== undefined && (metadata.dev !== expected.dev || metadata.ino !== expected.ino))) {
    throw new CampaignExecutionError('directory-custody',
      'Campaign directory custody changed; the replacement tree was not accepted.');
  }
  if (expected === undefined) directories.set(path, { dev: metadata.dev, ino: metadata.ino });
}

function assertDirectoryCustody(directories) {
  for (const path of directories.keys()) pinDirectory(path, directories);
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function main(args) {
  try {
    if (args.length === 1 && args[0] === '--list-scenarios') {
      console.log(JSON.stringify(campaignScenarioInventory(), null, 2));
      return;
    }
    const options = {};
    let preflight = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (arg === '--preflight' && !preflight) {
        preflight = true;
      } else if (['--root', '--phase', '--run-id'].includes(arg) &&
        typeof args[index + 1] === 'string' && !args[index + 1].startsWith('--')) {
        const value = args[++index];
        if (arg === '--run-id') {
          (options.runIds ??= []).push(value);
        } else {
          const key = arg.slice(2);
          if (Object.hasOwn(options, key)) throw new Error('duplicate argument');
          options[key] = value;
        }
      } else {
        throw new CampaignExecutionError('arguments',
          'Use --preflight [--root PATH] [--phase functional|logging] [--run-id ID], or --list-scenarios.');
      }
    }
    const assessment = await assessMysqlV1Campaign(options);
    console.log(JSON.stringify(assessment, null, 2));
    if (!assessment.ready) process.exitCode = 1;
  } catch (error) {
    const code = error instanceof CampaignExecutionError ? error.code : 'invalid-input';
    console.log(JSON.stringify({ ready: false, code,
      message: 'Campaign preflight refused; no operation or evidence write was performed.' }));
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
