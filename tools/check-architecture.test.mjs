import assert from 'node:assert/strict';
import test from 'node:test';
import { backupConfigurationViolations, fileArchitectureViolations,
  findArchitectureViolations } from './check-architecture.mjs';

const registry = 'entry/src/main/ets/infrastructure/driver/DriverRegistry.ets';

test('allows concrete factories only in the driver registry', () => {
  assert.deepEqual(fileArchitectureViolations(registry,
    "import { MySqlDriverFactory } from '@arkdb/mysql';"), []);
  assert.match(fileArchitectureViolations('entry/src/main/ets/workers/bad.ets',
    "import { MySqlDriverFactory } from '@arkdb/mysql';")[0] ?? '', /concrete driver factory/);
});

test('rejects MySQL control and metadata SQL outside the driver', () => {
  assert.match(fileArchitectureViolations('entry/src/main/ets/workers/bad.ets',
    "const sql = 'KILL QUERY 42';")[0] ?? '', /MySQL-specific SQL/);
  assert.match(fileArchitectureViolations('entry/src/main/ets/features/bad.ets',
    "const sql = 'SELECT * FROM information_schema.tables';")[0] ?? '', /MySQL-specific SQL/);
  assert.deepEqual(fileArchitectureViolations(
    'entry/src/main/ets/features/sql-editor/services/ObjectBrowserSql.ets',
    "return 'SELECT * FROM ' + name + ' LIMIT ' + maxRows;"), []);
});

test('rejects source files in retired root feature paths', () => {
  assert.match(fileArchitectureViolations('entry/src/main/ets/pages/Index.ets', '')[0] ?? '',
    /retired source path/);
});

test('keeps exact result values outside ArkUI observation', () => {
  const path = 'entry/src/main/ets/features/sql-editor/components/ResultPane.ets';
  assert.match(fileArchitectureViolations(path,
    '@Prop store: WorkspaceResultStore = new WorkspaceResultStore();')[0] ?? '',
  /typed arrays/);
  assert.match(fileArchitectureViolations(path,
    'resolveStore: () => WorkspaceResultStore = (): WorkspaceResultStore => new WorkspaceResultStore();')[0] ?? '',
  /resolver must be reactive/);
  assert.deepEqual(fileArchitectureViolations(path,
    'resolveStore: (activeTabId: string, revision: number) => WorkspaceResultStore = ' +
      '(activeTabId: string, revision: number): WorkspaceResultStore => new WorkspaceResultStore();\n' +
      'currentStore(): WorkspaceResultStore { return this.resolveStore(this.activeTabId, this.revision); }\n' +
      'onDiscardIncoming: () => void; onCancelRetention: () => void;\n' +
      "Button('Release older'); Button('Discard incoming'); Button('Cancel query');"), []);
});

test('updates editor activation seed before its watched trigger', () => {
  const path = 'entry/src/main/ets/features/sql-editor/components/CodeEditorHost.ets';
  assert.match(fileArchitectureViolations(path,
    "@Prop @Watch('onActivationChanged') activationRevision: number;\n" +
      '@Prop initialScrollTop: number;')[0] ?? '', /activation seed/);
  assert.deepEqual(fileArchitectureViolations(path,
    '@Prop initialScrollTop: number;\n' +
      "@Prop @Watch('onActivationChanged') activationRevision: number;"), []);
});

test('keeps documented SQL result limits available', () => {
  const path = 'entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets';
  assert.match(fileArchitectureViolations(path,
    "{ value: 'Rows: 100' }, { value: 'Rows: 5,000' }\n" +
      'private resultLimitValues: number[] = [100, 500, 1000, 5000];')[0] ?? '',
  /10,000 and 50,000/);
  assert.deepEqual(fileArchitectureViolations(path,
    "{ value: 'Rows: 10,000' }, { value: 'Rows: 50,000' }\n" +
      'private resultLimitValues: number[] = [100, 500, 1000, 5000, 10000, 50000];\n' +
      'onDiscardIncoming: (): void => { this.discardIncomingResult(); },\n' +
      'onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },'), []);
});

test('keeps all workspace retention pressure decisions available', () => {
  const resultPane = 'entry/src/main/ets/features/sql-editor/components/ResultPane.ets';
  const resolver = 'resolveStore: (activeTabId: string, revision: number) => WorkspaceResultStore;\n' +
    'currentStore(): WorkspaceResultStore { return this.resolveStore(this.activeTabId, this.revision); }\n';
  assert.match(fileArchitectureViolations(resultPane, resolver).join('\n'), /retention pressure/);
  assert.deepEqual(fileArchitectureViolations(resultPane, resolver +
    'onDiscardIncoming: () => void; onCancelRetention: () => void;\n' +
    "Button('Release older'); Button('Discard incoming'); Button('Cancel query');"), []);

  const sqlWorkspace = 'entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets';
  const limits = "{ value: 'Rows: 10,000' }, { value: 'Rows: 50,000' }\n" +
    'private resultLimitValues: number[] = [100, 500, 1000, 5000, 10000, 50000];\n';
  assert.match(fileArchitectureViolations(sqlWorkspace, limits).join('\n'), /retention pressure/);
  assert.deepEqual(fileArchitectureViolations(sqlWorkspace, limits +
    'onDiscardIncoming: (): void => { this.discardIncomingResult(); },\n' +
    'onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },'), []);
});

test('rejects raw exception messages in logs', () => {
  assert.match(fileArchitectureViolations('entry/src/main/ets/workers/bad.ets',
    "Logger.e(LogTag.Worker, 'failed: ' + error.message);")[0] ?? '', /raw exception message/);
  assert.match(fileArchitectureViolations('entry/src/main/ets/workers/bad.ets',
    "Logger.e(LogTag.Worker, 'failed: ' + response.errorMessage);")[0] ?? '', /raw exception message/);
  assert.deepEqual(fileArchitectureViolations('entry/src/main/ets/workers/good.ets',
    "Logger.e(LogTag.Worker, 'failed error=' + Logger.errorToken(error));"), []);
});

test('requires private SQL stores to match the backup exclusion', () => {
  const validConfig = '{"allowToBackupRestore":true,"excludes":[' +
    '{"path":"file://<files>/sql-editor-private"}]}';
  const validModule = '"resource": "$profile:backup_config"';
  const validWorkspace = "const privateDir = ctx.filesDir + '/sql-editor-private';\n" +
    'new EditorWorkspaceStore(privateDir);\nnew QueryHistoryStore(privateDir);';
  assert.deepEqual(backupConfigurationViolations(validConfig, validModule, validWorkspace), []);
  assert.match(backupConfigurationViolations('{"allowToBackupRestore":true,"excludes":[]}',
    validModule, validWorkspace)[0] ?? '', /exclude sql-editor-private/);
  assert.match(backupConfigurationViolations(validConfig, validModule,
    "new EditorWorkspaceStore(ctx.filesDir + '/drafts');")[0] ?? '', /same private directory/);
});

test('current workspace satisfies architecture guards', async () => {
  assert.deepEqual(await findArchitectureViolations(new URL('..', import.meta.url)), []);
});