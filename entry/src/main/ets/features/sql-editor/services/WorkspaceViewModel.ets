import { decodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot, encodeEditorWorkspace,
  isValidEditorScrollOffset } from
  '../model/EditorTab';
import { QueryHistoryEntry } from '../model/QueryHistory';

export enum WorkspaceSessionState {
  Offline = 'offline',
  Opening = 'opening',
  Ready = 'ready',
  Disconnected = 'disconnected'
}

export enum WorkspaceExecutionState {
  Idle = 'idle',
  Planning = 'planning',
  Running = 'running',
  CancelRequested = 'cancelRequested'
}

export enum WorkspaceCloseDecision {
  Close = 'close',
  ConfirmDirty = 'confirmDirty',
  ResolveTransaction = 'resolveTransaction',
  StopExecution = 'stopExecution',
  WaitForCommand = 'waitForCommand'
}

export class WorkspaceTabRuntime {
  tabId: string = '';
  sessionId: string = '';
  /** Changes on session/status replacement or rebinding, even when a session id is reused. */
  sessionRevision: number = 0;
  sessionState: WorkspaceSessionState = WorkspaceSessionState.Offline;
  executionState: WorkspaceExecutionState = WorkspaceExecutionState.Idle;
  supportsTransactions: boolean = false;
  supportsGracefulCancel: boolean = false;
  tlsActive: boolean = false;
  autocommit: boolean = true;
  inTransaction: boolean = false;
  commandPending: boolean = false;
  /** Live server identity; only ever populated while the session is Ready, never persisted. */
  serverProduct: string = '';
  serverVersion: string = '';
}

export class WorkspaceViewModel {
  private durable: EditorWorkspaceSnapshot = new EditorWorkspaceSnapshot();
  private runtimeByTab: Map<string, WorkspaceTabRuntime> = new Map<string, WorkspaceTabRuntime>();
  private closedTabIds: Set<string> = new Set<string>();
  private recoverySourceIds: Set<string> = new Set<string>();
  private nextSessionRevision: number = 0;
  private initialized: boolean = false;
  draftRecoveryPending: boolean = false;
  revision: number = 0;

  get isInitialized(): boolean {
    return this.initialized;
  }

  get retainedCloseCount(): number {
    return this.closedTabIds.size;
  }

  constructor(snapshot?: EditorWorkspaceSnapshot) {
    if (snapshot !== undefined) this.restore(snapshot);
  }

  restore(snapshot: EditorWorkspaceSnapshot): void {
    this.durable = decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
    this.closedTabIds.clear();
    this.setRecoverySources(this.durable.tabs.map((tab: EditorTab): string => tab.id));
    this.draftRecoveryPending = false;
    this.runtimeByTab.clear();
    for (const tab of this.durable.tabs) {
      this.runtimeByTab.set(tab.id, runtimeFor(tab.id, ++this.nextSessionRevision));
    }
    this.initialized = true;
    this.revision++;
  }

  setRecoverySources(tabIds: string[]): void {
    this.recoverySourceIds = new Set<string>(tabIds);
    const retained = new Set<string>();
    for (const tabId of this.closedTabIds) {
      if (this.recoverySourceIds.has(tabId)) retained.add(tabId);
    }
    this.closedTabIds = retained;
  }

  mergeRecovered(snapshot: EditorWorkspaceSnapshot, sourceTabIds?: string[]): void {
    const recovered = decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
    const merged = this.snapshot();
    const added: string[] = [];
    for (const tab of recovered.tabs) {
      if (this.indexOf(tab.id) >= 0 || this.closedTabIds.has(tab.id)) continue;
      merged.tabs.push(tab);
      added.push(tab.id);
    }
    if (merged.activeTabId.length === 0 && merged.tabs.length > 0) {
      merged.activeTabId = merged.tabs[0].id;
      for (const tab of merged.tabs) {
        if (tab.id === recovered.activeTabId) merged.activeTabId = tab.id;
      }
    }
    const validated = decodeEditorWorkspace(encodeEditorWorkspace(merged));
    this.setRecoverySources(sourceTabIds !== undefined ? sourceTabIds :
      recovered.tabs.map((tab: EditorTab): string => tab.id));
    this.durable = validated;
    for (const tabId of added) {
      this.runtimeByTab.set(tabId, runtimeFor(tabId, ++this.nextSessionRevision));
    }
    this.initialized = true;
    this.revision++;
  }

