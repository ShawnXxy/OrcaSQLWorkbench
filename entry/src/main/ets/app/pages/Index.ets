import { AppLogTag } from '../../infrastructure/logging/AppLogTag';
import { TitleBar } from '../shell/TitleBar';
import { MenuBar } from '../shell/MenuBar';
import { Toolbar } from '../shell/Toolbar';
import { metricsMenuEnabled, navigatorShownAfterResize, navigatorUsesDrawer, queryEditorMenuEnabled,
  shellPageForConnection, shellRefreshEnabled, ShellPage } from
  '../shell/NavigatorLayout';
import { SideNav } from '../../features/object-browser/components/SideNav';
import { StatusBar } from '../shell/StatusBar';
import { ConnectionCard } from '../../features/connections/components/ConnectionCard';
import { ConnectionDialog } from '../../features/connections/dialog/ConnectionDialog';
import { driverById, driverCatalogIsDatabase, driverSupportsEvents } from
  '../../features/connections/data/DbDrivers';
import { ConnectionProfile, endpointIdentityChanged, isCurrentConnectionEditTarget, sslModeLabel,
  upsertConnectionProfile } from
  '../../features/connections/model/ConnectionProfile';
import { ConnectionProfileDeletionPort, ConnectionProfileDeletionState, ConnectionProfileLifecycleCoordinator,
  ConnectionProfileLifecyclePort, ConnectionSaveRequest, ProfileLifecycleError, ProfileTeardownOutcome } from
  '../../features/connections/services/ConnectionProfileLifecycleCoordinator';
import { connectionMatchesSearch } from '../../features/connections/services/ConnectionSearch';
import { formatServerIdentity, formatServerProductVersion, LiveServerVersion, ServerIdentity, ServerIdentityLabels,
  serverIdentityIsLive, ServerIdentitySource } from '../../features/connections/model/ServerIdentity';
import { configFromProfile } from '../../features/connections/model/ConnectionProfileMapper';
import { EngineRpcClient, StatementExecutionHandle, TestResult } from '../../infrastructure/rpc/EngineRpcClient';
import { MetadataCatalog, metadataRefreshToken } from '../../infrastructure/metadata/MetadataCatalog';
import { MetadataColumn, MetadataForeignKey, MetadataIndex, MetadataObject } from
  '../../infrastructure/metadata/MetadataModels';
import { RpcEvent } from '../../infrastructure/rpc/RpcMessages';
import { CONNECTION_RECOVERY_ERROR, ConnectionStore } from '../../features/connections/data/ConnectionStore';
import { TreeNode, TreeRow, TreeKind, beginConnectionLoad, beginNodeLoad, cancelConnectionLoad,
  cancelStaleLoads, flatten, findNode, connectionNode, buildDatabaseChildren, isCurrentConnectionVersion,
  columnNodes, foreignKeyNodes, indexNodes, isCurrentConnectionLoad, isCurrentNodeLoad, markProfileStale,
  markSchemaStale, markTableStale, objectGroupNodeKey, objectGroupNodes, leafNodes,
  tableDetailGroupNodes, tableObjectNodeKey } from
  '../../features/object-browser/model/ObjectTree';
import { canDispatchDisconnect, ObjectBrowserAction } from
  '../../features/object-browser/model/ObjectBrowserActions';
import { SecretStore } from '../../features/connections/data/SecretStore';
import { SqlWorkspace } from '../../features/sql-editor/components/SqlWorkspace';
import { SqlEditorContext, SqlEditorContextHandlers } from '../../features/sql-editor/model/SqlEditorContext';
import { PreferencesDialog } from '../../features/sql-editor/dialog/PreferencesDialog';
import { qualifiedObjectName, selectFirstRowsSql } from
  '../../features/sql-editor/services/ObjectBrowserSql';
import { requireSqlDialectProfile } from '../../features/sql-editor/services/SqlDialectRegistry';
import { WorkspaceCloseDecision, WorkspaceViewModel } from
  '../../features/sql-editor/services/WorkspaceViewModel';
import { WorkspaceExecutionRegistry } from
  '../../features/sql-editor/services/WorkspaceExecutionRegistry';
import { ConnectionConfig, DatabaseSessionStatus, QueryOptions, Logger } from '@arkdb/mysql';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { AppColors, AppDimens, AppFonts } from '../../shared/theme/Tokens';
import { ClipboardService } from '../../infrastructure/clipboard/ClipboardService';
import { ServerMetricsPane } from '../../features/server-metrics/components/ServerMetricsPane';
import { ServerMetricsPageController, ServerMetricsPagePort, ServerMetricsPaneRenderModel } from
  '../../features/server-metrics/services/ServerMetricsPageController';
import { InnoDbSnapshot, QueryActivitySnapshot, ReplicationSnapshot, ServerMetricsCategory,
  ServerOverviewSnapshot, ServerProcessSnapshot } from '@arkdb/mysql';
import { RootShutdownCoordinator, RootShutdownPort } from '../services/RootShutdownCoordinator';
import { ProfileContextAction, ProfileContextCoordinator, ProfileContextPort, ProfileContextState,
  profileContextBlockedMessage } from '../services/ProfileContextCoordinator';
import { applySavedConnectionFailure, openSavedConnection } from '../services/SavedConnectionOpener';
import { AppLanguage } from '../../shared/i18n/AppLanguage';
import { AppLanguageService } from '../services/AppLanguageService';
import { localizedText } from '../../shared/i18n/LocalizedText';
import { PrivacyGate } from '../privacy/PrivacyGate';
import { PrivacyPolicyDialog } from '../privacy/PrivacyPolicyView';

class IndexServerMetricsPagePort implements ServerMetricsPagePort {
  private clientProvider: () => EngineRpcClient | null;

  constructor(clientProvider: () => EngineRpcClient | null) {
    this.clientProvider = clientProvider;
  }

  getPassword(profileId: string): Promise<string> {
    return SecretStore.getPassword(profileId);
  }

  openMetrics(profile: ConnectionProfile, password: string): Promise<TestResult> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.guardLifecycle(client.openMetricsSession(profile.id, configFromProfile(profile), password,
        profile.driverId));
  }

  closeMetricsSession(profileId: string): Promise<void> {
    const client = this.availableClient();
    return client === null ? Promise.resolve() : client.closeMetricsSession(profileId);
  }

  closeProfile(profileId: string): Promise<void> {
    const client = this.availableClient();
    return client === null ? Promise.resolve() : client.guardLifecycle(client.closeSession(profileId));
  }

  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.readServerOverview(profileId);
  }

  listServerProcesses(profileId: string,
    limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.listServerProcesses(profileId, limit);
  }

  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.readInnoDbMetrics(profileId);
  }

  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.readQueryActivity(profileId);
  }

  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    const client = this.availableClient();
    return client === null ? Promise.reject(new Error('Database engine unavailable.')) :
      client.readReplicationStatus(profileId);
  }

  private availableClient(): EngineRpcClient | null {
    const client = this.clientProvider();
    return client === null || client.isTerminated ? null : client;
  }
}

class IndexConnectionProfileLifecyclePort implements ConnectionProfileLifecyclePort {
  private authorizeEndpointChangeAction: (profileId: string) => Promise<void>;
  private beginProfileTeardownAction: (profileId: string) => void;
  private closeProfileAction: (profileId: string) => Promise<void>;
  private projectProfileDisconnectedAction: (profileId: string, outcome: ProfileTeardownOutcome) => void;
  private savePasswordAction: (profileId: string, password: string) => Promise<void>;
  private persistProfileAction: (profile: ConnectionProfile) => Promise<void>;
  private connectProfileAction: (profile: ConnectionProfile) => void;
  private restoreProfilesAction: () => Promise<void>;

  constructor(authorizeEndpointChangeAction: (profileId: string) => Promise<void>,
    beginProfileTeardownAction: (profileId: string) => void,
    closeProfileAction: (profileId: string) => Promise<void>,
    projectProfileDisconnectedAction: (profileId: string, outcome: ProfileTeardownOutcome) => void,
    savePasswordAction: (profileId: string, password: string) => Promise<void>,
    persistProfileAction: (profile: ConnectionProfile) => Promise<void>,
    connectProfileAction: (profile: ConnectionProfile) => void,
    restoreProfilesAction: () => Promise<void>) {
    this.authorizeEndpointChangeAction = authorizeEndpointChangeAction;
    this.beginProfileTeardownAction = beginProfileTeardownAction;
    this.closeProfileAction = closeProfileAction;
    this.projectProfileDisconnectedAction = projectProfileDisconnectedAction;
    this.savePasswordAction = savePasswordAction;
    this.persistProfileAction = persistProfileAction;
    this.connectProfileAction = connectProfileAction;
    this.restoreProfilesAction = restoreProfilesAction;
  }

  authorizeEndpointChange(profileId: string): Promise<void> {
    return this.authorizeEndpointChangeAction(profileId);
  }

  beginProfileTeardown(profileId: string): void {
    this.beginProfileTeardownAction(profileId);
  }

  closeProfile(profileId: string): Promise<void> {
    return this.closeProfileAction(profileId);
  }

  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void {
    this.projectProfileDisconnectedAction(profileId, outcome);
  }

  savePassword(profileId: string, password: string): Promise<void> {
    return this.savePasswordAction(profileId, password);
  }

  readPassword(profileId: string): Promise<string | null> {
    return SecretStore.readPassword(profileId);
  }

  restoreProfiles(): Promise<void> {
    return this.restoreProfilesAction();
  }

  persistProfile(profile: ConnectionProfile): Promise<void> {
    return this.persistProfileAction(profile);
  }

  connectProfile(profile: ConnectionProfile): void {
    this.connectProfileAction(profile);
  }
}

class IndexConnectionProfileDeletionPort implements ConnectionProfileDeletionPort {
  private lifecycle: ConnectionProfileLifecyclePort;
  private authorizeDeletionAction: (profileId: string) => Promise<void>;
  private isCurrentProfileAction: (profile: ConnectionProfile) => boolean;
  private getProfilesAction: () => ConnectionProfile[];
  private persistProfilesAction: (profiles: ConnectionProfile[]) => Promise<void>;
  private projectDeletedAction: (profile: ConnectionProfile, profiles: ConnectionProfile[]) => void;

  constructor(lifecycle: ConnectionProfileLifecyclePort,
    authorizeDeletionAction: (profileId: string) => Promise<void>,
    isCurrentProfileAction: (profile: ConnectionProfile) => boolean,
    getProfilesAction: () => ConnectionProfile[],
    persistProfilesAction: (profiles: ConnectionProfile[]) => Promise<void>,
    projectDeletedAction: (profile: ConnectionProfile, profiles: ConnectionProfile[]) => void) {
    this.lifecycle = lifecycle;
    this.authorizeDeletionAction = authorizeDeletionAction;
    this.isCurrentProfileAction = isCurrentProfileAction;
    this.getProfilesAction = getProfilesAction;
    this.persistProfilesAction = persistProfilesAction;
    this.projectDeletedAction = projectDeletedAction;
  }

  beginProfileTeardown(profileId: string): void {
    this.lifecycle.beginProfileTeardown(profileId);
  }

  authorizeDeletion(profileId: string): Promise<void> {
    return this.authorizeDeletionAction(profileId);
  }

  isCurrentProfile(profile: ConnectionProfile): boolean {
    return this.isCurrentProfileAction(profile);
  }

  closeProfile(profileId: string): Promise<void> {
    return this.lifecycle.closeProfile(profileId);
  }

  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void {
    this.lifecycle.projectProfileDisconnected(profileId, outcome);
  }

