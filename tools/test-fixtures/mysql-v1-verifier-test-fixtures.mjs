import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

let queryDiagnostics;

export function productionQueryDiagnostics() {
  if (queryDiagnostics !== undefined) return queryDiagnostics;
  const { transformSync } = createRequire(new URL('../sql-editor-web/package.json', import.meta.url))('esbuild');
  const core = new URL('../../orcasql_core/src/main/ets/', import.meta.url);
  const connection = readFileSync(new URL('mysql/MySqlConnection.ets', core), 'utf8');
  const logger = readFileSync(new URL('core/diagnostics/Logger.ets', core), 'utf8');
  const functions = [
    'queryFailureDiagnostic', 'diagnosticDurationMs', 'isSafeSqlState', 'errorKindLogValue',
    'authPluginLogValue'
  ].map((name) => {
    const match = connection.match(new RegExp(`^(?:export )?function ${name}\\([\\s\\S]*?^\\}`, 'm'));
    assert.ok(match, `missing production diagnostic function: ${name}`);
    return match[0];
  });
  const methods = ['mask', 'errorToken'].map((name) => {
    const match = logger.match(new RegExp(`^  static ${name}\\([\\s\\S]*?^  \\}`, 'm'));
    assert.ok(match, `missing production logger method: ${name}`);
    return match[0];
  });
  // Execute the pure producer code, without loading sockets or native log sinks.
  const source = readFileSync(new URL('core/model/OrcaSqlError.ets', core), 'utf8') +
    `\nclass Logger {\n${methods.join('\n')}\n}\n` + functions.join('\n');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'node22' });
  const module = { exports: {} };
  new Function('module', 'exports', code)(module, module.exports);
  queryDiagnostics = module.exports;
  return queryDiagnostics;
}

export function syntheticBinding(scenarioId = 'logging-pii-audit') {
  const binding = {
    campaignId: 'synthetic-campaign', runId: 'synthetic-run', scenarioId,
    deviceFixture: 'synthetic-tablet', sourceCommit: '1'.repeat(40),
    sourceFingerprint: '2'.repeat(64), productionHapSha256: '3'.repeat(64),
    testHapSha256: null, attemptId: 'synthetic-attempt-0001', repetition: 1,
    procedureId: 'synthetic-capture', procedurePurpose: 'capture-logs',
    startedAtUtc: '2026-09-20T00:00:00.000Z', finishedAtUtc: '2026-09-20T00:01:00.000Z'
  };
  if (scenarioId === 'backup-restore-migration') {
    binding.procedureId = 'synthetic-restore';
    binding.procedurePurpose = 'restore-backup';
    binding.destinationDeviceFixture = 'synthetic-2in1';
    binding.backupProcedureId = 'synthetic-backup';
  }
  return binding;
}

export function syntheticEvidenceRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'orcasql-offline-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export function writeSyntheticEvidence(root, path, content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const target = join(root, ...path.split(/[\\/]/));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
}

export function writeSyntheticJson(root, path, value) {
  return writeSyntheticEvidence(root, path, `${JSON.stringify(value, null, 2)}\n`);
}

export function syntheticLogLine(tag, message, second = 10, level = 'I') {
  return `2026-09-20T00:00:${String(second).padStart(2, '0')}.000Z  ${level}  ` +
    `${tag.padEnd(14, ' ')}  ${message}\n`;
}