  snapshot(): EditorWorkspaceSnapshot {
    return decodeEditorWorkspace(encodeEditorWorkspace(this.durable));
  }

  tabs(): EditorTab[] {
    return this.snapshot().tabs;
  }

  tabsForProfile(profileId: string): EditorTab[] {
    const tabs: EditorTab[] = [];
    for (const tab of this.durable.tabs) {
      if (tab.profileId === profileId) tabs.push(copyTab(tab));
    }
    return tabs;
  }

  activeTab(): EditorTab | null {
    return this.tabById(this.durable.activeTabId);
  }

  tabById(tabId: string): EditorTab | null {
    const index = this.indexOf(tabId);
    if (index < 0) return null;
    return copyTab(this.durable.tabs[index]);
  }

  runtime(tabId: string): WorkspaceTabRuntime {
    const value = this.runtimeByTab.get(tabId);
    if (value === undefined) throw new Error('Unknown workspace tab: ' + tabId);
    return copyRuntime(value);
  }

  openTab(tab: EditorTab): EditorTab {
    if (this.indexOf(tab.id) >= 0) throw new Error('Workspace tab id must be unique.');
    const candidate = this.snapshot();
    candidate.tabs.push(copyTab(tab));
    candidate.activeTabId = tab.id;
    this.durable = decodeEditorWorkspace(encodeEditorWorkspace(candidate));
    this.closedTabIds.delete(tab.id);
    this.runtimeByTab.set(tab.id, runtimeFor(tab.id, ++this.nextSessionRevision));
    this.initialized = true;
    this.revision++;
    return this.tabById(tab.id)!;
  }

  openHistoryTab(tabId: string, title: string, entry: QueryHistoryEntry): EditorTab {
    const tab = new EditorTab();
    tab.id = tabId;
    tab.title = title;
    tab.text = entry.sql;
    tab.dirty = true;
    tab.profileId = entry.profileId;
    tab.schema = entry.schema;
    return this.openTab(tab);
  }

  activateTab(tabId: string): EditorTab {
    if (this.indexOf(tabId) < 0) throw new Error('Unknown workspace tab: ' + tabId);
    if (this.durable.activeTabId !== tabId) {
      this.durable.activeTabId = tabId;
      this.revision++;
    }
    return this.tabById(tabId)!;
  }

  updateDocument(tabId: string, text: string, documentVersion: number, dirty: boolean,
    selectionAnchor: number, selectionHead: number, scrollLeft: number, scrollTop: number): EditorTab {
    const tab = this.requireDurable(tabId);
    if (!Number.isSafeInteger(documentVersion) || documentVersion < tab.documentVersion ||
      !Number.isSafeInteger(selectionAnchor) || !Number.isSafeInteger(selectionHead) ||
      selectionAnchor < 0 || selectionHead < 0 || selectionAnchor > text.length ||
      selectionHead > text.length || !isValidEditorScrollOffset(scrollLeft) ||
      !isValidEditorScrollOffset(scrollTop)) {
      throw new Error('Invalid editor document snapshot.');
    }
    tab.text = text;
    tab.documentVersion = documentVersion;
    tab.dirty = dirty;
    tab.selectionAnchor = selectionAnchor;
    tab.selectionHead = selectionHead;
    tab.scrollLeft = scrollLeft;
    tab.scrollTop = scrollTop;
    this.validateDurable();
    this.revision++;
    return this.tabById(tabId)!;
  }

  updateBinding(tabId: string, profileId: string, schema: string): EditorTab {
    const tab = this.requireDurable(tabId);
    tab.profileId = profileId;
    tab.schema = schema;
    this.requireRuntime(tabId).sessionRevision = ++this.nextSessionRevision;
    this.validateDurable();
    this.revision++;
    return this.tabById(tabId)!;
  }

