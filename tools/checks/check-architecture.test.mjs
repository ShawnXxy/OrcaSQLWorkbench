import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { accessibilityAnnouncementViolations, backupConfigurationViolations,
  fileArchitectureViolations, findArchitectureViolations,
  templateStringViolations } from './check-architecture.mjs';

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

test('keeps result truncation wired to graceful control cancellation', () => {
  const path = 'entry/src/main/ets/workers/engine.worker.ets';
  assert.match(fileArchitectureViolations(path,
    'class WorkerQuerySink implements QueryResultSink {}').join('\n'), /truncation cancellation/);
  assert.match(fileArchitectureViolations(path,
    'async onTruncation(truncation: QueryTruncation): Promise<boolean> { ' +
      'return await requestStatementTruncation(this.active); }\n' +
      'async function requestStatementTruncation(expected: ActiveStatementRecord): Promise<boolean> {\n' +
      'const active = activeStatements.requestTruncation(expected);\n' +
      'await sessions.cancel(active.profileId, active.sessionId);\n}\n' +
      'active.cancellation.request(cancel, true); active.cancellation.request(cancel, true); ' +
      'active.cancellation.request(cancel, false);').join('\n'), /single-flight/);
  assert.deepEqual(fileArchitectureViolations(path,
    'async onTruncation(truncation: QueryTruncation): Promise<boolean> { ' +
      'return await requestStatementTruncation(this.active); }\n' +
      'async function requestStatementTruncation(expected: ActiveStatementRecord): Promise<boolean> {\n' +
      'const active = activeStatements.requestTruncation(expected);\n' +
      'await active.cancellation.request((): Promise<void> => ' +
      'sessions.cancel(active), false);\n}\n' +
      'active.cancellation.request((): Promise<void> => ' +
      'sessions.cancel(active), true);\n' +
      'active.cancellation.request((): Promise<void> => ' +
      'sessions.cancel(active), true);'), []);
  assert.match(fileArchitectureViolations(path,
    'async onTruncation(truncation: QueryTruncation): Promise<boolean> { ' +
      'return await requestStatementTruncation(this.request.statementId); }\n' +
      'const active = activeStatements.requestTruncation(statementId);\n' +
      'active.cancellation.request(cancel, true); active.cancellation.request(cancel, true); ' +
      'active.cancellation.request(cancel, false);').join('\n'), /truncation cancellation/);
});

test('requires disconnect responses to reflect the profile-close outcome', () => {
  const path = 'entry/src/main/ets/workers/engine.worker.ets';
  const truncation = 'async onTruncation(truncation: QueryTruncation): Promise<boolean> {\n' +
    '  return await requestStatementTruncation(this.active);\n' +
    '}\n' +
    'async function requestStatementTruncation(expected: ActiveStatementRecord): Promise<boolean> {\n' +
    '  const active = activeStatements.requestTruncation(expected);\n' +
    '  await active.cancellation.request((): Promise<void> => ' +
    'sessions.cancel(active), false);\n' +
    '  active.cancellation.request((): Promise<void> => ' +
    'sessions.cancel(active), true);\n' +
    '  active.cancellation.request((): Promise<void> => ' +
    'sessions.cancel(active), true);\n' +
    '}\n';
  const setup = truncation + 'async function handleDisconnect(req: RpcRequest): Promise<void> {\n' +
    '  const resp = newResponse(req);\n';
  const diagnostic = "Logger.d(LogTag.Worker, 'close on disconnect connId=' + req.connId +\n" +
    "  ' error=' + Logger.errorToken(error as Object));\n";
  assert.match(fileArchitectureViolations(path, setup +
    '  try {\n' +
    '    await sessions.closeProfile(profileIdFor(req));\n' +
    '  } catch (error) {\n' +
    '    ' + diagnostic +
    '  }\n' +
    '  resp.ok = true;\n' +
    '}\n').join('\n'), /disconnect response must preserve a profile-close failure/);
  assert.deepEqual(fileArchitectureViolations(path, setup +
    '  try {\n' +
    '    await sessions.closeProfile(profileIdFor(req));\n' +
    '    resp.ok = true;\n' +
    '  } catch (error) {\n' +
    '    applyError(resp, error as Object);\n' +
    '    ' + diagnostic +
    '  }\n' +
    '}\n'), []);
});

