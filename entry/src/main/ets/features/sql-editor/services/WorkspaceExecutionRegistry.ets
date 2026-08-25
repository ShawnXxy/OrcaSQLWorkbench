import { StatementExecutionHandle, TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { RpcEvent } from '../../../infrastructure/rpc/RpcMessages';
import { QueryExecutionState } from '../model/QueryExecution';
import { ScriptErrorPolicy, SqlExecutionCoordinator } from './SqlExecutionCoordinator';
import { WorkspaceResultStore } from './WorkspaceResultStore';

export class WorkspaceExecutionContext {
  readonly tabId: string;
  readonly profileId: string;
  readonly coordinator: SqlExecutionCoordinator;
  readonly results: WorkspaceResultStore;
  sessionOpening: Promise<TestResult> | null = null;
  sessionGeneration: number = 0;
  activeExecution: StatementExecutionHandle | null = null;
  pendingChunkEvent: RpcEvent | null = null;
  pendingChunkExecution: StatementExecutionHandle | null = null;
  loadedRows: number = 0;
  retentionBlocked: boolean = false;
  retentionStopRequested: boolean = false;
  retentionStopState: QueryExecutionState = QueryExecutionState.Pending;
  cancelling: boolean = false;
  timeoutStopRequested: boolean = false;
  forceDisconnectAvailable: boolean = false;
  forceDisconnectPending: boolean = false;
  statementTimeoutMs: number = 0;
  maxRows: number = 0;
  scriptErrorPolicy: ScriptErrorPolicy = ScriptErrorPolicy.StopOnError;
  runDocumentVersion: number = 0;
  status: string = 'Ready';
  resultRevision: number = 0;

  constructor(tabId: string, profileId: string, idFactory: () => string, clock: () => number) {
    this.tabId = tabId;
    this.profileId = profileId;
    this.coordinator = new SqlExecutionCoordinator(idFactory, clock);
    this.results = new WorkspaceResultStore();
  }

  get executionStartBlocked(): boolean {
    return this.coordinator.isActive || this.activeExecution !== null ||
      this.sessionOpening !== null || this.forceDisconnectPending;
  }

  clearRunState(): void {
    const forceDisconnectPending = this.forceDisconnectPending;
    this.coordinator.abort();
    this.activeExecution = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.retentionStopRequested = false;
    this.retentionStopState = QueryExecutionState.Pending;
    this.cancelling = forceDisconnectPending;
    this.timeoutStopRequested = false;
    this.forceDisconnectAvailable = false;
    this.forceDisconnectPending = forceDisconnectPending;
    this.statementTimeoutMs = 0;
    this.maxRows = 0;
    this.scriptErrorPolicy = ScriptErrorPolicy.StopOnError;
    this.runDocumentVersion = 0;
  }
}

export class WorkspaceExecutionRegistry {
  private contexts: Map<string, WorkspaceExecutionContext> = new Map<string, WorkspaceExecutionContext>();
  private idFactory: () => string;
  private clock: () => number;

  constructor(idFactory: () => string, clock: () => number) {
    this.idFactory = idFactory;
    this.clock = clock;
  }

  getOrCreate(tabId: string, profileId: string): WorkspaceExecutionContext {
    if (tabId.length === 0 || profileId.length === 0) {
      throw new Error('Execution context requires tab and profile ids.');
    }
    const existing = this.contexts.get(tabId);
    if (existing !== undefined) {
      if (existing.profileId !== profileId) {
        throw new Error('An execution tab cannot be rebound to another profile.');
      }
      return existing;
    }
    const context = new WorkspaceExecutionContext(tabId, profileId, this.idFactory, this.clock);
    this.contexts.set(tabId, context);
    return context;
  }

  existing(tabId: string): WorkspaceExecutionContext | null {
    const context = this.contexts.get(tabId);
    return context !== undefined ? context : null;
  }

  forProfile(profileId: string): WorkspaceExecutionContext[] {
    const matches: WorkspaceExecutionContext[] = [];
    this.contexts.forEach((context: WorkspaceExecutionContext): void => {
      if (context.profileId === profileId) matches.push(context);
    });
    return matches;
  }

  hasPendingForceDisconnect(): boolean {
    let pending = false;
    this.contexts.forEach((context: WorkspaceExecutionContext): void => {
      if (context.forceDisconnectPending) pending = true;
    });
    return pending;
  }

  hasPendingForceDisconnectForProfile(profileId: string): boolean {
    let pending = false;
    this.contexts.forEach((context: WorkspaceExecutionContext): void => {
      if (context.profileId === profileId && context.forceDisconnectPending) pending = true;
    });
    return pending;
  }

  remove(tabId: string): void {
    const context = this.contexts.get(tabId);
    if (context !== undefined && context.coordinator.isActive) {
      throw new Error('Cannot remove an active execution context.');
    }
    this.contexts.delete(tabId);
  }
}