  getProfiles(): ConnectionProfile[] {
    return this.getProfilesAction();
  }

  persistProfiles(profiles: ConnectionProfile[]): Promise<void> {
    return this.persistProfilesAction(profiles);
  }

  deletePassword(profileId: string): Promise<void> {
    return SecretStore.deletePassword(profileId);
  }

  projectProfileDeleted(profile: ConnectionProfile, profiles: ConnectionProfile[]): void {
    this.projectDeletedAction(profile, profiles);
  }
}

class IndexProfileContextPort implements ProfileContextPort {
  private isCurrentAction: (profileId: string) => boolean;
  private forceDisconnectPendingAction: (profileId: string) => boolean;
  private resolveTransactionAction:
    (profileId: string, sessionId: string, commit: boolean) => Promise<DatabaseSessionStatus>;

  constructor(isCurrentAction: (profileId: string) => boolean,
    forceDisconnectPendingAction: (profileId: string) => boolean,
    resolveTransactionAction:
      (profileId: string, sessionId: string, commit: boolean) => Promise<DatabaseSessionStatus>) {
    this.isCurrentAction = isCurrentAction;
    this.forceDisconnectPendingAction = forceDisconnectPendingAction;
    this.resolveTransactionAction = resolveTransactionAction;
  }

  isCurrent(profileId: string): boolean {
    return this.isCurrentAction(profileId);
  }

  hasPendingForceDisconnect(profileId: string): boolean {
    return this.forceDisconnectPendingAction(profileId);
  }

  resolveTransaction(profileId: string, sessionId: string, commit: boolean): Promise<DatabaseSessionStatus> {
    return this.resolveTransactionAction(profileId, sessionId, commit);
  }
}

class IndexRootShutdownPort implements RootShutdownPort {
  private disposeMetricsAction: () => Promise<void>;
  private shutdownWorkerAction: () => Promise<void>;
  private diagnosticAction: (diagnostic: string) => void;

  constructor(disposeMetricsAction: () => Promise<void>, shutdownWorkerAction: () => Promise<void>,
    diagnosticAction: (diagnostic: string) => void) {
    this.disposeMetricsAction = disposeMetricsAction;
    this.shutdownWorkerAction = shutdownWorkerAction;
    this.diagnosticAction = diagnosticAction;
  }

  disposeMetrics(): Promise<void> {
    return this.disposeMetricsAction();
  }

  shutdownWorker(): Promise<void> {
    return this.shutdownWorkerAction();
  }

  reportDiagnostic(diagnostic: string): void {
    this.diagnosticAction(diagnostic);
  }
}

/** OrcaSQL application shell and root feature composition. */
@Entry
@Component
struct Index {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  @State private applicationReady: boolean = false;
  @State private connections: ConnectionProfile[] = [];
  @State private connectionProfilesReady: boolean = false;
  @State private connectionRecoveryError: string = '';
  @State private profileDeletionState: ConnectionProfileDeletionState = new ConnectionProfileDeletionState();
  @State private selectedId: string = '';
  @State private selectedKey: string = '';
  @State private selectedConnState: string = 'disconnected';
  @State private activeConnId: string = '';
  @State private activeConnState: string = 'disconnected';
  @State private visibleRows: TreeRow[] = [];
  @State private metadataRefreshToken: string = '';
  @State private navigatorActionStatus: string = '';
  @State private objectActionKind: string = '';
  @State private objectActionProfileId: string = '';
  @State private objectActionSchema: string = '';
  @State private objectActionText: string = '';
  @State private objectActionRevision: number = 0;
  @State private engineFailureVisible: boolean = false;
  @State private workspaceRuntimeRevision: number = 0;
  @State private sqlEditorContext: SqlEditorContext = new SqlEditorContext();
  private sqlEditorHandlers: SqlEditorContextHandlers = new SqlEditorContextHandlers();
  @State private profileContextAction: ProfileContextAction = ProfileContextAction.None;
  @State private profileContextProfileId: string = '';
  @State private profileContextProfileName: string = '';
  @State private profileContextPending: boolean = false;
  @State private profileContextError: string = '';
  @State private profileContextTransactionCount: number = 0;
  private forest: TreeNode[] = [];
  @State private shellPage: ShellPage = ShellPage.Home;
  @State private connectionSearch: string = '';
  @State private sideBarShown: boolean = true;
  @State private shellWidth: number = 0;
  @State private shellHeight: number = 0;
  @State private dialogDriverId: string = 'mysql';
  @State private dialogStartAtForm: boolean = false;
  @State private dialogEditTarget: ConnectionProfile | null = null;
  @State private dialogInitialPassword: string = '';
  @State private metricsRenderModel: ServerMetricsPaneRenderModel = new ServerMetricsPaneRenderModel();
  private engineClient: EngineRpcClient | null = null;
  private metadataCatalog: MetadataCatalog | null = null;
  private workspaceModel: WorkspaceViewModel = new WorkspaceViewModel();
  private executionRegistry: WorkspaceExecutionRegistry = new WorkspaceExecutionRegistry(
    (): string => util.generateRandomUUID(true), (): number => Date.now());
  private logDir: string = '';
  private lastTapKey: string = '';
  private lastTapTime: number = 0;
  private profileLifecycleEpoch: number = 0;
  private editDialogEpoch: number = 0;
  /** Live browser-session identity per profile id; never persisted, cleared on teardown. */
  private browserIdentity: Map<string, LiveServerVersion> = new Map<string, LiveServerVersion>();
  /** Live browser-session metrics capability per profile id; never persisted. */
  private browserMetricsCapability: Map<string, boolean> = new Map<string, boolean>();
  private metricsController: ServerMetricsPageController | null = null;
  private connectionLifecycle: ConnectionProfileLifecycleCoordinator =
    new ConnectionProfileLifecycleCoordinator((state: ConnectionProfileDeletionState): void => {
      this.profileDeletionState = state;
    });
  private profileContextCoordinator: ProfileContextCoordinator = new ProfileContextCoordinator(
    this.workspaceModel, (state: ProfileContextState): void => {
      this.profileContextAction = state.action;
      this.profileContextProfileId = state.profileId;
      const profile = this.profileById(state.profileId);
      this.profileContextProfileName = profile === null ? '' : profile.name;
      this.profileContextPending = state.pending;
      this.profileContextError = state.error;
      this.profileContextTransactionCount = state.transactionCount;
      this.workspaceRuntimeRevision++;
    });
  private rootShutdown: RootShutdownCoordinator = new RootShutdownCoordinator();

  private engineClientInstance(): EngineRpcClient {
    if (this.engineClient === null) {
      this.engineClient = new EngineRpcClient(this.logDir, Logger.level,
        (message: string): void => { this.handleEngineFailure(message); });
    }
    return this.engineClient;
  }

  private serverMetricsController(): ServerMetricsPageController {
    if (this.metricsController === null) {
      this.metricsController = new ServerMetricsPageController(
        new IndexServerMetricsPagePort((): EngineRpcClient | null => this.engineClient),
        (renderModel: ServerMetricsPaneRenderModel): void => {
          this.metricsRenderModel = renderModel;
        },
        (diagnostic: string): void => {
          Logger.w(AppLogTag.App, diagnostic);
        });
    }
    return this.metricsController;
  }

  private handleEngineFailure(message: string): void {
    this.profileLifecycleEpoch++;
    Logger.e(AppLogTag.App, 'engine worker disconnected: ' + message);
    this.disposeMetricsForTransition(ShellPage.Home, '', true).catch(
      (): void => { Logger.w(AppLogTag.App, 'Server metrics close failed'); });
    this.engineClient = null;
    this.metadataCatalog = null;
    this.metadataRefreshToken = '';
    this.browserIdentity.clear();
    this.browserMetricsCapability.clear();
    this.workspaceModel.markAllDisconnected();
    this.workspaceRuntimeRevision++;
    this.profileContextCoordinator.invalidate();
    this.engineFailureVisible = true;
    for (const node of this.forest) {
      cancelConnectionLoad(node);
      node.loadVersion++;
      node.connState = 'error';
      node.loaded = false;
      node.stale = false;
      node.loading = false;
      node.metadataLoading = false;
      node.expanded = false;
      node.error = 'Engine Worker disconnected; reconnect to continue.';
      node.children = [];
    }
    this.refreshRows();
  }

  private failProfileTeardown(p: ConnectionProfile): void {
    this.projectProfileDisconnected(p, 'Connection close failed. Retry.');
  }

  private finishProfileTeardown(p: ConnectionProfile): void {
    this.projectProfileDisconnected(p, '');
  }

  private projectProfileDisconnected(p: ConnectionProfile, error: string): void {
    const node = findNode(this.forest, p.id);
    this.browserIdentity.delete(p.id);
    this.browserMetricsCapability.delete(p.id);
    this.workspaceModel.markProfileDisconnected(p.id);
    this.workspaceRuntimeRevision++;
    if (this.metadataCatalog !== null) this.metadataCatalog.invalidateProfile(p.id);
    if (this.activeConnId === p.id) {
      this.activeConnId = '';
      this.activeConnState = 'disconnected';
    }
    if (this.selectedId === p.id) this.selectedConnState = 'disconnected';
    if (node !== null) {
      cancelConnectionLoad(node);
      node.connState = 'disconnected';
      node.loaded = false;
      node.stale = false;
      node.loading = false;
      node.metadataLoading = false;
      node.expanded = false;
      node.error = error;
      node.children = [];
    }
    this.refreshRows();
  }

  private metadataCatalogInstance(): MetadataCatalog {
    if (this.metadataCatalog === null) {
      this.metadataCatalog = new MetadataCatalog(this.engineClientInstance());
      this.metadataCatalog.setInvalidationListener((profileId: string, generation: number,
        schema: string, objectName: string): void => {
        const changed = objectName.length > 0 ?
          markTableStale(this.forest, profileId, schema, objectName) :
          (schema.length > 0 ? markSchemaStale(this.forest, profileId, schema) :
            markProfileStale(this.forest, profileId));
        const cancelled = cancelStaleLoads(this.forest, profileId, schema, objectName);
        if (changed || cancelled) this.refreshRows();
        this.metadataRefreshToken = metadataRefreshToken(profileId, generation);
      });
    }
    return this.metadataCatalog;
  }

  private testConn(cfg: ConnectionConfig, password: string, driverId: string): Promise<TestResult> {
    const client = this.engineClientInstance();
    return client.guardLifecycle(client.testConnection(cfg, password, driverId)).then((result: TestResult): TestResult => {
      if (result.ok) this.markEngineAvailable();
      return result;
    });
  }

  private openSqlEditorSession(profile: ConnectionProfile,
    sessionId: string, tabId: string, schema: string): Promise<TestResult> {
    if (this.profileLifecycleOperationActive(profile.id)) {
      return Promise.reject(new ProfileLifecycleError('Finish the pending connection change first.'));
    }
    if (this.engineFailureVisible) {
      return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
    }
    const node = findNode(this.forest, profile.id);
    if (node === null) {
      return Promise.reject(new Error('The selected connection no longer exists.'));
    }
    const connectionVersion = node.connectionVersion;
    const client = this.engineClientInstance();
    const canPost = (): boolean => {
      return isCurrentConnectionVersion(this.forest, node, connectionVersion) &&
        !this.profileLifecycleOperationActive(profile.id) &&
        !this.engineFailureVisible && !client.isTerminated;
    };
    const operation = SecretStore.getPassword(profile.id).then((password: string): Promise<TestResult> => {
      if (driverCatalogIsDatabase(profile.driverId)) {
        return client.openEditorSession(profile.id, sessionId, tabId,
          configFromProfile(profile), password, canPost, profile.driverId, schema);
      }
      return client.openEditorSession(profile.id, sessionId, tabId,
        configFromProfile(profile, schema), password, canPost, profile.driverId);
    });
    return client.guardLifecycle(operation).then((result: TestResult): TestResult => {
      if (result.ok) this.markEngineAvailable();
      return result;
    });
  }