test('transfers worker connection ownership only after registry handoff', () => {
      const path = 'entry/src/main/ets/workers/engine.worker.ets';
      const truncation = 'async onTruncation(truncation: QueryTruncation): Promise<boolean> {\n' +
        '  return await requestStatementTruncation(this.active);\n' +
        '}\n' +
        'async function requestStatementTruncation(expected: ActiveStatementRecord): Promise<boolean> {\n' +
        '  const active = activeStatements.requestTruncation(expected);\n' +
        '  await active.cancellation.request((): Promise<void> => ' +
        'sessions.cancel(active), false);\n' +
        '  active.cancellation.request((): Promise<void> => ' +
        'sessions.cancel(active), true);\n' +
        '  active.cancellation.request((): Promise<void> => ' +
        'sessions.cancel(active), true);\n' +
        '}\n';
      const disconnect = 'async function handleDisconnect(req: RpcRequest): Promise<void> {\n' +
        '  const resp = newResponse(req);\n' +
        '  try {\n' +
        '    await sessions.closeProfile(profileIdFor(req));\n' +
        '    resp.ok = true;\n' +
        '  } catch (error) {\n' +
        '    applyError(resp, error as Object);\n' +
        "    Logger.d(LogTag.Worker, 'close on disconnect connId=' + req.connId +\n" +
        "      ' error=' + Logger.errorToken(error as Object));\n" +
        '  }\n' +
        '}\n';
      const invalid = truncation +
        'async function handleConnect(req: RpcRequest): Promise<void> {\n' +
        '  registryOwnsConnection = true;\n' +
        '  const opening = sessions.openBrowser(id, profileId, conn, metadata, generation);\n' +
        '  await opening;\n' +
        '}\n' +
        'async function handleOpenEditorSession(req: RpcRequest): Promise<void> {\n' +
        '  editorRegistryOwnsConnection = true;\n' +
        '  const opening = sessions.openEditor(id, profileId, conn, generation);\n' +
        '  await opening;\n' +
        '}\n' + disconnect;
      assert.match(fileArchitectureViolations(path, invalid).join('\n'),
        /browser connection ownership must transfer/);
      assert.match(fileArchitectureViolations(path, invalid).join('\n'),
        /editor connection ownership must transfer/);

      const valid = truncation +
        'async function handleConnect(req: RpcRequest): Promise<void> {\n' +
        '  const opening = sessions.openBrowser(id, profileId, conn, metadata, generation);\n' +
        '  registryOwnsConnection = true;\n' +
        '  await opening;\n' +
        '}\n' +
        'async function handleOpenEditorSession(req: RpcRequest): Promise<void> {\n' +
        '  const opening = sessions.openEditor(id, profileId, conn, generation);\n' +
        '  editorRegistryOwnsConnection = true;\n' +
        '  await opening;\n' +
        '}\n' + disconnect;
      assert.deepEqual(fileArchitectureViolations(path, valid), []);
});

test('keeps server metrics menu and process navigation accessible', () => {
  const menuPath = 'entry/src/main/ets/app/shell/MenuBar.ets';
  assert.match(fileArchitectureViolations(menuPath,
    "Text('Tools').accessibilityText(this.serverStatusAccessibilityText)").join('\n'),
  /Tools accessibility text/);
  assert.deepEqual(fileArchitectureViolations(menuPath,
    "Text('Tools').menuItemStyle().bindMenu([])"), []);

  const panePath = 'entry/src/main/ets/features/server-metrics/components/ServerMetricsPane.ets';
  assert.match(fileArchitectureViolations(panePath,
    'processesCard() { Scroll() { Column() { ForEach(rows) {} } } ' +
    '.scrollable(ScrollDirection.Horizontal) }\n  @Builder next() {}').join('\n'),
  /vertical rows and horizontal columns/);
  assert.deepEqual(fileArchitectureViolations(panePath,
    'processesCard() { Scroll() { Column() { List({ space: 0 }) { ListItem() {} } ' +
    '.scrollBar(BarState.Auto) } } .scrollable(ScrollDirection.Horizontal) ' +
    '.scrollBar(BarState.Auto) }\n  @Builder next() {}'), []);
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
      "Button('Release older'); Button('Discard incoming'); Button('Cancel query');\n" +
      'if (this.resultTabs().length > 0 && !this.retentionBlocked) {}\n' +
      'if (!this.retentionBlocked && this.selectedResult() !== null) {}\n' +
      'if (!this.retentionBlocked && this.showExportOptions) {}\n' +
      'contentMode() { return resultPaneContentMode(this.retentionBlocked, this.selectedPane); }\n' +
      'if (this.contentMode() === ResultPaneContentMode.Pressure) {}\n' +
      "retentionPressureContent() { Scroll() { Button('Release older').height(44); " +
      "Button('Discard incoming').height(44); Button('Cancel query').height(44); }\n" +
      '.scrollable(ScrollDirection.Horizontal) }'), []);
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

const navigatorActions = {
  NewQuery: 'newQuery',
  SelectFirstRows: 'selectFirstRows',
  InsertQualifiedName: 'insertQualifiedName'
};
const navigatorPayloadFields = [
  'objectActionKind', 'objectActionProfileId', 'objectActionSchema', 'objectActionText'
];
const workspaceSourceUrl = new URL(
  '../../entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets', import.meta.url);