  markDirty(tabId: string, dirty: boolean): EditorTab {
    const tab = this.requireDurable(tabId);
    tab.dirty = dirty;
    this.revision++;
    return this.tabById(tabId)!;
  }

  markSaved(tabId: string, documentUri: string, title: string): EditorTab {
    const tab = this.requireDurable(tabId);
    tab.documentUri = documentUri;
    tab.title = title;
    tab.dirty = false;
    this.validateDurable();
    this.revision++;
    return this.tabById(tabId)!;
  }

  setSessionState(tabId: string, sessionState: WorkspaceSessionState, sessionId: string,
    supportsTransactions: boolean, autocommit: boolean, inTransaction: boolean,
    supportsGracefulCancel: boolean = false, tlsActive: boolean = false,
    serverProduct: string = '', serverVersion: string = ''): void {
    const runtime = this.requireRuntime(tabId);
    runtime.sessionRevision = ++this.nextSessionRevision;
    const live = sessionState === WorkspaceSessionState.Ready;
    runtime.sessionState = sessionState;
    runtime.sessionId = sessionState === WorkspaceSessionState.Offline ||
      sessionState === WorkspaceSessionState.Disconnected ? '' : sessionId;
    runtime.supportsTransactions = supportsTransactions;
    runtime.supportsGracefulCancel = supportsGracefulCancel;
    runtime.tlsActive = tlsActive;
    runtime.autocommit = autocommit;
    runtime.inTransaction = inTransaction;
    // A version is shown only while its own session is live, so it can never go stale.
    runtime.serverProduct = live ? serverProduct : '';
    runtime.serverVersion = live ? serverVersion : '';
    this.revision++;
  }

  setExecutionState(tabId: string, state: WorkspaceExecutionState): void {
    this.requireRuntime(tabId).executionState = state;
    this.revision++;
  }

  setCommandPending(tabId: string, pending: boolean): void {
    this.requireRuntime(tabId).commandPending = pending;
    this.revision++;
  }

  closeDecision(tabId: string): WorkspaceCloseDecision {
    const tab = this.requireDurable(tabId);
    const runtime = this.requireRuntime(tabId);
    if (runtime.executionState === WorkspaceExecutionState.Running ||
      runtime.executionState === WorkspaceExecutionState.CancelRequested ||
      runtime.executionState === WorkspaceExecutionState.Planning) {
      return WorkspaceCloseDecision.StopExecution;
    }
    if (runtime.commandPending) return WorkspaceCloseDecision.WaitForCommand;
    if (runtime.inTransaction) return WorkspaceCloseDecision.ResolveTransaction;
    if (tab.dirty) return WorkspaceCloseDecision.ConfirmDirty;
    return WorkspaceCloseDecision.Close;
  }

  profileDisconnectDecision(profileId: string): WorkspaceCloseDecision {
    let hasPendingCommand = false;
    let hasTransaction = false;
    for (const tab of this.durable.tabs) {
      if (tab.profileId !== profileId) continue;
      const runtime = this.requireRuntime(tab.id);
      if (runtime.executionState === WorkspaceExecutionState.Running ||
        runtime.executionState === WorkspaceExecutionState.CancelRequested ||
        runtime.executionState === WorkspaceExecutionState.Planning) {
        return WorkspaceCloseDecision.StopExecution;
      }
      if (runtime.commandPending) hasPendingCommand = true;
      if (runtime.inTransaction) hasTransaction = true;
    }
    if (hasPendingCommand) return WorkspaceCloseDecision.WaitForCommand;
    if (hasTransaction) return WorkspaceCloseDecision.ResolveTransaction;
    return WorkspaceCloseDecision.Close;
  }

  transactionTabIdsForProfile(profileId: string): string[] {
    const tabIds: string[] = [];
    for (const tab of this.durable.tabs) {
      if (tab.profileId === profileId && this.requireRuntime(tab.id).inTransaction) {
        tabIds.push(tab.id);
      }
    }
    return tabIds;
  }

  markProfileDisconnected(profileId: string): void {
    for (const tab of this.durable.tabs) {
      if (tab.profileId !== profileId) continue;
      this.disconnectRuntime(this.requireRuntime(tab.id));
    }
    this.revision++;
  }

