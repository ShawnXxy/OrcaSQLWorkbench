#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  evidenceArray, evidenceCheck, evidenceCount, evidenceDigest, evidenceEqual, evidenceId,
  evidenceObject, evidenceRelativePath, evidenceText, evidenceTimeInBinding,
  readMysqlV1VerificationContract, runMysqlV1VerifierCli, verifyMysqlV1OfflineInput
} from './mysql-v1-evidence-input.mjs';

const PRIVATE_ROOT = 'file://<files>/sql-editor-private';
const PRIVATE_FIELDS = ['workspaceDrafts', 'queryHistory', 'documentUriBindings'];
const RUNTIME_FIELDS = ['results', 'sessions', 'transactions'];
const FROZEN_EXPECTATIONS = Object.freeze({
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
const REQUIRED_PROFILE_FIELDS = [
  'id', 'name', 'host', 'port', 'user', 'kind', 'ssl', 'lastUsed', 'glyph', 'driverId', 'schema'
];
const OPTIONAL_PROFILE_FIELDS = [
  'autocommit', 'connectTimeoutMs', 'caCertPath', 'clientCertPath', 'clientKeyPath',
  'tlsVersions', 'cipherSuites'
];
const SETTINGS_FIELDS = [
  'version', 'historyEnabled', 'historyMaxAgeDays', 'historyMaxEntries', 'historyMaxBytesMiB',
  'keywordCase', 'lowerPaneMode', 'lowerPaneHeight', 'narrowPrimaryPane', 'editorTheme',
  'tabKeyBehavior', 'readOnly', 'paneOrientation', 'besidePaneWidth'
];
const SNAPSHOT_FIELDS = [
  'schemaVersion', 'kind', 'binding', 'phase', 'deviceFixture', 'observedAtUtc',
  'backupArtifactSha256', 'profiles', 'settings', 'passwordProbes', 'privateState', 'runtimeState'
];

export function verifyMysqlV1Migration(options) {
  return verifyMysqlV1OfflineInput(options, 'backup-restore-migration', verifyObservations);
}

function verifyObservations(input, manifest, binding) {
  evidenceObject(manifest, [
    'schemaVersion', 'kind', 'binding', 'backupArtifact', 'sourceBefore',
    'destinationBefore', 'backup', 'destinationAfter'
  ], 'manifest');
  evidenceCheck(manifest.schemaVersion === 1 && manifest.kind === 'mysql-v1-migration-capture',
    'manifest: unsupported migration observation format');
  const acceptance = readMysqlV1VerificationContract('acceptance');
  evidenceCheck(acceptance.schemaVersion === 1 && acceptance.engine === 'mysql',
    'contract: unsupported MySQL acceptance contract');
  evidenceEqual(acceptance.backupMigrationExpected, FROZEN_EXPECTATIONS,
    'contract.backupMigrationExpected');
  const backupConfig = readMysqlV1VerificationContract('backup-exclusion');
  evidenceCheck(backupConfig.allowToBackupRestore === true &&
    Array.isArray(backupConfig.excludes) &&
    backupConfig.excludes.some((entry) => entry?.path === PRIVATE_ROOT),
  'contract: private editor backup exclusion is not enabled');
  validateBackupArtifact(manifest.backupArtifact);

  const observations = {};
  for (const [field, name] of [
    ['sourceBefore', 'source-before'], ['destinationBefore', 'destination-before'],
    ['backup', 'backup'], ['destinationAfter', 'destination-after']
  ]) {
    evidenceCheck(evidenceRelativePath(manifest[field]?.path) === `observations/${name}.json`,
      'manifest: observation artifact identity does not match its phase');
    observations[field] = input.referencedJson(manifest[field], `observations.${field}`);
  }
  const source = observations.sourceBefore;
  const destinationBefore = observations.destinationBefore;
  const after = observations.destinationAfter;
  validateSnapshot(source, 'source-before', binding.deviceFixture, binding, null);
  validateSnapshot(destinationBefore, 'destination-before', binding.destinationDeviceFixture, binding, null);
  validateSnapshot(after, 'destination-after', binding.destinationDeviceFixture, binding,
    manifest.backupArtifact.sha256);
  evidenceCheck(source.profiles.readStatus === 'ok' && source.profiles.values.length >= 2,
    'source-before: at least two concrete seeded profiles are required');
  evidenceCheck(source.settings.readStatus === 'ok', 'source-before: concrete settings are required');
  evidenceCheck(destinationBefore.profiles.values.length === 0 &&
    destinationBefore.settings.readStatus === 'not-found',
  'destination-before: clean destination preferences must be observed');
  const profileIds = source.profiles.values.map((profile) => profile.id);
  validatePasswordCoverage(source.passwordProbes, profileIds, 'present', 'source-before');
  validatePasswordCoverage(destinationBefore.passwordProbes, profileIds, 'not-found', 'destination-before');
  validatePasswordCoverage(after.passwordProbes, profileIds, 'not-found', 'destination-after');
  expectState(source.privateState, PRIVATE_FIELDS, 'present', 'source-before.privateState');
  expectState(source.runtimeState, RUNTIME_FIELDS, 'present', 'source-before.runtimeState');
  for (const [snapshot, label] of [[destinationBefore, 'destination-before'], [after, 'destination-after']]) {
    expectState(snapshot.privateState, PRIVATE_FIELDS, 'absent', `${label}.privateState`);
    expectState(snapshot.runtimeState, RUNTIME_FIELDS, 'absent', `${label}.runtimeState`);
  }
  const backup = observations.backup;
  validateBackupObservation(backup, manifest.backupArtifact, binding);
  expectState(backup.privateState, PRIVATE_FIELDS, 'absent', 'backup.privateState');
  for (const [snapshot, label] of [[backup, 'backup'], [after, 'destination-after']]) {
    evidenceCheck(snapshot.profiles.readStatus === 'ok' && snapshot.settings.readStatus === 'ok',
      `${label}: profiles and settings must have been read, not defaulted`);
    evidenceEqual(snapshot.profiles.values, source.profiles.values, `${label}.profiles`);
    evidenceEqual(snapshot.settings.value, source.settings.value, `${label}.settings`);
  }
  evidenceCheck(source.observedAtUtc <= backup.create.startedAtUtc &&
    destinationBefore.observedAtUtc <= backup.apply.startedAtUtc &&
    backup.create.finishedAtUtc <= backup.apply.startedAtUtc &&
    backup.apply.finishedAtUtc <= after.observedAtUtc,
  'migration: source, clean destination, backup, apply and destination observations are out of order');
  return {
    violations: [],
    observation: structuredClone(acceptance.backupMigrationExpected),
    summary: {
      scope: 'mysql-v1-migration-observations-v1', complete: true,
      platformExecuted: false, archiveBytesVerified: false,
      profileCount: profileIds.length, archiveEntryCount: backup.entries.length,
      destinationPasswordProbes: after.passwordProbes.results.length,
      excludedStateCategories: PRIVATE_FIELDS.length + RUNTIME_FIELDS.length,
      backupSha256: manifest.backupArtifact.sha256
    }
  };
}

function validateBackupArtifact(artifact) {
  evidenceObject(artifact, ['artifactId', 'sha256', 'byteLength'], 'backupArtifact');
  evidenceId(artifact.artifactId, 'backupArtifact.artifactId');
  evidenceDigest(artifact.sha256, 'backupArtifact.sha256');
  evidenceCount(artifact.byteLength, 1, Number.MAX_SAFE_INTEGER, 'backupArtifact.byteLength');
}

function validateSnapshot(snapshot, phase, device, binding, backupSha256) {
  evidenceObject(snapshot, SNAPSHOT_FIELDS, 'snapshot');
  evidenceCheck(snapshot.schemaVersion === 1 && snapshot.kind === 'mysql-v1-migration-snapshot',
    'snapshot: unsupported observation format');
  evidenceEqual(snapshot.binding, binding, 'snapshot.binding');
  evidenceCheck(snapshot.phase === phase && snapshot.deviceFixture === device &&
    snapshot.backupArtifactSha256 === backupSha256,
  'snapshot: wrong phase, device or backup artifact');
  evidenceTimeInBinding(snapshot.observedAtUtc, binding, 'snapshot.observedAtUtc');
  validateProfiles(snapshot.profiles);
  validateSettings(snapshot.settings);
  validatePasswordProbes(snapshot.passwordProbes);
  validatePrivateState(snapshot.privateState);
  validateRuntimeState(snapshot.runtimeState);
}

function validateProfiles(profiles) {
  evidenceObject(profiles, ['storeName', 'key', 'readStatus', 'complete', 'values'], 'profiles');
  evidenceCheck(profiles.storeName === 'orcasql_connections' && profiles.key === 'profiles' &&
    profiles.complete === true && ['ok', 'not-found'].includes(profiles.readStatus),
  'profiles: complete observation of the connection preference store is required');
  evidenceArray(profiles.values, 0, 1000, 'profiles.values');
  evidenceCheck(profiles.readStatus !== 'not-found' || profiles.values.length === 0,
    'profiles: missing store cannot contain observations');
  const ids = new Set();
  for (const profile of profiles.values) {
    evidenceCheck(profile !== null && typeof profile === 'object' && !Array.isArray(profile) &&
      REQUIRED_PROFILE_FIELDS.every((key) => Object.hasOwn(profile, key)) &&
      Object.keys(profile).every((key) => [...REQUIRED_PROFILE_FIELDS, ...OPTIONAL_PROFILE_FIELDS].includes(key)),
    'profiles: missing, credential-bearing or unexpected profile fields');
    for (const field of REQUIRED_PROFILE_FIELDS.filter((field) => field !== 'port')) {
      evidenceText(profile[field], field === 'id' ? 128 : 4096, 'profiles.field');
    }
    evidenceCheck(profile.id.trim() !== '' && !ids.has(profile.id), 'profiles: missing or duplicate identity');
    ids.add(profile.id);
    evidenceCheck(profile.kind === 'MySQL' && profile.driverId === 'mysql' &&
      ['disabled', 'preferred', 'required', 'verify_ca', 'verify_identity'].includes(profile.ssl),
    'profiles: unsupported engine or TLS mode');
    evidenceCount(profile.port, 1, 65535, 'profiles.port');
    if (Object.hasOwn(profile, 'autocommit')) {
      evidenceCheck(typeof profile.autocommit === 'boolean', 'profiles: invalid autocommit value');
    }
    if (Object.hasOwn(profile, 'connectTimeoutMs')) {
      evidenceCount(profile.connectTimeoutMs, 1, Number.MAX_SAFE_INTEGER, 'profiles.connectTimeoutMs');
    }
    for (const field of OPTIONAL_PROFILE_FIELDS.slice(2)) {
      if (Object.hasOwn(profile, field)) evidenceText(profile[field], 4096, 'profiles.optionalField');
    }
  }
}

function validateSettings(settings) {
  evidenceObject(settings, ['storeName', 'key', 'readStatus', 'complete', 'value'], 'settings');
  evidenceCheck(settings.storeName === 'orcasql_sql_editor' && settings.key === 'settings' &&
    settings.complete === true && ['ok', 'not-found'].includes(settings.readStatus),
  'settings: complete observation of the SQL editor preference store is required');
  if (settings.readStatus === 'not-found') {
    evidenceCheck(settings.value === null, 'settings: absence requires an explicit null observation');
    return;
  }
  const value = settings.value;
  evidenceObject(value, SETTINGS_FIELDS, 'settings.value');
  evidenceCheck([7, 8].includes(value.version) &&
    typeof value.historyEnabled === 'boolean' && value.readOnly === false,
    'settings: unsupported or malformed current settings');
  for (const [field, values] of [
    ['historyMaxAgeDays', [7, 30, 90, 365]], ['historyMaxEntries', [100, 500, 1000, 5000]],
    ['historyMaxBytesMiB', [1, 5, 10, 16]], ['keywordCase', ['upper', 'lower']],
    ['lowerPaneMode', ['normal', 'collapsed', 'maximized']], ['narrowPrimaryPane', ['editor', 'results']],
    ['editorTheme', value.version === 8 ? ['system', 'light', 'dark'] : ['light', 'dark']],
    ['tabKeyBehavior', ['indent', 'focus']],
    ['paneOrientation', ['below', 'beside']]
  ]) evidenceCheck(values.includes(value[field]), `settings.${field}: unsupported value`);
  evidenceCount(value.lowerPaneHeight, 160, 600, 'settings.lowerPaneHeight');
  evidenceCount(value.besidePaneWidth, 280, 800, 'settings.besidePaneWidth');
}

function validatePasswordProbes(probes) {
  evidenceObject(probes, ['store', 'complete', 'aliases', 'results'], 'passwordProbes');
  evidenceCheck(probes.store === 'asset-store' && probes.complete === true,
    'passwordProbes: complete Asset Store inventory and queries are required');
  evidenceArray(probes.aliases, 0, 1000, 'passwordProbes.aliases');
  const aliases = new Set();
  for (const alias of probes.aliases) {
    evidenceText(alias, 128, 'passwordProbes.alias');
    evidenceCheck(alias.trim() !== '' && !aliases.has(alias),
      'passwordProbes: missing or duplicate Asset Store alias');
    aliases.add(alias);
  }
  evidenceArray(probes.results, 1, 1000, 'passwordProbes.results');
  const ids = new Set();
  for (const result of probes.results) {
    evidenceObject(result, ['profileId', 'readStatus'], 'passwordProbes.result');
    evidenceText(result.profileId, 128, 'passwordProbes.profileId');
    evidenceCheck(result.profileId.trim() !== '' && !ids.has(result.profileId) &&
      ['present', 'not-found'].includes(result.readStatus),
    'passwordProbes: missing, duplicate or unreadable observation');
    ids.add(result.profileId);
  }
}

function validatePasswordCoverage(probes, ids, status, label) {
  evidenceCheck(probes.results.length === ids.length &&
    probes.results.every((result) => ids.includes(result.profileId) && result.readStatus === status),
  `${label}: every seeded profile needs an explicit successful Asset Store observation`);
  evidenceEqual([...probes.aliases].sort(), status === 'present' ? [...ids].sort() : [],
    `${label}.assetStoreInventory`);
}

function validatePresence(value, label) {
  evidenceObject(value, ['status', 'count'], label);
  evidenceCount(value.count, 0, 1000000, `${label}.count`);
  evidenceCheck(value.status === (value.count === 0 ? 'absent' : 'present'),
    `${label}: absence or presence is not explicitly established`);
}

function validatePrivateState(state) {
  evidenceObject(state, ['root', 'inspection', ...PRIVATE_FIELDS], 'privateState');
  evidenceCheck(state.root === PRIVATE_ROOT && state.inspection === 'complete',
    'privateState: complete enumeration of the excluded root is required');
  for (const field of PRIVATE_FIELDS) validatePresence(state[field], `privateState.${field}`);
}

function validateRuntimeState(state) {
  evidenceObject(state, ['inspection', ...RUNTIME_FIELDS], 'runtimeState');
  evidenceCheck(state.inspection === 'complete', 'runtimeState: complete observation is required');
  for (const field of RUNTIME_FIELDS) validatePresence(state[field], `runtimeState.${field}`);
}

function expectState(state, fields, status, label) {
  evidenceCheck(fields.every((field) => state[field].status === status),
    `${label}: does not match the seeded-source or excluded-destination expectation`);
}

function validateProcedure(receipt, id, purpose, device, artifact, binding) {
  evidenceObject(receipt, [
    'procedureId', 'purpose', 'deviceFixture', 'artifactSha256',
    'observedExitCode', 'startedAtUtc', 'finishedAtUtc'
  ], 'backup.procedure');
  evidenceCheck(receipt.procedureId === id && receipt.purpose === purpose &&
    receipt.deviceFixture === device && receipt.artifactSha256 === artifact.sha256,
  'backup.procedure: wrong procedure, device or artifact linkage');
  evidenceCheck(receipt.observedExitCode === 0, 'backup.procedure: successful execution was not observed');
  const start = evidenceTimeInBinding(receipt.startedAtUtc, binding, 'backup.procedure.startedAtUtc');
  const end = evidenceTimeInBinding(receipt.finishedAtUtc, binding, 'backup.procedure.finishedAtUtc');
  evidenceCheck(end > start, 'backup.procedure: invalid execution interval');
}

function validateBackupObservation(backup, artifact, binding) {
  evidenceObject(backup, [
    'schemaVersion', 'kind', 'binding', 'artifact', 'sourceDeviceFixture', 'destinationDeviceFixture',
    'create', 'apply', 'inventoryComplete', 'entryCount', 'entries', 'profilesEntryPath',
    'settingsEntryPath', 'profiles', 'settings', 'privateState'
  ], 'backup');
  evidenceCheck(backup.schemaVersion === 1 && backup.kind === 'mysql-v1-backup-observation',
    'backup: unsupported observation format');
  evidenceEqual(backup.binding, binding, 'backup.binding');
  evidenceEqual(backup.artifact, artifact, 'backup.artifact');
  evidenceCheck(backup.sourceDeviceFixture === binding.deviceFixture &&
    backup.destinationDeviceFixture === binding.destinationDeviceFixture,
  'backup: source or destination device mismatch');
  validateProcedure(backup.create, binding.backupProcedureId, 'create-backup',
    binding.deviceFixture, artifact, binding);
  validateProcedure(backup.apply, binding.procedureId, binding.procedurePurpose,
    binding.destinationDeviceFixture, artifact, binding);
  evidenceCheck(backup.inventoryComplete === true, 'backup: complete archive inventory is required');
  evidenceArray(backup.entries, 2, 1024, 'backup.entries');
  evidenceCheck(backup.entryCount === backup.entries.length, 'backup: incomplete archive entry count');
  const paths = new Map();
  for (const entry of backup.entries) {
    evidenceObject(entry, ['path', 'type', 'sha256', 'byteLength'], 'backup.entry');
    const path = evidenceRelativePath(entry.path).toLowerCase();
    evidenceCheck(!paths.has(path), 'backup: duplicate archive path');
    evidenceCheck(!path.split('/').includes('sql-editor-private'),
      'backup: excluded private editor root is present in the archive');
    evidenceCheck(['file', 'directory'].includes(entry.type), 'backup: linked or unexpected archive entry');
    if (entry.type === 'file') {
      evidenceDigest(entry.sha256, 'backup.entry.sha256');
      evidenceCount(entry.byteLength, 0, Number.MAX_SAFE_INTEGER, 'backup.entry.byteLength');
    } else {
      evidenceCheck(entry.sha256 === null && entry.byteLength === 0, 'backup: invalid directory entry');
    }
    paths.set(path, entry);
  }
  const profilesPath = evidenceRelativePath(backup.profilesEntryPath).toLowerCase();
  const settingsPath = evidenceRelativePath(backup.settingsEntryPath).toLowerCase();
  evidenceCheck(profilesPath !== settingsPath && paths.get(profilesPath)?.type === 'file' &&
    paths.get(settingsPath)?.type === 'file', 'backup: concrete preference entries are missing');
  validateProfiles(backup.profiles);
  validateSettings(backup.settings);
  validatePrivateState(backup.privateState);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runMysqlV1VerifierCli(process.argv.slice(2), verifyMysqlV1Migration, 'evidence/verify-mysql-v1-migration.mjs');
}