const indexSourceUrl = new URL('../../entry/src/main/ets/app/pages/Index.ets', import.meta.url);

function replayNavigatorUpdates(source, order, requests) {
  assert.deepEqual([...order].sort(),
    [...navigatorPayloadFields, 'objectActionRevision'].sort());
  const method = /private onObjectBrowserActionRequest\(\): void \{([\s\S]*?)\r?\n  \}/.exec(source);
  assert.ok(method, 'native navigator request handler must exist');
  const calls = [];
  const target = {
    workspaceVisible: true,
    objectActionKind: '',
    objectActionProfileId: '',
    objectActionSchema: '',
    objectActionText: '',
    objectActionRevision: 0,
    createObjectBrowserQuery(revision, execute) {
      calls.push({
        revision, execute, profileId: this.objectActionProfileId,
        schema: this.objectActionSchema, text: this.objectActionText
      });
    },
    onObjectActionHandled(revision, status) {
      assert.fail('unexpected navigator acknowledgement: ' + status);
    }
  };
  target.onObjectBrowserActionRequest = new Function('ObjectBrowserAction',
    'return function () {' + method[1] + '\n};')(navigatorActions);
  for (const request of requests) {
    for (const field of order) {
      target[field] = request[field];
      if (field === 'objectActionRevision') target.onObjectBrowserActionRequest();
    }
  }
  return calls;
}

function navigatorRequest(revision, profileId, schema, text) {
  return {
    objectActionRevision: revision,
    objectActionKind: navigatorActions.SelectFirstRows,
    objectActionProfileId: profileId,
    objectActionSchema: schema,
    objectActionText: text
  };
}