  private markEngineAvailable(): void {
    this.engineFailureVisible = false;
  }

  private navigatorDrawer(): boolean {
    return navigatorUsesDrawer(this.shellWidth, this.shellHeight);
  }

  private showHome(): void {
    this.transitionToShellPage(ShellPage.Home, '');
    this.selectedId = '';
    this.selectedKey = '';
    this.selectedConnState = 'disconnected';
  }

  private showProfile(id: string): void {
    this.selectedId = id;
    this.selectedKey = id;
    this.selectedConnState = this.connStateOf(id);
    const connected = this.selectedConnState === 'connected';
    if (connected) this.activeConnId = id;
    this.transitionToShellPage(shellPageForConnection(connected), id);
  }

  private transitionToShellPage(nextPage: ShellPage, nextProfileId: string): void {
    this.disposeMetricsForTransition(nextPage, nextProfileId, false).catch(
      (): void => { Logger.w(AppLogTag.App, 'Server metrics close failed'); });
    this.shellPage = nextPage;
  }

  private canOpenServerMetrics(): boolean {
    const profile = this.activeProfile();
    return profile !== null && !this.profileLifecycleOperationActive(profile.id) && !this.engineFailureVisible &&
      metricsMenuEnabled(profile.id, this.activeConnState === 'connected',
        this.browserMetricsCapability.get(profile.id) === true);
  }

  private canOpenQueryEditor(): boolean {
    const profile = this.activeProfile();
    if (profile === null) return false;
    return queryEditorMenuEnabled(profile.id, this.connStateOf(profile.id) === 'connected',
      this.profileLifecycleOperationActive(profile.id));
  }

  private profileLifecycleOperationActive(profileId: string): boolean {
    return this.profileDeleteOperationActive(profileId) || this.profileDeletionState.needsRetry(profileId);
  }

  private profileDeleteOperationActive(profileId: string): boolean {
    return this.profileContextAction !== ProfileContextAction.None ||
      this.connectionLifecycle.isProfileTeardownPending(profileId) ||
      this.connectionLifecycle.isProfileSavePending(profileId) ||
      this.profileDeletionState.isPending(profileId) ||
      this.executionRegistry.hasPendingForceDisconnectForProfile(profileId);
  }

  private openQueryEditor(): void {
    const profile = this.activeProfile();
    if (profile === null || !this.canOpenQueryEditor()) return;
    const initialSchema = driverCatalogIsDatabase(profile.driverId) ? '' : profile.schema;
    this.objectActionKind = ObjectBrowserAction.NewQuery;
    this.objectActionProfileId = profile.id;
    this.objectActionSchema = initialSchema;
    this.objectActionText = '';
    this.activeConnId = profile.id;
    this.selectedId = profile.id;
    this.selectedKey = profile.id;
    this.transitionToShellPage(ShellPage.Workspace, profile.id);
    this.navigatorActionStatus = initialSchema.length > 0 ?
      'Preparing new query in ' + initialSchema : 'Preparing new query';
    this.objectActionRevision++;
  }

  private openServerMetrics(): void {
    const profile = this.activeProfile();
    if (profile === null || !this.canOpenServerMetrics()) return;
    this.shellPage = ShellPage.ServerMetrics;
    this.serverMetricsController().open(profile).catch(
      (): void => { Logger.w(AppLogTag.App, 'Server metrics close failed'); });
  }

  private disposeMetricsForTransition(nextPage: ShellPage, nextProfileId: string,
    forced: boolean): Promise<void> {
    if (this.metricsController === null) return Promise.resolve();
    return this.metricsController.disposeForTransition(
      nextPage === ShellPage.ServerMetrics ? nextProfileId : '', forced);
  }

  private refreshServerMetrics(): void {
    if (this.shellPage !== ShellPage.ServerMetrics) {
      this.refreshSelected();
      return;
    }
    if (this.metricsController === null) return;
    this.metricsController.refresh();
  }

  private canRefreshShell(): boolean {
    const node = findNode(this.forest, this.selectedKey);
    let profileId = node !== null ? node.connId : '';
    if (this.shellPage === ShellPage.ServerMetrics) {
      const profile = this.activeProfile();
      profileId = profile !== null ? profile.id : '';
    }
    return shellRefreshEnabled(this.shellPage, node,
      this.profileLifecycleOperationActive(profileId));
  }

  private toggleServerMetricsPolling(): void {
    if (this.metricsController === null) return;
    this.metricsController.togglePolling();
  }

