import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { picker } from '@kit.CoreFileKit';
import { DatabaseSessionStatus, QueryOptions } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { resolvedEditorTheme } from '../../../shared/theme/SystemTheme';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';
import { ConnectionProfile } from '../../connections/model/ConnectionProfile';
import { ObjectBrowserAction, objectBrowserQueryStatus } from
  '../../object-browser/model/ObjectBrowserActions';
import { StatementExecutionHandle, TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { RpcEvent, RpcResponse } from '../../../infrastructure/rpc/RpcMessages';
import { metadataRefreshTokenMatchesProfile } from '../../../infrastructure/metadata/MetadataCatalog';
import { EditorWorkspaceStore } from '../data/EditorWorkspaceStore';
import { QueryHistoryStore } from '../data/QueryHistoryStore';
import { ResultExportFileService } from '../data/ResultExportFileService';
import { SqlDocumentFileService, sqlDocumentTitle } from '../data/SqlDocumentFileService';
import { SqlEditorSettingsStore } from '../data/SqlEditorSettingsStore';
import { EditorBridgeEvent, EditorExecutionRequest, EditorExecutionStatement, EditorSnapshotPayload,
  historyExecutionRequest } from '../model/EditorBridgeMessages';
import { createRecoveryScratchTab, EditorTab, isValidEditorScrollOffset } from '../model/EditorTab';
import { QueryExecutionState, QueryMessage } from '../model/QueryExecution';
import { QueryHistoryEntry, QueryHistoryOutcome } from '../model/QueryHistory';
import { EDITOR_THEME_LABELS, ERROR_POLICY_LABELS, KEYWORD_CASE_LABELS, ROW_LIMIT_LABELS, SqlEditorContext,
  SqlEditorContextHandlers, sqlEditorContextLabel, TAB_KEY_LABELS,
  TIMEOUT_LABELS } from '../model/SqlEditorContext';
import { SqlDialectProfile } from '../model/SqlDialectProfile';
import { EDITOR_THEME_VALUES, editorThemeOptionIndex, historyLimitsFromSettings,
  keywordCaseOptionIndex, lowerPaneIsMaximized,
  besidePaneLayout, narrowPrimaryLayout, narrowResultsVisible, resizedBesidePaneWidth,
  resizedLowerPaneHeight, SqlEditorSettings, sqlToolbarLayout, SqlToolbarLayout } from
  '../model/SqlEditorSettings';
import { decodeExecutionSummary, decodeResultEnd, decodeResultStart,
  decodeStatementProgress } from '../services/ResultEventCodec';
import { ResultCsvOptions, resultRowsToCsv, resultRowsToJson } from
  '../services/ResultExportModel';
import { requestRetentionStop } from '../services/RetentionPressurePolicy';
import { serverDiagnosticsJson } from '../services/ServerDiagnostics';
import { announceSqlAccessibility, SqlAnnouncementKind } from '../services/SqlAccessibility';
import { queryTabStatusDescription, queryTabStatusMarker, queryTabStatusTone,
  QueryTabStatusTone } from '../services/QueryTabStatus';
import { requireSqlDialectProfile } from '../services/SqlDialectRegistry';
import { autocommitChangeAction, AutocommitChangeAction,
  closeBlockedByPendingExecutionCleanup, connectionChangeAction,
  ConnectionChangeAction, connectionOptionIndex, executionOutcomeErrorKind, schemaChangeAction,
  executionTerminalFailureKind, schemaOptionIndex, SchemaChangeAction,
  sessionInvalidatedByExecutionError, stopAction, StopAction,
  stoppedResponsePreservesStopIntent, transactionCommandEnabled,
  workerDisconnectSuppressedContinuation } from
  '../services/SessionControlPolicy';
import { mayChangeMetadata } from '../services/MetadataInvalidationPolicy';
import { beginStatementCancellation, recoverFailedStatementCancellation,
  requestStatementCancellation } from '../services/CancellationPolicy';
import { ExecutionAdvance, ExecutionAdvanceKind, ExecutionCoordinatorState, ExecutionDispatch,
  ScriptErrorPolicy, SqlExecutionCoordinator } from '../services/SqlExecutionCoordinator';
import { WorkspaceExecutionContext, WorkspaceExecutionRegistry } from
  '../services/WorkspaceExecutionRegistry';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';
import { WorkspaceDraftRecovery, WorkspaceDraftRecoveryStatus } from '../services/WorkspaceDraftRecovery';
import { WorkspaceCloseDecision, WorkspaceExecutionState, WorkspaceSessionState,
  WorkspaceViewModel } from '../services/WorkspaceViewModel';
import { CodeEditorHost } from './CodeEditorHost';
import { ResultPane } from './ResultPane';

enum TabCloseResolution {
  None = 'none',
  Transaction = 'transaction',
  Dirty = 'dirty'
}

const DRAFT_RECOVERY_WARNING: string =
  'Some local drafts could not be recovered. Saved files are unchanged. ' +
  'Autosave is paused; use Save As to keep current edits, then retry recovery.';

class PendingDocumentSave {
  requestId: string = '';
  tabId: string = '';
  saveAs: boolean = false;
  closeAfterSave: boolean = false;
}

@Component
export struct SqlWorkspace {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @StorageProp('currentColorMode') @Watch('onSystemColorModeChanged')
  private currentColorMode: ConfigurationConstant.ColorMode =
    ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  /**
   * Publishes connection/schema/keyword display state to the shell toolbar. The handlers
   * resolve their index against this component's current option values, so the toolbar
   * cannot rebind a stale profile or schema.
   */
  onEditorContextChanged: (context: SqlEditorContext,
    handlers: SqlEditorContextHandlers) => void = (): void => {};
  @Prop @Watch('onRequestedProfileChanged') profileId: string;
  @Prop profileName: string;
  @Prop driverId: string;
  @Prop schema: string;
  @Prop @Watch('onConnectionsChanged') connections: ConnectionProfile[];
  @Prop @Watch('onWorkspaceMetadataRefresh') metadataRefreshToken: string;
  @Prop @Watch('onWorkspaceRuntimeRefresh') workspaceRuntimeRevision: number;
  @Prop @Watch('onEditorGuardStateChanged') profileOperationActive: boolean;
  @Prop objectActionKind: string;
  @Prop objectActionProfileId: string;
  @Prop objectActionSchema: string;
  @Prop objectActionText: string;
  // The complete payload must be present when the watched revision changes.
  @Prop @Watch('onObjectBrowserActionRequest') objectActionRevision: number;
  @State private editorStatus: string = 'Loading local editor...';
  @State private draftRecoveryRequired: boolean = false;
  @State private draftRecoveryMessage: string = DRAFT_RECOVERY_WARNING;
  @State private loadedRows: number = 0;
  @State @Watch('onEditorGuardStateChanged') private running: boolean = false;
  @State private resultRevision: number = 0;
  @State private retentionBlocked: boolean = false;
  @State private sessionConnected: boolean = false;
  @State private supportsTransactions: boolean = false;
  @State private supportsGracefulCancel: boolean = false;
  @State private autocommit: boolean = true;
  /** Workspace-wide desired autocommit mode; applied to every live editor session. */
  @State private autocommitPreference: boolean = true;
  @State private inTransaction: boolean = false;
  @State private tlsActive: boolean = false;
  @State @Watch('onEditorGuardStateChanged') private sessionCommandPending: boolean = false;
  @State private cancelling: boolean = false;
  @State private showForceDisconnectConfirm: boolean = false;
  @State @Watch('onEditorGuardStateChanged') private showAutocommitResolution: boolean = false;
  @State @Watch('onEditorGuardStateChanged') private showConnectionResolution: boolean = false;
  @State @Watch('onEditorGuardStateChanged') private showSchemaResolution: boolean = false;
  @State private pendingProfileId: string = '';
  @State private pendingSchema: string = '';
  @State private schemaOptions: SelectOption[] = [{ value: $r('app.string.no_default_schema') }];
  @State private schemasLoading: boolean = false;
  @State private timeoutIndex: number = 0;
  @State private resultLimitIndex: number = 2;
  @State private scriptErrorPolicyIndex: number = 0;
  @State private historyEntries: QueryHistoryEntry[] = [];
  @State private historyStorageFailed: boolean = false;
  @State private historyEnabled: boolean = true;
  @State private historyMaxAgeDays: number = 30;
  @State private historyMaxEntries: number = 500;
  @State private historyMaxBytesMiB: number = 5;
  @State private keywordCase: string = 'upper';
  @State private editorTheme: string = 'system';
  @State private tabKeyBehavior: string = 'indent';
  @State private lowerPaneMode: string = 'normal';
  @State private lowerPaneHeight: number = 240;
  @State private paneOrientation: string = 'below';
  @State private besidePaneWidth: number = 420;
  @State private narrowPrimaryPane: string = 'editor';
  @State private workspaceBodyWidth: number = 0;
  @State private workspaceBodyHeight: number = 0;
  @State private editorActivationRevision: number = 0;
  @State private editorCloseRevision: number = 0;
  @State private closedEditorTabId: string = '';
  @State private closedEditorTabVersion: number = 0;
  @State private activeTabId: string = '';
  @State private visibleTabs: EditorTab[] = [];
  @State private closingTabId: string = '';
  @State private closeResolution: TabCloseResolution = TabCloseResolution.None;
  @State @Watch('onEditorGuardStateChanged') private closePending: boolean = false;
  @State private documentOperationPending: boolean = false;
  @State private editorSaveRevision: number = 0;
  @State private editorSaveRequestId: string = '';
  @State private editorSaveTabId: string = '';
  @State private editorSaveDocumentVersion: number = 0;
  @State private editorRevealRevision: number = 0;
  @State private editorRevealRequestId: string = '';
  @State private editorRevealTabId: string = '';
  @State private editorRevealDocumentVersion: number = 0;
  @State private editorRevealFrom: number = 0;
  @State private editorRevealTo: number = 0;
  @State private editorInsertRevision: number = 0;
  @State private editorInsertRequestId: string = '';
  @State private editorInsertTabId: string = '';
  @State private editorInsertDocumentVersion: number = 0;
  @State private editorInsertText: string = '';
  @State private editorExecutionRevision: number = 0;
  @State private editorExecutionRequestId: string = '';
  @State private editorExecutionTabId: string = '';
  @State private editorExecutionDocumentVersion: number = 0;
  @State private editorExecutionMode: string = '';
  @State private activeSchema: string = '';
  @State private activeProfileId: string = '';
  @State private activeDriverId: string = '';
  @State private connectionOptions: SelectOption[] = [];
  openEditorSession: (profileId: string, sessionId: string, tabId: string,
    schema: string) => Promise<TestResult> =
    (profileId: string, sessionId: string, tabId: string, schema: string): Promise<TestResult> =>
      Promise.resolve(new TestResult());
  executeStatement: (profileId: string, sessionId: string, runId: string, statementId: string,
    sql: string, options: QueryOptions,
    onEvent: (event: RpcEvent) => void) => StatementExecutionHandle | null =
    (profileId: string, sessionId: string, runId: string, statementId: string, sql: string,
      options: QueryOptions, onEvent: (event: RpcEvent) => void): StatementExecutionHandle | null => null;
  closeEditorSession: (profileId: string, sessionId: string) => Promise<void> =
    (profileId: string, sessionId: string): Promise<void> => Promise.resolve();
  forceDisconnectEditorSession: (profileId: string, sessionId: string,
    statementId: string) => Promise<void> =
    (profileId: string, sessionId: string, statementId: string): Promise<void> => Promise.resolve();
  cancelStatement: (profileId: string, sessionId: string, statementId: string) => Promise<void> =
    (profileId: string, sessionId: string, statementId: string): Promise<void> => Promise.resolve();
  setSessionAutocommit: (profileId: string, sessionId: string,
    enabled: boolean) => Promise<DatabaseSessionStatus> =
    (profileId: string, sessionId: string, enabled: boolean): Promise<DatabaseSessionStatus> =>
      Promise.resolve(new DatabaseSessionStatus());
  commitSession: (profileId: string, sessionId: string) => Promise<DatabaseSessionStatus> =
    (profileId: string, sessionId: string): Promise<DatabaseSessionStatus> =>
      Promise.resolve(new DatabaseSessionStatus());
  rollbackSession: (profileId: string, sessionId: string) => Promise<DatabaseSessionStatus> =
    (profileId: string, sessionId: string): Promise<DatabaseSessionStatus> =>
      Promise.resolve(new DatabaseSessionStatus());
  changeSessionSchema: (profileId: string, sessionId: string,
    schema: string) => Promise<DatabaseSessionStatus> =
    (profileId: string, sessionId: string, schema: string): Promise<DatabaseSessionStatus> =>
      Promise.resolve(new DatabaseSessionStatus());
  loadSchemas: (profileId: string) => Promise<string[]> =
    (profileId: string): Promise<string[]> => Promise.resolve([]);
  loadCompletionMetadata: (profileId: string, schema: string, objectName: string) => Promise<string> =
    (profileId: string, schema: string, objectName: string): Promise<string> => Promise.resolve('');
  invalidateMetadata: (profileId: string) => void = (profileId: string): void => {};
  onActiveProfileChanged: (profileId: string) => void = (profileId: string): void => {};
  onObjectActionHandled: (revision: number, status: string) => void =
    (revision: number, status: string): void => {};

  private sessionReady: boolean = false;
  private lifecycleVersion: number = 0;
  private workspaceVisible: boolean = false;
  private resultStore: WorkspaceResultStore = new WorkspaceResultStore();
  private workspaceRecovery: WorkspaceDraftRecovery | null = null;
  private historyStore: QueryHistoryStore | null = null;
  private settingsStore: SqlEditorSettingsStore | null = null;
  private documentFiles: SqlDocumentFileService = new SqlDocumentFileService();
  private exportFiles: ResultExportFileService = new ResultExportFileService();
  private pendingDocumentSave: PendingDocumentSave | null = null;
  private saveSequence: number = 0;
  private revealSequence: number = 0;
  private insertSequence: number = 0;
  private pendingInsertObjectRevision: number = 0;
  private revealPendingTimerId: number = 0;
  private saveSnapshotTimerId: number = 0;
  private resizeStartHeight: number = 240;
  private resizeStartWidth: number = 420;
  private schemaValues: string[] = [''];
  private schemaLoadEpoch: number = 0;
  private connectionValues: string[] = [];
  workspaceModel: WorkspaceViewModel = new WorkspaceViewModel();
  executionRegistry: WorkspaceExecutionRegistry = new WorkspaceExecutionRegistry(
    (): string => util.generateRandomUUID(true), (): number => Date.now());
  private initialEditorText: string = '';
  private initialDocumentVersion: number = 0;
  private initialSelectionAnchor: number = 0;
  private initialSelectionHead: number = 0;
  private initialScrollLeft: number = 0;
  private initialScrollTop: number = 0;
  private editorDirty: boolean = true;
  private timeoutValues: number[] = [0, 5000, 15000, 30000, 60000];
  private resultLimitOptions: SelectOption[] = [
    { value: ROW_LIMIT_LABELS[0] },
    { value: ROW_LIMIT_LABELS[1] },
    { value: ROW_LIMIT_LABELS[2] },
    { value: ROW_LIMIT_LABELS[3] },
    { value: ROW_LIMIT_LABELS[4] },
    { value: ROW_LIMIT_LABELS[5] }
  ];
  private resultLimitValues: number[] = [100, 500, 1000, 5000, 10000, 50000];
  private scriptErrorPolicies: ScriptErrorPolicy[] = [
    ScriptErrorPolicy.StopOnError,
    ScriptErrorPolicy.ContinueAfterError
  ];
  private keywordCaseValues: string[] = ['upper', 'lower'];

  private dialectProfile(): SqlDialectProfile {
    return requireSqlDialectProfile(this.activeDriverId.length > 0 ? this.activeDriverId : this.driverId);
  }

  private currentProfileId(): string {
    return this.activeProfileId.length > 0 ? this.activeProfileId : this.profileId;
  }

  private connectionById(profileId: string): ConnectionProfile | null {
    for (const connection of this.connections) {
      if (connection.id === profileId) return connection;
    }
    return null;
  }

  private profileNameFor(profileId: string): string {
    const connection = this.connectionById(profileId);
    if (connection !== null) return connection.name;
    return profileId === this.profileId ? this.profileName :
      localizedText(this.appLanguage, $r('app.string.unavailable_connection'));
  }

  private driverIdFor(profileId: string): string {
    const connection = this.connectionById(profileId);
    if (connection !== null) return connection.driverId;
    return profileId === this.profileId ? this.driverId : 'mysql';
  }

  private defaultSchemaFor(profileId: string): string {
    const connection = this.connectionById(profileId);
    if (connection !== null) return connection.schema;
    return profileId === this.profileId ? this.schema : '';
  }

  private syncConnectionOptions(): void {
    const values: string[] = [];
    const options: SelectOption[] = [];
    for (const connection of this.connections) {
      values.push(connection.id);
      options.push({ value: connection.name });
    }
    const activeProfileId = this.currentProfileId();
    if (activeProfileId.length > 0 && values.indexOf(activeProfileId) < 0) {
      values.unshift(activeProfileId);
      options.unshift({ value: $r('app.string.unavailable_connection') });
    }
    this.connectionValues = values;
    this.connectionOptions = options;
    this.publishEditorContext();
  }

  /** Copies the active tab's live server identity into the published shell context. */
  private publishSessionIdentity(context: SqlEditorContext): void {
    const tab = this.workspaceModel.tabById(this.activeTabId);
    if (tab === null) return;
    const runtime = this.workspaceModel.runtime(tab.id);
    if (runtime.sessionState !== WorkspaceSessionState.Ready) return;
    context.sessionProfileId = tab.profileId;
    context.serverProduct = runtime.serverProduct;
    context.serverVersion = runtime.serverVersion;
    context.tlsActive = runtime.tlsActive;
  }

  /** Mirrors the active connection/schema/keyword selection to the shell toolbar. */
  private publishEditorContext(): void {
    const context = new SqlEditorContext();
    context.visible = true;
    const connectionLabels: ResourceStr[] = [];
    for (const option of this.connectionOptions) connectionLabels.push(option.value);
    context.connectionLabels = connectionLabels;
    context.connectionIndex = this.connectionSelectionIndex();
    const activeExecutionContext = this.executionRegistry.existing(this.tabId());
    const forceDisconnectPending = activeExecutionContext !== null &&
      activeExecutionContext.forceDisconnectPending;
    const anyForceDisconnectPending = this.executionRegistry.hasPendingForceDisconnect();
    const contextBusy = this.running || this.sessionCommandPending || this.closePending ||
      this.closeResolution !== TabCloseResolution.None || this.profileOperationActive ||
      forceDisconnectPending || this.showConnectionResolution || this.showSchemaResolution ||
      this.showAutocommitResolution;
    context.connectionEnabled = this.connectionOptions.length > 1 && !contextBusy;
    const schemaLabels: ResourceStr[] = [];
    for (const option of this.schemaOptions) schemaLabels.push(option.value);
    context.schemaLabels = schemaLabels;
    context.schemaIndex = this.schemaSelectionIndex();
    context.schemaDisplay = this.schemasLoading ? $r('app.string.loading_schemas') :
      sqlEditorContextLabel(schemaLabels, this.schemaSelectionIndex(), $r('app.string.no_default_schema'));
    context.schemaEnabled = !contextBusy && !this.schemasLoading;
    context.keywordLabels = KEYWORD_CASE_LABELS;
    context.keywordIndex = keywordCaseOptionIndex(this.keywordCase);
    context.tabKeyLabels = TAB_KEY_LABELS;
    context.tabKeyIndex = this.tabKeyBehavior === 'focus' ? 1 : 0;
    context.themeLabels = EDITOR_THEME_LABELS;
    context.themeIndex = editorThemeOptionIndex(this.editorTheme);
    context.timeoutLabels = TIMEOUT_LABELS;
    context.timeoutIndex = this.timeoutIndex;
    context.errorPolicyLabels = ERROR_POLICY_LABELS;
    context.errorPolicyIndex = this.scriptErrorPolicyIndex;
    context.autocommitEnabled = this.autocommitPreference;
    context.autocommitEditable = !contextBusy && !anyForceDisconnectPending && !this.running &&
      !this.sessionCommandPending && !this.profileOperationActive;
    context.rowLimitLabels = ROW_LIMIT_LABELS;
    context.rowLimitIndex = this.resultLimitIndex;
    const executionIdle = this.editorExecutionRequestId.length === 0 &&
      !this.sessionCommandPending && !this.profileOperationActive && !this.closePending &&
      !this.showConnectionResolution && !this.showAutocommitResolution &&
      !this.showSchemaResolution && this.closeResolution === TabCloseResolution.None &&
      !forceDisconnectPending;
    context.canRun = !this.running && executionIdle;
    context.canStop = this.running && this.coordinator().isActive && !this.cancelling;
    context.cancelling = this.cancelling;
    context.documentActionsEnabled = !this.documentOperationPending && !this.closePending;
    context.editorThemeDark = resolvedEditorTheme(this.editorTheme, this.currentColorMode) === 'dark';
    context.resultsBeside = this.paneOrientation === 'beside';
    this.publishSessionIdentity(context);
    const handlers = new SqlEditorContextHandlers();
    handlers.selectConnection = (index: number): void => {
      if (index >= 0 && index < this.connectionValues.length) {
        this.requestConnectionChange(this.connectionValues[index]);
      }
    };
    handlers.selectSchema = (index: number): void => {
      if (index >= 0 && index < this.schemaValues.length) {
        this.requestSchemaChange(this.schemaValues[index]);
      }
    };
    handlers.selectKeywordCase = (index: number): void => {
      if (index < 0 || index >= this.keywordCaseValues.length) return;
      const keywordCase = this.keywordCaseValues[index];
      this.editorStatus = this.setKeywordCase(keywordCase) ?
        'Keyword case set to ' + keywordCase : 'Editor setting could not be saved';
      this.publishEditorContext();
    };
    handlers.selectTabKey = (index: number): void => {
      if (index < 0 || index >= TAB_KEY_LABELS.length) return;
      const behavior = index === 1 ? 'focus' : 'indent';
      this.editorStatus = this.setTabKeyBehavior(behavior) ?
        (behavior === 'focus' ? 'Tab moves focus out of the editor' : 'Tab indents SQL') :
        'Editor setting could not be saved';
      this.publishEditorContext();
    };
    handlers.selectTheme = (index: number): void => {
      if (index < 0 || index >= EDITOR_THEME_VALUES.length) return;
      const theme = EDITOR_THEME_VALUES[index];
      this.editorStatus = this.setEditorTheme(theme) ?
        'Editor theme set to ' + theme : 'Editor setting could not be saved';
      this.publishEditorContext();
    };
    handlers.selectTimeout = (index: number): void => {
      if (index < 0 || index >= this.timeoutValues.length) return;
      this.timeoutIndex = index;
      this.publishEditorContext();
    };
    handlers.selectErrorPolicy = (index: number): void => {
      if (index < 0 || index >= this.scriptErrorPolicies.length) return;
      this.scriptErrorPolicyIndex = index;
      this.publishEditorContext();
    };
    handlers.setAutocommit = (enabled: boolean): void => {
      this.requestSharedAutocommit(enabled);
    };
    handlers.selectRowLimit = (index: number): void => {
      if (index < 0 || index >= this.resultLimitValues.length) return;
      this.resultLimitIndex = index;
      this.publishEditorContext();
    };
    handlers.runStatement = (): void => { this.requestToolbarExecution('statement'); };
    handlers.stopRun = (): void => { this.requestStop(); };
    handlers.openDocument = (): void => { this.openDocument(); };
    handlers.saveDocument = (): void => { this.requestDocumentSave(false); };
    handlers.saveDocumentAs = (): void => { this.requestDocumentSave(true); };
    handlers.toggleTheme = (): void => {
      const theme = resolvedEditorTheme(this.editorTheme, this.currentColorMode) === 'dark' ?
        'light' : 'dark';
      this.editorStatus = this.setEditorTheme(theme) ?
        'Editor theme set to ' + theme : 'Editor setting could not be saved';
      this.publishEditorContext();
    };
    handlers.togglePaneOrientation = (): void => {
      const orientation = this.paneOrientation === 'beside' ? 'below' : 'beside';
      this.editorStatus = this.setPaneOrientation(orientation) ?
        (orientation === 'beside' && !besidePaneLayout(orientation,
          this.workspaceBodyWidth, this.workspaceBodyHeight) ?
          'Beside layout saved; using below until the workspace is wide enough' :
          'Results pane moved ' + orientation) :
        'Editor setting could not be saved';
      this.publishEditorContext();
    };
    this.onEditorContextChanged(context, handlers);
  }

  private onEditorGuardStateChanged(): void {
    if (this.workspaceVisible) this.publishEditorContext();
  }

  private onSystemColorModeChanged(): void {
    if (this.workspaceVisible && this.editorTheme === 'system') this.publishEditorContext();
  }

  private connectionSelectionIndex(): number {
    const index = connectionOptionIndex(this.connectionValues, this.currentProfileId());
    return index >= 0 && index < this.connectionOptions.length ? index : 0;
  }

  private onConnectionsChanged(): void {
    this.syncConnectionOptions();
    const active = this.workspaceModel.tabById(this.tabId());
    if (active !== null) this.applyActiveProfile(active.profileId);
  }

  private onRequestedProfileChanged(): void {
    if (!this.workspaceVisible || this.profileId === this.currentProfileId()) return;
    if (this.tabChangeBlocked()) {
      this.onActiveProfileChanged(this.currentProfileId());
      return;
    }
    const profileTabs = this.workspaceModel.tabsForProfile(this.profileId);
    let target: EditorTab;
    if (profileTabs.length > 0) {
      target = profileTabs[0];
      this.workspaceModel.activateTab(target.id);
    } else {
      target = this.workspaceModel.openTab(this.newEditorTabForProfile(
        'query-' + util.generateRandomUUID(true), this.nextQueryTitle(), this.profileId));
    }
    this.applyActiveTab(target);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.loadAvailableSchemas();
    this.scheduleWorkspaceSave();
  }

  private applyActiveProfile(profileId: string): void {
    this.activeProfileId = profileId;
    this.activeDriverId = this.driverIdFor(profileId);
    this.syncConnectionOptions();
  }

  private onEditorEvent(event: EditorBridgeEvent): void {
    if (event.event === 'ready') {
      this.editorStatus = 'MySQL editor ready';
    } else if (event.event === 'documentChanged') {
      const tab = this.workspaceModel.tabById(event.tabId);
      if (tab !== null) {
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
      this.editorExecutionRequestId = '';
      this.editorStatus = 'Preparing statement...';
    } else if ((event.event === 'commandComplete' || event.event === 'bridgeError') &&
      event.requestId.length > 0 && event.requestId === this.editorRevealRequestId) {
      this.clearRevealPending(event.event === 'commandComplete' ?
        'Source range revealed' : 'Source range could not be revealed');
    } else if ((event.event === 'commandComplete' || event.event === 'bridgeError') &&
      event.requestId.length > 0 && event.requestId === this.editorInsertRequestId) {
      const status = event.event === 'commandComplete' ?
        'Qualified name inserted' : 'Insert qualified name failed';
      this.finishObjectNameInsert(status);
    } else if (event.event === 'bridgeError') {
      if (event.requestId.length === 0) this.editorStatus = 'Editor bridge error';
    }
  }

  private persistEditorSnapshot(event: EditorBridgeEvent): void {
    if (!Number.isSafeInteger(event.documentVersion) || event.documentVersion < 0) return;
    const payload = event.payload as EditorSnapshotPayload;
    if (typeof payload.text !== 'string' || !Number.isSafeInteger(payload.anchor) ||
      !Number.isSafeInteger(payload.head) || payload.anchor < 0 || payload.head < 0 ||
      payload.anchor > payload.text.length || payload.head > payload.text.length ||
      !isValidEditorScrollOffset(payload.scrollLeft) ||
      !isValidEditorScrollOffset(payload.scrollTop)) return;
    const tab = this.workspaceModel.tabById(event.tabId);
    if (tab === null) return;
    this.workspaceModel.updateDocument(tab.id, payload.text, event.documentVersion,
      tab.dirty, payload.anchor, payload.head, payload.scrollLeft, payload.scrollTop);
    if (event.tabId === this.tabId()) {
      this.initialEditorText = payload.text;
      this.initialDocumentVersion = event.documentVersion;
      this.initialSelectionAnchor = payload.anchor;
      this.initialSelectionHead = payload.head;
      this.initialScrollLeft = payload.scrollLeft;
      this.initialScrollTop = payload.scrollTop;
      if (this.workspaceVisible) this.workspaceModel.activateTab(tab.id);
    }
    this.refreshVisibleTabs();
    if (this.pendingDocumentSave !== null && event.requestId === this.pendingDocumentSave.requestId) {
      this.completeDocumentSaveSnapshot(event, payload.text);
    }
    if (!this.scheduleWorkspaceSave() || this.workspaceRecovery === null) return;
    if ((event.requestId === 'persist-background' || event.requestId === 'persist-disappear') &&
      !this.workspaceRecovery.flush()) {
      this.editorStatus = 'Local draft could not be saved';
    }
  }

  private onEditorUnavailable(message: string): void {
    if (this.pendingInsertObjectRevision > 0) {
      this.finishObjectNameInsert('Insert qualified name failed');
    }
    if (this.draftRecoveryRequired) {
      this.editorStatus = 'Editor unavailable · draft recovery is paused';
      return;
    }
    if (this.workspaceRecovery !== null && !this.workspaceRecovery.flush()) {
      this.editorStatus = 'Editor unavailable · local draft could not be saved';
      return;
    }
    this.editorStatus = message + ' Latest local snapshot preserved.';
  }

  private finishObjectNameInsert(status: string): void {
    const revision = this.pendingInsertObjectRevision;
    this.editorStatus = status;
    this.editorInsertRequestId = '';
    this.editorInsertTabId = '';
    this.editorInsertText = '';
    this.pendingInsertObjectRevision = 0;
    if (revision > 0) this.onObjectActionHandled(revision, status);
  }

  private restoreEditorDraft(): void {
    const ctx = getContext(this) as common.Context;
    const privateDir = ctx.filesDir + '/sql-editor-private';
    this.settingsStore = new SqlEditorSettingsStore(ctx);
    const settings = this.settingsStore.load();
    this.applyEditorSettings(settings);
    this.historyStore = new QueryHistoryStore(privateDir, historyLimitsFromSettings(settings));
    try {
      const entries = this.historyStore.load();
      this.historyStorageFailed = this.historyStore.hasLoadFailure;
      if (!this.historyStorageFailed) this.historyEntries = entries;
    } catch (error) {
      this.historyStorageFailed = true;
    }
    this.draftRecovery().appear();
    this.syncDraftRecoveryState();
    const active = this.workspaceModel.activeTab();
    let recovered = active !== null ? active : this.workspaceModel.tabById(this.defaultTabId());
    const profileTabs = this.workspaceModel.tabsForProfile(this.profileId);
    if (recovered === null && profileTabs.length > 0) recovered = profileTabs[0];
    if (recovered === null) {
      recovered = this.workspaceModel.openTab(this.newFallbackEditorTab());
    } else {
      this.workspaceModel.activateTab(recovered.id);
    }
    this.applyActiveTab(recovered);
    this.onActiveProfileChanged(recovered.profileId);
    this.refreshVisibleTabs();
    this.editorStatus = this.draftRecoveryRequired ? 'Local draft recovery is paused' :
      (recovered.documentVersion > 0 ? 'Recovered local draft' : 'MySQL editor ready');
  }

  private draftRecovery(): WorkspaceDraftRecovery {
    if (this.workspaceRecovery === null) {
      const ctx = getContext(this) as common.Context;
      const privateDir = ctx.filesDir + '/sql-editor-private';
      this.workspaceRecovery = new WorkspaceDraftRecovery(this.workspaceModel,
        new EditorWorkspaceStore(privateDir));
    }
    return this.workspaceRecovery;
  }

  private syncDraftRecoveryState(): void {
    const status = this.draftRecovery().status;
    this.draftRecoveryRequired = status !== WorkspaceDraftRecoveryStatus.Ready;
    this.draftRecoveryMessage = status === WorkspaceDraftRecoveryStatus.WorkspaceLimit ?
      'Recovered drafts could not be added within the workspace limits. Saved files are unchanged. ' +
        'Autosave is paused; use Save As, close unused tabs, then retry recovery.' :
      DRAFT_RECOVERY_WARNING;
  }

  private retryDraftRecovery(): void {
    if (!this.draftRecoveryRequired) return;
    this.draftRecovery().retry();
    this.syncDraftRecoveryState();
    this.refreshVisibleTabs();
    if (this.draftRecoveryRequired) {
      this.editorStatus = 'Local draft recovery is still paused';
      return;
    }
    this.editorStatus = 'Recovered local drafts · current edits preserved';
    this.scheduleWorkspaceSave();
  }

  private newFallbackEditorTab(recoveryPaused: boolean = this.draftRecoveryRequired): EditorTab {
    if (recoveryPaused) {
      const profileId = this.currentProfileId();
      return createRecoveryScratchTab(util.generateRandomUUID(true),
        profileId, this.defaultSchemaFor(profileId));
    }
    return this.newEditorTab(this.defaultTabId(), 'Query 1');
  }

  private newEditorTab(tabId: string, title: string): EditorTab {
    return this.newEditorTabForProfile(tabId, title, this.currentProfileId());
  }

  private newEditorTabForProfile(tabId: string, title: string, profileId: string): EditorTab {
    const tab = new EditorTab();
    tab.id = tabId;
    tab.title = title;
    tab.text = 'SELECT 1;';
    tab.documentVersion = 0;
    tab.dirty = true;
    tab.profileId = profileId;
    tab.schema = this.defaultSchemaFor(profileId);
    return tab;
  }

  private defaultTabId(): string {
    return 'query-' + this.currentProfileId();
  }

  private tabId(): string {
    return this.activeTabId.length > 0 ? this.activeTabId : this.defaultTabId();
  }

  private refreshVisibleTabs(): void {
    this.visibleTabs = this.workspaceModel.tabs();
  }

  private resultStoreFor(tabId: string): WorkspaceResultStore {
    return this.executionContext(tabId).results;
  }

  private activeServerDiagnosticsJson(): string {
    return serverDiagnosticsJson(this.resultStore.activeRun(), this.initialDocumentVersion);
  }

  private executionContext(tabId: string = this.tabId()): WorkspaceExecutionContext {
    const tab = this.workspaceModel.tabById(tabId);
    if (tab === null) throw new Error('Unknown workspace tab: ' + tabId);
    return this.executionRegistry.getOrCreate(tabId, tab.profileId);
  }

  private coordinator(): SqlExecutionCoordinator {
    return this.executionContext().coordinator;
  }

  private isActiveContext(context: WorkspaceExecutionContext): boolean {
    return context.tabId === this.tabId();
  }

  private setContextStatus(context: WorkspaceExecutionContext, status: string): void {
    context.status = status;
    if (this.isActiveContext(context)) this.editorStatus = status;
  }

  private announceContext(context: WorkspaceExecutionContext,
    kind: SqlAnnouncementKind, count: number = 0): void {
    if (!this.workspaceVisible || !this.isActiveContext(context)) return;
    announceSqlAccessibility(getContext(this) as common.Context, kind, count);
  }

  private syncActiveContextUi(context: WorkspaceExecutionContext): void {
    if (!this.isActiveContext(context)) return;
    const runtime = this.workspaceModel.runtime(context.tabId);
    this.loadedRows = context.loadedRows;
    this.retentionBlocked = context.retentionBlocked;
    this.cancelling = context.cancelling;
    this.running = runtime.executionState !== WorkspaceExecutionState.Idle ||
      context.sessionOpening !== null;
    this.showForceDisconnectConfirm = context.forceDisconnectAvailable;
    this.editorStatus = context.status;
    // Session state drives the shell's server-identity band, so republish it here.
    if (this.workspaceVisible) this.publishEditorContext();
  }

  private applyActiveTab(tab: EditorTab): void {
    this.activeTabId = tab.id;
    this.applyActiveProfile(tab.profileId);
    this.activeSchema = tab.schema;
    this.schemaLoadEpoch++;
    this.resetSchemaOptions(tab.schema);
    this.initialEditorText = tab.text;
    this.initialDocumentVersion = tab.documentVersion;
    this.initialSelectionAnchor = tab.selectionAnchor;
    this.initialSelectionHead = tab.selectionHead;
    this.initialScrollLeft = tab.scrollLeft;
    this.initialScrollTop = tab.scrollTop;
    this.editorDirty = tab.dirty;
    const context = this.executionContext(tab.id);
    this.resultStore = context.results;
    const runtime = this.workspaceModel.runtime(tab.id);
    this.sessionReady = runtime.sessionState === WorkspaceSessionState.Ready;
    this.sessionConnected = this.sessionReady;
    this.supportsTransactions = runtime.supportsTransactions;
    this.supportsGracefulCancel = runtime.supportsGracefulCancel;
    this.tlsActive = runtime.tlsActive;
    this.autocommit = runtime.autocommit;
    this.inTransaction = runtime.inTransaction;
    this.sessionCommandPending = runtime.commandPending;
    if (context.loadedRows === 0) context.loadedRows = this.loadedRowsFor(this.resultStore);
    this.loadedRows = context.loadedRows;
    this.running = runtime.executionState !== WorkspaceExecutionState.Idle ||
      context.sessionOpening !== null;
    this.cancelling = context.cancelling;
    this.retentionBlocked = context.retentionBlocked;
    this.editorStatus = context.status;
    this.showForceDisconnectConfirm = context.forceDisconnectAvailable;
    this.showAutocommitResolution = false;
    this.showSchemaResolution = false;
    this.pendingSchema = '';
  }

  private resetSchemaOptions(schema: string): void {
    const values: string[] = [''];
    const options: SelectOption[] = [{ value: $r('app.string.no_default_schema') }];
    if (schema.length > 0) {
      values.push(schema);
      options.push({ value: schema });
    }
    this.schemaValues = values;
    this.schemaOptions = options;
    this.publishEditorContext();
  }

  private schemaSelectionIndex(): number {
    const index = schemaOptionIndex(this.schemaValues, this.activeSchema);
    return index >= 0 && index < this.schemaOptions.length ? index : 0;
  }

  private onWorkspaceMetadataRefresh(): void {
    if (this.workspaceVisible &&
      metadataRefreshTokenMatchesProfile(this.metadataRefreshToken, this.currentProfileId())) {
      this.loadAvailableSchemas();
    }
  }

  private onWorkspaceRuntimeRefresh(): void {
    if (!this.workspaceVisible) return;
    const tab = this.workspaceModel.tabById(this.tabId());
    if (tab === null) return;
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    // Disconnect/delete/Worker failure land here; republish so the shell's server-identity
    // band cannot keep showing a session that just ended.
    this.publishEditorContext();
  }

  private onObjectBrowserActionRequest(): void {
    if (!this.workspaceVisible || this.objectActionKind.length === 0 ||
      this.objectActionRevision < 1) return;
    const revision = this.objectActionRevision;
    if (this.objectActionKind === ObjectBrowserAction.InsertQualifiedName) {
      this.requestObjectNameInsert(revision);
      return;
    }
    if (this.objectActionKind === ObjectBrowserAction.NewQuery ||
      this.objectActionKind === ObjectBrowserAction.SelectFirstRows) {
      this.createObjectBrowserQuery(revision,
        this.objectActionKind === ObjectBrowserAction.SelectFirstRows);
      return;
    }
    this.onObjectActionHandled(revision, 'Unsupported navigator action');
  }

  private createObjectBrowserQuery(revision: number, execute: boolean): void {
    if (this.tabChangeBlocked()) {
      this.onObjectActionHandled(revision, this.editorStatus);
      return;
    }
    if (this.connectionById(this.objectActionProfileId) === null) {
      this.onObjectActionHandled(revision, 'Saved connection is no longer available');
      return;
    }
    if (execute && this.objectActionText.length === 0) {
      this.onObjectActionHandled(revision, 'Generated query is empty');
      return;
    }
    const tab = new EditorTab();
    tab.id = 'query-' + util.generateRandomUUID(true);
    tab.title = this.nextQueryTitle();
    tab.text = this.objectActionText;
    tab.dirty = true;
    tab.profileId = this.objectActionProfileId;
    tab.schema = this.objectActionSchema;
    this.workspaceModel.openTab(tab);
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.onActiveProfileChanged(tab.profileId);
    this.loadAvailableSchemas();
    this.scheduleWorkspaceSave();
    const status = objectBrowserQueryStatus(execute, tab.schema);
    this.editorStatus = status;
    this.onObjectActionHandled(revision, status);
    if (execute) this.onExecute(historyExecutionRequest(tab.id, tab.documentVersion, tab.text));
  }

  private requestObjectNameInsert(revision: number): void {
    if (this.pendingInsertObjectRevision > 0) {
      this.onObjectActionHandled(revision, 'Wait for the current editor insertion');
      return;
    }
    if (this.tabChangeBlocked()) {
      this.onObjectActionHandled(revision, this.editorStatus);
      return;
    }
    if (this.objectActionProfileId !== this.currentProfileId() || this.objectActionText.length === 0) {
      this.onObjectActionHandled(revision,
        'Activate a query tab for this connection before inserting');
      return;
    }
    this.insertSequence++;
    this.pendingInsertObjectRevision = revision;
    this.editorInsertRequestId = 'object-insert-' + this.insertSequence;
    this.editorInsertTabId = this.tabId();
    this.editorInsertDocumentVersion = this.initialDocumentVersion;
    this.editorInsertText = this.objectActionText;
    this.editorStatus = 'Inserting qualified name...';
    this.onObjectActionHandled(revision, this.editorStatus);
    this.editorInsertRevision++;
  }

  private loadAvailableSchemas(): void {
    const epoch = ++this.schemaLoadEpoch;
    const profileId = this.currentProfileId();
    const tabId = this.tabId();
    this.schemasLoading = true;
    this.publishEditorContext();
    this.loadSchemas(profileId).then(
      (schemas: string[]): void => {
        if (!this.workspaceVisible || epoch !== this.schemaLoadEpoch || tabId !== this.tabId() ||
          profileId !== this.currentProfileId()) return;
        const values: string[] = [''];
        const seen = new Set<string>();
        seen.add('');
        if (this.activeSchema.length > 0) {
          values.push(this.activeSchema);
          seen.add(this.activeSchema);
        }
        for (const schema of schemas) {
          if (schema.length > 0 && !seen.has(schema)) {
            values.push(schema);
            seen.add(schema);
          }
        }
        const options: SelectOption[] = [{ value: $r('app.string.no_default_schema') }];
        for (let index = 1; index < values.length; index++) options.push({ value: values[index] });
        this.schemaValues = values;
        this.schemaOptions = options;
        this.schemasLoading = false;
        this.publishEditorContext();
      },
      (error: Object): void => {
        if (!this.workspaceVisible || epoch !== this.schemaLoadEpoch || tabId !== this.tabId() ||
          profileId !== this.currentProfileId()) return;
        this.schemasLoading = false;
        this.editorStatus = 'Schema list unavailable';
        this.publishEditorContext();
      }
    );
  }

  private loadedRowsFor(store: WorkspaceResultStore): number {
    let loaded = 0;
    for (const result of store.allResults()) {
      loaded = this.safeHistoryCount(loaded, result.loadedRowCount);
    }
    return loaded;
  }

  private tabChangeBlocked(): boolean {
    if (this.profileOperationActive) {
      this.editorStatus = 'Resolve the pending profile operation before switching tabs';
      return true;
    }
    if (this.closePending) {
      this.editorStatus = 'Wait for the tab close operation to finish';
      return true;
    }
    if (this.closeResolution !== TabCloseResolution.None) {
      this.editorStatus = 'Resolve the pending tab close first';
      return true;
    }
    if (this.documentOperationPending) {
      this.editorStatus = 'Wait for the document operation to finish';
      return true;
    }
    if (this.editorExecutionRequestId.length > 0) {
      this.editorStatus = 'Wait for SQL planning before switching tabs';
      return true;
    }
    if (this.sessionCommandPending) {
      this.editorStatus = 'Wait for the transaction command before switching tabs';
      return true;
    }
    if (this.showSchemaResolution || this.showAutocommitResolution) {
      this.editorStatus = 'Resolve the pending transaction decision before switching tabs';
      return true;
    }
    if (this.showConnectionResolution) {
      this.editorStatus = 'Resolve the pending connection change before switching tabs';
      return true;
    }
    return false;
  }

  private activateDocumentTab(tabId: string): void {
    if (tabId === this.tabId() || this.tabChangeBlocked()) return;
    const tab = this.workspaceModel.tabById(tabId);
    if (tab === null) return;
    this.workspaceModel.activateTab(tab.id);
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.onActiveProfileChanged(tab.profileId);
    this.loadAvailableSchemas();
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
    this.onActiveProfileChanged(tab.profileId);
    this.loadAvailableSchemas();
    this.editorStatus = 'New query';
    this.scheduleWorkspaceSave();
  }

  private createHistoryTab(entry: QueryHistoryEntry): EditorTab | null {
    if (this.connectionById(entry.profileId) === null) {
      this.editorStatus = 'The history connection is no longer available';
      return null;
    }
    if (this.tabChangeBlocked()) return null;
    const tab = this.workspaceModel.openHistoryTab('query-' + util.generateRandomUUID(true),
      this.nextQueryTitle(), entry);
    this.applyActiveTab(tab);
    this.refreshVisibleTabs();
    this.resultRevision++;
    this.editorActivationRevision++;
    this.onActiveProfileChanged(tab.profileId);
    this.loadAvailableSchemas();
    this.scheduleWorkspaceSave();
    return tab;
  }

  private openHistoryInNewTab(entry: QueryHistoryEntry): boolean {
    const tab = this.createHistoryTab(entry);
    if (tab === null) return false;
    this.editorStatus = 'Opened history in ' + tab.title;
    return true;
  }

  private rerunHistory(entry: QueryHistoryEntry): boolean {
    const tab = this.createHistoryTab(entry);
    if (tab === null) return false;
    try {
      this.onExecute(historyExecutionRequest(tab.id, tab.documentVersion, entry.sql));
      return true;
    } catch (error) {
      this.editorStatus = (error as Error).message;
      return false;
    }
  }

  private openDocument(): void {
    if (this.documentOperationPending || this.tabChangeBlocked()) return;
    this.documentOperationPending = true;
    const operationVersion = this.lifecycleVersion;
    const options = new picker.DocumentSelectOptions();
    options.fileSuffixFilters = ['SQL and text documents|.sql,.txt'];
    options.maxSelectNumber = 1;
    new picker.DocumentViewPicker(getContext(this) as common.Context).select(options).then(
      (uris: string[]): void => {
        if (!this.workspaceVisible || operationVersion !== this.lifecycleVersion) return;
        if (uris.length === 0) {
          this.finishDocumentOperation('Open canceled');
          return;
        }
        try {
          const documentUri = uris[0];
          const tab = new EditorTab();
          tab.id = 'query-' + util.generateRandomUUID(true);
          tab.title = sqlDocumentTitle(documentUri);
          tab.text = this.documentFiles.read(documentUri);
          tab.documentVersion = 0;
          tab.dirty = false;
          tab.profileId = this.currentProfileId();
          tab.schema = this.defaultSchemaFor(tab.profileId);
          tab.documentUri = documentUri;
          this.workspaceModel.openTab(tab);
          this.applyActiveTab(tab);
          this.refreshVisibleTabs();
          this.resultRevision++;
          this.editorActivationRevision++;
          this.scheduleWorkspaceSave();
          this.finishDocumentOperation('Opened ' + tab.title);
        } catch (error) {
          this.finishDocumentOperation((error as Error).message);
        }
      },
      (error: Object): void => {
        if (this.workspaceVisible && operationVersion === this.lifecycleVersion) {
          this.finishDocumentOperation('Open canceled');
        }
      }
    );
  }

  private requestDocumentSave(saveAs: boolean, closeAfterSave: boolean = false): void {
    if (this.documentOperationPending || this.pendingDocumentSave !== null) return;
    if (!closeAfterSave && this.closeResolution !== TabCloseResolution.None) return;
    const tabId = closeAfterSave ? this.closingTabId : this.tabId();
    const tab = this.workspaceModel.tabById(tabId);
    if (tab === null) return;
    const pending = new PendingDocumentSave();
    this.saveSequence++;
    pending.requestId = 'save-snapshot-' + this.saveSequence;
    pending.tabId = tab.id;
    pending.saveAs = saveAs;
    pending.closeAfterSave = closeAfterSave;
    this.pendingDocumentSave = pending;
    this.documentOperationPending = true;
    this.editorSaveRequestId = pending.requestId;
    this.editorSaveTabId = tab.id;
    this.editorSaveDocumentVersion = tab.documentVersion;
    this.editorStatus = saveAs ? 'Preparing Save As...' : 'Preparing Save...';
    this.editorSaveRevision++;
    this.saveSnapshotTimerId = setTimeout((): void => {
      if (this.pendingDocumentSave === pending) {
        this.cancelPendingDocumentSave('Editor snapshot timed out; try saving again');
      }
    }, 10000);
  }

  private completeDocumentSaveSnapshot(event: EditorBridgeEvent, text: string): void {
    const pending = this.pendingDocumentSave;
    if (pending === null || event.requestId !== pending.requestId || event.tabId !== pending.tabId) return;
    this.clearSaveSnapshotTimer();
    const tab = this.workspaceModel.tabById(pending.tabId);
    if (tab === null) {
      this.cancelPendingDocumentSave('Document is no longer open');
      return;
    }
    if (!pending.saveAs && tab.documentUri.length > 0) {
      try {
        this.documentFiles.write(tab.documentUri, text);
        this.finishDocumentSave(pending, tab.documentUri);
        return;
      } catch (error) {
        this.editorStatus = 'Document access expired; choose a new save location';
      }
    }
    this.chooseDocumentSaveLocation(pending, tab, text);
  }

  private chooseDocumentSaveLocation(pending: PendingDocumentSave, tab: EditorTab, text: string): void {
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [this.sqlFileName(tab.title)];
    options.fileSuffixChoices = ['SQL document|.sql'];
    new picker.DocumentViewPicker(getContext(this) as common.Context).save(options).then(
      (uris: string[]): void => {
        if (this.pendingDocumentSave !== pending) return;
        if (uris.length === 0) {
          this.cancelPendingDocumentSave('Save canceled');
          return;
        }
        try {
          this.documentFiles.write(uris[0], text);
          this.finishDocumentSave(pending, uris[0]);
        } catch (error) {
          this.cancelPendingDocumentSave((error as Error).message);
        }
      },
      (error: Object): void => {
        if (this.pendingDocumentSave === pending) this.cancelPendingDocumentSave('Save canceled');
      }
    );
  }

  private finishDocumentSave(pending: PendingDocumentSave, documentUri: string): void {
    if (this.pendingDocumentSave !== pending) return;
    this.clearSaveSnapshotTimer();
    const saved = this.workspaceModel.markSaved(pending.tabId, documentUri, sqlDocumentTitle(documentUri));
    this.pendingDocumentSave = null;
    this.documentOperationPending = false;
    this.editorSaveRequestId = '';
    this.editorDirty = false;
    this.refreshVisibleTabs();
    this.scheduleWorkspaceSave();
    this.editorStatus = 'Saved ' + saved.title;
    if (pending.closeAfterSave) this.completeCloseTab(pending.tabId, false);
  }

  private cancelPendingDocumentSave(status: string): void {
    this.clearSaveSnapshotTimer();
    this.pendingDocumentSave = null;
    this.documentOperationPending = false;
    this.editorSaveRequestId = '';
    this.editorStatus = status;
  }

  private finishDocumentOperation(status: string): void {
    this.documentOperationPending = false;
    this.editorStatus = status;
  }

  private clearSaveSnapshotTimer(): void {
    if (this.saveSnapshotTimerId === 0) return;
    clearTimeout(this.saveSnapshotTimerId);
    this.saveSnapshotTimerId = 0;
  }

  private sqlFileName(title: string): string {
    return title.toLowerCase().endsWith('.sql') ? title : title + '.sql';
  }

  private requestCloseTab(tabId: string): void {
    if (this.closePending) return;
    if (this.profileOperationActive) {
      this.editorStatus = 'Resolve the pending profile operation before closing a tab';
      return;
    }
    const closingContext = this.executionRegistry.existing(tabId);
    if (closingContext !== null && closingContext.forceDisconnectPending) {
      this.editorStatus = 'Wait for force disconnect to finish';
      return;
    }
    const closingRuntime = this.workspaceModel.runtime(tabId);
    if (closingContext !== null && closeBlockedByPendingExecutionCleanup(
      closingRuntime.executionState === WorkspaceExecutionState.Idle,
      closingContext.executionStartBlocked)) {
      this.editorStatus = 'Wait for the active editor operation before closing this tab';
      return;
    }
    if (this.showConnectionResolution || this.showSchemaResolution || this.showAutocommitResolution) {
      this.editorStatus = 'Resolve the pending transaction decision before closing a tab';
      return;
    }
    if (tabId !== this.tabId()) {
      if (this.tabChangeBlocked()) return;
      this.activateDocumentTab(tabId);
      if (this.tabId() !== tabId) return;
    }
    const decision = this.workspaceModel.closeDecision(tabId);
    if (decision === WorkspaceCloseDecision.StopExecution) {
      this.editorStatus = 'Stop the running statement before closing this tab';
      return;
    }
    if (decision === WorkspaceCloseDecision.WaitForCommand) {
      this.editorStatus = 'Wait for the session command before closing this tab';
      return;
    }
    this.closingTabId = tabId;
    if (decision === WorkspaceCloseDecision.ResolveTransaction) {
      this.closeResolution = TabCloseResolution.Transaction;
    } else if (decision === WorkspaceCloseDecision.ConfirmDirty) {
      this.closeResolution = TabCloseResolution.Dirty;
    } else {
      this.completeCloseTab(tabId, false);
    }
  }

  private cancelCloseTab(): void {
    if (this.closePending || this.documentOperationPending) return;
    this.closingTabId = '';
    this.closeResolution = TabCloseResolution.None;
  }

  private resolveCloseTransaction(commit: boolean): void {
    const tabId = this.closingTabId;
    if (tabId.length === 0 || this.closePending) return;
    const context = this.executionContext(tabId);
    if (context.executionStartBlocked) {
      this.editorStatus = 'Stop the running statement before resolving this tab close';
      return;
    }
    this.closePending = true;
    this.setWorkspaceCommandPending(true, context);
    const operation = commit ? this.commitSession(context.profileId, this.sessionId(tabId)) :
      this.rollbackSession(context.profileId, this.sessionId(tabId));
    operation.then(
      (status: DatabaseSessionStatus): void => {
        this.applyContextSessionStatus(context, status.autocommit, status.inTransaction);
        this.setWorkspaceCommandPending(false, context);
        this.closePending = false;
        const decision = this.workspaceModel.closeDecision(tabId);
        if (decision === WorkspaceCloseDecision.ConfirmDirty) {
          this.closeResolution = TabCloseResolution.Dirty;
          this.editorStatus = commit ? 'Transaction committed' : 'Transaction rolled back';
        } else if (decision === WorkspaceCloseDecision.Close) {
          this.completeCloseTab(tabId, false);
        } else {
          this.closeResolution = TabCloseResolution.None;
          this.closingTabId = '';
          this.editorStatus = 'Tab close state changed; try again';
        }
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false, context);
        this.closePending = false;
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private discardAndCloseTab(): void {
    if (this.closingTabId.length === 0 || this.closePending || this.documentOperationPending) return;
    this.completeCloseTab(this.closingTabId, true);
  }

  private saveAndCloseTab(): void {
    if (this.closingTabId.length === 0 || this.closePending || this.documentOperationPending) return;
    this.requestDocumentSave(false, true);
  }

  private completeCloseTab(tabId: string, discardDirty: boolean): void {
    if (this.closePending) return;
    const closingTab = this.workspaceModel.tabById(tabId);
    if (closingTab === null) return;
    const workspaceTabs = this.workspaceModel.tabs();
    let closingIndex = 0;
    for (let index = 0; index < workspaceTabs.length; index++) {
      if (workspaceTabs[index].id === tabId) closingIndex = index;
    }
    this.closePending = true;
    const context = this.executionContext(tabId);
    if (context.executionStartBlocked) {
      this.closePending = false;
      this.editorStatus = 'Stop the running statement before closing this tab';
      return;
    }
    this.closeEditorSession(context.profileId, this.sessionId(tabId)).then(
      (): void => {
        try {
          this.workspaceModel.setSessionState(tabId, WorkspaceSessionState.Disconnected, '',
            false, true, false, false, false);
          const currentDecision = this.workspaceModel.closeDecision(tabId);
          if (currentDecision === WorkspaceCloseDecision.ConfirmDirty && !discardDirty) {
            this.closePending = false;
            this.closeResolution = TabCloseResolution.Dirty;
            this.editorStatus = 'Session closed · confirm unsaved changes';
            return;
          }
          if (closeBlockedByPendingExecutionCleanup(true, context.executionStartBlocked)) {
            this.closePending = false;
            this.editorStatus = 'Wait for the active editor operation before closing this tab';
            return;
          }
          const activeAfterClose = this.draftRecovery().closeTab(tabId, discardDirty,
            (recoveryPaused: boolean): EditorTab => this.newFallbackEditorTab(recoveryPaused));
          this.syncDraftRecoveryState();
          this.executionRegistry.remove(tabId);
          const remaining = this.workspaceModel.tabs();
          const next = workspaceTabs.length === 1 ? activeAfterClose :
            remaining[Math.min(closingIndex, remaining.length - 1)];
          this.workspaceModel.activateTab(next.id);
          this.applyActiveTab(next);
          this.onActiveProfileChanged(next.profileId);
          this.loadAvailableSchemas();
          this.refreshVisibleTabs();
          this.resultRevision++;
          this.closedEditorTabId = tabId;
          this.closedEditorTabVersion = closingTab.documentVersion;
          this.closingTabId = '';
          this.closeResolution = TabCloseResolution.None;
          this.closePending = false;
          this.editorStatus = 'Closed ' + closingTab.title;
          this.scheduleWorkspaceSave();
          this.editorCloseRevision++;
        } catch (error) {
          this.closePending = false;
          this.editorStatus = (error as Error).message;
        }
      },
      (error: Object): void => {
        this.closePending = false;
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private nextQueryTitle(): string {
    let number = 1;
    const used = new Set<string>();
    for (const tab of this.workspaceModel.tabs()) used.add(tab.title);
    while (used.has(localizedText(this.appLanguage, $r('app.string.query_number'), number))) number++;
    return localizedText(this.appLanguage, $r('app.string.query_number'), number);
  }

  private scheduleWorkspaceSave(): boolean {
    if (this.workspaceRecovery === null) return false;
    try {
      if (!this.workspaceRecovery.scheduleSave()) {
        this.syncDraftRecoveryState();
        this.editorStatus = 'Local draft recovery is paused';
        return false;
      }
      return true;
    } catch (error) {
      this.editorStatus = 'Local draft could not be saved';
      return false;
    }
  }

  private tabLabel(tab: EditorTab): string {
    return tab.title + ' · ' + this.profileNameFor(tab.profileId);
  }

  private tabStatusMarker(tab: EditorTab): string {
    const runtime = this.workspaceModel.runtime(tab.id);
    const context = this.executionRegistry.existing(tab.id);
    const run = context !== null ? context.results.activeRun() : null;
    return queryTabStatusMarker(runtime.executionState,
      run !== null ? run.state : QueryExecutionState.Pending);
  }

  private tabStatusColor(tab: EditorTab, marker: string): ResourceColor {
    if (tab.id === this.tabId()) return AppColors.onAccent;
    const tone = queryTabStatusTone(marker);
    if (tone === QueryTabStatusTone.Success) return AppColors.ok;
    if (tone === QueryTabStatusTone.Error) return AppColors.err;
    if (tone === QueryTabStatusTone.Warning) return AppColors.warn;
    return AppColors.muted;
  }

  private toolbarLayout(): SqlToolbarLayout {
    return sqlToolbarLayout(this.workspaceBodyWidth);
  }

  private compactToolbar(): boolean {
    return this.toolbarLayout() !== SqlToolbarLayout.Full;
  }

  private editorTabWidth(): number {
    if (this.toolbarLayout() === SqlToolbarLayout.Full) return 240;
    return this.toolbarLayout() === SqlToolbarLayout.Narrow ? 200 : 220;
  }

  private tabAccessibilityText(tab: EditorTab): string {
    const parts: string[] = [this.tabLabel(tab)];
    const status = localizedText(this.appLanguage, queryTabStatusDescription(this.tabStatusMarker(tab)));
    if (status.length > 0) parts.push(status);
    if (this.tabInTransaction(tab.id)) {
      parts.push(localizedText(this.appLanguage, $r('app.string.transaction_open')));
    }
    if (tab.dirty) parts.push(localizedText(this.appLanguage, $r('app.string.unsaved_changes')));
    return parts.join(', ');
  }

  private tabInTransaction(tabId: string): boolean {
    return this.workspaceModel.runtime(tabId).inTransaction;
  }

  private sessionId(tabId: string = this.tabId()): string {
    const tab = this.workspaceModel.tabById(tabId);
    if (tab === null) throw new Error('Unknown workspace tab: ' + tabId);
    return 'editor:' + tab.profileId + ':' + tabId;
  }

  private setWorkspaceExecutionState(state: WorkspaceExecutionState,
    context: WorkspaceExecutionContext = this.executionContext()): void {
    if (this.workspaceModel.tabById(context.tabId) !== null) {
      this.workspaceModel.setExecutionState(context.tabId, state);
      this.refreshVisibleTabs();
    }
  }

  private setWorkspaceCommandPending(pending: boolean,
    context: WorkspaceExecutionContext = this.executionContext()): void {
    if (this.isActiveContext(context)) this.sessionCommandPending = pending;
    if (this.workspaceModel.tabById(context.tabId) !== null) {
      this.workspaceModel.setCommandPending(context.tabId, pending);
    }
  }

  private setWorkspaceSessionState(state: WorkspaceSessionState,
    context: WorkspaceExecutionContext = this.executionContext()): void {
    if (this.workspaceModel.tabById(context.tabId) !== null) {
      const runtime = this.workspaceModel.runtime(context.tabId);
      this.workspaceModel.setSessionState(context.tabId, state, this.sessionId(context.tabId),
        runtime.supportsTransactions, runtime.autocommit, runtime.inTransaction,
        runtime.supportsGracefulCancel, runtime.tlsActive,
        runtime.serverProduct, runtime.serverVersion);
    }
  }

  private ensureSession(context: WorkspaceExecutionContext): Promise<TestResult> {
    const runtime = this.workspaceModel.runtime(context.tabId);
    if (runtime.sessionState === WorkspaceSessionState.Ready) {
      const ready = new TestResult();
      ready.ok = true;
      return Promise.resolve(ready);
    }
    if (context.sessionOpening !== null) {
      return context.sessionOpening;
    }
    this.setWorkspaceSessionState(WorkspaceSessionState.Opening, context);
    const tab = this.workspaceModel.tabById(context.tabId)!;
    const opening = this.openEditorSession(context.profileId, this.sessionId(context.tabId),
      context.tabId, tab.schema);
    context.sessionOpening = opening;
    return opening.then(
      (result: TestResult): TestResult => {
        context.sessionOpening = null;
        if (result.ok) this.applySessionOpen(context, result);
        else this.setWorkspaceSessionState(WorkspaceSessionState.Disconnected, context);
        this.syncActiveContextUi(context);
        return result;
      },
      (error: Object): TestResult => {
        context.sessionOpening = null;
        this.setWorkspaceSessionState(WorkspaceSessionState.Disconnected, context);
        this.syncActiveContextUi(context);
        throw error as Error;
      }
    );
  }

  private applySessionOpen(context: WorkspaceExecutionContext, result: TestResult): void {
    context.sessionGeneration++;
    this.workspaceModel.setSessionState(context.tabId, WorkspaceSessionState.Ready,
      this.sessionId(context.tabId), result.supportsTransactions, result.autocommit,
      result.inTransaction, result.supportsGracefulCancel, result.tlsActive,
      result.serverProduct, result.serverVersion);
    if (this.isActiveContext(context)) {
      this.sessionReady = true;
      this.sessionConnected = true;
      this.supportsTransactions = result.supportsTransactions;
      this.supportsGracefulCancel = result.supportsGracefulCancel;
      this.autocommit = result.autocommit;
      this.inTransaction = result.inTransaction;
      this.tlsActive = result.tlsActive;
    }
  }

  private applySessionStatus(status: DatabaseSessionStatus): void {
    this.applyContextSessionStatus(this.executionContext(), status.autocommit, status.inTransaction);
  }

  private applyResponseStatus(context: WorkspaceExecutionContext, response: RpcResponse): void {
    this.applyContextSessionStatus(context, response.autocommit, response.inTransaction);
  }

  private applyResultStatus(context: WorkspaceExecutionContext,
    autocommit: boolean, inTransaction: boolean): void {
    this.applyContextSessionStatus(context, autocommit, inTransaction);
  }

  private applyContextSessionStatus(context: WorkspaceExecutionContext,
    autocommit: boolean, inTransaction: boolean): void {
    const runtime = this.workspaceModel.runtime(context.tabId);
    const transactionChanged = runtime.inTransaction !== inTransaction;
    this.workspaceModel.setSessionState(context.tabId, WorkspaceSessionState.Ready,
      this.sessionId(context.tabId), runtime.supportsTransactions, autocommit,
      inTransaction, runtime.supportsGracefulCancel, runtime.tlsActive,
      runtime.serverProduct, runtime.serverVersion);
    if (this.isActiveContext(context)) {
      this.sessionReady = true;
      this.sessionConnected = true;
      this.autocommit = autocommit;
      this.inTransaction = inTransaction;
      if (transactionChanged) {
        this.announceContext(context, inTransaction ?
          SqlAnnouncementKind.TransactionOpened : SqlAnnouncementKind.TransactionClosed);
      }
    }
    this.refreshVisibleTabs();
  }

  private applyAutocommit(enabled: boolean): void {
    const context = this.executionContext();
    this.setWorkspaceCommandPending(true);
    this.setSessionAutocommit(context.profileId, this.sessionId(), enabled).then(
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

  /**
   * Applies one autocommit mode to every live editor session.
   *
   * A tab with an open transaction is never changed implicitly: MySQL commits on
   * `SET autocommit=1`, so silently fanning out would commit work the user never
   * confirmed. Those tabs block the change until the user resolves them.
   */
  private requestSharedAutocommit(enabled: boolean): void {
    if (this.closePending || this.profileOperationActive || this.sessionCommandPending) return;
    if (this.executionRegistry.hasPendingForceDisconnect()) {
      this.editorStatus = 'Wait for force disconnect to finish';
      return;
    }
    const blocked: string[] = [];
    const targets: EditorTab[] = [];
    for (const tab of this.workspaceModel.tabs()) {
      const runtime = this.workspaceModel.runtime(tab.id);
      if (runtime.sessionState !== WorkspaceSessionState.Ready ||
        !runtime.supportsTransactions || runtime.autocommit === enabled) continue;
      if (runtime.inTransaction) blocked.push(this.tabLabel(tab));
      else targets.push(tab);
    }
    if (blocked.length > 0) {
      this.editorStatus = 'Resolve the open transaction in ' + blocked.join(', ') +
        ' before changing autocommit';
      return;
    }
    this.autocommitPreference = enabled;
    if (targets.length === 0) {
      this.editorStatus = enabled ? 'Autocommit enabled' : 'Manual transaction mode';
      this.publishEditorContext();
      return;
    }
    this.setWorkspaceCommandPending(true);
    let pending = targets.length;
    let failure = '';
    for (const tab of targets) {
      const tabId = tab.id;
      this.setSessionAutocommit(tab.profileId, this.sessionId(tabId), enabled).then(
        (status: DatabaseSessionStatus): void => {
          this.applyContextSessionStatus(this.executionContext(tabId),
            status.autocommit, status.inTransaction);
          pending--;
          if (pending === 0) this.finishSharedAutocommit(enabled, failure);
        },
        (error: Object): void => {
          failure = (error as Error).message;
          pending--;
          if (pending === 0) this.finishSharedAutocommit(enabled, failure);
        }
      );
    }
  }

  private finishSharedAutocommit(enabled: boolean, failure: string): void {
    this.setWorkspaceCommandPending(false);
    this.editorStatus = failure.length > 0 ? failure :
      (enabled ? 'Autocommit enabled on all tabs' : 'Manual transaction mode on all tabs');
    this.publishEditorContext();
  }

  private runTransactionCommand(commit: boolean): void {
    if (this.profileOperationActive) return;
    const context = this.executionContext();
    if (context.forceDisconnectPending) {
      this.editorStatus = 'Wait for force disconnect to finish';
      return;
    }
    if (!transactionCommandEnabled(this.sessionConnected, this.supportsTransactions,
      this.running, this.sessionCommandPending, this.inTransaction)) return;
    this.setWorkspaceCommandPending(true);
    const operation = commit ? this.commitSession(context.profileId, this.sessionId()) :
      this.rollbackSession(context.profileId, this.sessionId());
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
    if (!this.showAutocommitResolution || this.sessionCommandPending || this.profileOperationActive) return;
    const context = this.executionContext();
    this.showAutocommitResolution = false;
    this.setWorkspaceCommandPending(true);
    const resolution = commit ? this.commitSession(context.profileId, this.sessionId()) :
      this.rollbackSession(context.profileId, this.sessionId());
    resolution.then(
      (status: DatabaseSessionStatus): Promise<DatabaseSessionStatus> => {
        this.applySessionStatus(status);
        return this.setSessionAutocommit(context.profileId, this.sessionId(), true);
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

  private requestSchemaChange(schema: string): void {
    if (this.profileOperationActive || this.showConnectionResolution ||
      this.showSchemaResolution || this.showAutocommitResolution) return;
    const context = this.executionRegistry.existing(this.tabId());
    if (context !== null && context.forceDisconnectPending) {
      this.editorStatus = 'Wait for force disconnect to finish';
      return;
    }
    if (this.sessionConnected && schema.length === 0) {
      this.editorStatus = 'Choose a database schema for the connected session';
      return;
    }
    const action = schemaChangeAction(this.sessionConnected, this.running,
      this.sessionCommandPending, this.inTransaction, this.activeSchema, schema);
    if (action === SchemaChangeAction.Ignore) {
      if (schema !== this.activeSchema) this.editorStatus = 'Wait for the active session operation';
      return;
    }
    if (action === SchemaChangeAction.ResolveTransaction) {
      this.pendingSchema = schema;
      this.showSchemaResolution = true;
      return;
    }
    if (action === SchemaChangeAction.RebindOffline) {
      this.finishSchemaBinding(schema, 'Default schema set for the next session');
      return;
    }
    this.applySchemaChange(schema);
  }

  private applySchemaChange(schema: string): void {
    const context = this.executionContext();
    this.setWorkspaceCommandPending(true);
    this.changeSessionSchema(context.profileId, this.sessionId(), schema).then(
      (status: DatabaseSessionStatus): void => {
        this.applySessionStatus(status);
        this.setWorkspaceCommandPending(false);
        this.finishSchemaBinding(schema, 'Schema changed to ' + schema);
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private resolveTransactionAndChangeSchema(commit: boolean): void {
    if (!this.showSchemaResolution || this.pendingSchema.length === 0 ||
      this.sessionCommandPending || this.profileOperationActive) return;
    const context = this.executionContext();
    const schema = this.pendingSchema;
    this.showSchemaResolution = false;
    this.pendingSchema = '';
    this.setWorkspaceCommandPending(true);
    const resolution = commit ? this.commitSession(context.profileId, this.sessionId()) :
      this.rollbackSession(context.profileId, this.sessionId());
    resolution.then(
      (status: DatabaseSessionStatus): Promise<DatabaseSessionStatus> => {
        this.applySessionStatus(status);
        return this.changeSessionSchema(context.profileId, this.sessionId(), schema);
      }
    ).then(
      (status: DatabaseSessionStatus): void => {
        this.applySessionStatus(status);
        this.setWorkspaceCommandPending(false);
        this.finishSchemaBinding(schema,
          (commit ? 'Committed; ' : 'Rolled back; ') + 'schema changed to ' + schema);
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private cancelSchemaResolution(): void {
    if (this.sessionCommandPending) return;
    this.showSchemaResolution = false;
    this.pendingSchema = '';
    this.editorStatus = 'Schema change canceled';
  }

  private finishSchemaBinding(schema: string, status: string): void {
    this.workspaceModel.updateBinding(this.tabId(), this.currentProfileId(), schema);
    this.activeSchema = schema;
    this.refreshVisibleTabs();
    this.scheduleWorkspaceSave();
    this.editorStatus = status;
  }

  private requestConnectionChange(profileId: string): void {
    if (this.profileOperationActive || this.showConnectionResolution || this.showSchemaResolution ||
      this.showAutocommitResolution || this.connectionById(profileId) === null) return;
    const context = this.executionRegistry.existing(this.tabId());
    if (context !== null && context.executionStartBlocked) {
      this.editorStatus = 'Wait for the active editor operation before changing connection';
      return;
    }
    const action = connectionChangeAction(this.sessionConnected, this.running,
      this.sessionCommandPending, this.inTransaction, this.currentProfileId(), profileId);
    if (action === ConnectionChangeAction.Ignore) {
      if (profileId !== this.currentProfileId()) {
        this.editorStatus = 'Wait for the active session operation';
      }
      return;
    }
    if (action === ConnectionChangeAction.ResolveTransaction) {
      this.pendingProfileId = profileId;
      this.showConnectionResolution = true;
      return;
    }
    if (action === ConnectionChangeAction.RebindOffline) {
      this.finishConnectionBinding(profileId, 'Connection changed; previous results cleared');
      return;
    }
    this.closeSessionAndChangeConnection(profileId);
  }

  private closeSessionAndChangeConnection(profileId: string): void {
    const context = this.executionContext();
    this.setWorkspaceCommandPending(true, context);
    this.closeEditorSession(context.profileId, this.sessionId(context.tabId)).then(
      (): void => {
        this.finishConnectionBinding(profileId, 'Connection changed; previous results cleared');
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false, context);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private resolveTransactionAndChangeConnection(commit: boolean): void {
    if (!this.showConnectionResolution || this.pendingProfileId.length === 0 ||
      this.sessionCommandPending || this.profileOperationActive) return;
    const profileId = this.pendingProfileId;
    const context = this.executionContext();
    this.showConnectionResolution = false;
    this.pendingProfileId = '';
    this.setWorkspaceCommandPending(true, context);
    const resolution = commit ? this.commitSession(context.profileId, this.sessionId(context.tabId)) :
      this.rollbackSession(context.profileId, this.sessionId(context.tabId));
    resolution.then(
      (status: DatabaseSessionStatus): Promise<void> => {
        this.applyContextSessionStatus(context, status.autocommit, status.inTransaction);
        if (status.inTransaction) throw new Error('The transaction is still open.');
        return this.closeEditorSession(context.profileId, this.sessionId(context.tabId));
      }
    ).then(
      (): void => {
        this.finishConnectionBinding(profileId,
          (commit ? 'Committed; ' : 'Rolled back; ') +
          'connection changed; previous results cleared');
      },
      (error: Object): void => {
        this.setWorkspaceCommandPending(false, context);
        this.editorStatus = (error as Error).message;
      }
    );
  }

  private cancelConnectionResolution(): void {
    if (this.sessionCommandPending) return;
    this.showConnectionResolution = false;
    this.pendingProfileId = '';
    this.editorStatus = 'Connection change canceled';
  }

  private finishConnectionBinding(profileId: string, status: string): void {
    const tabId = this.tabId();
    const oldContext = this.executionRegistry.existing(tabId);
    if (oldContext !== null && oldContext.executionStartBlocked) {
      this.setWorkspaceCommandPending(false, oldContext);
      this.editorStatus = 'Wait for the active editor operation before changing connection';
      return;
    }
    try {
      this.workspaceModel.setCommandPending(tabId, false);
      this.workspaceModel.setSessionState(tabId, WorkspaceSessionState.Disconnected, '',
        false, true, false, false, false);
      const connection = this.connectionById(profileId);
      if (connection === null) {
        this.applyActiveTab(this.workspaceModel.tabById(tabId)!);
        this.editorStatus = 'The selected connection no longer exists; previous results retained';
        return;
      }
      if (oldContext !== null) this.executionRegistry.remove(tabId);
      const tab = this.workspaceModel.updateBinding(tabId, profileId, connection.schema);
      this.applyActiveTab(tab);
      this.refreshVisibleTabs();
      this.resultRevision++;
      this.editorActivationRevision++;
      this.onActiveProfileChanged(profileId);
      this.loadAvailableSchemas();
      this.scheduleWorkspaceSave();
      this.editorStatus = status;
    } catch (error) {
      this.editorStatus = (error as Error).message;
    }
  }

  private requestStop(): void {
    const context = this.executionContext();
    if (context.retentionBlocked && context.pendingChunkEvent !== null) {
      this.requestRetentionStopDecision(QueryExecutionState.Cancelled);
      return;
    }
    const statementId = context.coordinator.activeStatementId;
    const action = stopAction(context.coordinator.isActive, context.cancelling, statementId,
      this.supportsGracefulCancel);
    if (action === StopAction.ConfirmForceDisconnect) {
      context.forceDisconnectAvailable = true;
      this.showForceDisconnectConfirm = true;
      return;
    }
    if (action !== StopAction.GracefulCancel) return;
    const request = requestStatementCancellation(context, statementId,
      (): Promise<void> => this.cancelStatement(context.profileId,
        this.sessionId(context.tabId), statementId));
    this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested, context);
    this.setContextStatus(context, 'Cancelling statement…');
    this.syncActiveContextUi(context);
    request.catch((error: Object): void => {
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Running, context);
      context.forceDisconnectAvailable = true;
      if (this.isActiveContext(context)) this.showForceDisconnectConfirm = true;
      this.setContextStatus(context, 'Graceful Stop failed; force disconnect is available');
      this.syncActiveContextUi(context);
    });
  }

  private forceDisconnect(): void {
    const context = this.executionContext();
    const statementId = context.coordinator.activeStatementId;
    const execution = context.activeExecution;
    if (!context.forceDisconnectAvailable || statementId.length === 0 || execution === null) return;
    const sessionGeneration = context.sessionGeneration;
    context.coordinator.requestStop(statementId);
    context.forceDisconnectAvailable = false;
    context.forceDisconnectPending = true;
    this.showForceDisconnectConfirm = false;
    context.cancelling = true;
    this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested, context);
    this.setContextStatus(context, 'Force disconnecting editor session…');
    this.syncActiveContextUi(context);
    this.forceDisconnectEditorSession(context.profileId, this.sessionId(context.tabId), statementId).then(
      (): void => {
        if (this.executionRegistry.existing(context.tabId) !== context ||
          context.sessionGeneration !== sessionGeneration) return;
        const executionStillActive = context.activeExecution === execution;
        if (executionStillActive) {
          this.failActiveStatement(context, 'unknownOutcome',
            'Editor session force-disconnected; statement outcome is unknown.');
        }
        this.workspaceModel.setSessionState(context.tabId, WorkspaceSessionState.Disconnected, '',
          false, true, false, false, false);
        if (executionStillActive) this.clearRun(context);
        context.cancelling = false;
        context.forceDisconnectPending = false;
        if (!this.isActiveContext(context) && this.workspaceVisible) this.publishEditorContext();
        if (executionStillActive) {
          this.setContextStatus(context, 'Force disconnected · statement outcome unknown');
          this.announceContext(context, SqlAnnouncementKind.UnknownOutcome);
        }
        if (this.isActiveContext(context)) {
          this.applyActiveTab(this.workspaceModel.tabById(context.tabId)!);
          if (this.workspaceVisible) this.publishEditorContext();
        }
      },
      (error: Object): void => {
        if (this.executionRegistry.existing(context.tabId) !== context ||
          context.sessionGeneration !== sessionGeneration) return;
        const executionStillActive = context.activeExecution === execution;
        context.cancelling = false;
        context.forceDisconnectPending = false;
        if (!this.isActiveContext(context) && this.workspaceVisible) this.publishEditorContext();
        if (!executionStillActive) {
          this.syncActiveContextUi(context);
          return;
        }
        if (!context.coordinator.restoreAfterStopFailure(statementId)) {
          this.setContextStatus(context, (error as Error).message);
          this.syncActiveContextUi(context);
          return;
        }
        context.forceDisconnectAvailable = true;
        if (this.isActiveContext(context)) this.showForceDisconnectConfirm = true;
        this.setWorkspaceExecutionState(WorkspaceExecutionState.Running, context);
        this.setContextStatus(context, (error as Error).message);
        this.syncActiveContextUi(context);
      }
    );
  }

  private requestToolbarExecution(mode: string): void {
    const context = this.executionRegistry.existing(this.tabId());
    if (this.running || this.editorExecutionRequestId.length > 0 || this.closePending ||
      this.closeResolution !== TabCloseResolution.None || this.profileOperationActive ||
      (context !== null && context.executionStartBlocked) ||
      this.sessionCommandPending || this.showConnectionResolution ||
      this.showAutocommitResolution || this.showSchemaResolution) {
      this.editorStatus = 'Resolve the active editor operation before executing';
      return;
    }
    if (mode !== 'statement' && mode !== 'script') return;
    this.editorExecutionRequestId = 'toolbar-execute-' + (this.editorExecutionRevision + 1);
    this.editorExecutionTabId = this.tabId();
    this.editorExecutionDocumentVersion = this.initialDocumentVersion;
    this.editorExecutionMode = mode;
    this.editorStatus = mode === 'script' ? 'Planning script...' : 'Planning current SQL...';
    this.editorExecutionRevision++;
  }

  private onExecute(request: EditorExecutionRequest): void {
    if (request.tabId !== this.tabId()) {
      this.editorStatus = 'The active tab changed; run the statement again';
      return;
    }
    if (this.closePending) {
      this.editorStatus = 'Wait for the tab close operation to finish';
      return;
    }
    if (this.closeResolution !== TabCloseResolution.None) {
      this.editorStatus = 'Resolve the pending tab close before executing';
      return;
    }
    if (this.profileOperationActive) {
      this.editorStatus = 'Resolve the pending profile operation before executing';
      return;
    }
    const context = this.executionContext(request.tabId);
    if (context.forceDisconnectPending) {
      this.editorStatus = 'Wait for force disconnect to finish';
      return;
    }
    if (context.executionStartBlocked) {
      this.editorStatus = 'A statement is already running';
      return;
    }
    if (this.sessionCommandPending || this.showConnectionResolution ||
      this.showAutocommitResolution || this.showSchemaResolution) {
      this.editorStatus = 'Resolve the pending transaction action before executing';
      return;
    }
    if (request.statements.length === 0) {
      this.editorStatus = 'Nothing to execute';
      return;
    }
    const lifecycle = this.lifecycleVersion;
    context.loadedRows = 0;
    const runtime = this.workspaceModel.runtime(context.tabId);
    context.statementTimeoutMs = runtime.supportsGracefulCancel ?
      this.timeoutValues[this.timeoutIndex] : 0;
    context.maxRows = this.resultLimitValues[this.resultLimitIndex];
    context.scriptErrorPolicy = this.scriptErrorPolicies[this.scriptErrorPolicyIndex];
    this.setWorkspaceExecutionState(WorkspaceExecutionState.Planning, context);
    this.setContextStatus(context, 'Opening editor session...');
    this.syncActiveContextUi(context);
    this.ensureSession(context)
      .then((result: TestResult): Promise<boolean> => {
        if (lifecycle !== this.lifecycleVersion) return Promise.resolve(false);
        if (!result.ok) {
          throw new Error(result.errorMessage.length > 0 ? result.errorMessage : 'Editor session failed to open');
        }
        // A session opened with the profile default must adopt the shared preference
        // before any statement runs, otherwise the first run uses the wrong mode.
        if (!result.supportsTransactions || result.autocommit === this.autocommitPreference) {
          return Promise.resolve(true);
        }
        return this.setSessionAutocommit(context.profileId, this.sessionId(context.tabId),
          this.autocommitPreference).then((status: DatabaseSessionStatus): boolean => {
            this.applyContextSessionStatus(context, status.autocommit, status.inTransaction);
            return true;
          });
      })
      .then((proceed: boolean): void => {
        if (!proceed || lifecycle !== this.lifecycleVersion) return;
        this.beginRun(context, request.statements, request.documentVersion);
      })
      .catch((error: Object): void => {
        if (lifecycle !== this.lifecycleVersion) {
          return;
        }
        this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle, context);
        context.statementTimeoutMs = 0;
        context.maxRows = 0;
        context.scriptErrorPolicy = ScriptErrorPolicy.StopOnError;
        this.setContextStatus(context, (error as Error).message);
        this.syncActiveContextUi(context);
      });
  }

  private beginRun(context: WorkspaceExecutionContext,
    statements: EditorExecutionStatement[], documentVersion: number): void {
    try {
      context.timeoutStopRequested = false;
      context.runDocumentVersion = documentVersion;
      const dispatch = context.coordinator.start(statements,
        context.scriptErrorPolicy);
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Running, context);
      context.results.beginRun(dispatch.runId, dispatch.startedAtMs);
      this.bumpResultRevision(context);
      this.announceContext(context, SqlAnnouncementKind.Started);
      this.executeDispatch(context, dispatch);
    } catch (error) {
      context.coordinator.abort();
      this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle, context);
      this.setContextStatus(context, (error as Error).message);
      this.syncActiveContextUi(context);
    }
  }

  private executeDispatch(context: WorkspaceExecutionContext, dispatch: ExecutionDispatch): void {
    const statement = dispatch.statement;
    context.results.beginStatement(dispatch.runId, dispatch.statementId, statement.ordinal,
      statement.startLine, statement.endLine, context.runDocumentVersion,
      statement.from, statement.to, dispatch.startedAtMs);
    this.bumpResultRevision(context);
    const options = new QueryOptions();
    options.statementTimeoutMs = context.statementTimeoutMs;
    options.maxRows = context.maxRows;
    let execution: StatementExecutionHandle | null = null;
    execution = this.executeStatement(context.profileId, this.sessionId(context.tabId), dispatch.runId,
      dispatch.statementId, statement.sql, options,
      (event: RpcEvent): void => {
        this.onStreamEvent(context, event, execution);
      });
    if (execution === null) {
      const executionTimeMs = this.activeStatementElapsed(context);
      context.results.failStatement(dispatch.runId, dispatch.statementId, 'protocol', 0, '',
        'Execution service is unavailable', executionTimeMs);
      this.bumpResultRevision(context);
      this.recordHistory(context, QueryHistoryOutcome.Failed, 0, '', executionTimeMs);
      context.coordinator.completeFailure(dispatch.statementId, false);
      this.failRun(context, 'Execution service is unavailable');
      return;
    }
    context.activeExecution = execution;
    this.setContextStatus(context, this.statementProgress(context, 'Running'));
    this.syncActiveContextUi(context);
    execution.finalResponse.then(
      (response: RpcResponse): void => { this.finishExecution(context, execution!, response); },
      (error: Object): void => {
        this.failExecution(context, execution!, (error as Error).message);
      }
    );
  }

  private finishCoordinatedRun(context: WorkspaceExecutionContext, advance: ExecutionAdvance): void {
    const statementCount = context.coordinator.statementCount;
    const failureCount = context.coordinator.failureCount;
    const runId = context.coordinator.runId;
    const timedOut = context.timeoutStopRequested;
    if (advance.kind === ExecutionAdvanceKind.Stopped) {
      context.results.stopRun(runId, context.timeoutStopRequested ?
        QueryExecutionState.TimedOut : QueryExecutionState.Cancelled);
      this.bumpResultRevision(context);
    }
    this.clearRun(context);
    if (advance.kind === ExecutionAdvanceKind.Stopped) {
      this.setContextStatus(context, 'Stopped after current statement · ' + context.loadedRows + ' rows');
      this.announceContext(context, timedOut ?
        SqlAnnouncementKind.TimedOut : SqlAnnouncementKind.Cancelled);
    } else if (advance.kind === ExecutionAdvanceKind.CompletedWithErrors) {
      this.setContextStatus(context, 'Completed ' + statementCount + ' statements · ' + failureCount +
        ' failed · ' + context.loadedRows + ' rows');
      this.announceContext(context, SqlAnnouncementKind.CompletedWithErrors, failureCount);
    } else {
      this.setContextStatus(context, 'Completed ' + statementCount + ' statement' +
        (statementCount === 1 ? '' : 's') + ' · ' + context.loadedRows + ' rows');
      this.announceContext(context, SqlAnnouncementKind.Completed, context.loadedRows);
    }
    this.syncActiveContextUi(context);
  }

  private onStreamEvent(context: WorkspaceExecutionContext,
    event: RpcEvent, execution: StatementExecutionHandle | null): void {
    if (context.activeExecution === null || event.requestId !== context.activeExecution.requestId) {
      return;
    }
    if (context.retentionStopRequested && event.event === 'rowChunk') {
      if (execution !== null) execution.acknowledge(event.sequence);
      return;
    }
    try {
      if (event.event === 'resultStart') {
        context.results.startResult(event.runId, event.statementId, event.resultSetId,
          event.resultIndex, decodeResultStart(event.dataJson));
        if (context.retentionStopRequested) {
          context.results.markResultForRetentionStop(event.runId, event.statementId,
            event.resultSetId, context.retentionStopState);
        }
        this.bumpResultRevision(context);
        this.setContextStatus(context,
          this.statementProgress(context, 'Receiving result ' + (event.resultIndex + 1)));
      } else if (event.event === 'rowChunk') {
        this.processRowChunk(context, event, execution);
      } else if (event.event === 'resultEnd') {
        const resultEnd = decodeResultEnd(event.dataJson);
        context.results.finishResult(event.runId, event.statementId, event.resultSetId, resultEnd);
        if (resultEnd.statusKnown) {
          this.applyResultStatus(context, resultEnd.autocommit, resultEnd.inTransaction);
        }
        this.bumpResultRevision(context);
        this.setContextStatus(context,
          this.statementProgress(context, 'Finalizing ' + context.loadedRows + ' rows'));
        if (resultEnd.truncated) {
          this.announceContext(context, resultEnd.truncationReason === 'rowLimit' ?
            SqlAnnouncementKind.RowLimitTruncated : SqlAnnouncementKind.ByteLimitTruncated);
        }
      } else if (event.event === 'progress') {
        const progress = decodeStatementProgress(event.dataJson);
        if (progress.kind === 'timing') {
          context.results.updateStatementTiming(event.runId, event.statementId, progress);
          this.bumpResultRevision(context);
          if (progress.phase === 'queueComplete') {
            this.setContextStatus(context, this.statementProgress(context,
              'Dequeued after ' + progress.queueTimeMs + ' ms'));
          } else if (progress.phase === 'firstResponse') {
            this.setContextStatus(context, this.statementProgress(context,
              'First response after ' + progress.firstResponseTimeMs + ' ms'));
          }
        } else if (progress.kind === 'timeoutRequested') {
          const statementId = context.coordinator.activeStatementId;
          if (!beginStatementCancellation(context, statementId, true)) return;
          this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested, context);
          this.setContextStatus(context, 'Statement timeout reached · cancelling…');
        } else {
          const statementId = context.coordinator.activeStatementId;
          if (!recoverFailedStatementCancellation(context, statementId, true)) return;
          this.setWorkspaceExecutionState(WorkspaceExecutionState.Running, context);
          context.forceDisconnectAvailable = true;
          if (this.isActiveContext(context)) this.showForceDisconnectConfirm = true;
          this.setContextStatus(context,
            'Statement timeout cancellation failed; force disconnect is available');
        }
      }
      this.syncActiveContextUi(context);
    } catch (error) {
      const failureMessage =
        'Statement outcome is unknown. Result protocol validation failed; engine stopped.';
      this.failActiveStatement(context, 'unknownOutcome', failureMessage);
      this.failRun(context, failureMessage, SqlAnnouncementKind.UnknownOutcome);
      throw error as Error;
    }
  }

  private processRowChunk(context: WorkspaceExecutionContext,
    event: RpcEvent, execution: StatementExecutionHandle | null): void {
    const rows = ResultCodec.decodeRows(event.dataJson,
      context.results.columnCount(event.runId, event.statementId, event.resultSetId));
    const decision = context.results.appendChunk(event.runId, event.statementId,
      event.resultSetId, event.rowOffset, rows);
    this.bumpResultRevision(context);
    if (!decision.accepted) {
      context.pendingChunkEvent = event;
      context.pendingChunkExecution = execution;
      context.retentionBlocked = true;
      this.setContextStatus(context, 'Result memory limit reached · release older results to continue');
      this.syncActiveContextUi(context);
      return;
    }
    context.pendingChunkEvent = null;
    context.pendingChunkExecution = null;
    context.retentionBlocked = false;
    context.loadedRows = context.loadedRows + rows.length;
    this.setContextStatus(context,
      this.statementProgress(context, 'Streaming ' + context.loadedRows + ' rows'));
    this.syncActiveContextUi(context);
    if (execution !== null) execution.acknowledge(event.sequence);
  }

  private releaseOlderResultsAndContinue(): void {
    const context = this.executionContext();
    const event = context.pendingChunkEvent;
    const execution = context.pendingChunkExecution;
    if (event === null || execution === null) return;
    context.results.releaseOtherResults(event.runId, event.statementId, event.resultSetId);
    this.bumpResultRevision(context);
    try {
      this.processRowChunk(context, event, execution);
    } catch (error) {
      this.failActiveStatement(context, 'protocol', (error as Error).message);
      this.failRun(context, 'Result protocol error; closing editor session');
      this.closeEditorSession(context.profileId, this.sessionId(context.tabId))
        .catch((closeError: Object): void => {});
    }
  }

  private discardIncomingResult(): void {
    this.requestRetentionStopDecision(QueryExecutionState.Discarded);
  }

  private cancelRetentionBlockedStatement(): void {
    this.requestRetentionStopDecision(QueryExecutionState.Cancelled);
  }

  private requestRetentionStopDecision(state: QueryExecutionState): void {
    const context = this.executionContext();
    const event = context.pendingChunkEvent;
    const statementId = context.coordinator.activeStatementId;
    const action = stopAction(context.coordinator.isActive, context.cancelling, statementId,
      this.supportsGracefulCancel);
    if (action === StopAction.ConfirmForceDisconnect) {
      context.forceDisconnectAvailable = true;
      this.showForceDisconnectConfirm = true;
      return;
    }
    if (action !== StopAction.GracefulCancel || event === null) return;
    context.cancelling = true;
    this.setWorkspaceExecutionState(WorkspaceExecutionState.CancelRequested, context);
    this.setContextStatus(context, state === QueryExecutionState.Discarded ?
      'Discarding incoming result…' : 'Cancelling statement…');
    const request = requestRetentionStop(context, event, state,
      (): Promise<void> => this.cancelStatement(context.profileId,
        this.sessionId(context.tabId), statementId));
    this.bumpResultRevision(context);
    this.syncActiveContextUi(context);
    request.then(
      (): void => {
        this.bumpResultRevision(context);
        this.syncActiveContextUi(context);
      },
      (error: Object): void => {
        context.cancelling = false;
        this.setWorkspaceExecutionState(WorkspaceExecutionState.Running, context);
        context.forceDisconnectAvailable = true;
        if (this.isActiveContext(context)) this.showForceDisconnectConfirm = true;
        this.bumpResultRevision(context);
        this.setContextStatus(context, 'Graceful Stop failed; pressure decision restored');
        this.syncActiveContextUi(context);
      }
    );
  }

  private toggleRunPin(runId: string): void {
    const run = this.resultStore.runById(runId);
    if (run === null) return;
    this.resultStore.setPinned(run.runId, !run.pinned);
    this.bumpResultRevision(this.executionContext());
  }

  private closeResult(resultSetId: string): boolean {
    const context = this.executionContext();
    try {
      context.results.closeResult(resultSetId);
      this.bumpResultRevision(context);
      this.setContextStatus(context, 'Result closed');
      this.syncActiveContextUi(context);
      return true;
    } catch (error) {
      this.setContextStatus(context, (error as Error).message);
      this.syncActiveContextUi(context);
      return false;
    }
  }

  private revealMessage(message: QueryMessage): boolean {
    if (this.editorRevealRequestId.length > 0) {
      this.editorStatus = 'Wait for the current source reveal to finish';
      return false;
    }
    const tab = this.workspaceModel.tabById(this.tabId());
    if (tab === null || message.documentVersion !== tab.documentVersion ||
      message.sourceFrom < 0 || message.sourceTo <= message.sourceFrom ||
      message.sourceTo > tab.text.length) {
      this.editorStatus = 'Document changed since this statement ran';
      return false;
    }
    if (this.narrowResultsActive()) {
      this.setNarrowPrimaryPane('editor');
      if (this.narrowResultsActive()) {
        this.editorStatus = 'Editor pane could not be activated';
        return false;
      }
    }
    this.revealSequence++;
    this.editorRevealRequestId = 'message-' + message.id + '-' + this.revealSequence;
    this.editorRevealTabId = tab.id;
    this.editorRevealDocumentVersion = message.documentVersion;
    this.editorRevealFrom = message.sourceFrom;
    this.editorRevealTo = message.sourceTo;
    this.editorRevealRevision++;
    const requestId = this.editorRevealRequestId;
    this.clearRevealPendingTimer();
    this.revealPendingTimerId = setTimeout((): void => {
      if (this.editorRevealRequestId === requestId) {
        this.clearRevealPending('Source reveal timed out');
      }
    }, 3000);
    this.editorStatus = 'Revealing statement ' + (message.ordinal + 1) + '...';
    return true;
  }

  private clearRevealPending(status: string): void {
    this.clearRevealPendingTimer();
    this.editorRevealRequestId = '';
    this.editorStatus = status;
  }

  private clearRevealPendingTimer(): void {
    if (this.revealPendingTimerId === 0) return;
    clearTimeout(this.revealPendingTimerId);
    this.revealPendingTimerId = 0;
  }

  private revealMessagesPane(): void {
    if (this.lowerPaneMode === 'collapsed') this.setLowerPaneMode('normal');
    if (this.narrowPrimaryMode()) this.setNarrowPrimaryPane('results');
  }

  private exportResult(resultSetId: string, format: string, options: ResultCsvOptions): void {
    if (this.documentOperationPending) {
      this.editorStatus = 'Wait for the current document operation to finish';
      return;
    }
    if (format !== 'csv' && format !== 'json') {
      this.editorStatus = 'Unsupported result export format';
      return;
    }
    const result = this.resultStore.resultById(resultSetId);
    if (result === null || result.released || result.rows.length === 0 ||
      !this.resultStore.canCloseResult(resultSetId)) {
      this.editorStatus = 'A completed result with loaded rows is required for export';
      return;
    }
    let content = '';
    try {
      content = format === 'csv' ? resultRowsToCsv(result, options) : resultRowsToJson(result);
    } catch (error) {
      this.editorStatus = (error as Error).message;
      return;
    }
    const operationVersion = this.lifecycleVersion;
    const saveOptions = new picker.DocumentSaveOptions();
    saveOptions.newFileNames = ['result-' + (result.statementOrdinal + 1) + '-' +
      (result.resultIndex + 1) + '.' + format];
    saveOptions.fileSuffixChoices = format === 'csv' ? ['CSV document|.csv'] : ['JSON document|.json'];
    this.documentOperationPending = true;
    this.editorStatus = 'Choose a location for the ' + format.toUpperCase() + ' export';
    new picker.DocumentViewPicker(getContext(this) as common.Context).save(saveOptions).then(
      (uris: string[]): void => {
        if (!this.workspaceVisible || operationVersion !== this.lifecycleVersion) return;
        if (uris.length === 0) {
          this.finishDocumentOperation('Export canceled');
          return;
        }
        try {
          const bytes = this.exportFiles.write(uris[0], content);
          this.finishDocumentOperation('Exported ' + result.rows.length + ' loaded rows · ' +
            bytes + ' bytes');
        } catch (error) {
          this.finishDocumentOperation((error as Error).message);
        }
      },
      (error: Object): void => {
        if (this.workspaceVisible && operationVersion === this.lifecycleVersion) {
          this.finishDocumentOperation('Export canceled');
        }
      }
    );
  }

  private finishExecution(context: WorkspaceExecutionContext,
    execution: StatementExecutionHandle, response: RpcResponse): void {
    if (context.activeExecution !== execution) {
      return;
    }
    context.activeExecution = null;
    context.cancelling = false;
    context.forceDisconnectAvailable = false;
    if (this.isActiveContext(context)) this.showForceDisconnectConfirm = false;
    const invalidatesSession = !response.ok && sessionInvalidatedByExecutionError(response.errorKind);
    if (!invalidatesSession && execution.workerAvailable) this.applyResponseStatus(context, response);
    if (response.ok) {
      try {
        const summary = decodeExecutionSummary(response.dataJson);
        context.results.finishStatement(response.runId, response.statementId, summary);
        this.bumpResultRevision(context);
        const completedStatement = context.coordinator.activeStatement;
        if (completedStatement !== null && execution.workerAvailable) {
          this.invalidateMetadataAfterSuccess(context.profileId, completedStatement.sql);
        }
        this.recordHistory(context, QueryHistoryOutcome.Succeeded, 0, '', summary.executionTimeMs);
        const stopWasRequested =
          context.coordinator.state === ExecutionCoordinatorState.CancelRequested;
        const hadRemainingStatements = context.coordinator.hasRemainingStatements;
        const advance = context.coordinator.completeSuccess(
          response.statementId, execution.workerAvailable);
        if (advance.kind === ExecutionAdvanceKind.Statement && execution.workerAvailable) {
          this.executeDispatch(context, advance.dispatch!);
        } else if (advance.kind === ExecutionAdvanceKind.Statement) {
          this.stopRunForWorkerDisconnect(context, response.runId);
        } else if (workerDisconnectSuppressedContinuation(
          execution.workerAvailable, stopWasRequested, hadRemainingStatements)) {
          this.stopRunForWorkerDisconnect(context, response.runId);
        } else {
          this.finishCoordinatedRun(context, advance);
        }
      } catch (error) {
        this.failActiveStatement(context, 'protocol', (error as Error).message);
        this.failRun(context, 'Result protocol error; closing editor session');
        if (execution.workerAvailable) {
          this.closeEditorSession(context.profileId, this.sessionId(context.tabId))
            .catch((closeError: Object): void => {});
        }
      }
    } else {
      const executionTimeMs = this.activeStatementElapsed(context);
      const outcomeErrorKind = executionOutcomeErrorKind(response.errorKind);
      const outcomeMessage = outcomeErrorKind === 'unknownOutcome' ?
        'Statement outcome is unknown. ' + (response.errorMessage.length > 0 ?
          response.errorMessage : 'The editor connection failed after execution started.') :
        response.errorMessage;
      context.results.failStatement(response.runId, response.statementId, outcomeErrorKind,
        response.errorCode, response.errorSqlState, outcomeMessage, executionTimeMs);
      this.bumpResultRevision(context);
      this.recordHistory(context, this.historyOutcome(outcomeErrorKind), response.errorCode,
        response.errorSqlState, executionTimeMs);
      const stopWasRequested =
        context.coordinator.state === ExecutionCoordinatorState.CancelRequested;
      const hadRemainingStatements = context.coordinator.hasRemainingStatements;
      const wouldContinue = context.scriptErrorPolicy === ScriptErrorPolicy.ContinueAfterError &&
        response.errorKind === 'server' && hadRemainingStatements;
      const advance = context.coordinator.completeFailure(response.statementId,
        response.errorKind === 'server', execution.workerAvailable);
      if (workerDisconnectSuppressedContinuation(
        execution.workerAvailable, stopWasRequested, wouldContinue)) {
        this.stopRunForWorkerDisconnect(context, response.runId);
      } else if (advance.kind === ExecutionAdvanceKind.Statement && execution.workerAvailable) {
        this.setContextStatus(context, 'Statement failed · continuing script');
        this.executeDispatch(context, advance.dispatch!);
      } else if (advance.kind === ExecutionAdvanceKind.Statement) {
        this.failRun(context, 'Engine Worker disconnected · remaining statements were not executed');
      } else if (advance.kind === ExecutionAdvanceKind.Stopped &&
        stoppedResponsePreservesStopIntent(outcomeErrorKind)) {
        this.finishCoordinatedRun(context, advance);
      } else {
        let announcement = SqlAnnouncementKind.Failed;
        if (response.errorKind === 'cancelled') announcement = SqlAnnouncementKind.Cancelled;
        if (response.errorKind === 'timeout') announcement = SqlAnnouncementKind.TimedOut;
        if (outcomeErrorKind === 'unknownOutcome') announcement = SqlAnnouncementKind.UnknownOutcome;
        this.failRun(context,
          outcomeMessage.length > 0 ? outcomeMessage : 'Statement failed', announcement);
      }
      if (invalidatesSession) {
        this.workspaceModel.setSessionState(context.tabId, WorkspaceSessionState.Disconnected, '',
          false, true, false, false, false);
        if (this.isActiveContext(context)) {
          this.applyActiveTab(this.workspaceModel.tabById(context.tabId)!);
        }
        if (execution.workerAvailable) {
          this.closeEditorSession(context.profileId, this.sessionId(context.tabId))
            .catch((closeError: Object): void => {});
        }
      }
    }
    this.syncActiveContextUi(context);
  }

  private stopRunForWorkerDisconnect(context: WorkspaceExecutionContext, runId: string): void {
    context.results.stopRun(runId, QueryExecutionState.Interrupted);
    this.bumpResultRevision(context);
    this.clearRun(context);
    this.setContextStatus(context,
      'Engine Worker disconnected · remaining statements were not executed');
    this.announceContext(context, SqlAnnouncementKind.WorkerDisconnected);
  }

  private invalidateMetadataAfterSuccess(profileId: string, sql: string): void {
    if (!mayChangeMetadata(sql)) return;
    try {
      this.invalidateMetadata(profileId);
    } catch (error) {
    }
  }

  private failExecution(context: WorkspaceExecutionContext,
    execution: StatementExecutionHandle, message: string): void {
    if (context.activeExecution !== execution) {
      return;
    }
    context.activeExecution = null;
    context.cancelling = false;
    context.forceDisconnectAvailable = false;
    if (this.isActiveContext(context)) this.showForceDisconnectConfirm = false;
    const stopWasRequested =
      context.coordinator.state === ExecutionCoordinatorState.CancelRequested;
    const errorKind = executionTerminalFailureKind(stopWasRequested,
      context.timeoutStopRequested, context.forceDisconnectPending,
      execution.workerAvailable, execution.requestWasPosted);
    let failureMessage = message;
    if (errorKind === 'unknownOutcome') {
      failureMessage = 'Statement outcome is unknown. ' + message;
    } else if (errorKind === 'timeout') {
      failureMessage = 'Statement timed out.';
    } else if (errorKind === 'cancelled') {
      failureMessage = 'Statement cancelled.';
    }
    this.failActiveStatement(context, errorKind, failureMessage);
    let announcement = SqlAnnouncementKind.Failed;
    if (errorKind === 'unknownOutcome') announcement = SqlAnnouncementKind.UnknownOutcome;
    if (errorKind === 'timeout') announcement = SqlAnnouncementKind.TimedOut;
    if (errorKind === 'cancelled') announcement = SqlAnnouncementKind.Cancelled;
    this.failRun(context, failureMessage, announcement);
  }

  private failActiveStatement(context: WorkspaceExecutionContext,
    errorKind: string, message: string): void {
    const runId = context.coordinator.runId;
    const statementId = context.coordinator.activeStatementId;
    if (runId.length === 0 || statementId.length === 0) return;
    const executionTimeMs = this.activeStatementElapsed(context);
    try {
      context.results.failStatement(runId, statementId, errorKind, 0, '', message, executionTimeMs);
      this.bumpResultRevision(context);
    } catch (error) {
    }
    this.recordHistory(context, this.historyOutcome(errorKind), 0, '', executionTimeMs);
    try {
      context.coordinator.completeFailure(statementId, false);
    } catch (error) {
    }
  }

  private recordHistory(context: WorkspaceExecutionContext,
    outcome: QueryHistoryOutcome, errorCode: number,
    errorSqlState: string, executionTimeMs: number): void {
    const runId = context.coordinator.runId;
    const statementId = context.coordinator.activeStatementId;
    const statement = context.coordinator.activeStatement;
    if (!this.historyEnabled || this.historyStore === null || runId.length === 0 || statementId.length === 0 ||
      statement === null) return;
    const now = Date.now();
    const entry = new QueryHistoryEntry();
    entry.id = statementId;
    entry.runId = runId;
    entry.statementOrdinal = statement.ordinal;
    entry.timestampMs = now;
    entry.profileId = context.profileId;
    entry.profileName = this.profileNameFor(context.profileId);
    entry.schema = this.workspaceModel.tabById(context.tabId)!.schema;
    entry.sql = statement.sql;
    entry.outcome = outcome;
    entry.errorCode = errorCode;
    entry.errorSqlState = errorSqlState;
    entry.executionTimeMs = executionTimeMs > 0 ? executionTimeMs :
      Math.max(0, now - context.coordinator.activeStartedAtMs);
    const run = context.results.runById(runId);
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
      const saved = this.historyStore.append(entry, now);
      const refreshed = this.refreshHistoryEntries(now);
      this.historyStorageFailed = !saved || !refreshed;
    } catch (error) {
      this.historyStorageFailed = true;
    }
  }

  private activeStatementElapsed(context: WorkspaceExecutionContext): number {
    const startedAt = context.coordinator.activeStartedAtMs;
    return startedAt > 0 ? Math.max(0, Date.now() - startedAt) : 0;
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
    const refreshed = this.refreshHistoryEntries();
    this.historyStorageFailed = !cleared || !refreshed;
    return cleared;
  }

  private refreshHistoryEntries(nowMs: number = Date.now()): boolean {
    if (this.historyStore === null) return false;
    const entries = this.historyStore.all(nowMs);
    if (this.historyStore.hasLoadFailure) return false;
    this.historyEntries = entries;
    return true;
  }

  private currentEditorSettings(): SqlEditorSettings {
    const settings = new SqlEditorSettings();
    settings.historyEnabled = this.historyEnabled;
    settings.historyMaxAgeDays = this.historyMaxAgeDays;
    settings.historyMaxEntries = this.historyMaxEntries;
    settings.historyMaxBytesMiB = this.historyMaxBytesMiB;
    settings.keywordCase = this.keywordCase;
    settings.lowerPaneMode = this.lowerPaneMode;
    settings.lowerPaneHeight = this.lowerPaneHeight;
    settings.narrowPrimaryPane = this.narrowPrimaryPane;
    settings.editorTheme = this.editorTheme;
    settings.tabKeyBehavior = this.tabKeyBehavior;
    settings.paneOrientation = this.paneOrientation;
    settings.besidePaneWidth = this.besidePaneWidth;
    return settings;
  }

  private applyEditorSettings(settings: SqlEditorSettings): void {
    this.historyEnabled = settings.historyEnabled;
    this.historyMaxAgeDays = settings.historyMaxAgeDays;
    this.historyMaxEntries = settings.historyMaxEntries;
    this.historyMaxBytesMiB = settings.historyMaxBytesMiB;
    this.keywordCase = settings.keywordCase;
    this.lowerPaneMode = settings.lowerPaneMode;
    this.lowerPaneHeight = settings.lowerPaneHeight;
    this.narrowPrimaryPane = settings.narrowPrimaryPane;
    this.editorTheme = settings.editorTheme;
    this.tabKeyBehavior = settings.tabKeyBehavior;
    this.paneOrientation = settings.paneOrientation;
    this.besidePaneWidth = settings.besidePaneWidth;
  }

  private setHistoryEnabled(enabled: boolean): boolean {
    if (this.settingsStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.historyEnabled = enabled;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      return true;
    } catch (error) {
      return false;
    }
  }

  private setHistoryLimits(maxAgeDays: number, maxEntries: number, maxBytesMiB: number): boolean {
    if (this.settingsStore === null || this.historyStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.historyMaxAgeDays = maxAgeDays;
    settings.historyMaxEntries = maxEntries;
    settings.historyMaxBytesMiB = maxBytesMiB;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      const saved = this.historyStore.updateLimits(historyLimitsFromSettings(settings));
      const refreshed = this.refreshHistoryEntries();
      this.historyStorageFailed = !saved || !refreshed;
      return saved;
    } catch (error) {
      this.historyStorageFailed = true;
      return false;
    }
  }

  private setKeywordCase(keywordCase: string): boolean {
    if (this.settingsStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.keywordCase = keywordCase;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      return true;
    } catch (error) {
      return false;
    }
  }

  private setEditorTheme(editorTheme: string): boolean {
    if (this.settingsStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.editorTheme = editorTheme;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      return true;
    } catch (error) {
      return false;
    }
  }

  private setTabKeyBehavior(tabKeyBehavior: string): boolean {
    if (this.settingsStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.tabKeyBehavior = tabKeyBehavior;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      return true;
    } catch (error) {
      return false;
    }
  }

  private setPaneOrientation(paneOrientation: string): boolean {
    if (this.settingsStore === null) return false;
    const settings = this.currentEditorSettings();
    settings.paneOrientation = paneOrientation;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      return true;
    } catch (error) {
      return false;
    }
  }

  private setLowerPaneMode(lowerPaneMode: string): void {
    if (this.settingsStore === null) return;
    const settings = this.currentEditorSettings();
    settings.lowerPaneMode = lowerPaneMode;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      this.editorStatus = lowerPaneMode === 'normal' ? 'Lower pane restored' :
        lowerPaneMode === 'collapsed' ? 'Lower pane collapsed' : 'Lower pane maximized';
    } catch (error) {
      this.editorStatus = 'Editor setting could not be saved';
    }
  }

  private setNarrowPrimaryPane(primaryPane: string): void {
    if (this.settingsStore === null) return;
    const settings = this.currentEditorSettings();
    settings.narrowPrimaryPane = primaryPane;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      this.editorStatus = primaryPane === 'editor' ? 'Editor pane active' : 'Results pane active';
    } catch (error) {
      this.editorStatus = 'Editor setting could not be saved';
    }
  }

  private beginLowerPaneResize(): void {
    this.resizeStartHeight = this.lowerPaneHeight;
  }

  private updateLowerPaneResize(offsetY: number): void {
    if (this.lowerPaneMode !== 'normal') return;
    this.lowerPaneHeight = resizedLowerPaneHeight(this.resizeStartHeight, offsetY,
      this.workspaceBodyHeight);
  }

  private finishLowerPaneResize(): void {
    if (this.settingsStore === null || this.lowerPaneMode !== 'normal') return;
    const settings = this.currentEditorSettings();
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      this.editorStatus = 'Lower pane resized';
    } catch (error) {
      this.lowerPaneHeight = this.resizeStartHeight;
      this.editorStatus = 'Editor setting could not be saved';
    }
  }

  private cancelLowerPaneResize(): void {
    this.lowerPaneHeight = this.resizeStartHeight;
  }

  private beginBesidePaneResize(): void {
    this.resizeStartWidth = this.besidePaneWidth;
  }

  private updateBesidePaneResize(offsetX: number): void {
    if (!this.besidePaneMode()) return;
    this.besidePaneWidth = resizedBesidePaneWidth(this.resizeStartWidth, offsetX,
      this.workspaceBodyWidth);
  }

  private finishBesidePaneResize(): void {
    if (this.settingsStore === null || !this.besidePaneMode()) return;
    const settings = this.currentEditorSettings();
    settings.besidePaneWidth = this.besidePaneWidth;
    try {
      this.settingsStore.save(settings);
      this.applyEditorSettings(settings);
      this.editorStatus = 'Beside pane width saved';
    } catch (error) {
      this.besidePaneWidth = this.resizeStartWidth;
      this.editorStatus = 'Editor setting could not be saved';
    }
  }

  private cancelBesidePaneResize(): void {
    this.besidePaneWidth = this.resizeStartWidth;
  }

  private hasLowerPaneContent(): boolean {
    return this.resultRevision >= 0 && (this.resultStore.activeRun() !== null ||
      this.historyEntries.length > 0 || this.historyStorageFailed || !this.historyEnabled);
  }

  private lowerPaneMaximized(): boolean {
    return !this.narrowPrimaryMode() &&
      lowerPaneIsMaximized(this.lowerPaneMode, this.hasLowerPaneContent());
  }

  private narrowPrimaryMode(): boolean {
    return narrowPrimaryLayout(this.workspaceBodyWidth, this.workspaceBodyHeight);
  }

  private besidePaneMode(): boolean {
    return this.hasLowerPaneContent() && this.lowerPaneMode === 'normal' &&
      !this.narrowPrimaryMode() &&
      besidePaneLayout(this.paneOrientation, this.workspaceBodyWidth, this.workspaceBodyHeight);
  }

  private narrowResultsActive(): boolean {
    return this.narrowPrimaryMode() &&
      narrowResultsVisible(this.narrowPrimaryPane, this.hasLowerPaneContent());
  }

  private editorTrackHidden(): boolean {
    return this.lowerPaneMaximized() || this.narrowResultsActive();
  }

  private resultTrackExpanded(): boolean {
    return this.lowerPaneMaximized() || this.narrowResultsActive();
  }

  private resultTrackHidden(): boolean {
    return this.narrowPrimaryMode() && !this.narrowResultsActive();
  }

  private resultTrackBasis(): number {
    if (this.resultTrackExpanded() || this.resultTrackHidden()) return 0;
    if (this.besidePaneMode()) return this.besidePaneWidth;
    return this.lowerPaneMode === 'collapsed' ? 52 : this.lowerPaneHeight;
  }

  private bumpResultRevision(context: WorkspaceExecutionContext): void {
    context.resultRevision++;
    if (this.isActiveContext(context)) this.resultRevision++;
  }

  private statementProgress(context: WorkspaceExecutionContext, action: string): string {
    return action + ' · statement ' + (context.coordinator.activeStatementIndex + 1) +
      ' / ' + context.coordinator.statementCount;
  }

  private failRun(context: WorkspaceExecutionContext, message: string,
    announcement: SqlAnnouncementKind = SqlAnnouncementKind.Failed): void {
    const activeIndex = context.coordinator.lastStatementIndex;
    const statementCount = context.coordinator.statementCount;
    const progress = activeIndex >= 0 && statementCount > 1 ?
      ' · statement ' + (activeIndex + 1) + ' / ' + statementCount : '';
    this.clearRun(context);
    this.setContextStatus(context, message + progress);
    this.announceContext(context, announcement);
    this.syncActiveContextUi(context);
  }

  private clearRun(context: WorkspaceExecutionContext): void {
    this.setWorkspaceExecutionState(WorkspaceExecutionState.Idle, context);
    context.clearRunState();
    if (this.isActiveContext(context)) this.showForceDisconnectConfirm = false;
  }

  aboutToAppear(): void {
    this.lifecycleVersion++;
    this.workspaceVisible = true;
    this.restoreEditorDraft();
    this.loadAvailableSchemas();
    this.onObjectBrowserActionRequest();
  }

  aboutToDisappear(): void {
    this.lifecycleVersion++;
    this.workspaceVisible = false;
    const hiddenContext = new SqlEditorContext();
    this.onEditorContextChanged(hiddenContext, new SqlEditorContextHandlers());
    this.schemaLoadEpoch++;
    this.clearSaveSnapshotTimer();
    this.clearRevealPendingTimer();
    this.pendingDocumentSave = null;
    this.documentOperationPending = false;
    this.editorSaveRequestId = '';
    this.editorRevealRequestId = '';
    this.editorInsertRequestId = '';
    this.editorExecutionRequestId = '';
    this.pendingInsertObjectRevision = 0;
    if (this.workspaceRecovery !== null) this.workspaceRecovery.flush();
    this.timeoutIndex = 0;
    this.showForceDisconnectConfirm = false;
    this.showAutocommitResolution = false;
    this.showConnectionResolution = false;
    this.showSchemaResolution = false;
    this.pendingProfileId = '';
    this.pendingSchema = '';
  }

  build() {
    Column() {
      if (this.draftRecoveryRequired) {
        Column({ space: 6 }) {
          Text(this.draftRecoveryMessage)
            .width('100%')
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
          Button($r('app.string.retry_recovery'))
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .accessibilityText($r('app.string.retry_draft_recovery'))
            .onClick((): void => this.retryDraftRecovery())
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(12)
        .backgroundColor(AppColors.warnBg)
      }

      Row({ space: 6 }) {
        List({ space: 4 }) {
          ForEach(this.visibleTabs, (tab: EditorTab) => {
            ListItem() {
              Row({ space: 0 }) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 4 }) {
                    if (this.tabStatusMarker(tab).length > 0) {
                      Text(this.tabStatusMarker(tab))
                        .fontSize(9)
                        .fontWeight(FontWeight.Bold)
                        .fontColor(this.tabStatusColor(tab, this.tabStatusMarker(tab)))
                    }
                    Text(this.tabLabel(tab))
                      .layoutWeight(1)
                      .fontSize(AppFonts.xs)
                      .fontColor(tab.id === this.tabId() ? AppColors.onAccent : AppColors.text)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (this.tabInTransaction(tab.id)) {
                      Text('TX')
                        .fontSize(9)
                        .fontWeight(FontWeight.Bold)
                        .fontColor(tab.id === this.tabId() ? AppColors.onAccent : AppColors.warn)
                    }
                    if (tab.dirty) {
                      Text('*')
                        .fontSize(AppFonts.sm)
                        .fontWeight(FontWeight.Bold)
                        .fontColor(tab.id === this.tabId() ? AppColors.onAccent : AppColors.warn)
                    }
                  }
                  .width('100%')
                }
                .layoutWeight(1)
                .height(44)
                .padding({ left: 10, right: 2 })
                .backgroundColor(Color.Transparent)
                .accessibilityText(this.tabAccessibilityText(tab))
                .accessibilityDescription($r('app.string.activate_query_tab'))
                .onClick((): void => this.activateDocumentTab(tab.id))
                Button('×')
                  .width(44)
                  .height(44)
                  .padding(0)
                  .fontSize(AppFonts.md)
                  .fontColor(tab.id === this.tabId() ? AppColors.onAccent : AppColors.muted)
                  .backgroundColor(Color.Transparent)
                  .enabled(!this.closePending)
                  .accessibilityText($r('app.string.close_named', tab.title))
                  .bindTips($r('app.string.close_query_tab'))
                  .onClick((): void => this.requestCloseTab(tab.id))
              }
              .width(this.editorTabWidth())
              .backgroundColor(tab.id === this.tabId() ? AppColors.accent : AppColors.panel)
              .borderRadius(6)
              .border({ width: 1, color: tab.id === this.tabId() ? AppColors.accent : AppColors.border })
            }
          }, (tab: EditorTab): string => tab.id + ':' + this.tabLabel(tab) + ':' +
            (tab.dirty ? 'dirty' : 'clean'))

          ListItem() {
            Button('+')
              .width(44)
              .height(44)
              .padding(0)
              .fontSize(AppFonts.lg)
              .fontColor(AppColors.accent)
              .backgroundColor(AppColors.panel)
              .border({ width: 1, color: AppColors.border })
              .borderRadius(6)
              .accessibilityText($r('app.string.new_query'))
              .bindTips($r('app.string.new_query'))
              .onClick((): void => this.createQueryTab())
          }
        }
        .layoutWeight(1)
        .height(48)
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)
        // Run/Stop and the document + layout icons are rendered by the shell connection band
        // (Index.workspaceActionIcons) so this row is entirely tabs.
      }
      .width('100%')
      .height(52)
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      if (this.closeResolution === TabCloseResolution.Transaction) {
        Row({ space: 8 }) {
          Text($r('app.string.resolve_before_close'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending && !this.documentOperationPending)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.cancelCloseTab())
          Button($r('app.string.rollback'))
            .width(88)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.resolveCloseTransaction(false))
          Button($r('app.string.commit'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.resolveCloseTransaction(true))
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      } else if (this.closeResolution === TabCloseResolution.Dirty) {
        Row({ space: 8 }) {
          Text($r('app.string.save_before_close'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.err)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending && !this.documentOperationPending)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.cancelCloseTab())
          Button($r('app.string.discard'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending && !this.documentOperationPending)
            .backgroundColor(AppColors.err)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.discardAndCloseTab())
          Button($r('app.string.save'))
            .width(64)
            .height(44)
            .fontSize(AppFonts.xs)
            .enabled(!this.closePending && !this.documentOperationPending)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.saveAndCloseTab())
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.errBg)
      }

      if (this.showForceDisconnectConfirm) {
        Row({ space: 8 }) {
          Text($r('app.string.force_disconnect_description'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.err)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => {
              this.executionContext().forceDisconnectAvailable = false;
              this.showForceDisconnectConfirm = false;
            })
          Button($r('app.string.force_disconnect'))
            .width(124)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.err)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.forceDisconnect())
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.errBg)
      }

      if (this.showAutocommitResolution) {
        Row({ space: 8 }) {
          Text($r('app.string.resolve_before_autocommit'))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => { this.showAutocommitResolution = false; })
          Button($r('app.string.rollback'))
            .width(88)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.resolveTransactionAndEnableAutocommit(false))
          Button($r('app.string.commit'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.resolveTransactionAndEnableAutocommit(true))
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      }

      if (this.showSchemaResolution) {
        Row({ space: 8 }) {
          Text($r('app.string.resolve_schema_transaction', this.pendingSchema))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.cancelSchemaResolution())
          Button($r('app.string.rollback'))
            .width(88)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.resolveTransactionAndChangeSchema(false))
          Button($r('app.string.commit'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.resolveTransactionAndChangeSchema(true))
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      }

      if (this.showConnectionResolution) {
        Row({ space: 8 }) {
          Text($r('app.string.resolve_connection_transaction', this.profileNameFor(this.pendingProfileId)))
            .fontSize(AppFonts.xs)
            .fontColor(AppColors.warn)
            .layoutWeight(1)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.cancelConnectionResolution())
          Button($r('app.string.rollback'))
            .width(88)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .onClick((): void => this.resolveTransactionAndChangeConnection(false))
          Button($r('app.string.commit'))
            .width(72)
            .height(44)
            .fontSize(AppFonts.xs)
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.resolveTransactionAndChangeConnection(true))
        }
        .width('100%')
        .height(64)
        .padding({ left: 12, right: 12 })
        .backgroundColor(AppColors.warnBg)
      }

      if (this.narrowPrimaryMode()) {
        Row({ space: 4 }) {
          Button($r('app.string.editor'))
            .layoutWeight(1)
            .height(44)
            .fontSize(AppFonts.sm)
            .fontColor(!this.narrowResultsActive() ? AppColors.onAccent : AppColors.text)
            .backgroundColor(!this.narrowResultsActive() ? AppColors.accent : AppColors.panel)
            .accessibilityText($r('app.string.show_sql_editor'))
            .accessibilityDescription(!this.narrowResultsActive() ?
              $r('app.string.selected_pane') : $r('app.string.show_editor_pane'))
            .onClick((): void => this.setNarrowPrimaryPane('editor'))
          Button($r('app.string.results'))
            .layoutWeight(1)
            .height(44)
            .fontSize(AppFonts.sm)
            .enabled(this.hasLowerPaneContent())
            .fontColor(this.narrowResultsActive() ? AppColors.onAccent : AppColors.text)
            .backgroundColor(this.narrowResultsActive() ? AppColors.accent : AppColors.panel)
            .accessibilityText($r('app.string.show_query_results'))
            .accessibilityDescription(this.narrowResultsActive() ?
              $r('app.string.selected_pane') : $r('app.string.show_results_pane'))
            .onClick((): void => this.setNarrowPrimaryPane('results'))
        }
        .width('100%')
        .height(52)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .backgroundColor(AppColors.panel2)
        .border({ width: { bottom: 1 }, color: AppColors.border })
      }

      Flex({ direction: this.besidePaneMode() ? FlexDirection.Row : FlexDirection.Column }) {

        Column() {
          CodeEditorHost({
        tabId: this.tabId(),
        activationRevision: this.editorActivationRevision,
        closedTabId: this.closedEditorTabId,
        closedTabVersion: this.closedEditorTabVersion,
        closeRevision: this.editorCloseRevision,
        saveRequestId: this.editorSaveRequestId,
        saveTabId: this.editorSaveTabId,
        saveDocumentVersion: this.editorSaveDocumentVersion,
        saveRevision: this.editorSaveRevision,
        revealRequestId: this.editorRevealRequestId,
        revealTabId: this.editorRevealTabId,
        revealDocumentVersion: this.editorRevealDocumentVersion,
        revealFrom: this.editorRevealFrom,
        revealTo: this.editorRevealTo,
        revealRevision: this.editorRevealRevision,
        insertRequestId: this.editorInsertRequestId,
        insertTabId: this.editorInsertTabId,
        insertDocumentVersion: this.editorInsertDocumentVersion,
        insertValue: this.editorInsertText,
        insertRevision: this.editorInsertRevision,
        executionRequestId: this.editorExecutionRequestId,
        executionTabId: this.editorExecutionTabId,
        executionDocumentVersion: this.editorExecutionDocumentVersion,
        executionMode: this.editorExecutionMode,
        executionRevision: this.editorExecutionRevision,
        initialText: this.initialEditorText,
        documentVersion: this.initialDocumentVersion,
        initialSelectionAnchor: this.initialSelectionAnchor,
        initialSelectionHead: this.initialSelectionHead,
        initialScrollLeft: this.initialScrollLeft,
        initialScrollTop: this.initialScrollTop,
        codeMirrorDialect: this.dialectProfile().codeMirrorDialect,
        formatterLanguage: this.dialectProfile().formatterLanguage,
        defaultSchema: this.activeSchema,
        defaultDelimiter: this.dialectProfile().defaultDelimiter,
        supportsDelimiterCommand: this.dialectProfile().supportsDelimiterCommand,
        keywordCase: this.keywordCase,
        editorTheme: this.editorTheme,
        tabKeyBehavior: this.tabKeyBehavior,
        diagnosticsJson: this.activeServerDiagnosticsJson(),
        diagnosticsRevision: this.resultRevision,
        metadataRefreshToken: metadataRefreshTokenMatchesProfile(
          this.metadataRefreshToken, this.currentProfileId()) ?
          this.metadataRefreshToken : '',
        loadCompletionMetadata: (schema: string, objectName: string): Promise<string> => {
          return this.loadCompletionMetadata(this.currentProfileId(), schema, objectName);
        },
        onEditorEvent: (event: EditorBridgeEvent): void => { this.onEditorEvent(event); },
        onExecuteRequested: (request: EditorExecutionRequest): void => { this.onExecute(request); },
        onExecuteRejected: (message: string): void => { this.editorStatus = message; },
        onEditorUnavailable: (message: string): void => { this.onEditorUnavailable(message); },
        onInsertRejected: (message: string): void => {
          this.finishObjectNameInsert(message);
        },
        onToolbarExecutionRejected: (message: string): void => {
          this.editorStatus = message;
          this.editorExecutionRequestId = '';
        },
        onEditorPreferenceRejected: (message: string): void => {
          this.editorStatus = message;
        },
        onServerDiagnosticsRejected: (message: string): void => {
          if (!this.running) this.editorStatus = message;
        }
          })
            .width('100%')
            .height(this.editorTrackHidden() ? 0 : '100%')
        }
        .flexGrow(this.editorTrackHidden() ? 0 : 1)
        .flexBasis(0)
        .alignSelf(ItemAlign.Stretch)
        .visibility(this.editorTrackHidden() ? Visibility.Hidden : Visibility.Visible)

        if (this.hasLowerPaneContent() && !this.narrowPrimaryMode() &&
          this.lowerPaneMode === 'normal') {
          if (this.besidePaneMode()) {
            Column({ space: 6 }) {
              Divider().vertical(true).height(36).color(AppColors.border)
              Text('↔')
                .fontSize(AppFonts.xs)
                .fontColor(AppColors.muted)
              Divider().vertical(true).height(36).color(AppColors.border)
            }
            .width(20)
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .backgroundColor(AppColors.panel2)
            .border({ width: { left: 1, right: 1 }, color: AppColors.border })
            .gesture(
              PanGesture({ fingers: 1, direction: PanDirection.Horizontal, distance: 1 })
                .onActionStart((event: GestureEvent): void => this.beginBesidePaneResize())
                .onActionUpdate((event: GestureEvent): void => this.updateBesidePaneResize(event.offsetX))
                .onActionEnd((event: GestureEvent): void => {
                  this.updateBesidePaneResize(event.offsetX);
                  this.finishBesidePaneResize();
                })
                .onActionCancel((): void => this.cancelBesidePaneResize())
            )
          } else {
            Row({ space: 6 }) {
              Divider().width(36).color(AppColors.border)
              Text('↕')
                .fontSize(AppFonts.xs)
                .fontColor(AppColors.muted)
              Divider().width(36).color(AppColors.border)
            }
            .width('100%')
            .height(20)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(AppColors.panel2)
            .border({ width: { top: 1, bottom: 1 }, color: AppColors.border })
            .gesture(
              PanGesture({ fingers: 1, direction: PanDirection.Vertical, distance: 1 })
                .onActionStart((event: GestureEvent): void => this.beginLowerPaneResize())
                .onActionUpdate((event: GestureEvent): void => this.updateLowerPaneResize(event.offsetY))
                .onActionEnd((event: GestureEvent): void => {
                  this.updateLowerPaneResize(event.offsetY);
                  this.finishLowerPaneResize();
                })
                .onActionCancel((): void => this.cancelLowerPaneResize())
            )
          }
        }

        if (this.hasLowerPaneContent()) {
          Column() {
            ResultPane({
          resolveStore: (_activeTabId: string, _revision: number): WorkspaceResultStore => this.resultStore,
          activeTabId: this.tabId(),
          revision: this.resultRevision,
          retentionBlocked: this.retentionBlocked,
          historyEntries: this.historyEntries,
          historyStorageFailed: this.historyStorageFailed,
          historyEnabled: this.historyEnabled,
          historyMaxAgeDays: this.historyMaxAgeDays,
          historyMaxEntries: this.historyMaxEntries,
          historyMaxBytesMiB: this.historyMaxBytesMiB,
          lowerPaneMode: this.lowerPaneMode,
          primaryPaneMode: this.narrowPrimaryMode(),
          resultLimitOptions: this.resultLimitOptions,
          resultLimitIndex: this.resultLimitIndex,
          resultLimitEnabled: !this.running && this.editorExecutionRequestId.length === 0,
          onReleaseOlder: (): void => { this.releaseOlderResultsAndContinue(); },
          onDiscardIncoming: (): void => { this.discardIncomingResult(); },
          onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },
          onTogglePin: (runId: string): void => { this.toggleRunPin(runId); },
          onCloseResult: (resultSetId: string): boolean => this.closeResult(resultSetId),
          onRevealMessage: (message: QueryMessage): boolean => this.revealMessage(message),
          onMessagesAttention: (): void => this.revealMessagesPane(),
          onExportResult: (resultSetId: string, format: string, options: ResultCsvOptions): void => {
            this.exportResult(resultSetId, format, options);
          },
          onOpenHistory: (entry: QueryHistoryEntry): boolean => this.openHistoryInNewTab(entry),
          onRunHistory: (entry: QueryHistoryEntry): boolean => this.rerunHistory(entry),
          onHistoryEnabledChanged: (enabled: boolean): boolean => this.setHistoryEnabled(enabled),
          onHistoryLimitsChanged: (maxAgeDays: number, maxEntries: number,
            maxBytesMiB: number): boolean => this.setHistoryLimits(maxAgeDays, maxEntries, maxBytesMiB),
          onLowerPaneModeChanged: (lowerPaneMode: string): void => this.setLowerPaneMode(lowerPaneMode),
          onResultLimitChanged: (index: number): void => { this.resultLimitIndex = index; },
          onClearHistory: (): boolean => this.clearHistory()
            })
              .width('100%')
              .height(this.resultTrackHidden() ? 0 : '100%')
          }
          .flexGrow(this.resultTrackExpanded() ? 1 : 0)
          .flexBasis(this.resultTrackBasis())
          .alignSelf(ItemAlign.Stretch)
          .visibility(this.resultTrackHidden() ? Visibility.Hidden : Visibility.Visible)
        }
      }
      .layoutWeight(1)
      .width('100%')
      .onAreaChange((oldValue: Area, newValue: Area): void => {
        const width = typeof newValue.width === 'number' ? newValue.width : Number(newValue.width);
        const height = typeof newValue.height === 'number' ? newValue.height : Number(newValue.height);
        if (Number.isFinite(width) && width > 0) this.workspaceBodyWidth = width;
        if (Number.isFinite(height) && height > 0) {
          this.workspaceBodyHeight = height;
          const effectiveWidth = Number.isFinite(width) && width > 0 ? width : this.workspaceBodyWidth;
          if (!narrowPrimaryLayout(effectiveWidth, height)) {
            if (besidePaneLayout(this.paneOrientation, effectiveWidth, height)) {
              this.besidePaneWidth = resizedBesidePaneWidth(this.besidePaneWidth, 0, effectiveWidth);
            } else {
              this.lowerPaneHeight = resizedLowerPaneHeight(this.lowerPaneHeight, 0, height);
            }
          }
        }
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel)
  }
}