function navigatorDeclarationOrder(source) {
  return [...source.matchAll(
    /@Prop(?: @Watch\('[^']+'\))? (objectAction(?:Revision|Kind|ProfileId|Schema|Text)):/g)]
    .map((match) => match[1]);
}

test('delivers navigator commands to an already-mounted workspace after its payload props', async () => {
  const source = await readFile(workspaceSourceUrl, 'utf8');
  const request = navigatorRequest(1, 'fixture', 'smoke', 'SELECT 1;');
  assert.deepEqual(replayNavigatorUpdates(source, navigatorDeclarationOrder(source), [request]), [{
    revision: 1, execute: true, profileId: 'fixture', schema: 'smoke', text: 'SELECT 1;'
  }]);
});

test('publishes navigator payload before the watched revision at the parent binding', async () => {
  const [workspace, index] = await Promise.all([
    readFile(workspaceSourceUrl, 'utf8'), readFile(indexSourceUrl, 'utf8')
  ]);
  const order = [...index.matchAll(
    /\b(objectAction(?:Revision|Kind|ProfileId|Schema|Text)):\s*this\.\1\b/g)]
    .map((match) => match[1]);
  const request = navigatorRequest(1, 'fixture', 'smoke', 'SELECT 1;');
  assert.deepEqual(replayNavigatorUpdates(workspace, order, [request]), [{
    revision: 1, execute: true, profileId: 'fixture', schema: 'smoke', text: 'SELECT 1;'
  }]);
});

test('successive navigator revisions receive their own profile schema and SQL', async () => {
  const source = await readFile(workspaceSourceUrl, 'utf8');
  const requests = [
    navigatorRequest(1, 'first', 'schema_one', 'SELECT 1;'),
    navigatorRequest(2, 'second', 'schema_two', 'SELECT 2;')
  ];
  assert.deepEqual(replayNavigatorUpdates(source, navigatorDeclarationOrder(source), requests), [
    { revision: 1, execute: true, profileId: 'first', schema: 'schema_one', text: 'SELECT 1;' },
    { revision: 2, execute: true, profileId: 'second', schema: 'schema_two', text: 'SELECT 2;' }
  ]);
});

test('native navigator handler accepts a complete payload on initial activation', async () => {
  const source = await readFile(workspaceSourceUrl, 'utf8');
  const request = navigatorRequest(1, 'fixture', 'smoke', 'SELECT 1;');
  assert.deepEqual(replayNavigatorUpdates(source,
    [...navigatorPayloadFields, 'objectActionRevision'], [request]), [{
    revision: 1, execute: true, profileId: 'fixture', schema: 'smoke', text: 'SELECT 1;'
  }]);
});

test('navigator acknowledgement is not overwritten by later Preparing feedback', async () => {
  const source = await readFile(indexSourceUrl, 'utf8');
  const open = /private openQueryEditor\(\): void \{([\s\S]*?)\r?\n  \}/.exec(source);
  const acknowledge =
    /private objectActionHandled\(revision: number, status: string\): void \{([\s\S]*?)\r?\n  \}/.exec(source);
  assert.ok(open);
  assert.ok(acknowledge);
  const target = {
    navigatorActionStatus: '',
    activeProfile: () => ({ id: 'fixture', driverId: 'mysql', schema: 'smoke' }),
    canOpenQueryEditor: () => true,
    transitionToShellPage() {}
  };
  target.objectActionHandled = new Function(
    'return function (revision, status) {' + acknowledge[1] + '\n};')();
  target.openQueryEditor = new Function('ObjectBrowserAction', 'ShellPage', 'driverCatalogIsDatabase',
    'return function () {' + open[1] + '\n};')(
    navigatorActions, { Workspace: 'workspace' }, (driverId) => driverId === 'postgresql');
  let revision = 0;
  let publishedStatus = '';
  Object.defineProperty(target, 'objectActionRevision', {
    get() { return revision; },
    set(value) {
      revision = value;
      publishedStatus = this.navigatorActionStatus;
      this.objectActionHandled(value, 'Handled navigator request');
    }
  });
  target.openQueryEditor();
  assert.equal(publishedStatus, 'Preparing new query in smoke');
  assert.equal(target.navigatorActionStatus, 'Handled navigator request');
  assert.equal(target.objectActionKind, '');
});

test('preserves retention and accessibility guards for localized controls', () => {
  const resultPath = 'entry/src/main/ets/features/sql-editor/components/ResultPane.ets';
  const source = 'onDiscardIncoming: () => void; onCancelRetention: () => void;\n' +
    'if (this.resultTabs().length > 0 && !this.retentionBlocked) {}\n' +
    'if (!this.retentionBlocked && this.selectedResult() !== null) {}\n' +
    'if (!this.retentionBlocked && this.showExportOptions) {}\n' +
    'contentMode() { return resultPaneContentMode(this.retentionBlocked, this.selectedPane); }\n' +
    'if (this.contentMode() === ResultPaneContentMode.Pressure) {}\n' +
    "retentionPressureContent() { Scroll() { Button($r('app.string.release_older')).height(44); " +
    "Button($r('app.string.discard_incoming')).height(44); Button($r('app.string.cancel_query')).height(44); }\n" +
    '.scrollable(ScrollDirection.Horizontal) }';
  assert.deepEqual(fileArchitectureViolations(resultPath, source), []);
  assert.match(fileArchitectureViolations(resultPath, source.replace('.height(44)', '.height(20)')).join('\n'),
    /44-vp targets/);
  assert.match(fileArchitectureViolations(resultPath,
    source.replace("Button($r('app.string.release_older'))", 'Text("")')).join('\n'), /Release, Discard, and Cancel/);
  assert.match(fileArchitectureViolations('entry/src/main/ets/app/shell/MenuBar.ets',
    "Text($r('app.string.menu_tools')).accessibilityText(this.serverStatusAccessibilityText)").join('\n'),
    /Tools accessibility text/);
  const contextPath = 'entry/src/main/ets/features/sql-editor/model/SqlEditorContext.ets';
  assert.deepEqual(fileArchitectureViolations(contextPath,
    "[$r('app.string.rows_10000'), $r('app.string.rows_50000')]"), []);
  assert.match(fileArchitectureViolations(contextPath, "[$r('app.string.rows_10000')]").join('\n'),
    /10,000 and 50,000/);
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
      'onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },\n' +
      "if (context.retentionStopRequested && event.event === 'rowChunk') {\n" +
      '  if (execution !== null) execution.acknowledge(event.sequence);\n' +
      "  return;\n}\n.height(this.editorTrackHidden() ? 0 : '100%')\n" +
      ".height(this.resultTrackHidden() ? 0 : '100%')"), []);
});

test('collapses hidden narrow primary tracks to zero height', () => {
  const path = 'entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets';
  const required = "{ value: 'Rows: 10,000' }, { value: 'Rows: 50,000' }\n" +
    'private resultLimitValues: number[] = [100, 500, 1000, 5000, 10000, 50000];\n' +
    'onDiscardIncoming: (): void => { this.discardIncomingResult(); },\n' +
    'onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },\n' +
    "if (context.retentionStopRequested && event.event === 'rowChunk') {\n" +
    '  if (execution !== null) execution.acknowledge(event.sequence);\n  return;\n}\n';
  assert.match(fileArchitectureViolations(path, required).join('\n'), /zero height/);
  assert.deepEqual(fileArchitectureViolations(path, required +
    ".height(this.editorTrackHidden() ? 0 : '100%')\n" +
    ".height(this.resultTrackHidden() ? 0 : '100%')"), []);
});

test('keeps all workspace retention pressure decisions available', () => {
  const resultPane = 'entry/src/main/ets/features/sql-editor/components/ResultPane.ets';
  const resolver = 'resolveStore: (activeTabId: string, revision: number) => WorkspaceResultStore;\n' +
    'currentStore(): WorkspaceResultStore { return this.resolveStore(this.activeTabId, this.revision); }\n';
  assert.match(fileArchitectureViolations(resultPane, resolver).join('\n'), /retention pressure/);
  const panePressureActions =
    'onDiscardIncoming: () => void; onCancelRetention: () => void;\n' +
    "Button('Release older'); Button('Discard incoming'); Button('Cancel query');\n";
  assert.match(fileArchitectureViolations(resultPane, resolver + panePressureActions).join('\n'),
    /remain visible/);
  const visiblePressureActions = resolver + panePressureActions +
    'if (this.resultTabs().length > 0 && !this.retentionBlocked) {}\n' +
    'if (!this.retentionBlocked && this.selectedResult() !== null) {}\n' +
    'if (!this.retentionBlocked && this.showExportOptions) {}\n';
  assert.match(fileArchitectureViolations(resultPane, visiblePressureActions).join('\n'),
    /take precedence/);
  const prioritizedPressureActions = visiblePressureActions +
    'contentMode() { return resultPaneContentMode(this.retentionBlocked, this.selectedPane); }\n' +
    'if (this.contentMode() === ResultPaneContentMode.Pressure) {}\n';
  assert.match(fileArchitectureViolations(resultPane, prioritizedPressureActions).join('\n'),
    /horizontally scrollable/);
  assert.deepEqual(fileArchitectureViolations(resultPane, prioritizedPressureActions +
    "retentionPressureContent() { Scroll() { Row({ space: 8 }) { Button('Release older').height(44); " +
    "Button('Discard incoming').height(44); Button('Cancel query').height(44); } }\n" +
    '.scrollable(ScrollDirection.Horizontal) }'), []);

  const sqlWorkspace = 'entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets';
  const limits = "{ value: 'Rows: 10,000' }, { value: 'Rows: 50,000' }\n" +
    'private resultLimitValues: number[] = [100, 500, 1000, 5000, 10000, 50000];\n';
  assert.match(fileArchitectureViolations(sqlWorkspace, limits).join('\n'), /retention pressure/);
  const pressureActions =
    'onDiscardIncoming: (): void => { this.discardIncomingResult(); },\n' +
    'onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },\n';
  assert.match(fileArchitectureViolations(sqlWorkspace, limits + pressureActions).join('\n'),
    /post-decision/);
  assert.deepEqual(fileArchitectureViolations(sqlWorkspace, limits + pressureActions +
    "if (context.retentionStopRequested && event.event === 'rowChunk') {\n" +
    '  if (execution !== null) execution.acknowledge(event.sequence);\n' +
    "  return;\n}\n.height(this.editorTrackHidden() ? 0 : '100%')\n" +
    ".height(this.resultTrackHidden() ? 0 : '100%')"), []);
});

test('rejects raw exception data in Logger calls', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const unsafeCalls = [
    "Logger.e(LogTag.Worker, 'failed: ' + error.message);",
    "Logger.e(LogTag.Worker, 'failed: ' + response.errorMessage);",
    "Logger.w(LogTag.Net, 'failed: ' + asMessage(error));",
    'Logger.e(LogTag.App, JSON.stringify(error));',
    'Logger.w(LogTag.Net, `failed ${error}`);',
    "Logger.e(LogTag.App, 'failed: ' + String(err));",
    "Logger.e(LogTag.App, 'failed: ' + e);",
    "Logger.e(LogTag.App, 'failed: ' + (error as OrcaSqlError).message);",
    "Logger.e(LogTag.App, 'failed: ' + (error as OrcaSqlError));",
    "Logger.e(LogTag.App, 'failed: ' + asMessage(error as Object));",
    'Logger.e(LogTag.App, JSON.stringify(error as OrcaSqlError));',
    'Logger.w(LogTag.Net, `failed ${error as OrcaSqlError}`);',
    "Logger.e(LogTag.App, 'failed: ' + String(error as Object));"
  ];
  for (const call of unsafeCalls) {
    assert.match(fileArchitectureViolations(path, call)[0] ?? '', /raw exception/);
  }
});