  private updateShellArea(area: Area): void {
    const width = typeof area.width === 'number' ? area.width : Number(area.width);
    const height = typeof area.height === 'number' ? area.height : Number(area.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const wasDrawer = this.navigatorDrawer();
    const usesDrawer = navigatorUsesDrawer(width, height);
    this.sideBarShown = navigatorShownAfterResize(this.sideBarShown, wasDrawer, usesDrawer);
    this.shellWidth = width;
    this.shellHeight = height;
  }

  private openSqlEditorSessionById(profileId: string, sessionId: string,
    tabId: string, schema: string): Promise<TestResult> {
    const profile = this.profileById(profileId);
    if (profile === null) return Promise.reject(new Error('The selected connection no longer exists.'));
    return this.openSqlEditorSession(profile, sessionId, tabId, schema);
  }

  aboutToAppear(): void {
    if (this.applicationReady) this.recoverConnections();
  }

  private initializeAfterPrivacy(): void {
    if (this.applicationReady) return;
    const ctx = getContext(this) as common.Context;
    this.logDir = ctx.filesDir + '/logs';
    try {
      Logger.enableFileSink(this.logDir, 'main', Logger.level);
    } catch (error) {
      Logger.w(AppLogTag.Ability, 'file log sink unavailable error=' + Logger.errorToken(error as Object));
    }
    this.recoverConnections();
    this.applicationReady = true;
  }

  onBackPress(): boolean {
    return !this.applicationReady;
  }

  private recoverConnections(): void {
    this.connectionProfilesReady = false;
    try {
      const recovered = ConnectionStore.load(getContext(this) as common.Context);
      this.connections = recovered;
      this.rebuildForest();
      this.connectionRecoveryError = '';
      this.connectionProfilesReady = true;
    } catch (error) {
      this.connectionRecoveryError = CONNECTION_RECOVERY_ERROR;
    }
  }

  private admitConnectionMutation(): boolean {
    if (this.connectionProfilesReady) return true;
    this.connectionRecoveryError = CONNECTION_RECOVERY_ERROR;
    return false;
  }

  aboutToDisappear(): void {
    if (!this.applicationReady) return;
    this.profileLifecycleEpoch++;
    this.profileContextCoordinator.invalidate();
    const client = this.engineClient;
    this.rootShutdown.shutdown(new IndexRootShutdownPort(
      (): Promise<void> => this.disposeMetricsForTransition(ShellPage.Home, '', true),
      (): Promise<void> => {
        if (client === null || client.isTerminated) return Promise.resolve();
        return client.shutdownWorker();
      },
      (diagnostic: string): void => { Logger.w(AppLogTag.App, diagnostic); }
    ))
      .catch((error: Object): void => {
        Logger.w(AppLogTag.App, 'Engine Worker shutdown failed');
      });
  }

  // Rebuild the tree forest from the current connections, preserving live nodes by id.
  private rebuildForest(): void {
    const old = this.forest;
    const next: TreeNode[] = [];
    for (const p of this.connections) {
      let existing: TreeNode | null = null;
      for (const n of old) {
        if (n.key === p.id) {
          existing = n;
          break;
        }
      }
      if (existing !== null) {
        existing.label = p.name;
        if (p.glyph.length > 0) {
          existing.glyph = p.glyph;
        }
        next.push(existing);
      } else {
        next.push(connectionNode(p));
      }
    }
    this.forest = next;
    this.refreshRows();
  }

  private refreshRows(): void {
    this.visibleRows = flatten(this.forest);
    this.selectedConnState = this.connStateOf(this.selectedId);
    this.activeConnState = this.activeConnId.length > 0 ? this.connStateOf(this.activeConnId) : 'disconnected';
    Logger.d(AppLogTag.App, 'refreshRows rows=' + this.visibleRows.length + ' activeState=' + this.activeConnState);
  }

  private activeProfile(): ConnectionProfile | null {
    if (this.activeConnId.length === 0) {
      return null;
    }
    return this.profileById(this.activeConnId);
  }

  private workspaceProfileName(): string {
    const profile = this.activeProfile();
    return profile !== null ? profile.name :
      localizedText(this.appLanguage, $r('app.string.unavailable_connection'));
  }

  private workspaceDriverId(): string {
    const profile = this.activeProfile();
    return profile !== null ? profile.driverId : 'mysql';
  }

  private workspaceSchema(): string {
    const profile = this.activeProfile();
    return profile !== null && !driverCatalogIsDatabase(profile.driverId) ? profile.schema : '';
  }

  private workspaceGlyph(): string {
    const profile = this.activeProfile();
    return profile !== null ? profile.glyph : '?';
  }

  private workspaceContextSummary(): string {
    const profile = this.activeProfile();
    if (profile === null) {
      return localizedText(this.appLanguage, $r('app.string.saved_connection_removed'));
    }
    const labels = new ServerIdentityLabels();
    labels.browserConnected = localizedText(this.appLanguage, $r('app.string.browser_connected'));
    labels.editorConnected = localizedText(this.appLanguage, $r('app.string.editor_connected'));
    labels.editorContext = localizedText(this.appLanguage, $r('app.string.editor_context'));
    labels.notConnected = localizedText(this.appLanguage, $r('app.string.not_connected_identity'));
    labels.versionUnavailable = localizedText(this.appLanguage, $r('app.string.version_unavailable'));
    labels.driverSuffix = localizedText(this.appLanguage, $r('app.string.driver_suffix'));
    return formatServerIdentity(this.serverIdentityFor(profile), labels);
  }

  /**
   * Live identity for one profile: the active tab's ready editor session wins, then the
   * connected browser session, otherwise the configured driver as an offline placeholder.
   */
  private serverIdentityFor(profile: ConnectionProfile): ServerIdentity {
    const identity = new ServerIdentity();
    identity.configuredDriver = driverById(profile.driverId).name;
    identity.host = profile.host;
    identity.port = profile.port;
    // sqlEditorContext is @State, so a session opening or closing re-renders this band.
    if (this.sqlEditorContext.sessionProfileId === profile.id) {
      identity.source = ServerIdentitySource.Editor;
      identity.detectedProduct = this.sqlEditorContext.serverProduct;
      identity.version = this.sqlEditorContext.serverVersion;
      identity.tlsActive = this.sqlEditorContext.tlsActive;
      return identity;
    }
    const browser = this.browserIdentity.get(profile.id);
    if (browser !== undefined && this.connStateOf(profile.id) === 'connected') {
      identity.source = ServerIdentitySource.Browser;
      identity.detectedProduct = browser.product;
      identity.version = browser.version;
      identity.tlsActive = browser.tlsActive;
    }
    return identity;
  }

  // The connection reflected in the status bar: the live workspace one, else the selection.
  private statusActive(): ConnectionProfile | null {
    if (this.activeConnState === 'connected') {
      const ap = this.activeProfile();
      if (ap !== null) {
        return ap;
      }
    }
    return this.currentProfile();
  }

  private statusConnState(): string {
    if (this.activeConnState === 'connected' && this.activeProfile() !== null) {
      return this.activeConnState;
    }
    return this.selectedConnState;
  }

  private statusName(): string {
    const p = this.statusActive();
    return p !== null ? p.name : '';
  }

  private statusServer(): string {
    const p = this.statusActive();
    return p !== null ? formatServerProductVersion(this.serverIdentityFor(p)) : '';
  }

  private statusSsl(): string {
    const p = this.statusActive();
    if (p === null) return '';
    const identity = this.serverIdentityFor(p);
    if (!serverIdentityIsLive(identity)) {
      return localizedText(this.appLanguage, $r('app.string.ssl_configured'),
        localizedText(this.appLanguage, sslModeLabel(p.ssl)));
    }
    return identity.tlsActive ? 'TLS' : localizedText(this.appLanguage, $r('app.string.plain_tcp'));
  }

  private statusTlsActive(): boolean {
    const p = this.statusActive();
    if (p === null) return false;
    const identity = this.serverIdentityFor(p);
    return serverIdentityIsLive(identity) && identity.tlsActive;
  }

  // Double-click handler: connect a connection (other nodes just toggle).
  private onActivate(key: string): void {
    const node = findNode(this.forest, key);
    if (node === null) {
      return;
    }
    if (node.kind === TreeKind.Connection) {
      this.showProfile(node.connId);
      const p = this.profileById(node.connId);
      if (p !== null) {
        this.connectProfile(p);
      }
    } else {
      this.onTreeToggle(key);
    }
  }

  // Tree tap dispatcher: single click selects (and toggles where apt); a second
  // click within the double-click window on a connection connects it.
  private onRowTap(key: string): void {
    const node = findNode(this.forest, key);
    if (node === null) {
      return;
    }
    if (node.kind === TreeKind.Connection) {
      const now = Date.now();
      if (key === this.lastTapKey && (now - this.lastTapTime) < 350) {
        this.lastTapTime = 0;
        this.onActivate(key);
        return;
      }
      this.lastTapKey = key;
      this.lastTapTime = now;
      this.onTreeSelect(key);
      if (node.connState === 'connected') {
        this.onTreeToggle(key);
      }
    } else {
      this.onTreeSelect(key);
      if (node.expandable) {
        this.onTreeToggle(key);
      }
    }
  }

  // Card tap: connected profiles reopen their workspace; offline profiles open details.
  private onCardTap(id: string): void {
    const now = Date.now();
    if (id === this.lastTapKey && (now - this.lastTapTime) < 350) {
      this.lastTapTime = 0;
      this.showProfile(id);
      const p = this.profileById(id);
      if (p !== null) {
        this.connectProfile(p);
      }
      return;
    }
    this.lastTapKey = id;
    this.lastTapTime = now;
    this.showProfile(id);
  }

  private profileById(id: string): ConnectionProfile | null {
    for (const c of this.connections) {
      if (c.id === id) {
        return c;
      }
    }
    return null;
  }

  private connStateOf(id: string): string {
    if (id.length === 0) {
      return 'disconnected';
    }
    const node = findNode(this.forest, id);
    return node !== null ? node.connState : 'disconnected';
  }

  // Selecting a connection reopens its workspace when connected, otherwise its detail pane.
  private onTreeSelect(key: string): void {
    this.selectedKey = key;
    const node = findNode(this.forest, key);
    if (node !== null && node.kind === TreeKind.Connection) {
      this.showProfile(node.connId);
    } else if (node !== null) {
      this.activeConnId = node.connId;
      this.transitionToShellPage(ShellPage.Workspace, node.connId);
    }
    this.selectedConnState = this.connStateOf(this.selectedId);
  }

  // Expand/collapse a node, lazily loading its children the first time.
  private onTreeToggle(key: string): void {
    const node = findNode(this.forest, key);
    if (node === null || !node.expandable) {
      return;
    }
    node.expanded = !node.expanded;
    if (node.expanded && (!node.loaded || node.stale) && !node.loading) {
      this.loadChildren(node);
    } else {
      this.refreshRows();
    }
  }

  private driverIdForProfile(profileId: string): string {
    const profile = this.profileById(profileId);
    return profile !== null ? profile.driverId : 'mysql';
  }

  private supportsEventsForProfile(profileId: string): boolean {
    const profile = this.profileById(profileId);
    return profile === null ? true : driverSupportsEvents(profile.driverId);
  }

  private loadChildren(node: TreeNode): void {
    if (node.kind === TreeKind.Connection) {
      this.connectAndLoad(node);
    } else if (node.kind === TreeKind.Database) {
      node.children = objectGroupNodes(node.connId, node.schema,
        this.supportsEventsForProfile(node.connId));
      node.loaded = true;
      node.stale = false;
      this.refreshRows();
    } else if (node.kind === TreeKind.ObjectGroup) {
      this.loadLeaves(node);
    } else if (node.kind === TreeKind.Table) {
      node.children = tableDetailGroupNodes(node.connId, node.schema, node.objectName);
      node.loaded = true;
      node.stale = false;
      this.refreshRows();
    } else if (node.kind === TreeKind.TableDetailGroup) {
      this.loadTableDetails(node);
    } else {
      node.loaded = true;
      node.stale = false;
      this.refreshRows();
    }
  }

  // Connect button / connection expand: open a session then load databases.
  private connectProfile(p: ConnectionProfile): void {
    if (this.profileActionBlockedByForceDisconnect(p.id, 'connecting this profile')) return;
    if (this.profileLifecycleOperationActive(p.id)) return;
    const node = findNode(this.forest, p.id);
    if (node === null) {
      return;
    }
    node.expanded = true;
    this.connectAndLoad(node);
  }

  private connectAndLoad(node: TreeNode): void {
    const profile = this.profileById(node.connId);
    if (profile === null) {
      return;
    }
    if (node.connState !== 'connected' &&
      this.executionRegistry.hasPendingForceDisconnectForProfile(profile.id)) {
      cancelConnectionLoad(node);
      node.expanded = false;
      node.error = 'Wait for the pending force disconnect before connecting.';
      this.refreshRows();
      return;
    }
    if (this.profileLifecycleOperationActive(profile.id)) {
      this.navigatorActionStatus = 'Finish the pending connection change first.';
      return;
    }
    if (node.connState === 'connected') {
      this.activeConnId = node.connId;
      this.transitionToShellPage(ShellPage.Workspace, node.connId);
      if (!node.loaded || node.stale) {
        this.loadDatabases(node);
      } else {
        this.refreshRows();
      }
      return;
    }
    if (node.connState === 'connecting') {
      return;
    }
    const client = this.engineClientInstance();
    const connectionVersion = beginConnectionLoad(node);
    node.error = '';
    this.selectedId = node.connId;
    this.refreshRows();
    const connection = openSavedConnection(
      (): Promise<string | null> => SecretStore.readPassword(profile.id),
      (): boolean => isCurrentConnectionLoad(this.forest, node, connectionVersion),
      (pwd: string): Promise<TestResult> => {
        if (this.executionRegistry.hasPendingForceDisconnectForProfile(profile.id)) {
          cancelConnectionLoad(node);
          node.error = 'Wait for the pending force disconnect before connecting.';
          this.refreshRows();
          throw new Error(node.error);
        }
        return client.openSession(profile.id, configFromProfile(profile), pwd, (): boolean => {
          return isCurrentConnectionLoad(this.forest, node, connectionVersion) &&
            !this.profileLifecycleOperationActive(profile.id);
        }, profile.driverId);
      });
    client.guardLifecycle(connection)
      .then((res: TestResult): void => {
        if (!isCurrentConnectionLoad(this.forest, node, connectionVersion)) return;
        Logger.i(AppLogTag.App, 'openSession ok=' + res.ok + ' conn=' + node.connId);
        node.loading = false;
        if (res.ok) {
          this.markEngineAvailable();
          this.metadataCatalogInstance().invalidateProfile(node.connId);
          const identity = new LiveServerVersion();
          identity.product = res.serverProduct;
          identity.version = res.serverVersion;
          identity.tlsActive = res.tlsActive;
          this.browserIdentity.set(node.connId, identity);
          this.browserMetricsCapability.set(node.connId, res.supportsServerMetrics);
          node.connState = 'connected';
          this.activeConnId = node.connId;
          this.transitionToShellPage(ShellPage.Workspace, node.connId);
          this.refreshRows();
          this.loadDatabases(node);
        } else {
          this.browserIdentity.delete(node.connId);
          this.browserMetricsCapability.delete(node.connId);
          node.connState = 'error';
          node.error = res.errorMessage.length > 0 ? res.errorMessage : 'Connection failed';
          this.refreshRows();
        }
      })
      .catch((e: Object): void => {
        if (!applySavedConnectionFailure(this.forest, node, connectionVersion, e)) return;
        this.browserIdentity.delete(node.connId);
        this.browserMetricsCapability.delete(node.connId);
        this.refreshRows();
      });
  }

  private loadDatabases(node: TreeNode): void {
    const catalog = this.metadataCatalogInstance();
    const loadVersion = beginNodeLoad(node);
    node.error = '';
    this.refreshRows();
    Logger.d(AppLogTag.App, 'loadDatabases start conn=' + node.connId);
    catalog.listSchemas(node.connId)
      .then((names: string[]): void => {
        if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
        Logger.d(AppLogTag.App, 'loadDatabases ok conn=' + node.connId + ' count=' + names.length);
        node.loading = false;
        node.metadataLoading = false;
        node.loaded = true;
        node.children = buildDatabaseChildren(node.connId, names, this.driverIdForProfile(node.connId));
        node.expanded = true;
        this.refreshRows();
      })
      .catch((e: Object): void => {
        if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
        Logger.e(AppLogTag.App, 'loadDatabases failed conn=' + node.connId +
          ' error=' + Logger.errorToken(e));
        node.loading = false;
        node.metadataLoading = false;
        node.error = (e as Error).message;
        this.refreshRows();
      });
  }

  private loadLeaves(node: TreeNode): void {
    const catalog = this.metadataCatalogInstance();
    const loadVersion = beginNodeLoad(node);
    node.error = '';
    this.refreshRows();
    catalog.listObjects(node.connId, node.schema, node.group)
      .then((rows: MetadataObject[]): void => {
        if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
        node.loading = false;
        node.metadataLoading = false;
        node.loaded = true;
        node.children = leafNodes(node.connId, node.schema, node.group, rows);
        this.refreshRows();
      })
      .catch((e: Object): void => {
        if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
        node.loading = false;
        node.metadataLoading = false;
        node.error = (e as Error).message;
        this.refreshRows();
      });
  }

  private loadTableDetails(node: TreeNode): void {
    const catalog = this.metadataCatalogInstance();
    const loadVersion = beginNodeLoad(node);
    const profileId = node.connId;
    const schema = node.schema;
    const objectName = node.objectName;
    const group = node.group;
    node.error = '';
    this.refreshRows();
    if (group === 'columns') {
      catalog.listColumns(profileId, schema, objectName)
        .then((columns: MetadataColumn[]): void => {
          if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
          node.loading = false;
          node.metadataLoading = false;
          node.loaded = true;
          node.children = columnNodes(profileId, schema, objectName, columns);
          this.refreshRows();
        })
        .catch((error: Object): void => {
          this.applyTableDetailLoadError(node, loadVersion, error);
        });
      return;
    }
    if (group === 'indexes') {
      catalog.listIndexes(profileId, schema, objectName)
        .then((indexes: MetadataIndex[]): void => {
          if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
          node.loading = false;
          node.metadataLoading = false;
          node.loaded = true;
          node.children = indexNodes(profileId, schema, objectName, indexes);
          this.refreshRows();
        })
        .catch((error: Object): void => {
          this.applyTableDetailLoadError(node, loadVersion, error);
        });
      return;
    }
    if (group !== 'foreignKeys') {
      node.loading = false;
      node.metadataLoading = false;
      node.error = 'Unsupported table detail group.';
      this.refreshRows();
      return;
    }
    catalog.listForeignKeys(profileId, schema, objectName)
      .then((foreignKeys: MetadataForeignKey[]): void => {
        if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
        node.loading = false;
        node.metadataLoading = false;
        node.loaded = true;
        node.children = foreignKeyNodes(profileId, schema, objectName, foreignKeys);
        this.refreshRows();
      })
      .catch((error: Object): void => {
        this.applyTableDetailLoadError(node, loadVersion, error);
      });
  }

  private applyTableDetailLoadError(node: TreeNode, loadVersion: number, error: Object): void {
    if (!isCurrentNodeLoad(this.forest, node, loadVersion)) return;
    node.loading = false;
    node.metadataLoading = false;
    node.error = (error as Error).message;
    this.refreshRows();
  }

  private disconnectProfile(p: ConnectionProfile): boolean {
    return this.requestProfileContextAction(p, ProfileContextAction.Disconnect);
  }

  private requestProfileContextAction(p: ConnectionProfile, action: ProfileContextAction): boolean {
    if (this.profileLifecycleOperationActive(p.id)) return false;
    const port = this.profileContextPort(p.id);
    this.profileContextCoordinator.request(p.id, action, port).then(
      (): void => {
        this.profileContextCoordinator.assertReady(p.id, port);
        if (action === ProfileContextAction.Disconnect) {
          this.performDisconnectProfile(p);
        }
      }).catch((error: Object): void => {
        this.navigatorActionStatus = error instanceof ProfileLifecycleError ?
          error.message : 'The connection change could not be completed.';
      });
    return true;
  }

  private resolvePendingProfileContext(commit: boolean): void {
    this.profileContextCoordinator.resolve(commit);
  }

  private cancelProfileContextResolution(): void {
    this.profileContextCoordinator.cancel();
  }

  private profileContextPort(profileId: string): ProfileContextPort {
    const profile = this.profileById(profileId);
    const client = this.engineClient;
    const epoch = this.profileLifecycleEpoch;
    return new IndexProfileContextPort(
      (id: string): boolean => profile !== null && this.profileById(id) === profile &&
        this.profileLifecycleEpoch === epoch && this.engineClient === client &&
        (client === null || !client.isTerminated),
      (id: string): boolean => this.executionRegistry.hasPendingForceDisconnectForProfile(id),
      (id: string, sessionId: string, commit: boolean): Promise<DatabaseSessionStatus> => {
        if (client === null || client !== this.engineClient || client.isTerminated) {
          return Promise.reject(new ProfileLifecycleError('Database engine unavailable. Reconnect to continue.'));
        }
        return client.guardLifecycle(commit ? client.commit(id, sessionId) : client.rollback(id, sessionId));
      });
  }

  private profileActionBlockedByForceDisconnect(profileId: string, action: string): boolean {
    if (!this.executionRegistry.hasPendingForceDisconnectForProfile(profileId)) return false;
    this.showWorkspaceChangeBlocked(action, WorkspaceCloseDecision.WaitForCommand);
    return true;
  }

  private performDisconnectProfile(p: ConnectionProfile): void {
    this.shellPage = ShellPage.Detail;
    this.connectionLifecycle.teardownProfile(p.id, this.connectionLifecyclePort(p.id,
      (profile: ConnectionProfile): Promise<void> => Promise.resolve())).then(
      (): void => {},
      (error: Object): void => this.reportProfileChangeFailure(error));
  }

  private reportProfileChangeFailure(error: Object): void {
    this.navigatorActionStatus = error instanceof ProfileLifecycleError ? error.message :
      'The connection could not be closed. Retry.';
    Logger.w(AppLogTag.App, 'Profile change failed');
  }

  private prepareProfileTeardown(p: ConnectionProfile): void {
    const node = findNode(this.forest, p.id);
    if (node !== null) cancelConnectionLoad(node);
  }

  private connectionLifecyclePort(profileId: string, persistProfile: (profile: ConnectionProfile) => Promise<void>):
    ConnectionProfileLifecyclePort {
    const contextPort = this.profileContextPort(profileId);
    let previousProfiles: ConnectionProfile[] | null = null;
    return new IndexConnectionProfileLifecyclePort(
      (id: string): Promise<void> => this.profileContextCoordinator.request(
        id, ProfileContextAction.SaveEndpoint, contextPort),
      (profileId: string): void => {
        this.profileContextCoordinator.assertReady(profileId, contextPort);
        const profile = this.profileById(profileId);
        if (profile !== null) this.prepareProfileTeardown(profile);
      },
      (profileId: string): Promise<void> => this.serverMetricsController().teardownProfile(profileId),
      (profileId: string, outcome: ProfileTeardownOutcome): void => {
        const profile = this.profileById(profileId);
        if (profile === null) return;
        if (outcome === ProfileTeardownOutcome.Closed) {
          this.finishProfileTeardown(profile);
        } else {
          this.failProfileTeardown(profile);
        }
      },
      (profileId: string, password: string): Promise<void> => SecretStore.savePassword(profileId, password),
      (profile: ConnectionProfile): Promise<void> => {
        previousProfiles = this.connections.slice();
        return persistProfile(profile);
      },
      (profile: ConnectionProfile): void => this.connectProfile(profile),
      async (): Promise<void> => {
        if (previousProfiles === null) throw new Error('Profile recovery snapshot is unavailable.');
        const restoredProfiles = previousProfiles;
        await ConnectionStore.saveAll(getContext(this) as common.Context, restoredProfiles);
        this.connections = restoredProfiles;
        this.rebuildForest();
      }
    );
  }

  private showWorkspaceChangeBlocked(action: string, decision: WorkspaceCloseDecision): void {
    const message = this.workspaceChangeBlockedMessage(action, decision);
    AlertDialog.show({
      title: $r('app.string.cannot_continue'),
      message: message,
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: $r('app.string.ok'),
        action: (): void => {}
      }
    });
  }

