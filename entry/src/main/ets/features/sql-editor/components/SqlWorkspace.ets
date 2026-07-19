import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { DatabaseSessionStatus, QueryOptions } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { StatementExecutionHandle, TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { RpcEvent, RpcResponse } from '../../../infrastructure/rpc/RpcMessages';
import { EditorWorkspaceStore } from '../data/EditorWorkspaceStore';
import { QueryHistoryStore } from '../data/QueryHistoryStore';
import { EditorBridgeEvent, EditorExecutionRequest, EditorExecutionStatement, EditorSnapshotPayload } from
  '../model/EditorBridgeMessages';
import { EditorTab } from '../model/EditorTab';
import { QueryExecutionState } from '../model/QueryExecution';
import { QueryHistoryEntry, QueryHistoryOutcome } from '../model/QueryHistory';
import { SqlDialectProfile } from '../model/SqlDialectProfile';
import { decodeExecutionSummary, decodeResultEnd, decodeResultStart,
  decodeStatementProgress } from '../services/ResultEventCodec';
import { requireSqlDialectProfile } from '../services/SqlDialectRegistry';
import { autocommitChangeAction, AutocommitChangeAction, stopAction, StopAction,
  transactionCommandEnabled } from '../services/SessionControlPolicy';
import { ExecutionAdvance, ExecutionAdvanceKind, ExecutionDispatch, ScriptErrorPolicy,
  SqlExecutionCoordinator } from '../services/SqlExecutionCoordinator';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';
import { WorkspaceExecutionState, WorkspaceSessionState, WorkspaceViewModel } from
  '../services/WorkspaceViewModel';
import { CodeEditorHost } from './CodeEditorHost';
import { ResultPane } from './ResultPane';

@Component
export struct SqlWorkspace {
  @Prop profileId: string;
  @Prop profileName: string;
  @Prop driverId: string;
  @Prop schema: string;
  @State private editorStatus: string = 'Loading local editor...';
  @State private loadedRows: number = 0;
  @State private running: boolean = false;
  @State private resultRevision: number = 0;
  @State private retentionBlocked: boolean = false;
  @State private sessionConnected: boolean = false;
  @State private supportsTransactions: boolean = false;
  @State private supportsGracefulCancel: boolean = false;
  @State private autocommit: boolean = true;
  @State private inTransaction: boolean = false;
  @State private tlsActive: boolean = false;
  @State private sessionCommandPending: boolean = false;
  @State private cancelling: boolean = false;
  @State private showForceDisconnectConfirm: boolean = false;
  @State private showAutocommitResolution: boolean = false;
  @State private timeoutIndex: number = 0;
  @State private scriptErrorPolicyIndex: number = 0;
  @State private historyEntries: QueryHistoryEntry[] = [];
  @State private historyStorageFailed: boolean = false;
  @State private editorActivationRevision: number = 0;
  @State private activeTabId: string = '';
  @State private visibleTabs: EditorTab[] = [];
  openEditorSession: (sessionId: string, tabId: string) => Promise<TestResult> =
    (sessionId: string, tabId: string): Promise<TestResult> => Promise.resolve(new TestResult());
  executeStatement: (sessionId: string, runId: string, statementId: string, sql: string,
    options: QueryOptions, onEvent: (event: RpcEvent) => void) => StatementExecutionHandle | null =
    (sessionId: string, runId: string, statementId: string, sql: string,
      options: QueryOptions, onEvent: (event: RpcEvent) => void): StatementExecutionHandle | null => null;
  closeEditorSession: (sessionId: string) => Promise<void> =
    (sessionId: string): Promise<void> => Promise.resolve();
  forceDisconnectEditorSession: (sessionId: string, statementId: string) => Promise<void> =
    (sessionId: string, statementId: string): Promise<void> => Promise.resolve();
  cancelStatement: (sessionId: string, statementId: string) => Promise<void> =
    (sessionId: string, statementId: string): Promise<void> => Promise.resolve();
  setSessionAutocommit: (sessionId: string, enabled: boolean) => Promise<DatabaseSessionStatus> =
    (sessionId: string, enabled: boolean): Promise<DatabaseSessionStatus> =>
      Promise.resolve(new DatabaseSessionStatus());
  commitSession: (sessionId: string) => Promise<DatabaseSessionStatus> =
    (sessionId: string): Promise<DatabaseSessionStatus> => Promise.resolve(new DatabaseSessionStatus());
  rollbackSession: (sessionId: string) => Promise<DatabaseSessionStatus> =
    (sessionId: string): Promise<DatabaseSessionStatus> => Promise.resolve(new DatabaseSessionStatus());
  loadCompletionMetadata: (schema: string, objectName: string) => Promise<string> =
    (schema: string, objectName: string): Promise<string> => Promise.resolve('');

  private sessionReady: boolean = false;
  private sessionOpening: Promise<TestResult> | null = null;
  private activeExecution: StatementExecutionHandle | null = null;
  private timeoutStopRequested: boolean = false;
  private executionCoordinator: SqlExecutionCoordinator = new SqlExecutionCoordinator(
    (): string => util.generateRandomUUID(true), (): number => Date.now());
  private lifecycleVersion: number = 0;
  private workspaceVisible: boolean = false;
  private resultStore: WorkspaceResultStore = new WorkspaceResultStore();
  private resultStores: Map<string, WorkspaceResultStore> = new Map<string, WorkspaceResultStore>();
  private pendingChunkEvent: RpcEvent | null = null;
  private pendingChunkExecution: StatementExecutionHandle | null = null;
  private workspaceStore: EditorWorkspaceStore | null = null;
  private historyStore: QueryHistoryStore | null = null;
  workspaceModel: WorkspaceViewModel = new WorkspaceViewModel();
  private initialEditorText: string = '';
  private initialDocumentVersion: number = 0;
  private initialSelectionAnchor: number = 0;
  private initialSelectionHead: number = 0;
  private editorDirty: boolean = true;
  private timeoutOptions: SelectOption[] = [
    { value: 'Timeout: Off' },
    { value: 'Timeout: 5 s' },
    { value: 'Timeout: 15 s' },
    { value: 'Timeout: 30 s' },
    { value: 'Timeout: 60 s' }
  ];
  private timeoutLabels: string[] = ['Timeout: Off', 'Timeout: 5 s', 'Timeout: 15 s',
    'Timeout: 30 s', 'Timeout: 60 s'];
  private timeoutValues: number[] = [0, 5000, 15000, 30000, 60000];
  private scriptErrorPolicyOptions: SelectOption[] = [
    { value: 'Stop on error' },
    { value: 'Continue on error' }
  ];
  private scriptErrorPolicyLabels: string[] = ['Stop on error', 'Continue on error'];
  private scriptErrorPolicies: ScriptErrorPolicy[] = [
    ScriptErrorPolicy.StopOnError,
    ScriptErrorPolicy.ContinueAfterError
  ];

  private initialSql(): string {
    const context = this.schema.length > 0 ? this.schema : 'your database';
    return '-- ' + this.profileName + ' / ' + context + '\n' +
      '\nSELECT 1;';
  }

  private dialectProfile(): SqlDialectProfile {
    return requireSqlDialectProfile(this.driverId);
  }

  private onEditorEvent(event: EditorBridgeEvent): void {
    if (event.event === 'ready') {
      this.editorStatus = 'MySQL editor ready';
    } else if (event.event === 'documentChanged') {
      const tab = this.workspaceModel.tabById(event.tabId);
      if (tab !== null && tab.profileId === this.profileId) {
        this.workspaceModel.markDirty(event.tabId, true);
        this.refreshVisibleTabs();
        if (event.tabId === this.tabId()) {
          this.editorDirty = true;
          this.editorStatus = 'Draft changed locally';
        }
      }
    } else if (event.event === 'snapshot') {
      this.persistEditorSnapshot(event);
    } else if (event.event === 'executeRequested') {
      this.editorStatus = 'Preparing statement...';
    } else if (event.event === 'bridgeError') {
      this.editorStatus = 'Editor bridge error';
    }
  }

  private persistEditorSnapshot(event: EditorBridgeEvent): void {
    if (!Number.isSafeInteger(event.documentVersion) || event.documentVersion < 0) return;
    const payload = event.payload as EditorSnapshotPayload;
    if (typeof payload.text !== 'string' || !Number.isSafeInteger(payload.anchor) ||
      !Number.isSafeInteger(payload.head) || payload.anchor < 0 || payload.head < 0 ||
      payload.anchor > payload.text.length || payload.head > payload.text.length) return;
    const tab = this.workspaceModel.tabById(event.tabId);
    if (tab === null || tab.profileId !== this.profileId) return;
    this.workspaceModel.updateDocument(tab.id, payload.text, event.documentVersion,
      tab.dirty, payload.anchor, payload.head);
    if (this.workspaceVisible && event.tabId === this.tabId()) this.workspaceModel.activateTab(tab.id);
    this.refreshVisibleTabs();
    if (this.workspaceStore === null) return;
    try {
      this.workspaceStore.scheduleSave(this.workspaceModel.snapshot());
      if ((event.requestId === 'persist-background' || event.requestId === 'persist-disappear') &&
        !this.workspaceStore.flush()) {
        this.editorStatus = 'Local draft could not be saved';
      }
    } catch (error) {
      this.editorStatus = 'Local draft could not be saved';
    }
  }

  private restoreEditorDraft(): void {
    const ctx = getContext(this) as common.Context;
    const privateDir = ctx.filesDir + '/sql-editor-private';
    this.workspaceStore = new EditorWorkspaceStore(privateDir);
    this.historyStore = new QueryHistoryStore(privateDir);
    this.historyEntries = this.historyStore.load();
    if (!this.workspaceModel.isInitialized) {
      this.workspaceModel.restore(this.workspaceStore.load());
    }
    const active = this.workspaceModel.activeTab();
    let recovered = active !== null && active.profileId === this.profileId ? active :
      this.workspaceModel.tabById(this.defaultTabId());
    const profileTabs = this.workspaceModel.tabsForProfile(this.profileId);
    if (recovered === null && profileTabs.length > 0) recovered = profileTabs[0];
    if (recovered === null) {
      recovered = this.workspaceModel.openTab(this.newEditorTab(this.defaultTabId(), 'Query 1'));
    } else {
      this.workspaceModel.activateTab(recovered.id);
    }
    this.applyActiveTab(recovered);
    this.refreshVisibleTabs();
    this.editorStatus = recovered.documentVersion > 0 ? 'Recovered local draft' : 'MySQL editor ready';
  }

  private newEditorTab(tabId: string, title: string): EditorTab {
    const tab = new EditorTab();
    tab.id = tabId;
    tab.title = title;
    tab.text = this.initialSql();
    tab.documentVersion = 0;
    tab.dirty = true;
    tab.profileId = this.profileId;
    tab.schema = this.schema;
    return tab;
  }

  private defaultTabId(): string {
    return 'query-' + this.profileId;
  }

  private tabId(): string {
    return this.activeTabId.length > 0 ? this.activeTabId : this.defaultTabId();
  }

  private refreshVisibleTabs(): void {
    this.visibleTabs = this.workspaceModel.tabsForProfile(this.profileId);
  }

  private resultStoreFor(tabId: string): WorkspaceResultStore {
    let store = this.resultStores.get(tabId);
    if (store === undefined) {
      store = new WorkspaceResultStore();
      this.resultStores.set(tabId, store);
    }
    return store;
  }

  private applyActiveTab(tab: EditorTab): void {
    this.activeTabId = tab.id;
    this.initialEditorText = tab.text;
    this.initialDocumentVersion = tab.documentVersion;
    this.initialSelectionAnchor = tab.selectionAnchor;
    this.initialSelectionHead = tab.selectionHead;
    this.editorDirty = tab.dirty;
    this.resultStore = this.resultStoreFor(tab.id);
    const runtime = this.workspaceModel.runtime(tab.id);
    this.sessionReady = runtime.sessionState === WorkspaceSessionState.Ready;
    this.sessionConnected = this.sessionReady;
    this.supportsTransactions = runtime.supportsTransactions;
    this.supportsGracefulCancel = runtime.supportsGracefulCancel;
    this.tlsActive = runtime.tlsActive;
    this.autocommit = runtime.autocommit;
    this.inTransaction = runtime.inTransaction;
    this.sessionCommandPending = runtime.commandPending;
    this.loadedRows = this.loadedRowsFor(this.resultStore);
    this.running = false;
    this.cancelling = false;
    this.retentionBlocked = false;
    this.showForceDisconnectConfirm = false;
    this.showAutocommitResolution = false;
    this.sessionOpening = null;
    this.activeExecution = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.executionCoordinator.abort();
  }

  private loadedRowsFor(store: WorkspaceResultStore): number {
    let loaded = 0;
    for (const result of store.allResults()) {
      loaded = this.safeHistoryCount(loaded, result.loadedRowCount);
    }
    return loaded;
  }

  private tabChangeBlocked(): boolean {
    if (this.running || this.activeExecution !== null || this.sessionOpening !== null) {
      this.editorStatus = 'Wait for the active statement before switching tabs';
      return true;
    }
    if (this.sessionCommandPending) {
      this.editorStatus = 'Wait for the transaction command before switching tabs';
      return true;
    }
    return false;
  }

  private activateDocumentTab(tabId: string): void {
    if (tabId === this.tabId() || this.tabChangeBlocked()) return;
    const tab = this.workspaceModel.tabById(tabId);
    if (tab === null || tab.profileId !== this.profileId) return;
    this.workspaceModel.activateTab(tab.id);
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.editorStatus = this.inTransaction ? 'Switched tab · transaction open' : 'Switched tab';
    this.scheduleWorkspaceSave();
  }

  private createQueryTab(): void {
    if (this.tabChangeBlocked()) return;
    const tabId = 'query-' + util.generateRandomUUID(true);
    const tab = this.newEditorTab(tabId, this.nextQueryTitle());
    this.workspaceModel.openTab(tab);
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.editorStatus = 'New query';
    this.scheduleWorkspaceSave();
  }

  private nextQueryTitle(): string {
    let number = 1;
    const used = new Set<string>();
    for (const tab of this.workspaceModel.tabsForProfile(this.profileId)) used.add(tab.title);
    while (used.has('Query ' + number)) number++;
    return 'Query ' + number;
  }

  private scheduleWorkspaceSave(): void {
    if (this.workspaceStore === null) return;
    try {
      this.workspaceStore.scheduleSave(this.workspaceModel.snapshot());
    } catch (error) {
      this.editorStatus = 'Local draft could not be saved';
    }
  }

  private tabLabel(tab: EditorTab): string {
    const runtime = this.workspaceModel.runtime(tab.id);
    if (runtime.executionState === WorkspaceExecutionState.Running) return tab.title + ' [running]';
    if (runtime.inTransaction) return tab.title + ' [transaction]';
    return tab.title + (tab.dirty ? ' *' : '');
  }

  private sessionId(): string {
    return 'editor:' + this.profileId + ':' + this.tabId();
  }

  private setWorkspaceExecutionState(state: WorkspaceExecutionState): void {
    if (this.workspaceModel.tabById(this.tabId()) !== null) {
      this.workspaceModel.setExecutionState(this.tabId(), state);
    }
  }

  private setWorkspaceCommandPending(pending: boolean): void {
    this.sessionCommandPending = pending;
    if (this.workspaceModel.tabById(this.tabId()) !== null) {
      this.workspaceModel.setCommandPending(this.tabId(), pending);
    }
  }

  private setWorkspaceSessionState(state: WorkspaceSessionState): void {
    if (this.workspaceModel.tabById(this.tabId()) !== null) {
      this.workspaceModel.setSessionState(this.tabId(), state, this.sessionId(),
        this.supportsTransactions, this.autocommit, this.inTransaction,
        this.supportsGracefulCancel, this.tlsActive);
    }
  }

  private ensureSession(): Promise<TestResult> {
    if (this.sessionReady) {
      const ready = new TestResult();
      ready.ok = true;
      return Promise.resolve(ready);
    }
    if (this.sessionOpening !== null) {
      return this.sessionOpening;
    }
    this.setWorkspaceSessionState(WorkspaceSessionState.Opening);
    const opening = this.openEditorSession(this.sessionId(), this.tabId());
    this.sessionOpening = opening;
    return opening.then(
      (result: TestResult): TestResult => {
        this.sessionOpening = null;
        this.sessionReady = result.ok;
        if (result.ok) this.applySessionOpen(result);
        else this.setWorkspaceSessionState(WorkspaceSessionState.Disconnected);
        return result;
      },
      (error: Object): TestResult => {
        this.sessionOpening = null;
        this.setWorkspaceSessionState(WorkspaceSessionState.Disconnected);
        throw error as Error;
      }
    );
  }

  private applySessionOpen(result: TestResult): void {
    this.sessionConnected = true;
    this.supportsTransactions = result.supportsTransactions;
    this.supportsGracefulCancel = result.supportsGracefulCancel;
    this.autocommit = result.autocommit;
    this.inTransaction = result.inTransaction;
    this.tlsActive = result.tlsActive;
    this.setWorkspaceSessionState(WorkspaceSessionState.Ready);
  }

  private applySessionStatus(status: DatabaseSessionStatus): void {
    this.autocommit = status.autocommit;
    this.inTransaction = status.inTransaction;
    this.setWorkspaceSessionState(WorkspaceSessionState.Ready);
  }

  private applyResponseStatus(response: RpcResponse): void {
    this.autocommit = response.autocommit;
    this.inTransaction = response.inTransaction;
    this.setWorkspaceSessionState(WorkspaceSessionState.Ready);
  }

  private applyResultStatus(autocommit: boolean, inTransaction: boolean): void {
    this.autocommit = autocommit;
    this.inTransaction = inTransaction;
    this.setWorkspaceSessionState(WorkspaceSessionState.Ready);
  }

  private requestAutocommit(enabled: boolean): void {
    const action = autocommitChangeAction(this.sessionConnected, this.supportsTransactions,
      this.running, this.sessionCommandPending, this.autocommit, this.inTransaction, enabled);
    if (action === AutocommitChangeAction.ResolveTransaction) {
      this.showAutocommitResolution = true;
      return;
    }
    if (action === AutocommitChangeAction.Apply) this.applyAutocommit(enabled);
  }

  private applyAutocommit(enabled: boolean): void {
    this.setWorkspaceCommandPending(true);
    this.setSessionAutocommit(this.sessionId(), enabled).then(
      (status: DatabaseSessionStatus): void => {
        this.applySessionStatus(status);
        this.setWorkspaceCommandPending(false);
        this.editorStatus = enabled ? 'Autocommit enabled' : 'Manual transaction mode';
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private runTransactionCommand(commit: boolean): void {
    if (!transactionCommandEnabled(this.sessionConnected, this.supportsTransactions,
      this.running, this.sessionCommandPending, this.inTransaction)) return;
    this.setWorkspaceCommandPending(true);
    const operation = commit ? this.commitSession(this.sessionId()) : this.rollbackSession(this.sessionId());
    operation.then(
      (status: DatabaseSessionStatus): void => {
        this.applySessionStatus(status);
        this.setWorkspaceCommandPending(false);
        this.editorStatus = commit ? 'Transaction committed' : 'Transaction rolled back';
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private resolveTransactionAndEnableAutocommit(commit: boolean): void {
    if (!this.showAutocommitResolution || this.sessionCommandPending) return;
    this.showAutocommitResolution = false;
    this.setWorkspaceCommandPending(true);
    const resolution = commit ? this.commitSession(this.sessionId()) : this.rollbackSession(this.sessionId());
    resolution.then(
      (status: DatabaseSessionStatus): Promise<DatabaseSessionStatus> => {
        this.applySessionStatus(status);
        return this.setSessionAutocommit(this.sessionId(), true);
      }
    ).then(
      (status: DatabaseSessionStatus): void => {
        this.applySessionStatus(status);
        this.setWorkspaceCommandPending(false);
        this.editorStatus = commit ? 'Committed; autocommit enabled' : 'Rolled back; autocommit enabled';
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private requestStop(): void {
    const statementId = this.executionCoordinator.activeStatementId;
    const action = stopAction(this.running, this.cancelling, statementId,
      this.supportsGracefulCancel);
    if (action === StopAction.ConfirmForceDisconnect) {
      this.showForceDisconnectConfirm = true;
      return;
    }
    if (action !== StopAction.GracefulCancel) return;
    this.executionCoordinator.requestStop(statementId);
    this.cancelling = true;
    this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested);
    this.editorStatus = 'Cancelling statement…';
    this.cancelStatement(this.sessionId(), statementId).catch((error: Object): void => {
      this.cancelling = false;
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Running);
      this.showForceDisconnectConfirm = true;
      this.editorStatus = 'Graceful Stop failed; force disconnect is available';
    });
  }

  private forceDisconnect(): void {
    const statementId = this.executionCoordinator.activeStatementId;
    if (!this.showForceDisconnectConfirm || statementId.length === 0) return;
    this.executionCoordinator.requestStop(statementId);
    this.showForceDisconnectConfirm = false;
    this.cancelling = true;
    this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested);
    this.editorStatus = 'Force disconnecting editor session…';
    this.forceDisconnectEditorSession(this.sessionId(), statementId).then(
      (): void => {
        this.failActiveStatement('unknownOutcome', 'Editor session force-disconnected; statement outcome is unknown.');
        this.sessionReady = false;
        this.sessionConnected = false;
        this.supportsTransactions = false;
        this.supportsGracefulCancel = false;
        this.inTransaction = false;
        this.setWorkspaceSessionState(WorkspaceSessionState.Disconnected);
        this.clearRun();
        this.running = false;
        this.cancelling = false;
        this.editorStatus = 'Force disconnected · statement outcome unknown';
      },
      (error: Object): void => {
        this.cancelling = false;
        this.setWorkspaceExecutionState(WorkspaceExecutionState.Running);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private onExecute(request: EditorExecutionRequest): void {
    if (request.tabId !== this.tabId()) {
      this.editorStatus = 'The active tab changed; run the statement again';
      return;
    }
    if (this.running) {
      this.editorStatus = 'A statement is already running';
      return;
    }
    if (this.sessionCommandPending || this.showAutocommitResolution) {
      this.editorStatus = 'Resolve the pending transaction action before executing';
      return;
    }
    if (request.statements.length === 0) {
      this.editorStatus = 'Nothing to execute';
      return;
    }
    const lifecycle = this.lifecycleVersion;
    this.running = true;
    this.setWorkspaceExecutionState(WorkspaceExecutionState.Planning);
    this.loadedRows = 0;
    this.editorStatus = 'Opening editor session...';
    this.ensureSession()
      .then((result: TestResult): void => {
        if (lifecycle !== this.lifecycleVersion) {
          return;
        }
        if (!result.ok) {
          throw new Error(result.errorMessage.length > 0 ? result.errorMessage : 'Editor session failed to open');
        }
        this.beginRun(request.statements);
      })
      .catch((error: Object): void => {
        if (lifecycle !== this.lifecycleVersion) {
          return;
        }
        this.running = false;
        this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle);
        this.editorStatus = (error as Error).message;
      });
  }

  private beginRun(statements: EditorExecutionStatement[]): void {
    try {
      this.timeoutStopRequested = false;
      const dispatch = this.executionCoordinator.start(statements,
        this.scriptErrorPolicies[this.scriptErrorPolicyIndex]);
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Running);
      this.resultStore.beginRun(dispatch.runId);
      this.bumpResultRevision();
      this.executeDispatch(dispatch);
    } catch (error) {
      this.executionCoordinator.abort();
      this.running = false;
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle);
      this.editorStatus = (error as Error).message;
    }
  }

  private executeDispatch(dispatch: ExecutionDispatch): void {
    const statement = dispatch.statement;
    this.resultStore.beginStatement(dispatch.runId, dispatch.statementId, statement.ordinal,
      statement.startLine, statement.endLine);
    this.bumpResultRevision();
    const options = new QueryOptions();
    options.statementTimeoutMs = this.supportsGracefulCancel ? this.timeoutValues[this.timeoutIndex] : 0;
    options.maxRows = 1000;
    let execution: StatementExecutionHandle | null = null;
    execution = this.executeStatement(this.sessionId(), dispatch.runId,
      dispatch.statementId, statement.sql, options,
      (event: RpcEvent): void => {
        this.onStreamEvent(event, execution);
      });
    if (execution === null) {
      this.resultStore.failStatement(dispatch.runId, dispatch.statementId, 'protocol', 0, '',
        'Execution service is unavailable');
      this.bumpResultRevision();
      this.recordHistory(QueryHistoryOutcome.Failed, 0, '', 0);
      this.executionCoordinator.completeFailure(dispatch.statementId, false);
      this.failRun('Execution service is unavailable');
      return;
    }
    this.activeExecution = execution;
    this.editorStatus = this.statementProgress('Running');
    execution.finalResponse.then(
      (response: RpcResponse): void => { this.finishExecution(execution!.requestId, response); },
      (error: Object): void => { this.failExecution(execution!.requestId, (error as Error).message); }
    );
  }

  private finishCoordinatedRun(advance: ExecutionAdvance): void {
    const statementCount = this.executionCoordinator.statementCount;
    const failureCount = this.executionCoordinator.failureCount;
    const runId = this.executionCoordinator.runId;
    if (advance.kind === ExecutionAdvanceKind.Stopped) {
      this.resultStore.stopRun(runId, this.timeoutStopRequested ?
        QueryExecutionState.TimedOut : QueryExecutionState.Cancelled);
      this.bumpResultRevision();
    }
    this.clearRun();
    this.running = false;
    if (advance.kind === ExecutionAdvanceKind.Stopped) {
      this.editorStatus = 'Stopped after current statement · ' + this.loadedRows + ' rows';
    } else if (advance.kind === ExecutionAdvanceKind.CompletedWithErrors) {
      this.editorStatus = 'Completed ' + statementCount + ' statements · ' + failureCount +
        ' failed · ' + this.loadedRows + ' rows';
    } else {
      this.editorStatus = 'Completed ' + statementCount + ' statement' +
        (statementCount === 1 ? '' : 's') + ' · ' + this.loadedRows + ' rows';
    }
  }

  private onStreamEvent(event: RpcEvent, execution: StatementExecutionHandle | null): void {
    if (this.activeExecution === null || event.requestId !== this.activeExecution.requestId) {
      return;
    }
    try {
      if (event.event === 'resultStart') {
        this.resultStore.startResult(event.runId, event.statementId, event.resultSetId,
          event.resultIndex, decodeResultStart(event.dataJson));
        this.bumpResultRevision();
        this.editorStatus = this.statementProgress('Receiving result ' + (event.resultIndex + 1));
      } else if (event.event === 'rowChunk') {
        this.processRowChunk(event, execution);
      } else if (event.event === 'resultEnd') {
        const resultEnd = decodeResultEnd(event.dataJson);
        this.resultStore.finishResult(event.runId, event.statementId, event.resultSetId, resultEnd);
        this.applyResultStatus(resultEnd.autocommit, resultEnd.inTransaction);
        this.bumpResultRevision();
        this.editorStatus = this.statementProgress('Finalizing ' + this.loadedRows + ' rows');
      } else if (event.event === 'progress') {
        const progress = decodeStatementProgress(event.dataJson);
        if (progress.kind === 'timeoutRequested') {
          this.timeoutStopRequested = true;
          this.executionCoordinator.requestStop(this.executionCoordinator.activeStatementId);
          this.cancelling = true;
          this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested);
          this.editorStatus = 'Statement timeout reached · cancelling…';
        } else {
          this.cancelling = false;
          this.setWorkspaceExecutionState(WorkspaceExecutionState.Running);
          this.showForceDisconnectConfirm = true;
          this.editorStatus = 'Statement timeout cancellation failed; force disconnect is available';
        }
      }
    } catch (error) {
      this.sessionReady = false;
      this.failActiveStatement('protocol', (error as Error).message);
      this.failRun('Result protocol error; closing editor session');
      this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
    }
  }

  private processRowChunk(event: RpcEvent, execution: StatementExecutionHandle | null): void {
    const rows = ResultCodec.decodeRows(event.dataJson,
      this.resultStore.columnCount(event.runId, event.statementId, event.resultSetId));
    const decision = this.resultStore.appendChunk(event.runId, event.statementId,
      event.resultSetId, event.rowOffset, rows);
    this.bumpResultRevision();
    if (!decision.accepted) {
      this.pendingChunkEvent = event;
      this.pendingChunkExecution = execution;
      this.retentionBlocked = true;
      this.editorStatus = 'Result memory limit reached · release older results to continue';
      return;
    }
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.loadedRows = this.loadedRows + rows.length;
    this.editorStatus = this.statementProgress('Streaming ' + this.loadedRows + ' rows');
    if (execution !== null) execution.acknowledge(event.sequence);
  }

  private releaseOlderResultsAndContinue(): void {
    const event = this.pendingChunkEvent;
    const execution = this.pendingChunkExecution;
    if (event === null || execution === null) return;
    this.resultStore.releaseOtherResults(event.runId, event.statementId, event.resultSetId);
    this.bumpResultRevision();
    try {
      this.processRowChunk(event, execution);
    } catch (error) {
      this.sessionReady = false;
      this.failActiveStatement('protocol', (error as Error).message);
      this.failRun('Result protocol error; closing editor session');
      this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
    }
  }

  private toggleRunPin(runId: string): void {
    const run = this.resultStore.runById(runId);
    if (run === null) return;
    this.resultStore.setPinned(run.runId, !run.pinned);
    this.bumpResultRevision();
  }

  private finishExecution(requestId: number, response: RpcResponse): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    this.cancelling = false;
    this.showForceDisconnectConfirm = false;
    this.applyResponseStatus(response);
    if (response.ok) {
      try {
        const summary = decodeExecutionSummary(response.dataJson);
        this.resultStore.finishStatement(response.runId, response.statementId, summary);
        this.bumpResultRevision();
        this.recordHistory(QueryHistoryOutcome.Succeeded, 0, '', summary.executionTimeMs);
        const advance = this.executionCoordinator.completeSuccess(response.statementId);
        if (advance.kind === ExecutionAdvanceKind.Statement) {
          this.executeDispatch(advance.dispatch!);
        } else {
          this.finishCoordinatedRun(advance);
        }
      } catch (error) {
        this.sessionReady = false;
        this.failActiveStatement('protocol', (error as Error).message);
        this.failRun('Result protocol error; closing editor session');
        this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
      }
    } else {
      this.resultStore.failStatement(response.runId, response.statementId, response.errorKind,
        response.errorCode, response.errorSqlState, response.errorMessage);
      this.bumpResultRevision();
      this.recordHistory(this.historyOutcome(response.errorKind), response.errorCode,
        response.errorSqlState, 0);
      const advance = this.executionCoordinator.completeFailure(response.statementId,
        response.errorKind === 'server');
      if (advance.kind === ExecutionAdvanceKind.Statement) {
        this.editorStatus = 'Statement failed · continuing script';
        this.executeDispatch(advance.dispatch!);
      } else {
        this.failRun(response.errorMessage.length > 0 ? response.errorMessage : 'Statement failed');
      }
    }
  }

  private failExecution(requestId: number, message: string): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    this.cancelling = false;
    this.showForceDisconnectConfirm = false;
    this.failActiveStatement('protocol', message);
    this.failRun(message);
  }

  private failActiveStatement(errorKind: string, message: string): void {
    const runId = this.executionCoordinator.runId;
    const statementId = this.executionCoordinator.activeStatementId;
    if (runId.length === 0 || statementId.length === 0) return;
    try {
      this.resultStore.failStatement(runId, statementId, errorKind, 0, '', message);
      this.bumpResultRevision();
    } catch (error) {
    }
    this.recordHistory(this.historyOutcome(errorKind), 0, '', 0);
    try {
      this.executionCoordinator.completeFailure(statementId, false);
    } catch (error) {
    }
  }

  private recordHistory(outcome: QueryHistoryOutcome, errorCode: number,
    errorSqlState: string, executionTimeMs: number): void {
    const runId = this.executionCoordinator.runId;
    const statementId = this.executionCoordinator.activeStatementId;
    const statement = this.executionCoordinator.activeStatement;
    if (this.historyStore === null || runId.length === 0 || statementId.length === 0 ||
      statement === null) return;
    const now = Date.now();
    const entry = new QueryHistoryEntry();
    entry.id = statementId;
    entry.runId = runId;
    entry.statementOrdinal = statement.ordinal;
    entry.timestampMs = now;
    entry.profileId = this.profileId;
    entry.profileName = this.profileName;
    entry.schema = this.schema;
    entry.sql = statement.sql;
    entry.outcome = outcome;
    entry.errorCode = errorCode;
    entry.errorSqlState = errorSqlState;
    entry.executionTimeMs = executionTimeMs > 0 ? executionTimeMs :
      Math.max(0, now - this.executionCoordinator.activeStartedAtMs);
    const run = this.resultStore.runById(runId);
    if (run !== null) {
      for (const resultStatement of run.statements) {
        if (resultStatement.statementId !== statementId) continue;
        for (const result of resultStatement.results) {
          entry.affectedRows = this.safeHistoryCount(entry.affectedRows, result.affectedRows);
          entry.loadedRowCount = this.safeHistoryCount(entry.loadedRowCount, result.loadedRowCount);
        }
      }
    }
    try {
      this.historyStorageFailed = !this.historyStore.append(entry, now);
      this.historyEntries = this.historyStore.all(now);
    } catch (error) {
      this.historyStorageFailed = true;
    }
  }

  private historyOutcome(errorKind: string): QueryHistoryOutcome {
    if (errorKind === 'cancelled') return QueryHistoryOutcome.Cancelled;
    if (errorKind === 'timeout') return QueryHistoryOutcome.TimedOut;
    if (errorKind === 'unknownOutcome') return QueryHistoryOutcome.UnknownOutcome;
    return QueryHistoryOutcome.Failed;
  }

  private safeHistoryCount(current: number, next: number): number {
    if (next > Number.MAX_SAFE_INTEGER - current) return Number.MAX_SAFE_INTEGER;
    return current + next;
  }

  private clearHistory(): boolean {
    if (this.historyStore === null) return false;
    const cleared = this.historyStore.clear();
    this.historyEntries = this.historyStore.all();
    this.historyStorageFailed = !cleared;
    return cleared;
  }

  private bumpResultRevision(): void {
    this.resultRevision = this.resultRevision + 1;
  }

  private statementProgress(action: string): string {
    return action + ' · statement ' + (this.executionCoordinator.activeStatementIndex + 1) +
      ' / ' + this.executionCoordinator.statementCount;
  }

  private sessionStatusText(): string {
    if (!this.sessionConnected) return 'Session opens on first run';
    if (this.inTransaction) return 'Transaction open';
    return this.autocommit ? 'Autocommit' : 'Manual · no transaction';
  }

  private transactionActionsEnabled(): boolean {
    return transactionCommandEnabled(this.sessionConnected, this.supportsTransactions,
      this.running, this.sessionCommandPending, this.inTransaction);
  }

  private failRun(message: string): void {
    const activeIndex = this.executionCoordinator.lastStatementIndex;
    const statementCount = this.executionCoordinator.statementCount;
    const progress = activeIndex >= 0 && statementCount > 1 ?
      ' · statement ' + (activeIndex + 1) + ' / ' + statementCount : '';
    this.clearRun();
    this.running = false;
    this.editorStatus = message + progress;
  }

  private clearRun(): void {
    this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle);
    this.executionCoordinator.abort();
    this.activeExecution = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.cancelling = false;
    this.showForceDisconnectConfirm = false;
    this.timeoutStopRequested = false;
  }

  aboutToAppear(): void {
    this.lifecycleVersion++;
    this.workspaceVisible = true;
    this.restoreEditorDraft();
  }

  aboutToDisappear(): void {
    this.lifecycleVersion++;
    this.workspaceVisible = false;
    if (this.workspaceStore !== null) this.workspaceStore.flush();
    if (this.sessionReady || this.sessionOpening !== null || this.activeExecution !== null) {
      this.closeEditorSession(this.sessionId()).catch((error: Object): void => {});
    }
    this.sessionReady = false;
    this.sessionConnected = false;
    this.supportsTransactions = false;
    this.supportsGracefulCancel = false;
    this.timeoutIndex = 0;
    this.showForceDisconnectConfirm = false;
    this.showAutocommitResolution = false;
    this.setWorkspaceCommandPending(false);
    this.sessionOpening = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.clearRun();
    this.running = false;
    this.setWorkspaceSessionState(WorkspaceSessionState.Offline);
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        Text('SQL Editor')
          .fontSize(AppFonts.lg)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.ocean)
        Text(this.profileName + (this.schema.length > 0 ? ' / ' + this.schema : ''))
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Blank()
        Text(this.editorStatus)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 12 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      Row({ space: 6 }) {
        List({ space: 4 }) {
          ForEach(this.visibleTabs, (tab: EditorTab) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Text(this.tabLabel(tab))
                  .fontSize(AppFonts.xs)
                  .fontColor(tab.id === this.tabId() ? AppColors.panel : AppColors.text)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .width(150)
              .height(30)
              .padding({ left: 10, right: 10 })
              .borderRadius(6)
              .backgroundColor(tab.id === this.tabId() ? AppColors.accent : AppColors.panel)
              .border({ width: 1, color: tab.id === this.tabId() ? AppColors.accent : AppColors.border })
              .onClick((): void => this.activateDocumentTab(tab.id))
            }
          }, (tab: EditorTab): string => tab.id)
        }
        .layoutWeight(1)
        .height(34)
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)

        Button('+ New query')
          .height(30)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.accent)
          .backgroundColor(AppColors.panel)
          .border({ width: 1, color: AppColors.border })
          .onClick((): void => this.createQueryTab())
      }
      .width('100%')
      .height(40)
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      Row({ space: 8 }) {
        Text(this.sessionStatusText())
          .fontSize(AppFonts.xs)
          .fontColor(this.inTransaction ? AppColors.warn : AppColors.muted)
        Text(this.tlsActive ? 'TLS' : 'Plain TCP')
          .fontSize(AppFonts.xs)
          .fontColor(this.tlsActive ? AppColors.ok : AppColors.warn)
        Select(this.timeoutOptions)
          .selected(this.timeoutIndex)
          .value(this.timeoutLabels[this.timeoutIndex])
          .font({ size: AppFonts.xs })
          .width(112)
          .enabled(this.sessionConnected && this.supportsGracefulCancel &&
            !this.running && !this.sessionCommandPending)
          .onSelect((index: number, value: string): void => {
            this.timeoutIndex = index;
          })
        Select(this.scriptErrorPolicyOptions)
          .selected(this.scriptErrorPolicyIndex)
          .value(this.scriptErrorPolicyLabels[this.scriptErrorPolicyIndex])
          .font({ size: AppFonts.xs })
          .width(132)
          .enabled(!this.running && !this.sessionCommandPending)
          .onSelect((index: number, value: string): void => {
            this.scriptErrorPolicyIndex = index;
          })
        if (this.sessionConnected && this.supportsTransactions) {
          Row({ space: 5 }) {
            Toggle({ type: ToggleType.Switch, isOn: this.autocommit })
              .enabled(!this.running && !this.sessionCommandPending)
              .onChange((enabled: boolean): void => this.requestAutocommit(enabled))
            Text('Autocommit')
              .fontSize(AppFonts.xs)
              .fontColor(AppColors.text)
          }
          Button('Commit')
            .height(30)
            .fontSize(AppFonts.xs)
            .enabled(this.transactionActionsEnabled())
            .fontColor(AppColors.text)
            .backgroundColor(AppColors.panel)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => this.runTransactionCommand(true))
          Button('Rollback')
            .height(30)
            .fontSize(AppFonts.xs)
            .enabled(this.transactionActionsEnabled())
            .fontColor(AppColors.text)
            .backgroundColor(AppColors.panel)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => this.runTransactionCommand(false))
        }
        Blank()
        if (this.running) {
          Button(this.cancelling ? 'Cancelling…' : 'Stop')
            .height(30)
            .fontSize(AppFonts.xs)
            .enabled(!this.cancelling)
            .fontColor(AppColors.panel)
            .backgroundColor(this.cancelling ? AppColors.muted : AppColors.err)
            .onClick((): void => this.requestStop())
        }
      }
      .width('100%')
      .height(40)
      .padding({ left: 12, right: 12 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      if (this.showForceDisconnectConfirm) {
        Row({ space: 8 }) {
          Text('Graceful Stop is unavailable. Force disconnect loses this tab session and any uncommitted transaction; statement outcome may be unknown.')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.err)
            .layoutWeight(1)
          Button('Cancel')
            .height(30)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => { this.showForceDisconnectConfirm = false; })
          Button('Force disconnect')
            .height(30)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.err)
            .fontColor(AppColors.panel)
            .onClick((): void => this.forceDisconnect())
        }
        .width('100%')
        .height(48)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.errBg)
      }

      if (this.showAutocommitResolution) {
        Row({ space: 8 }) {
          Text('Enabling autocommit can commit the open transaction. Choose how to resolve it first.')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
          Button('Cancel')
            .height(30)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => { this.showAutocommitResolution = false; })
          Button('Roll back')
            .height(30)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.resolveTransactionAndEnableAutocommit(false))
          Button('Commit')
            .height(30)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.panel)
            .onClick((): void => this.resolveTransactionAndEnableAutocommit(true))
        }
        .width('100%')
        .height(48)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      }

      CodeEditorHost({
        tabId: this.tabId(),
        activationRevision: this.editorActivationRevision,
        initialText: this.initialEditorText,
        documentVersion: this.initialDocumentVersion,
        initialSelectionAnchor: this.initialSelectionAnchor,
        initialSelectionHead: this.initialSelectionHead,
        codeMirrorDialect: this.dialectProfile().codeMirrorDialect,
        formatterLanguage: this.dialectProfile().formatterLanguage,
        defaultSchema: this.schema,
        defaultDelimiter: this.dialectProfile().defaultDelimiter,
        supportsDelimiterCommand: this.dialectProfile().supportsDelimiterCommand,
        keywordCase: this.dialectProfile().keywordCase,
        loadCompletionMetadata: (schema: string, objectName: string): Promise<string> => {
          return this.loadCompletionMetadata(schema, objectName);
        },
        onEditorEvent: (event: EditorBridgeEvent): void => { this.onEditorEvent(event); },
        onExecuteRequested: (request: EditorExecutionRequest): void => { this.onExecute(request); },
        onExecuteRejected: (message: string): void => { this.editorStatus = message; }
      })
        .layoutWeight(1)
        .width('100%')

      if (this.resultRevision >= 0 && (this.resultStore.activeRun() !== null ||
        this.historyEntries.length > 0 || this.historyStorageFailed)) {
        ResultPane({
          store: this.resultStore,
          activeTabId: this.tabId(),
          revision: this.resultRevision,
          retentionBlocked: this.retentionBlocked,
          historyEntries: this.historyEntries,
          historyStorageFailed: this.historyStorageFailed,
          onReleaseOlder: (): void => { this.releaseOlderResultsAndContinue(); },
          onTogglePin: (runId: string): void => { this.toggleRunPin(runId); },
          onClearHistory: (): boolean => this.clearHistory()
        })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel)
  }
}