test('finds Logger calls through trivia and Logger aliases', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  assert.match(fileArchitectureViolations(path,
    "Logger /* receiver */ . /* level */ e /* call */ (LogTag.App, error.message);")[0] ?? '',
  /raw exception/);
  for (const level of ['d', 'i', 'w', 'e', 'f']) {
    const source = "const L = Logger;\nL." + level + "(LogTag.App, 'failed: ' + error.message);";
    assert.match(fileArchitectureViolations(path, source)[0] ?? '', /raw exception/);
  }
  assert.match(fileArchitectureViolations(path,
    "import { Logger as AppLogger } from '@arkdb/mysql';\n" +
      "AppLogger.e(LogTag.App, JSON.stringify(error));")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    '(Logger).e(LogTag.App, error.message);')[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    '(Logger as LoggerFacade).e(LogTag.App, error.message);')[0] ?? '', /raw exception/);

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = Logger;\nL.e(LogTag.App, 'failed error=' + L.errorToken(error));"), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    '(Logger).e(LogTag.App, (Logger).errorToken(error));'), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = OtherLogger;\nL.e(LogTag.App, 'failed: ' + error.message);"), []);
});

test('recognizes parenthesized and multi-declarator Logger aliases', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const unsafeSources = [
    "const L = (Logger);\nL.e(LogTag.App, error.message);",
    "const L = Logger, marker = 0;\nL.e(LogTag.App, error.message);",
    "const marker = 0, L = (Logger);\nL.e(LogTag.App, error.message);",
    "const marker: Map<string, number> = values, L = Logger;\n" +
      'L.e(LogTag.App, error.message);',
    "const marker = a<b, L = Logger;\nL.e(LogTag.App, error.message);",
    "const L = (Logger)\nL.e(LogTag.App, error.message);"
  ];
  for (const source of unsafeSources) {
    assert.match(fileArchitectureViolations(path, source)[0] ?? '', /raw exception/);
  }

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = (Logger), marker = 0;\nL.e(LogTag.App, L.errorToken(error));"), []);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(): void {\n" +
      "  const value: Map<string, L> = values;\n  L.e(LogTag.App, error.message);\n}")[0] ?? '',
  /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = OtherLogger;\nfunction write(): void {\n" +
      "  const L = Logger;\n  L.e(LogTag.App, error.message);\n}")[0] ?? '', /raw exception/);
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = OtherLogger;\nfunction write(): void {\n" +
      "  const L = Logger;\n  L.e(LogTag.App, L.errorToken(error));\n}"), []);
});