  private workspaceChangeBlockedMessage(action: string, decision: WorkspaceCloseDecision): string {
    return profileContextBlockedMessage(action, decision);
  }

  private runProfileSessionCommand(profileId: string,
    command: (client: EngineRpcClient) => Promise<DatabaseSessionStatus>): Promise<DatabaseSessionStatus> {
    if (this.profileLifecycleOperationActive(profileId)) {
      return Promise.reject(new ProfileLifecycleError('Finish the pending connection change first.'));
    }
    const client = this.engineClient;
    if (client === null || client.isTerminated) {
      return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
    }
    return client.guardLifecycle(command(client));
  }

  private refreshSelected(): void {
    if (this.selectedKey.length === 0) {
      return;
    }
    const node = findNode(this.forest, this.selectedKey);
    if (node === null) {
      return;
    }
    this.refreshObjectNode(node);
  }

  private refreshObjectNode(node: TreeNode): void {
    if (node.kind === TreeKind.ObjectGroup) {
      this.metadataCatalogInstance().invalidateSchema(node.connId, node.schema);
      node.loaded = false;
      node.children = [];
      this.loadLeaves(node);
    } else if (node.kind === TreeKind.Connection && node.connState === 'connected') {
      this.metadataCatalogInstance().invalidateProfile(node.connId);
      node.loaded = false;
      node.children = [];
      this.loadDatabases(node);
    } else if (node.kind === TreeKind.Database) {
      this.metadataCatalogInstance().invalidateSchema(node.connId, node.schema);
      node.children = objectGroupNodes(node.connId, node.schema,
        this.supportsEventsForProfile(node.connId));
      node.loaded = true;
      node.stale = false;
      this.refreshRows();
    } else if (node.kind === TreeKind.Table || node.kind === TreeKind.TableDetailGroup ||
      node.kind === TreeKind.Column || node.kind === TreeKind.Index || node.kind === TreeKind.ForeignKey) {
      this.refreshTableDetails(node);
    } else if (node.kind === TreeKind.View || node.kind === TreeKind.Routine ||
      node.kind === TreeKind.Trigger || node.kind === TreeKind.Event) {
      const group = findNode(this.forest, objectGroupNodeKey(node.connId, node.schema, node.group));
      if (group !== null) this.refreshObjectNode(group);
    }
  }

  private refreshTableDetails(node: TreeNode): void {
    const tableKey = node.kind === TreeKind.Table ? node.key :
      tableObjectNodeKey(node.connId, node.schema, node.objectName);
    const table = findNode(this.forest, tableKey);
    if (table === null || table.kind !== TreeKind.Table) return;
    this.metadataCatalogInstance().invalidateTable(table.connId, table.schema, table.objectName);
    if (!table.loaded) {
      table.children = tableDetailGroupNodes(table.connId, table.schema, table.objectName);
      table.loaded = true;
    }
    table.stale = false;
    let loading = false;
    for (const group of table.children) {
      if (group.kind !== TreeKind.TableDetailGroup) continue;
      group.loading = false;
      group.metadataLoading = false;
      group.loaded = false;
      group.stale = false;
      group.error = '';
      group.children = [];
      if (group.expanded) {
        loading = true;
        this.loadTableDetails(group);
      }
    }
    if (!loading) this.refreshRows();
  }

  private onObjectBrowserAction(row: TreeRow, action: ObjectBrowserAction): void {
    this.selectedKey = row.key;
    const node = findNode(this.forest, row.key);
    if (action === ObjectBrowserAction.Refresh) {
      if (node === null) {
        this.navigatorActionStatus = 'Navigator item is no longer available';
        return;
      }
      if (node.kind === TreeKind.Connection && node.connState !== 'connected') {
        this.navigatorActionStatus = 'Connect before refreshing metadata';
        return;
      }
      this.refreshObjectNode(node);
      this.navigatorActionStatus = 'Refresh requested for ' + row.label;
      return;
    }
    if (action === ObjectBrowserAction.Disconnect) {
      const currentNode = findNode(this.forest, row.connId);
      const currentProfile = this.profileById(row.connId);
      if (currentProfile === null) {
        this.navigatorActionStatus = 'Saved connection is no longer available';
        return;
      }
      if (!canDispatchDisconnect(currentNode, currentProfile.id)) {
        this.navigatorActionStatus = 'Connection is no longer connected';
        return;
      }
      this.selectedId = currentProfile.id;
      this.selectedKey = currentProfile.id;
      this.selectedConnState = 'connected';
      if (this.disconnectProfile(currentProfile)) {
        this.navigatorActionStatus = 'Disconnect requested for ' + row.label;
      }
      return;
    }
    const profile = this.profileById(row.connId);
    if (profile === null) {
      this.navigatorActionStatus = 'Saved connection is no longer available';
      return;
    }
    if (action !== ObjectBrowserAction.CopyQualifiedName && this.profileLifecycleOperationActive(profile.id)) {
      this.navigatorActionStatus = 'Finish the pending connection change first.';
      return;
    }
    try {
      const dialect = requireSqlDialectProfile(profile.driverId);
      if (action === ObjectBrowserAction.CopyQualifiedName) {
        const qualified = qualifiedObjectName(row, dialect);
        ClipboardService.copyText(qualified).then(
          (): void => { this.navigatorActionStatus = 'Qualified name copied'; },
          (error: Object): void => { this.navigatorActionStatus = 'Copy qualified name failed'; }
        );
        return;
      }
      if (action === ObjectBrowserAction.InsertQualifiedName && this.activeConnId !== row.connId) {
        this.navigatorActionStatus = 'Activate a query tab for this connection before inserting';
        return;
      }
      let text = '';
      if (action === ObjectBrowserAction.SelectFirstRows) {
        text = selectFirstRowsSql(row, dialect, 100);
      } else if (action === ObjectBrowserAction.InsertQualifiedName) {
        text = qualifiedObjectName(row, dialect);
      }
      this.objectActionKind = action;
      this.objectActionProfileId = row.connId;
      this.objectActionSchema = row.schema.length > 0 ? row.schema : row.label;
      this.objectActionText = text;
      this.activeConnId = row.connId;
      this.transitionToShellPage(ShellPage.Workspace, row.connId);
      if (action !== ObjectBrowserAction.InsertQualifiedName) {
        this.selectedId = row.connId;
      }
      this.navigatorActionStatus = 'Preparing ' + row.label;
      this.objectActionRevision++;
    } catch (error) {
      this.navigatorActionStatus = (error as Error).message;
    }
  }