  markAllDisconnected(): void {
    this.runtimeByTab.forEach((runtime: WorkspaceTabRuntime): void => {
      this.disconnectRuntime(runtime);
    });
    this.revision++;
  }

  closeTab(tabId: string, discardDirty: boolean = false): string {
    const decision = this.closeDecision(tabId);
    if (decision !== WorkspaceCloseDecision.Close &&
      !(decision === WorkspaceCloseDecision.ConfirmDirty && discardDirty)) {
      throw new Error('Workspace tab requires close resolution: ' + String(decision));
    }
    const index = this.indexOf(tabId);
    this.durable.tabs.splice(index, 1);
    if (this.recoverySourceIds.has(tabId)) this.closedTabIds.add(tabId);
    this.runtimeByTab.delete(tabId);
    if (this.durable.activeTabId === tabId) {
      const nextIndex = Math.min(index, this.durable.tabs.length - 1);
      this.durable.activeTabId = nextIndex >= 0 ? this.durable.tabs[nextIndex].id : '';
    }
    this.revision++;
    return this.durable.activeTabId;
  }

  private validateDurable(): void {
    this.durable = decodeEditorWorkspace(encodeEditorWorkspace(this.durable));
  }

  private indexOf(tabId: string): number {
    for (let index = 0; index < this.durable.tabs.length; index++) {
      if (this.durable.tabs[index].id === tabId) return index;
    }
    return -1;
  }

  private requireDurable(tabId: string): EditorTab {
    const index = this.indexOf(tabId);
    if (index < 0) throw new Error('Unknown workspace tab: ' + tabId);
    return this.durable.tabs[index];
  }

  private requireRuntime(tabId: string): WorkspaceTabRuntime {
    const runtime = this.runtimeByTab.get(tabId);
    if (runtime === undefined) throw new Error('Unknown workspace tab: ' + tabId);
    return runtime;
  }

  private disconnectRuntime(runtime: WorkspaceTabRuntime): void {
    runtime.sessionRevision = ++this.nextSessionRevision;
    runtime.sessionId = '';
    runtime.sessionState = WorkspaceSessionState.Disconnected;
    runtime.executionState = WorkspaceExecutionState.Idle;
    runtime.supportsTransactions = false;
    runtime.supportsGracefulCancel = false;
    runtime.tlsActive = false;
    runtime.autocommit = true;
    runtime.inTransaction = false;
    runtime.commandPending = false;
    runtime.serverProduct = '';
    runtime.serverVersion = '';
  }
}

function runtimeFor(tabId: string, sessionRevision: number): WorkspaceTabRuntime {
  const runtime = new WorkspaceTabRuntime();
  runtime.tabId = tabId;
  runtime.sessionRevision = sessionRevision;
  return runtime;
}

function copyRuntime(source: WorkspaceTabRuntime): WorkspaceTabRuntime {
  const runtime = new WorkspaceTabRuntime();
  runtime.tabId = source.tabId;
  runtime.sessionId = source.sessionId;
  runtime.sessionRevision = source.sessionRevision;
  runtime.sessionState = source.sessionState;
  runtime.executionState = source.executionState;
  runtime.supportsTransactions = source.supportsTransactions;
  runtime.supportsGracefulCancel = source.supportsGracefulCancel;
  runtime.tlsActive = source.tlsActive;
  runtime.autocommit = source.autocommit;
  runtime.inTransaction = source.inTransaction;
  runtime.commandPending = source.commandPending;
  runtime.serverProduct = source.serverProduct;
  runtime.serverVersion = source.serverVersion;
  return runtime;
}

function copyTab(source: EditorTab): EditorTab {
  const tab = new EditorTab();
  tab.id = source.id;
  tab.title = source.title;
  tab.text = source.text;
  tab.documentVersion = source.documentVersion;
  tab.dirty = source.dirty;
  tab.profileId = source.profileId;
  tab.schema = source.schema;
  tab.documentUri = source.documentUri;
  tab.selectionAnchor = source.selectionAnchor;
  tab.selectionHead = source.selectionHead;
  tab.scrollLeft = source.scrollLeft;
  tab.scrollTop = source.scrollTop;
  return tab;
}