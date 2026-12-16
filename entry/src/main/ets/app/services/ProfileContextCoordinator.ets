import { ArkDbError, DatabaseSessionStatus } from '@arkdb/mysql';
import { ProfileLifecycleError } from
  '../../features/connections/services/ConnectionProfileLifecycleCoordinator';
import { resolveProfileTransactions } from '../../features/sql-editor/services/ProfileTransactionResolver';
import { WorkspaceCloseDecision, WorkspaceSessionState, WorkspaceViewModel } from
  '../../features/sql-editor/services/WorkspaceViewModel';

export enum ProfileContextAction {
  None = 'none',
  Disconnect = 'disconnect',
  Delete = 'delete',
  SaveEndpoint = 'saveEndpoint'
}

export class ProfileContextState {
  action: ProfileContextAction = ProfileContextAction.None;
  profileId: string = '';
  pending: boolean = false;
  error: string = '';
  transactionCount: number = 0;
}

export interface ProfileContextPort {
  isCurrent(profileId: string): boolean;
  hasPendingForceDisconnect(profileId: string): boolean;
  resolveTransaction(profileId: string, sessionId: string, commit: boolean): Promise<DatabaseSessionStatus>;
}

class PendingProfileContext {
  readonly profileId: string;
  readonly port: ProfileContextPort;
  readonly complete: () => void;
  readonly reject: (error: Object) => void;

  constructor(profileId: string, port: ProfileContextPort, complete: () => void,
    reject: (error: Object) => void) {
    this.profileId = profileId;
    this.port = port;
    this.complete = complete;
    this.reject = reject;
  }
}

class TransactionContext {
  readonly tabId: string;
  readonly sessionId: string;
  readonly sessionRevision: number;

  constructor(tabId: string, sessionId: string, sessionRevision: number) {
    this.tabId = tabId;
    this.sessionId = sessionId;
    this.sessionRevision = sessionRevision;
  }
}

export class ProfileContextCoordinator {
  private current: PendingProfileContext | null = null;
  private state: ProfileContextState = new ProfileContextState();
  private workspace: WorkspaceViewModel;
  private onChanged: (state: ProfileContextState) => void;

  constructor(workspace: WorkspaceViewModel, onChanged: (state: ProfileContextState) => void) {
    this.workspace = workspace;
    this.onChanged = onChanged;
  }

  request(profileId: string, action: ProfileContextAction, port: ProfileContextPort): Promise<void> {
    if (this.current !== null) {
      return Promise.reject(new ProfileLifecycleError('Finish the pending connection change first.'));
    }
    if (!port.isCurrent(profileId)) {
      return Promise.reject(new ProfileLifecycleError('The connection context changed. Retry the connection change.'));
    }
    const decision = this.decision(profileId, port);
    if (decision === WorkspaceCloseDecision.Close) return Promise.resolve();
    if (decision !== WorkspaceCloseDecision.ResolveTransaction) {
      return Promise.reject(new ProfileLifecycleError(
        profileContextBlockedMessage(actionDescription(action), decision)));
    }
    return new Promise<void>((resolve: () => void, reject: (error: Object) => void): void => {
      this.current = new PendingProfileContext(profileId, port, resolve, reject);
      this.state.action = action;
      this.state.profileId = profileId;
      this.publish();
    });
  }

  assertReady(profileId: string, port: ProfileContextPort): void {
    if (!port.isCurrent(profileId)) {
      throw new ProfileLifecycleError('The connection context changed. Retry the connection change.');
    }
    const decision = this.decision(profileId, port);
    if (decision !== WorkspaceCloseDecision.Close) {
      throw new ProfileLifecycleError(profileContextBlockedMessage('continuing', decision));
    }
  }

  async resolve(commit: boolean): Promise<void> {
    const request = this.current;
    if (request === null || this.state.pending) return;
    this.state.pending = true;
    this.state.error = '';
    this.publish();
    try {
      this.requireResolvable(request);
      const contexts: TransactionContext[] = [];
      const tabIds = this.workspace.transactionTabIdsForProfile(request.profileId);
      for (const tabId of tabIds) {
        const runtime = this.workspace.runtime(tabId);
        contexts.push(new TransactionContext(tabId, runtime.sessionId, runtime.sessionRevision));
      }
      await resolveProfileTransactions(tabIds,
        (tabId: string): Promise<DatabaseSessionStatus> => {
          const context = contexts.find((candidate: TransactionContext): boolean => candidate.tabId === tabId)!;
          return this.resolveTransaction(request, context, commit);
        },
        (tabId: string, status: DatabaseSessionStatus): void => {
          const context = contexts.find((candidate: TransactionContext): boolean => candidate.tabId === tabId)!;
          this.requireCurrentSession(request, context);
          const runtime = this.workspace.runtime(tabId);
          this.workspace.setSessionState(tabId, runtime.sessionState, runtime.sessionId,
            runtime.supportsTransactions, status.autocommit, status.inTransaction,
            runtime.supportsGracefulCancel, runtime.tlsActive, runtime.serverProduct, runtime.serverVersion);
          this.publish();
        });
      this.requireResolvable(request);
      this.assertReady(request.profileId, request.port);
      this.clear();
      request.complete();
    } catch (error) {
      if (this.current !== request) return;
      this.state.pending = false;
      this.state.error = error instanceof ProfileLifecycleError ? error.message :
        (error instanceof ArkDbError && error.sqlState === '25P02' ? error.message :
          'The transaction could not be resolved. Retry or cancel the connection change.');
      this.publish();
    }
  }