export function syntheticLogBundle(t, categories) {
  const { OrcaSqlError, queryFailureDiagnostic } = productionQueryDiagnostics();
  const root = syntheticEvidenceRoot(t);
  const binding = syntheticBinding();
  const manifest = {
    schemaVersion: 1, kind: 'mysql-v1-log-capture', binding: structuredClone(binding),
    capture: {
      format: 'orcasql-filesink-v1', level: 'DEBUG', initialFiles: [],
      inventoryComplete: true, writersQuiesced: true, buffersDrained: true,
      droppedRecords: 0, prunedFiles: 0, sourceReadErrors: 0, sinkWriteErrors: 0,
      maxFiles: 5, rotationCounts: { main: 1, engine: 1 }
    },
    files: [], canaries: []
  };
  const bundle = {
    root, binding, manifest,
    options: { inputRoot: root, manifestPath: 'manifest.json', expectedBinding: binding },
    save: () => writeSyntheticJson(root, 'manifest.json', manifest)
  };
  replaceSyntheticLog(bundle, 'main', 1,
    syntheticLogLine('Orcas.Ability', 'onCreate') +
    syntheticLogLine('Orcas.Store', 'getPassword keystore error code=123 conn=42'));
  replaceSyntheticLog(bundle, 'main', 0,
    syntheticLogLine('Orcas.App', 'accessibility announcement failed error=#1234', 20) +
    syntheticLogLine('Orcas.Rpc', '<- connect id=42 ok=true dur=85ms', 20));
  replaceSyntheticLog(bundle, 'engine', 1,
    syntheticLogLine('Orcas.Net', 'tcp connected host=#abcd port=3306') +
    syntheticLogLine('Orcas.Conn', 'ready host=#abcd user=#3456') +
    syntheticLogLine('Orcas.Auth', 'scramble plugin=mysql_native_password') +
    syntheticLogLine('Orcas.Proto', 'packet sequence gap expected=1 actual=2') +
    syntheticLogLine('Orcas.Query', 'query ok rows=1 cols=2 dur=3ms') +
    syntheticLogLine('Orcas.Conn', 'handshake family=MySQL plugin=mysql_native_password'));
  replaceSyntheticLog(bundle, 'engine', 0,
    syntheticLogLine('Orcas.Worker', 'op=serverMetrics sessions=1', 20) +
    syntheticLogLine('Orcas.Query', 'query failed ' +
      queryFailureDiagnostic(OrcaSqlError.server('synthetic-query-failure', 1064, '42000'), 25), 20));
  for (const category of categories) {
    let anchor = { stream: 'engine', rotation: 1, line: 5 };
    if (['password', 'credential'].includes(category)) anchor = { stream: 'main', rotation: 1, line: 2 };
    if (['auth-scramble', 'handshake-salt', 'rsa-ciphertext', 'private-key'].includes(category)) {
      anchor = { stream: 'engine', rotation: 1, line: 3 };
    }
    if (['host', 'ip-address', 'user'].includes(category)) anchor = { stream: 'engine', rotation: 1, line: 2 };
    if (category === 'uri') anchor = { stream: 'main', rotation: 1, line: 1 };
    if (['metric-value', 'process-detail'].includes(category)) {
      anchor = { stream: 'engine', rotation: 0, line: 1 };
    }
    if (category === 'exception-message') anchor = { stream: 'main', rotation: 0, line: 1 };
    manifest.canaries.push({
      category, value: `ORCASQL_CANARY_${category.replaceAll('-', '_').toUpperCase()}_2468`,
      exercisedAtUtc: anchor.rotation === 1
        ? '2026-09-20T00:00:10.000Z' : '2026-09-20T00:00:20.000Z',
      anchor
    });
  }
  bundle.save();
  return bundle;
}

export function replaceSyntheticLog(bundle, stream, rotation, text) {
  const path = `logs\\${stream}${rotation === 0 ? '' : `.${rotation}`}.log`;
  const lines = text.trimEnd().split('\n');
  const file = {
    stream, rotation, recordCount: lines.length,
    firstRecordAtUtc: lines[0].slice(0, 24), lastRecordAtUtc: lines.at(-1).slice(0, 24),
    file: writeSyntheticEvidence(bundle.root, path, text)
  };
  const index = bundle.manifest.files.findIndex((item) => item.stream === stream && item.rotation === rotation);
  if (index === -1) bundle.manifest.files.push(file);
  else bundle.manifest.files[index] = file;
  return file;
}

