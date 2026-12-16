import { QueryHistoryOutcome } from '../model/QueryHistory';
import { QueryExecutionState } from '../model/QueryExecution';

export enum AutocommitChangeAction {
  Ignore = 'ignore',
  Apply = 'apply',
  ResolveTransaction = 'resolveTransaction'
}

export enum StopAction {
  Ignore = 'ignore',
  GracefulCancel = 'gracefulCancel',
  ConfirmForceDisconnect = 'confirmForceDisconnect'
}

export function autocommitChangeAction(connected: boolean, supportsTransactions: boolean,
  running: boolean, commandPending: boolean, currentAutocommit: boolean,
  inTransaction: boolean, requestedAutocommit: boolean): AutocommitChangeAction {
  if (!connected || !supportsTransactions || running || commandPending ||
    requestedAutocommit === currentAutocommit) {
    return AutocommitChangeAction.Ignore;
  }
  if (requestedAutocommit && inTransaction) return AutocommitChangeAction.ResolveTransaction;
  return AutocommitChangeAction.Apply;
}

export function transactionCommandEnabled(connected: boolean, supportsTransactions: boolean,
  running: boolean, commandPending: boolean, inTransaction: boolean): boolean {
  return connected && supportsTransactions && !running && !commandPending && inTransaction;
}

export function stopAction(running: boolean, cancelling: boolean, statementId: string,
  supportsGracefulCancel: boolean): StopAction {
  if (!running || cancelling || statementId.length === 0) return StopAction.Ignore;
  return supportsGracefulCancel ? StopAction.GracefulCancel : StopAction.ConfirmForceDisconnect;
}

export function closeBlockedByPendingExecutionCleanup(runtimeIdle: boolean,
  executionContextBusy: boolean): boolean {
  return runtimeIdle && executionContextBusy;
}

export function sessionInvalidatedByExecutionError(errorKind: string): boolean {
  return errorKind === 'network' || errorKind === 'tls' || errorKind === 'auth' ||
    errorKind === 'protocol';
}

export function executionOutcomeErrorKind(errorKind: string): string {
  return sessionInvalidatedByExecutionError(errorKind) ? 'unknownOutcome' : errorKind;
}

export function executionTransportFailureKind(workerAvailable: boolean,
  requestWasPosted: boolean): string {
  return !workerAvailable && requestWasPosted ? 'unknownOutcome' : 'protocol';
}

export function executionTerminalFailureKind(stopWasRequested: boolean,
  timedOut: boolean, forceDisconnectPending: boolean, workerAvailable: boolean,
  requestWasPosted: boolean): string {
  if (stopWasRequested && !forceDisconnectPending) {
    return timedOut ? 'timeout' : 'cancelled';
  }
  return executionTransportFailureKind(workerAvailable, requestWasPosted);
}

export function stoppedResponsePreservesStopIntent(outcomeErrorKind: string): boolean {
  return outcomeErrorKind !== 'unknownOutcome';
}

export function workerDisconnectSuppressedContinuation(workerAvailable: boolean,
  stopWasRequested: boolean, wouldContinue: boolean): boolean {
  return !workerAvailable && !stopWasRequested && wouldContinue;
}

export function queryHistoryOutcomeForExecutionError(errorKind: string): QueryHistoryOutcome {
  if (errorKind === 'cancelled') return QueryHistoryOutcome.Cancelled;
  if (errorKind === 'timeout') return QueryHistoryOutcome.TimedOut;
  if (errorKind === 'unknownOutcome') return QueryHistoryOutcome.UnknownOutcome;
  return QueryHistoryOutcome.Failed;
}

export function stoppedRunStateForExecution(errorKind: string,
  timeoutStopRequested: boolean): QueryExecutionState {
  if (errorKind === 'timeout') return QueryExecutionState.TimedOut;
  if (errorKind === 'cancelled') return QueryExecutionState.Cancelled;
  return timeoutStopRequested ? QueryExecutionState.TimedOut : QueryExecutionState.Cancelled;
}

export enum SchemaChangeAction {
  Ignore = 'ignore',
  RebindOffline = 'rebindOffline',
  ApplySession = 'applySession',
  ResolveTransaction = 'resolveTransaction'
}

export function schemaChangeAction(connected: boolean, running: boolean,
  commandPending: boolean, inTransaction: boolean, currentSchema: string,
  requestedSchema: string): SchemaChangeAction {
  if (running || commandPending || requestedSchema === currentSchema) return SchemaChangeAction.Ignore;
  if (!connected) return SchemaChangeAction.RebindOffline;
  if (inTransaction) return SchemaChangeAction.ResolveTransaction;
  return SchemaChangeAction.ApplySession;
}

export function schemaOptionIndex(schemas: string[], currentSchema: string): number {
  const index = schemas.indexOf(currentSchema);
  return index >= 0 ? index : 0;
}

export enum ConnectionChangeAction {
  Ignore = 'ignore',
  RebindOffline = 'rebindOffline',
  ReplaceSession = 'replaceSession',
  ResolveTransaction = 'resolveTransaction'
}

export function connectionChangeAction(connected: boolean, running: boolean,
  commandPending: boolean, inTransaction: boolean, currentProfileId: string,
  requestedProfileId: string): ConnectionChangeAction {
  if (running || commandPending || requestedProfileId === currentProfileId) {
    return ConnectionChangeAction.Ignore;
  }
  if (!connected) return ConnectionChangeAction.RebindOffline;
  if (inTransaction) return ConnectionChangeAction.ResolveTransaction;
  return ConnectionChangeAction.ReplaceSession;
}

export function connectionOptionIndex(profileIds: string[], currentProfileId: string): number {
  const index = profileIds.indexOf(currentProfileId);
  return index >= 0 ? index : 0;
}