  private objectActionHandled(revision: number, status: string): void {
    if (revision !== this.objectActionRevision) return;
    this.objectActionKind = '';
    this.objectActionProfileId = '';
    this.objectActionSchema = '';
    this.objectActionText = '';
    this.navigatorActionStatus = status;
  }

  // Persist a connection (settings -> Preferences, password -> keystore) and refresh the list.
  private saveConn(profile: ConnectionProfile, password: string | undefined, connect: boolean): Promise<void> {
    if (!this.admitConnectionMutation()) return Promise.reject(new Error(CONNECTION_RECOVERY_ERROR));
    const ctx = getContext(this) as common.Context;
    if (profile.id.length === 0) profile.id = util.generateRandomUUID(true);
    let repointed = false;
    let previousProfile: ConnectionProfile | null = null;
    for (const c of this.connections) {
      if (c.id === profile.id) {
        previousProfile = c;
        profile.lastUsed = c.lastUsed;
        repointed = endpointIdentityChanged(c, profile);
      }
    }
    const previousProfileId = repointed && previousProfile !== null ? previousProfile.id : '';
    const request = new ConnectionSaveRequest(previousProfileId, profile, password, connect);
    const saving = this.connectionLifecycle.save(request, this.connectionLifecyclePort(profile.id,
      (persistedProfile: ConnectionProfile): Promise<void> => {
        return this.persistConnection(ctx, persistedProfile, connect);
      }));
    this.workspaceRuntimeRevision++;
    return saving.finally((): void => { this.workspaceRuntimeRevision++; });
  }

  private async persistConnection(ctx: common.Context, profile: ConnectionProfile,
    connect: boolean): Promise<void> {
    if (!this.admitConnectionMutation()) throw new Error(CONNECTION_RECOVERY_ERROR);
    const connections = upsertConnectionProfile(this.connections, profile);
    await ConnectionStore.saveAll(ctx, connections);
    this.connections = connections;
    this.rebuildForest();
    if (connect) {
      this.selectedId = profile.id;
      this.selectedKey = profile.id;
    }
  }