test('rejects mutable Logger aliases', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const mutableAliases = [
    "let L = Logger;\nL.e(LogTag.App, error.message);",
    "var L = (Logger);\nL.e(LogTag.App, L.errorToken(error));"
  ];
  for (const source of mutableAliases) {
    assert.match(fileArchitectureViolations(path, source)[0] ?? '', /mutable Logger alias/);
  }
  assert.deepEqual(fileArchitectureViolations('entry/src/main/ets/workers/good.ets',
    "let L = OtherLogger;\nL.e(LogTag.App, error.message);"), []);
  assert.match(fileArchitectureViolations(path,
    "let L = OtherLogger;\nL = Logger;\nL.e(LogTag.App, error.message);")[0] ?? '',
  /mutable Logger alias/);
  assert.match(fileArchitectureViolations(path,
    "let L: LoggerFacade;\nL = Logger;\nL.e(LogTag.App, error.message);")[0] ?? '',
  /mutable Logger alias/);
});

test('does not trust shadowed Logger aliases', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const longReturnType = 'Promise<' + 'A'.repeat(300) + '>';
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(L: Formatter): void {\n" +
      "  Logger.e(LogTag.App, L.mask(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write<T>(L: Formatter): void {\n" +
      "  Logger.e(LogTag.App, L.errorToken(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nclass Writer {\n  write<T>(L: Formatter): void {\n" +
      "    Logger.e(LogTag.App, L.mask(error.message));\n  }\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(): void {\n  const L = OtherLogger;\n" +
      "  Logger.e(LogTag.App, L.errorToken(error));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(): void {\n" +
      "  class L { static mask(value: string): string { return value; } }\n" +
      "  Logger.e(LogTag.App, L.mask(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(): void {\n" +
      "  function L(value: string): string { return value; }\n" +
      "  Logger.e(LogTag.App, L(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nconst write = (L: Formatter): void => " +
      "Logger.e(LogTag.App, L.mask(error.message));")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(L: Formatter): " + longReturnType + " {\n" +
      "  Logger.e(LogTag.App, L.mask(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nconst write = (L: Formatter): " + longReturnType + ' => ' +
      "Logger.e(LogTag.App, L.mask(error.message));")[0] ?? '', /raw exception/);

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = Logger;\nfunction write(L: Formatter): void {\n" +
      "  L.e(LogTag.App, error.message);\n}"), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = Logger;\nfunction write(): void {\n" +
      "  L.e(LogTag.App, L.errorToken(error));\n}"), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = Logger;\nconst write = (L: Formatter): void => " +
      "L.e(LogTag.App, error.message);"), []);
});

