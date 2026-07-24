import { RpcEvent } from '../../../infrastructure/rpc/RpcMessages';
import { QueryExecutionState } from '../model/QueryExecution';
import { WorkspaceExecutionContext } from './WorkspaceExecutionRegistry';

export async function requestRetentionStop(context: WorkspaceExecutionContext,
  event: RpcEvent, state: QueryExecutionState,
  cancel: () => Promise<void>): Promise<number> {
  if (!context.retentionBlocked || context.pendingChunkEvent !== event ||
    (state !== QueryExecutionState.Cancelled && state !== QueryExecutionState.Discarded) ||
    !context.coordinator.requestStop(event.statementId)) {
    throw new Error('A matching retention-blocked statement is required.');
  }
  try {
    if (state === QueryExecutionState.Discarded) {
      context.results.prepareDiscardBlockedResult(event.runId, event.statementId, event.resultSetId);
    } else {
      context.results.cancelBlockedResult(event.runId, event.statementId, event.resultSetId);
    }
  } catch (error) {
    context.coordinator.restoreAfterStopFailure(event.statementId);
    throw error as Error;
  }
  context.retentionBlocked = false;
  context.retentionStopRequested = true;
  context.retentionStopState = state;
  try {
    await cancel();
  } catch (error) {
    if (context.coordinator.activeStatementId !== event.statementId) {
      const result = context.results.resultById(event.resultSetId);
      const released = state === QueryExecutionState.Discarded &&
        result !== null && result.discardPending ?
        context.results.commitPreparedDiscardResult(event.runId,
          event.statementId, event.resultSetId) : 0;
      if (!context.coordinator.isActive) {
        context.cancelling = false;
        context.retentionBlocked = false;
        context.retentionStopRequested = false;
        context.retentionStopState = QueryExecutionState.Pending;
      }
      return released;
    }
    context.results.restoreBlockedResultAfterCancelFailure(event.runId,
      event.statementId, event.resultSetId);
    context.retentionBlocked = true;
    context.retentionStopRequested = false;
    context.retentionStopState = QueryExecutionState.Pending;
    context.coordinator.restoreAfterStopFailure(event.statementId);
    throw error as Error;
  }
  return state === QueryExecutionState.Discarded ?
    context.results.commitPreparedDiscardResult(event.runId, event.statementId, event.resultSetId) : 0;
}