  cancel(): void {
    if (this.state.pending) return;
    this.invalidate('Connection change cancelled. No settings or credentials were saved.');
  }

  invalidate(message: string = 'Connection change interrupted. Retry after reconnecting.'): void {
    const request = this.current;
    this.clear();
    if (request !== null) request.reject(new ProfileLifecycleError(message));
  }

  private async resolveTransaction(request: PendingProfileContext, context: TransactionContext,
    commit: boolean): Promise<DatabaseSessionStatus> {
    this.requireResolvable(request);
    this.requireCurrentSession(request, context);
    this.workspace.setCommandPending(context.tabId, true);
    this.publish();
    let clearedPending = false;
    try {
      const status = await request.port.resolveTransaction(request.profileId, context.sessionId, commit);
      this.requireCurrentSession(request, context);
      return status;
    } catch (error) {
      if (commit && error instanceof ArkDbError && error.sqlState === '25P02' &&
        this.current === request && this.sessionCurrent(request, context)) {
        // Clear pending before setSessionState increments sessionRevision.
        this.workspace.setCommandPending(context.tabId, false);
        clearedPending = true;
        const runtime = this.workspace.runtime(context.tabId);
        this.workspace.setSessionState(context.tabId, runtime.sessionState, runtime.sessionId,
          runtime.supportsTransactions, true, false,
          runtime.supportsGracefulCancel, runtime.tlsActive, runtime.serverProduct, runtime.serverVersion);
        this.publish();
      }
      throw error as Error;
    } finally {
      if (!clearedPending && this.current === request && this.sessionCurrent(request, context)) {
        this.workspace.setCommandPending(context.tabId, false);
        this.publish();
      }
    }
  }

  private requireResolvable(request: PendingProfileContext): void {
    if (this.current !== request || !request.port.isCurrent(request.profileId)) {
      throw new ProfileLifecycleError('The connection change is no longer current.');
    }
    const decision = this.decision(request.profileId, request.port);
    if (decision !== WorkspaceCloseDecision.Close && decision !== WorkspaceCloseDecision.ResolveTransaction) {
      throw new ProfileLifecycleError(profileContextBlockedMessage('continuing', decision));
    }
  }

  private requireCurrentSession(request: PendingProfileContext, context: TransactionContext): void {
    if (this.current !== request || !request.port.isCurrent(request.profileId) ||
      !this.sessionCurrent(request, context)) {
      throw new ProfileLifecycleError('The editor session changed. Retry or cancel the connection change.');
    }
  }

  private sessionCurrent(request: PendingProfileContext, context: TransactionContext): boolean {
    const tab = this.workspace.tabById(context.tabId);
    if (tab === null || tab.profileId !== request.profileId) return false;
    const runtime = this.workspace.runtime(context.tabId);
    return runtime.sessionState === WorkspaceSessionState.Ready && context.sessionId.length > 0 &&
      runtime.sessionId === context.sessionId && runtime.sessionRevision === context.sessionRevision;
  }

  private decision(profileId: string, port: ProfileContextPort): WorkspaceCloseDecision {
    const decision = this.workspace.profileDisconnectDecision(profileId);
    if (decision === WorkspaceCloseDecision.StopExecution) return decision;
    return port.hasPendingForceDisconnect(profileId) ? WorkspaceCloseDecision.WaitForCommand :
      decision;
  }

  private clear(): void {
    this.current = null;
    this.state = new ProfileContextState();
    this.publish();
  }

  private publish(): void {
    const snapshot = new ProfileContextState();
    snapshot.action = this.state.action;
    snapshot.profileId = this.state.profileId;
    snapshot.pending = this.state.pending;
    snapshot.error = this.state.error;
    snapshot.transactionCount = this.workspace.transactionTabIdsForProfile(this.state.profileId).length;
    this.onChanged(snapshot);
  }
}

export function profileContextBlockedMessage(action: string, decision: WorkspaceCloseDecision): string {
  if (decision === WorkspaceCloseDecision.StopExecution) {
    return 'Stop the running statement before ' + action + '.';
  }
  if (decision === WorkspaceCloseDecision.WaitForCommand) {
    return 'Wait for the pending session command before ' + action + '.';
  }
  if (decision === WorkspaceCloseDecision.ResolveTransaction) {
    return 'Commit or roll back the open transaction before ' + action + '.';
  }
  return 'Wait for the active editor operation to finish before ' + action + '.';
}

function actionDescription(action: ProfileContextAction): string {
  if (action === ProfileContextAction.SaveEndpoint) return 'saving endpoint changes';
  return action === ProfileContextAction.Delete ? 'deleting this connection' : 'disconnecting this profile';
}
