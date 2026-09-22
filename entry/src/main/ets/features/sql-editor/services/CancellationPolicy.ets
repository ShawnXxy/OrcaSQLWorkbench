import { WorkspaceExecutionContext } from './WorkspaceExecutionRegistry';

export enum StatementCancellationOutcome {
  Requested = 'requested',
  CompletionWon = 'completionWon'
}

export function beginStatementCancellation(context: WorkspaceExecutionContext,
  statementId: string, timedOut: boolean = false): boolean {
  if (!context.coordinator.requestStop(statementId)) return false;
  context.cancelling = true;
  if (timedOut) context.timeoutStopRequested = true;
  return true;
}

export function recoverFailedStatementCancellation(context: WorkspaceExecutionContext,
  statementId: string, timedOut: boolean = false): boolean {
  if (!context.coordinator.restoreAfterStopFailure(statementId)) return false;
  context.cancelling = false;
  if (timedOut) context.timeoutStopRequested = false;
  return true;
}

export async function requestStatementCancellation(context: WorkspaceExecutionContext,
  statementId: string, cancel: () => Promise<void>): Promise<StatementCancellationOutcome> {
  const sessionGeneration = context.sessionGeneration;
  const runId = context.coordinator.runId;
  if (!beginStatementCancellation(context, statementId)) {
    throw new Error('A matching running statement is required for cancellation.');
  }
  try {
    await cancel();
    return StatementCancellationOutcome.Requested;
  } catch (error) {
    if (context.sessionGeneration !== sessionGeneration || context.coordinator.runId !== runId ||
      context.coordinator.activeStatementId !== statementId) {
      if (context.sessionGeneration === sessionGeneration &&
        !context.coordinator.isActive && !context.forceDisconnectPending) context.cancelling = false;
      return StatementCancellationOutcome.CompletionWon;
    }
    recoverFailedStatementCancellation(context, statementId);
    throw error as Error;
  }
}