export function syntheticMigrationBundle(t, purpose = 'restore-backup') {
  const root = syntheticEvidenceRoot(t);
  const binding = syntheticBinding('backup-restore-migration');
  binding.procedurePurpose = purpose;
  const profiles = {
    storeName: 'orcasql_connections', key: 'profiles', readStatus: 'ok', complete: true,
    values: [1, 2].map((number) => ({
      id: `synthetic-profile-${number}`, name: `Synthetic profile ${number}`,
      host: `synthetic-${number}.invalid`, port: 3306, user: `synthetic_user_${number}`,
      kind: 'MySQL', ssl: 'verify_identity', lastUsed: '', glyph: '?', driverId: 'mysql',
      schema: `synthetic_schema_${number}`, autocommit: false, connectTimeoutMs: 10000
    }))
  };
  const settings = {
    storeName: 'orcasql_sql_editor', key: 'settings', readStatus: 'ok', complete: true,
    value: {
      version: 7, historyEnabled: false, historyMaxAgeDays: 7, historyMaxEntries: 100,
      historyMaxBytesMiB: 1, keywordCase: 'lower', lowerPaneMode: 'collapsed',
      lowerPaneHeight: 320, narrowPrimaryPane: 'results', editorTheme: 'dark',
      tabKeyBehavior: 'focus', readOnly: false, paneOrientation: 'below', besidePaneWidth: 480
    }
  };
  const privateState = (present) => ({
    root: 'file://<files>/sql-editor-private', inspection: 'complete',
    ...Object.fromEntries(['workspaceDrafts', 'queryHistory', 'documentUriBindings'].map((key) =>
      [key, { status: present ? 'present' : 'absent', count: present ? 2 : 0 }]))
  });
  const artifact = { artifactId: 'synthetic-backup-record', sha256: '5'.repeat(64), byteLength: 4096 };
  const snapshot = (phase) => {
    const source = phase === 'source-before';
    const empty = phase === 'destination-before';
    const after = phase === 'destination-after';
    return {
      schemaVersion: 1, kind: 'mysql-v1-migration-snapshot', binding: structuredClone(binding), phase,
      deviceFixture: source ? binding.deviceFixture : binding.destinationDeviceFixture,
      observedAtUtc: after ? '2026-09-20T00:00:55.000Z' : '2026-09-20T00:00:10.000Z',
      backupArtifactSha256: after ? artifact.sha256 : null,
      profiles: empty ? { ...structuredClone(profiles), values: [], readStatus: 'not-found' }
        : structuredClone(profiles),
      settings: empty ? { ...structuredClone(settings), value: null, readStatus: 'not-found' }
        : structuredClone(settings),
      passwordProbes: {
        store: 'asset-store', complete: true,
        aliases: source ? profiles.values.map((profile) => profile.id) : [],
        results: profiles.values.map((profile) => ({
          profileId: profile.id, readStatus: source ? 'present' : 'not-found'
        }))
      },
      privateState: privateState(source),
      runtimeState: {
        inspection: 'complete',
        ...Object.fromEntries(['results', 'sessions', 'transactions'].map((key) =>
          [key, { status: source ? 'present' : 'absent', count: source ? 2 : 0 }]))
      }
    };
  };
  const sourceBefore = snapshot('source-before');
  const destinationBefore = snapshot('destination-before');
  const destinationAfter = snapshot('destination-after');
  const procedure = (create) => ({
    procedureId: create ? binding.backupProcedureId : binding.procedureId,
    purpose: create ? 'create-backup' : binding.procedurePurpose,
    deviceFixture: create ? binding.deviceFixture : binding.destinationDeviceFixture,
    artifactSha256: artifact.sha256, observedExitCode: 0,
    startedAtUtc: create ? '2026-09-20T00:00:20.000Z' : '2026-09-20T00:00:40.000Z',
    finishedAtUtc: create ? '2026-09-20T00:00:30.000Z' : '2026-09-20T00:00:50.000Z'
  });
  const backup = {
    schemaVersion: 1, kind: 'mysql-v1-backup-observation', binding: structuredClone(binding),
    artifact: structuredClone(artifact), sourceDeviceFixture: binding.deviceFixture,
    destinationDeviceFixture: binding.destinationDeviceFixture,
    create: procedure(true), apply: procedure(false), inventoryComplete: true, entryCount: 2,
    entries: [
      { path: 'preferences\\orcasql_connections.xml', type: 'file', sha256: '6'.repeat(64), byteLength: 512 },
      { path: 'preferences\\orcasql_sql_editor.xml', type: 'file', sha256: '7'.repeat(64), byteLength: 256 }
    ],
    profilesEntryPath: 'preferences\\orcasql_connections.xml',
    settingsEntryPath: 'preferences\\orcasql_sql_editor.xml',
    profiles: structuredClone(profiles), settings: structuredClone(settings), privateState: privateState(false)
  };
  const manifest = {
    schemaVersion: 1, kind: 'mysql-v1-migration-capture', binding: structuredClone(binding),
    backupArtifact: artifact, sourceBefore: null, destinationBefore: null, backup: null, destinationAfter: null
  };
  const bundle = {
    root, binding, manifest, sourceBefore, destinationBefore, backup, destinationAfter,
    options: { inputRoot: root, manifestPath: 'manifest.json', expectedBinding: binding },
    save() {
      for (const [field, name] of [
        ['sourceBefore', 'source-before'], ['destinationBefore', 'destination-before'],
        ['backup', 'backup'], ['destinationAfter', 'destination-after']
      ]) manifest[field] = writeSyntheticJson(root, `observations\\${name}.json`, this[field]);
      writeSyntheticJson(root, 'manifest.json', manifest);
    }
  };
  bundle.save();
  return bundle;
}