test('limits loop alias shadows to the loop statement', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const source = "const L = Logger;\nfunction write(values: Formatter[]): void {\n" +
    "  for (const L of values) {\n    L.e(LogTag.App, error.message);\n  }\n" +
    "  L.e(LogTag.App, error.message);\n}";
  const rawViolations = fileArchitectureViolations(path, source)
    .filter(violation => violation.includes('raw exception'));
  assert.equal(rawViolations.length, 1);
  const asyncSource =
    "const L = Logger;\nasync function write(values: AsyncIterable<Formatter>): Promise<void> {\n" +
    "  for await (const L of values) {\n    L.e(LogTag.App, error.message);\n  }\n" +
    "  L.e(LogTag.App, error.message);\n}";
  const asyncRawViolations = fileArchitectureViolations(path, asyncSource)
    .filter(violation => violation.includes('raw exception'));
  assert.equal(asyncRawViolations.length, 1);
  const compoundSource =
    "const L = Logger;\nfunction write(values: Formatter[], ready: boolean): void {\n" +
    "  for (const L of values) if (ready) {}\n  L.e(LogTag.App, error.message);\n}";
  const compoundRawViolations = fileArchitectureViolations(path, compoundSource)
    .filter(violation => violation.includes('raw exception'));
  assert.equal(compoundRawViolations.length, 1);
  const switchSource =
    "const L = Logger;\nfunction write(values: Formatter[], mode: number): void {\n" +
    "  for (const L of values) switch (mode) {}\n  L.e(LogTag.App, error.message);\n}";
  const switchRawViolations = fileArchitectureViolations(path, switchSource)
    .filter(violation => violation.includes('raw exception'));
  assert.equal(switchRawViolations.length, 1);
  const labeledSource =
    "const L = Logger;\nfunction write(values: Formatter[]): void {\n" +
    "  for (const L of values) body: {}\n  L.e(LogTag.App, error.message);\n}";
  const labeledRawViolations = fileArchitectureViolations(path, labeledSource)
    .filter(violation => violation.includes('raw exception'));
  assert.equal(labeledRawViolations.length, 1);

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    "const L = Logger;\nfunction write(values: Formatter[]): void {\n" +
      "  for (const L of values) {\n    L.e(LogTag.App, error.message);\n  }\n" +
      "  L.e(LogTag.App, L.errorToken(error));\n}"), []);
});

test('parses only top-level parameter separators for alias shadows', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(value: Map<string, L>): void {\n" +
      "  L.e(LogTag.App, error.message);\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(value: Map <string, L>): void {\n" +
      "  L.e(LogTag.App, error.message);\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(value: Map<string, number>, L: Formatter): void {\n" +
      "  Logger.e(LogTag.App, L.mask(error.message));\n}")[0] ?? '', /raw exception/);
  assert.match(fileArchitectureViolations(path,
    "const L = Logger;\nfunction write(value: boolean = a<b, L: Formatter): void {\n" +
      "  Logger.e(LogTag.App, L.mask(error.message));\n}")[0] ?? '', /raw exception/);

  assert.deepEqual(fileArchitectureViolations('entry/src/main/ets/workers/good.ets',
    "const L = Logger;\nfunction write(value: Map<string, L>): void {\n" +
      "  L.e(LogTag.App, L.errorToken(error));\n}"), []);
});