  // Confirm before deleting (destructive: also removes the saved password).
  private confirmDelete(p: ConnectionProfile): void {
    if (!this.admitConnectionMutation() || this.profileDeleteOperationActive(p.id)) return;
    AlertDialog.show({
      title: $r('app.string.delete_connection'),
      message: $r('app.string.delete_connection_confirmation', p.name),
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: $r('app.string.cancel'),
        action: (): void => {}
      },
      secondaryButton: {
        value: $r('app.string.delete'),
        fontColor: AppColors.warn,
        action: (): void => { this.deleteConn(p); }
      }
    });
  }

  private deleteConn(p: ConnectionProfile): void {
    if (!this.admitConnectionMutation()) return;
    if (this.profileDeleteOperationActive(p.id)) {
      this.navigatorActionStatus = 'Finish the pending connection change first.';
      return;
    }
    const contextPort = this.profileContextPort(p.id);
    const deletingMetricsProfile = this.metricsRenderModel.profileId === p.id;
    const selectedAtStart = this.selectedId;
    const activeAtStart = this.activeConnId;
    const pageAtStart = this.shellPage;
    const returnHome = this.selectedId === p.id || this.activeConnId === p.id || deletingMetricsProfile;
    const port = new IndexConnectionProfileDeletionPort(this.connectionLifecyclePort(p.id,
      (profile: ConnectionProfile): Promise<void> => Promise.resolve()),
      (id: string): Promise<void> => this.profileContextCoordinator.request(
        id, ProfileContextAction.Delete, contextPort),
      (profile: ConnectionProfile): boolean => this.profileById(profile.id) === profile &&
        contextPort.isCurrent(profile.id),
      (): ConnectionProfile[] => this.connections,
      (profiles: ConnectionProfile[]): Promise<void> => {
        if (!this.admitConnectionMutation()) return Promise.reject(new Error(CONNECTION_RECOVERY_ERROR));
        return ConnectionStore.saveAll(getContext(this) as common.Context, profiles);
      },
      (profile: ConnectionProfile, profiles: ConnectionProfile[]): void => {
        this.connections = profiles;
        this.rebuildForest();
        const activeUnchanged = this.activeConnId === activeAtStart ||
          (activeAtStart === profile.id && this.activeConnId.length === 0);
        if (returnHome && activeUnchanged && this.selectedId === selectedAtStart &&
          this.shellPage === pageAtStart) this.showHome();
      });
    this.connectionLifecycle.deleteProfile(p, port).catch(
      (error: Object): void => {
        if (this.profileById(p.id) === p) this.reportProfileChangeFailure(error);
      });
  }

  private dialogController: CustomDialogController = new CustomDialogController({
    builder: ConnectionDialog({
      initialDriverId: this.dialogDriverId,
      startAtForm: this.dialogStartAtForm,
      editTarget: this.dialogEditTarget,
      initialPassword: this.dialogInitialPassword,
      endpointResolutionRequired: this.profileContextAction === ProfileContextAction.SaveEndpoint,
      endpointResolutionPending: this.profileContextPending,
      endpointResolutionError: this.profileContextError,
      endpointTransactionCount: this.profileContextTransactionCount,
      onResolveEndpoint: (commit: boolean): void => this.resolvePendingProfileContext(commit),
      onCancelEndpoint: (): void => this.cancelProfileContextResolution(),
      onSaved: (profile: ConnectionProfile, password: string | undefined,
        connect: boolean): Promise<void> => this.saveConn(profile, password, connect),
      onCancel: (): void => {},
      onTest: (cfg: ConnectionConfig, password: string, driverId: string): Promise<TestResult> =>
        this.testConn(cfg, password, driverId)
    }),
    customStyle: true,
    autoCancel: false,
    alignment: DialogAlignment.Center
  });

  private preferencesController: CustomDialogController = new CustomDialogController({
    builder: PreferencesDialog({
      context: this.sqlEditorContext,
      onLanguageSelected: (language: AppLanguage): void => AppLanguageService.select(language),
      onLanguageRetry: (): void => AppLanguageService.initialize(getContext(this) as common.Context),
      onPrivacyPolicy: (): void => {
        this.preferencesController.close();
        this.privacyPolicyController.open();
      },
      onKeywordSelected: (index: number): void => this.sqlEditorHandlers.selectKeywordCase(index),
      onTabKeySelected: (index: number): void => this.sqlEditorHandlers.selectTabKey(index),
      onThemeSelected: (index: number): void => this.sqlEditorHandlers.selectTheme(index),
      onTimeoutSelected: (index: number): void => this.sqlEditorHandlers.selectTimeout(index),
      onErrorPolicySelected: (index: number): void => this.sqlEditorHandlers.selectErrorPolicy(index),
      onRowLimitSelected: (index: number): void => this.sqlEditorHandlers.selectRowLimit(index),
      onAutocommitChanged: (enabled: boolean): void => this.sqlEditorHandlers.setAutocommit(enabled)
    }),
    customStyle: true,
    autoCancel: true,
    alignment: DialogAlignment.Center
  });

  private privacyPolicyController: CustomDialogController = new CustomDialogController({
    builder: PrivacyPolicyDialog(),
    customStyle: true,
    autoCancel: true,
    alignment: DialogAlignment.Center
  });

  // New connection -> open the engine picker (defaults to MySQL).
  private openNewDialog(): void {
    if (!this.admitConnectionMutation()) return;
    this.editDialogEpoch++;
    this.dialogDriverId = 'mysql';
    this.dialogStartAtForm = false;
    this.dialogEditTarget = null;
    this.dialogInitialPassword = '';
    this.dialogController.open();
  }

  // Edit -> load the saved password, then open the pre-filled settings form.
  private openEditDialog(p: ConnectionProfile): void {
    if (!this.admitConnectionMutation() || this.profileLifecycleOperationActive(p.id)) return;
    this.editDialogEpoch++;
    const editEpoch = this.editDialogEpoch;
    if (this.profileActionBlockedByForceDisconnect(p.id, 'editing this connection')) return;
    this.dialogDriverId = p.driverId;
    this.dialogStartAtForm = true;
    this.dialogEditTarget = p;
    this.dialogInitialPassword = '';
    SecretStore.getPassword(p.id)
      .then((pwd: string): void => {
        if (!this.editDialogRequestCurrent(editEpoch, p)) return;
        if (this.profileActionBlockedByForceDisconnect(p.id, 'editing this connection')) return;
        this.dialogInitialPassword = pwd;
        this.dialogController.open();
      })
      .catch((e: Object): void => {
        if (!this.editDialogRequestCurrent(editEpoch, p)) return;
        if (this.profileActionBlockedByForceDisconnect(p.id, 'editing this connection')) return;
        AlertDialog.show({
          title: $r('app.string.saved_password_unavailable'),
          message: $r('app.string.saved_password_unavailable_description'),
          confirm: { value: $r('app.string.ok'), action: (): void => {} }
        });
      });
  }

  private editDialogRequestCurrent(editEpoch: number, profile: ConnectionProfile): boolean {
    return editEpoch === this.editDialogEpoch &&
      isCurrentConnectionEditTarget(profile, this.profileById(profile.id), this.dialogEditTarget) &&
      !this.profileLifecycleOperationActive(profile.id);
  }

  private currentProfile(): ConnectionProfile | null {
    for (const c of this.connections) {
      if (c.id === this.selectedId) {
        return c;
      }
    }
    return null;
  }

  private filteredConnections(): ConnectionProfile[] {
    const filtered: ConnectionProfile[] = [];
    for (const profile of this.connections) {
      if (connectionMatchesSearch(profile, this.connectionSearch)) filtered.push(profile);
    }
    return filtered;
  }

  @Builder
  addCard() {
    Column({ space: 8 }) {
      Text('＋').fontSize(30).fontColor(AppColors.accent)
      Text($r('app.string.new_connection')).fontSize(AppFonts.md).fontColor(AppColors.accent).fontWeight(FontWeight.Medium)
    }
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .width('100%')
    .height(132)
    .backgroundColor(AppColors.panel)
    .borderRadius(AppDimens.radiusMd)
    .border({ width: 1, color: AppColors.accent, style: BorderStyle.Dashed })
    .onClick((): void => { this.openNewDialog(); })
  }

  @Builder
  homePane() {
    Scroll() {
      Column() {
        Column() {
          Text($r('app.string.connections')).fontSize(AppFonts.xl).fontColor(AppColors.heading).fontWeight(FontWeight.Bold)
          Text($r('app.string.saved_connections_description'))
            .fontSize(AppFonts.md).fontColor(AppColors.muted).margin({ top: 2 })
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .margin({ bottom: 18 })

        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Start }) {
          Column() { this.addCard() }.width('33.33%').padding(8)
          ForEach(this.filteredConnections(), (item: ConnectionProfile) => {
            Column() {
              ConnectionCard({ profile: item, onOpen: (id: string): void => { this.onCardTap(id); } })
            }.width('33.33%').padding(8)
          }, (item: ConnectionProfile): string => item.id)
        }
        .width('100%')
      }
      .width('100%')
      .padding(26)
      .alignItems(HorizontalAlign.Start)
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .width('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  detailRow(k: ResourceStr, v: ResourceStr) {
    Row() {
      Text(k).fontSize(AppFonts.md).fontColor(AppColors.muted)
      Blank()
      Text(v).fontSize(AppFonts.md).fontColor(AppColors.text)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
  }

  @Builder
  detailPane(p: ConnectionProfile) {
    Scroll() {
      Column() {
        Text($r('app.string.back_connections'))
          .fontSize(AppFonts.md)
          .fontColor(AppColors.accent)
          .margin({ bottom: 16 })
          .onClick((): void => { this.showHome(); })

        Row({ space: 14 }) {
          Text(p.glyph)
            .width(56).height(56).borderRadius(12).textAlign(TextAlign.Center).fontSize(28)
            .linearGradient({ angle: 135, colors: [[AppColors.accent, 0.0], [AppColors.ocean, 1.0]] })
          Column() {
            Text(p.name).fontSize(22).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
            Text(p.host + ' : ' + p.port).fontSize(AppFonts.md).fontColor(AppColors.muted).margin({ top: 4 })
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          if (this.selectedConnState === 'connected') {
            Button($r('app.string.disconnect'))
              .height(38).borderRadius(8).backgroundColor(AppColors.panel).fontColor(AppColors.text)
              .border({ width: 1, color: AppColors.border })
              .enabled(!this.profileLifecycleOperationActive(p.id))
              .onClick((): void => { this.disconnectProfile(p); })
          } else {
            Button(this.selectedConnState === 'connecting' ? $r('app.string.connecting') : $r('app.string.connect'))
              .height(38).borderRadius(8).backgroundColor(AppColors.accent).fontColor(AppColors.onAccent)
              .enabled(this.selectedConnState !== 'connecting' && !this.profileLifecycleOperationActive(p.id))
              .onClick((): void => { this.connectProfile(p); })
          }
          Button($r('app.string.menu_edit'))
            .height(38).borderRadius(8).backgroundColor(AppColors.panel).fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .enabled(!this.profileLifecycleOperationActive(p.id))
            .onClick((): void => { this.openEditDialog(p); })
          Button(this.profileDeletionState.isPending(p.id) ? $r('app.string.deleting') : $r('app.string.delete'))
            .height(38).borderRadius(8).backgroundColor(AppColors.panel).fontColor(AppColors.warn)
            .border({ width: 1, color: AppColors.border })
            .enabled(!this.profileDeleteOperationActive(p.id))
            .onClick((): void => { this.confirmDelete(p); })
        }
        .width('100%')
        .margin({ bottom: 22 })

        Column() {
          this.detailRow($r('app.string.server'), formatServerProductVersion(this.serverIdentityFor(p)))
          Divider().color(AppColors.border)
          this.detailRow($r('app.string.username'), p.user)
          Divider().color(AppColors.border)
          this.detailRow($r('app.string.database_type'), p.kind)
          Divider().color(AppColors.border)
          this.detailRow($r('app.string.security'), $r('app.string.secure_label',
            localizedText(this.appLanguage, sslModeLabel(p.ssl))))
          Divider().color(AppColors.border)
          this.detailRow($r('app.string.last_used'), p.lastUsed)
        }
        .width('100%')
        .backgroundColor(AppColors.panel)
        .borderRadius(AppDimens.radiusMd)
        .border({ width: 1, color: AppColors.border })
        .clip(true)
      }
      .width('100%')
      .padding(26)
      .alignItems(HorizontalAlign.Start)
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .width('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  connectionDeletionRecoveryBand() {
    ForEach(this.connections.filter((profile: ConnectionProfile): boolean =>
      this.profileDeletionState.needsRetry(profile.id)), (profile: ConnectionProfile) => {
      Row({ space: 10 }) {
        Text(profile.name + ': ' + this.profileDeletionState.message(profile.id) +
          ' Connecting and editing are unavailable until deletion completes.')
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.err)
          .layoutWeight(1)
        Button($r('app.string.retry_delete'))
          .height(30)
          .fontSize(AppFonts.sm)
          .backgroundColor(AppColors.err)
          .fontColor(AppColors.onAccent)
          .enabled(!this.profileDeleteOperationActive(profile.id))
          .accessibilityText($r('app.string.retry_deleting_connection', profile.name))
          .onClick((): void => this.confirmDelete(profile))
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .backgroundColor(AppColors.errBg)
    }, (profile: ConnectionProfile): string => profile.id)
  }

  @Builder
  connectionRecoveryBand() {
    Row({ space: 10 }) {
      Text(this.connectionRecoveryError)
        .fontSize(AppFonts.sm)
        .fontColor(AppColors.err)
        .layoutWeight(1)
      Button($r('app.string.retry_recovery'))
        .height(32)
        .fontSize(AppFonts.xs)
        .backgroundColor(AppColors.err)
        .fontColor(AppColors.onAccent)
        .accessibilityText($r('app.string.retry_connection_recovery'))
        .onClick((): void => this.recoverConnections())
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor(AppColors.errBg)
    .border({ width: { bottom: 1 }, color: AppColors.err })
  }

  @Builder
  engineFailureBand() {
    Row({ space: 10 }) {
      Text($r('app.string.engine_stopped'))
        .fontSize(AppFonts.sm)
        .fontColor(AppColors.err)
        .layoutWeight(1)
        .maxLines(2)
      Button($r('app.string.reconnect'))
        .height(32)
        .fontSize(AppFonts.xs)
        .enabled(this.activeProfile() !== null || this.currentProfile() !== null)
        .backgroundColor(AppColors.err)
        .fontColor(AppColors.onAccent)
        .onClick((): void => {
          const profile = this.activeProfile() !== null ? this.activeProfile() : this.currentProfile();
          if (profile !== null) this.connectProfile(profile);
        })
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor(AppColors.errBg)
    .border({ width: { bottom: 1 }, color: AppColors.err })
  }

  @Builder
  profileContextResolutionBand() {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(this.profileContextAction === ProfileContextAction.Delete ?
          $r('app.string.delete_profile_transactions', this.profileContextProfileName,
            this.profileContextTransactionCount) :
          $r('app.string.disconnect_profile_transactions', this.profileContextProfileName,
            this.profileContextTransactionCount))
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.warn)
          .layoutWeight(1)
          .maxLines(2)
        Button($r('app.string.cancel'))
          .height(30)
          .fontSize(AppFonts.xs)
          .enabled(!this.profileContextPending)
          .backgroundColor(AppColors.panel)
          .fontColor(AppColors.text)
          .onClick((): void => this.cancelProfileContextResolution())
        Button($r('app.string.rollback_all'))
          .height(30)
          .fontSize(AppFonts.xs)
          .enabled(!this.profileContextPending)
          .backgroundColor(AppColors.panel)
          .fontColor(AppColors.text)
          .onClick((): void => this.resolvePendingProfileContext(false))
        Button($r('app.string.commit_all'))
          .height(30)
          .fontSize(AppFonts.xs)
          .enabled(!this.profileContextPending)
          .backgroundColor(AppColors.accent)
          .fontColor(AppColors.onAccent)
          .onClick((): void => this.resolvePendingProfileContext(true))
      }
      .width('100%')
      if (this.profileContextPending || this.profileContextError.length > 0) {
        Text(this.profileContextPending ? $r('app.string.resolving_transactions') : this.profileContextError)
          .fontSize(AppFonts.xs)
          .fontColor(this.profileContextPending ? AppColors.muted : AppColors.err)
          .width('100%')
          .maxLines(2)
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor(AppColors.warnBg)
    .border({ width: { bottom: 1 }, color: AppColors.warn })
  }

  /**
   * Document and execution icons for the mounted SQL workspace. They live in the connection
   * band so the workspace keeps its rows for tabs and the editor itself. Run and Stop occupy
   * the same slot: Run disables while a statement is active and Stop takes its place.
   */
  @Builder
  workspaceActionIcons() {
    Row({ space: 6 }) {
      if (this.sqlEditorContext.canStop || this.sqlEditorContext.cancelling) {
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.stop_circle_fill'))
            .fontSize(20)
            .fontColor([AppColors.onAccent])
        }
        .width(44)
        .height(44)
        .padding(0)
        .borderRadius(6)
        .backgroundColor(this.sqlEditorContext.cancelling ? AppColors.muted : AppColors.err)
        .enabled(!this.sqlEditorContext.cancelling)
        .accessibilityText(this.sqlEditorContext.cancelling ?
          $r('app.string.cancellation_in_progress') : $r('app.string.stop_query'))
        .bindTips(this.sqlEditorContext.cancelling ? $r('app.string.cancelling') : $r('app.string.stop_query'))
        .onClick((): void => this.sqlEditorHandlers.stopRun())
      } else {
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.play_fill'))
            .fontSize(20)
            .fontColor([AppColors.onAccent])
        }
        .width(44)
        .height(44)
        .padding(0)
        .borderRadius(6)
        .backgroundColor(AppColors.accent)
        .enabled(this.sqlEditorContext.canRun)
        .accessibilityText($r('app.string.run_statement_selection'))
        .bindTips($r('app.string.run_statement_selection'))
        .onClick((): void => this.sqlEditorHandlers.runStatement())
      }
      this.workspaceActionIcon('sys.symbol.folder', $r('app.string.open_sql_document'),
        this.sqlEditorContext.documentActionsEnabled,
        (): void => this.sqlEditorHandlers.openDocument())
      this.workspaceActionIcon('sys.symbol.save', $r('app.string.save_sql_document'),
        this.sqlEditorContext.documentActionsEnabled,
        (): void => this.sqlEditorHandlers.saveDocument())
      this.workspaceActionIcon('sys.symbol.arrow_down_to_line', $r('app.string.save_sql_document_as'),
        this.sqlEditorContext.documentActionsEnabled,
        (): void => this.sqlEditorHandlers.saveDocumentAs())
      this.workspaceActionIcon(this.sqlEditorContext.editorThemeDark ?
        'sys.symbol.moon' : 'sys.symbol.sun_max',
        this.sqlEditorContext.editorThemeDark ?
          $r('app.string.editor_light_theme') : $r('app.string.editor_dark_theme'),
        true, (): void => this.sqlEditorHandlers.toggleTheme())
      this.workspaceActionIcon(this.sqlEditorContext.resultsBeside ?
        'sys.symbol.rectangle_grid_2x1' : 'sys.symbol.rectangle_grid_1x2',
        this.sqlEditorContext.resultsBeside ?
          $r('app.string.results_below') : $r('app.string.results_beside'),
        true, (): void => this.sqlEditorHandlers.togglePaneOrientation())
    }
  }

  @Builder
  workspaceActionIcon(symbol: string, label: Resource, enabled: boolean, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      SymbolGlyph($r(symbol))
        .fontSize(20)
        .fontColor([AppColors.text])
    }
    .width(44)
    .height(44)
    .padding(0)
    .borderRadius(6)
    .backgroundColor(AppColors.panel)
    .border({ width: 1, color: AppColors.border })
    .enabled(enabled)
    .accessibilityText(label)
    .bindTips(label)
    .onClick(action)
  }

  @Builder
  workspacePane() {
    Column() {
      Row({ space: 12 }) {
        Text(this.workspaceGlyph())
          .width(36).height(36).borderRadius(9).textAlign(TextAlign.Center).fontSize(20)
          .linearGradient({ angle: 135, colors: [[AppColors.accent, 0.0], [AppColors.ocean, 1.0]] })
        Column() {
          Text(this.workspaceProfileName())
            .fontSize(AppFonts.lg).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
          Text(this.workspaceContextSummary())
            .fontSize(AppFonts.sm).fontColor(AppColors.muted).margin({ top: 2 })
            .width('100%')
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .accessibilityText(this.workspaceContextSummary())
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (this.sqlEditorContext.visible) {
          this.workspaceActionIcons()
          Divider().vertical(true).height(28).color(AppColors.border)
        }
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.powercord_up'))
            .fontSize(20)
            .fontColor([AppColors.text])
        }
          .width(44)
          .height(44)
          .padding(0)
          .borderRadius(8)
          .backgroundColor(AppColors.panel)
          .border({ width: 1, color: AppColors.border })
          .enabled(this.activeProfile() !== null &&
            !this.profileLifecycleOperationActive(this.activeConnId))
          .accessibilityText($r('app.string.disconnect_connection'))
          .bindTips($r('app.string.disconnect'))
          .onClick((): void => {
            const profile = this.activeProfile();
            if (profile !== null) this.disconnectProfile(profile);
          })
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 14, bottom: 14 })
      .backgroundColor(AppColors.panel)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      SqlWorkspace({
        onEditorContextChanged: (context: SqlEditorContext,
          handlers: SqlEditorContextHandlers): void => {
          this.sqlEditorContext = context;
          this.sqlEditorHandlers = handlers;
        },
        workspaceModel: this.workspaceModel,
        executionRegistry: this.executionRegistry,
        workspaceRuntimeRevision: this.workspaceRuntimeRevision,
        profileOperationActive: this.profileLifecycleOperationActive(this.activeConnId),
        objectActionKind: this.objectActionKind,
        objectActionProfileId: this.objectActionProfileId,
        objectActionSchema: this.objectActionSchema,
        objectActionText: this.objectActionText,
        connections: this.connections,
        profileId: this.activeConnId,
        profileName: this.workspaceProfileName(),
        driverId: this.workspaceDriverId(),
        schema: this.workspaceSchema(),
        metadataRefreshToken: this.metadataRefreshToken,
        openEditorSession: (profileId: string, sessionId: string, tabId: string,
          schema: string): Promise<TestResult> => {
          return this.openSqlEditorSessionById(profileId, sessionId, tabId, schema);
        },
        executeStatement: (profileId: string, sessionId: string, runId: string,
          statementId: string, sql: string, options: QueryOptions,
          onEvent: (event: RpcEvent) => void): StatementExecutionHandle | null => {
          const client = this.engineClient;
          if (client === null || this.profileLifecycleOperationActive(profileId)) return null;
          return client.executeStatement(
            profileId, sessionId, runId, statementId, sql, options, onEvent);
        },
        closeEditorSession: (profileId: string, sessionId: string): Promise<void> => {
          if (this.profileLifecycleOperationActive(profileId)) {
            return Promise.reject(new ProfileLifecycleError('Finish the pending connection change first.'));
          }
          const client = this.engineClient;
          if (client === null) return Promise.resolve();
          return client.guardLifecycle(client.closeEditorSession(profileId, sessionId));
        },
        forceDisconnectEditorSession: (profileId: string, sessionId: string,
          statementId: string): Promise<void> => {
          const client = this.engineClient;
          if (client === null) {
            return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
          }
          return client.guardLifecycle(client.forceDisconnectEditorSession(
            profileId, sessionId, statementId));
        },
        cancelStatement: (profileId: string, sessionId: string,
          statementId: string): Promise<void> => {
          const client = this.engineClient;
          if (client === null) {
            return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
          }
          return client.guardLifecycle(client.cancelStatement(profileId, sessionId, statementId));
        },
        setSessionAutocommit: (profileId: string, sessionId: string,
          enabled: boolean): Promise<DatabaseSessionStatus> => {
          return this.runProfileSessionCommand(profileId,
            (client: EngineRpcClient): Promise<DatabaseSessionStatus> =>
              client.setAutocommit(profileId, sessionId, enabled));
        },
        commitSession: (profileId: string, sessionId: string): Promise<DatabaseSessionStatus> => {
          return this.runProfileSessionCommand(profileId,
            (client: EngineRpcClient): Promise<DatabaseSessionStatus> => client.commit(profileId, sessionId));
        },
        rollbackSession: (profileId: string, sessionId: string): Promise<DatabaseSessionStatus> => {
          return this.runProfileSessionCommand(profileId,
            (client: EngineRpcClient): Promise<DatabaseSessionStatus> => client.rollback(profileId, sessionId));
        },
        changeSessionSchema: (profileId: string, sessionId: string,
          schema: string): Promise<DatabaseSessionStatus> => {
          return this.runProfileSessionCommand(profileId,
            (client: EngineRpcClient): Promise<DatabaseSessionStatus> =>
              client.changeSchema(profileId, sessionId, schema));
        },
        loadSchemas: (profileId: string): Promise<string[]> => {
          const client = this.engineClient;
          if (client === null || client.isTerminated) {
            return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
          }
          return client.guardLifecycle(this.metadataCatalogInstance().listSchemas(profileId));
        },
        loadCompletionMetadata: (profileId: string, schema: string,
          objectName: string): Promise<string> => {
          const client = this.engineClient;
          if (client === null || client.isTerminated) {
            return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
          }
          return client.guardLifecycle(
            this.metadataCatalogInstance().completionSnapshotJson(profileId, schema, objectName));
        },
        invalidateMetadata: (profileId: string): void => {
          if (this.engineClient === null || this.engineClient.isTerminated) return;
          this.metadataCatalogInstance().invalidateProfile(profileId);
        },
        onActiveProfileChanged: (profileId: string): void => {
          this.activeConnId = profileId;
          this.selectedId = profileId;
          this.selectedKey = profileId;
          this.transitionToShellPage(ShellPage.Workspace, profileId);
          this.refreshRows();
        },
        onObjectActionHandled: (revision: number, status: string): void => {
          this.objectActionHandled(revision, status);
        },
        objectActionRevision: this.objectActionRevision
      })
        .layoutWeight(1)
        .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  contentArea() {
    Column() {
      if (this.connectionRecoveryError.length > 0) {
        this.connectionRecoveryBand()
      }
      this.connectionDeletionRecoveryBand()
      if (this.engineFailureVisible) {
        this.engineFailureBand()
      }
      if (this.profileContextAction !== ProfileContextAction.None &&
        this.profileContextAction !== ProfileContextAction.SaveEndpoint) {
        this.profileContextResolutionBand()
      }
      Column() {
        if (this.shellPage === ShellPage.Home) {
          this.homePane()
        } else if (this.shellPage === ShellPage.ServerMetrics) {
          ServerMetricsPane({
            renderModel: this.metricsRenderModel,
            narrow: this.navigatorDrawer(),
            onRefresh: (): void => this.refreshServerMetrics(),
            onTogglePolling: (): void => this.toggleServerMetricsPolling()
          })
        } else if (this.shellPage === ShellPage.Workspace && this.activeConnId.length > 0) {
          this.workspacePane()
        } else if (this.currentProfile() != null) {
          this.detailPane(this.currentProfile()!)
        } else {
          this.homePane()
        }
      }
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }

  @Builder
  applicationShell() {
    Column() {
      TitleBar()
      MenuBar({
        onNewConnection: (): void => { this.openNewDialog(); },
        onToggleSidebar: (): void => { this.sideBarShown = !this.sideBarShown; },
        onRefresh: (): void => { this.refreshServerMetrics(); },
        onPreferences: (): void => { this.preferencesController.open(); },
        onQueryEditor: (): void => this.openQueryEditor(),
        onServerStatus: (): void => this.openServerMetrics(),
        refreshEnabled: this.canRefreshShell(),
        queryEditorEnabled: this.canOpenQueryEditor(),
        serverStatusEnabled: this.canOpenServerMetrics(),
        serverStatusText: this.canOpenServerMetrics() ? $r('app.string.server_status') :
          $r('app.string.server_status_unavailable')
      })
      Toolbar({
        onHome: (): void => { this.showHome(); },
        onNewConnection: (): void => { this.openNewDialog(); },
        onRefresh: (): void => { this.refreshServerMetrics(); },
        homeActive: this.shellPage === ShellPage.Home,
        refreshEnabled: this.canRefreshShell(),
        searchValue: this.connectionSearch,
        searchVisible: this.shellPage === ShellPage.Home,
        onSearchChange: (value: string): void => { this.connectionSearch = value; },
        showNavigatorToggle: this.navigatorDrawer(),
        navigatorShown: this.sideBarShown,
        onToggleNavigator: (): void => { this.sideBarShown = !this.sideBarShown; },
        sqlEditorVisible: this.sqlEditorContext.visible,
        connectionLabels: this.sqlEditorContext.connectionLabels,
        connectionIndex: this.sqlEditorContext.connectionIndex,
        connectionEnabled: this.sqlEditorContext.connectionEnabled,
        schemaLabels: this.sqlEditorContext.schemaLabels,
        schemaIndex: this.sqlEditorContext.schemaIndex,
        schemaDisplay: this.sqlEditorContext.schemaDisplay,
        schemaEnabled: this.sqlEditorContext.schemaEnabled,
        onConnectionSelected: (index: number): void => this.sqlEditorHandlers.selectConnection(index),
        onSchemaSelected: (index: number): void => this.sqlEditorHandlers.selectSchema(index)
      })

      SideBarContainer(this.navigatorDrawer() ? SideBarContainerType.Overlay : SideBarContainerType.Embed) {
        SideNav({
          rows: this.visibleRows,
          selectedKey: this.selectedKey,
          activeProfileId: this.activeConnId,
          actionStatus: this.navigatorActionStatus,
          onTap: (key: string): void => { this.onRowTap(key); },
          onAdd: (): void => { this.openNewDialog(); },
          onAction: (row: TreeRow, action: ObjectBrowserAction): void => {
            this.onObjectBrowserAction(row, action);
          }
        })
        this.contentArea()
      }
      .showSideBar(this.sideBarShown)
      .onChange((shown: boolean): void => { this.sideBarShown = shown; })
      .sideBarWidth(AppDimens.sideBarW)
      .minSideBarWidth(200)
      .maxSideBarWidth(330)
      .showControlButton(false)
      .layoutWeight(1)
      .width('100%')

      StatusBar({
        connState: this.statusConnState(),
        name: this.statusName(),
        serverVersion: this.statusServer(),
        sslLabel: this.statusSsl(),
        tlsActive: this.statusTlsActive(),
        hasActive: this.statusActive() !== null
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
    .onAreaChange((oldValue: Area, newValue: Area): void => { this.updateShellArea(newValue); })
  }

  build() {
    Column() {
      if (this.applicationReady) {
        this.applicationShell()
      } else {
        PrivacyGate({ onAccepted: (): void => this.initializeAfterPrivacy() })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.bg)
  }
}