test('keeps regex literals from hiding Logger calls', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const unsafeSources = [
    String.raw`const quote = /[\"]/;
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`Logger.e(LogTag.App, /[)]/.test(value) ? error.message : 'failed');`,
    String.raw`if (ready) /[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`if (ready) {} /[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`function noop(): void {}
/[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`try {} catch {}
/[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`class Box<T> {}
/[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`class Box<T = string> {}
/[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`function make(): { value: string } {}
/[\"]/ .test(value);
Logger.e(LogTag.App, 'failed: ' + error.message);`,
    String.raw`while (ready) {
  if (stop) break
  /[\"]/ .test(value);
  Logger.e(LogTag.App, error.message);
}`,
    String.raw`outer: while (ready) {
  if (stop) continue outer
  /[\"]/ .test(value);
  Logger.e(LogTag.App, error.message);
}`,
    String.raw`label: {}
/[\"]/ .test(value);
Logger.e(LogTag.App, error.message);`,
    "const ratio = {} / count;\nLogger.e(LogTag.App, 'failed: ' + error.message);",
    "const ratio = total / count;\nLogger.e(LogTag.App, 'failed: ' + error.message);"
  ];
  for (const source of unsafeSources) {
    assert.match(fileArchitectureViolations(path, source)[0] ?? '', /raw exception/);
  }

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    String.raw`const quote = /[\"]/;
Logger.e(LogTag.App, 'failed error=' + Logger.errorToken(error));`), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    String.raw`Logger.i(LogTag.App, /[)]/.test(value) ? 'matched' : 'not matched');`), []);
});

test('rejects optional and trivia-separated raw message properties', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const unsafeCalls = [
    'Logger.e(LogTag.App, response?.errorMessage);',
    'Logger.e(LogTag.App, response. /* platform */ errorMessage);',
    'Logger.e(LogTag.App, error /* platform */ ?. message);'
  ];
  for (const call of unsafeCalls) {
    assert.match(fileArchitectureViolations(path, call)[0] ?? '', /raw exception/);
  }
});

test('does not trust Logger names inside member chains', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const unsafeCalls = [
    'Logger.e(LogTag.App, Other.Logger.mask(error.message));',
    'Logger.e(LogTag.App, Other. /* formatter */ Logger.errorToken(error.message));'
  ];
  for (const call of unsafeCalls) {
    assert.match(fileArchitectureViolations(path, call)[0] ?? '', /raw exception/);
  }
  assert.deepEqual(fileArchitectureViolations('entry/src/main/ets/workers/good.ets',
    'Other.Logger.e(LogTag.App, error.message);'), []);
});

test('trusts Logger import aliases only from Logger modules', () => {
  const path = 'entry/src/main/ets/workers/bad.ets';
  const mixedImports = "import { Logger } from '@arkdb/mysql';\n" +
    "import { Logger as Formatter } from './diagnostics/Logger';\n" +
    'Logger.e(LogTag.App, Formatter.mask(error.message));';
  assert.match(fileArchitectureViolations(path, mixedImports)[0] ?? '', /raw exception/);

  const safePath = 'entry/src/main/ets/workers/good.ets';
  assert.deepEqual(fileArchitectureViolations(safePath,
    "import { Logger as AppLogger } from '@arkdb/mysql';\n" +
      "AppLogger.e(LogTag.App, AppLogger.errorToken(error));"), []);
  assert.deepEqual(fileArchitectureViolations(safePath,
    "import { Logger as Formatter } from './Formatter';\n" +
      'Formatter.e(LogTag.App, error.message);'), []);
  assert.deepEqual(fileArchitectureViolations(
    'orcasql_core/src/main/ets/core/transport/good.ets',
    "import { Logger as CoreLogger } from '../diagnostics/Logger';\n" +
      "CoreLogger.e(LogTag.Net, CoreLogger.errorToken(error));"), []);
});

test('allows tokenized diagnostics, typed metadata, and surfaced error detail', () => {
  const path = 'entry/src/main/ets/workers/good.ets';
  const safeCalls = [
    "Logger.w(LogTag.Net, 'failed error=' + Logger.errorToken(error));",
    "Logger.w(LogTag.Net, 'host=' + Logger.mask(host) + ' dur=' + durationMs + ' count=' + count);",
    "Logger.e(LogTag.App, 'failed kind=' + error.kind + ' code=' + error.code + " +
      "' sqlState=' + error.sqlState);",
    "Logger.e(LogTag.App, 'failed kind=' + (error as OrcaSqlError).kind + " +
      "' code=' + (error as OrcaSqlError).code + " +
      "' sqlState=' + (error as OrcaSqlError).sqlState);",
    "Logger.e(LogTag.App, 'failed code=' + (err as OrcaSqlError)?.code + " +
      "' kind=' + (e as OrcaSqlError)?.kind);",
    "Logger.i(LogTag.Ability, 'restored ' + JSON.stringify(bundleVersion));",
    "Logger.i(LogTag.App, 'static error.message and asMessage(error) text');",
    "throw OrcaSqlError.network('failed: ' + asMessage(error));"
  ];
  for (const call of safeCalls) {
    assert.deepEqual(fileArchitectureViolations(path, call), []);
  }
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

test('rejects unreplaced DevEco template strings', () => {
  const shipped = '{"string":[{"name":"EntryAbility_label","value":"OrcaSQL"},' +
    '{"name":"EntryAbility_desc","value":"Run SQL queries"}]}';
  assert.deepEqual(templateStringViolations(shipped), []);
  assert.match(templateStringViolations(
    '{"string":[{"name":"EntryAbility_label","value":"label"}]}')[0] ?? '',
  /EntryAbility_label still uses the DevEco template value/);
  assert.match(templateStringViolations(
    '{"string":[{"name":"module_desc","value":"module description"}]}')[0] ?? '',
  /module_desc still uses the DevEco template value/);
});

test('requires the platform announcement field for accessibility', () => {
  assert.deepEqual(accessibilityAnnouncementViolations(
    'textAnnouncedForAccessibility: message,'), []);
  assert.match(accessibilityAnnouncementViolations(
    'text: message,\ndescription: message,\ncontents: [message]')[0] ?? '',
  /must send textAnnouncedForAccessibility/);
});

test('current workspace satisfies architecture guards', async () => {
  assert.deepEqual(await findArchitectureViolations(new URL('../..', import.meta.url)), []);
});