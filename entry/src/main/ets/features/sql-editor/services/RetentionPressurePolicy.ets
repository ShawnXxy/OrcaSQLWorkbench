import { StatementExecutionHandle } from '../../../infrastructure/rpc/EngineRpcClient';
import { RpcEvent } from '../../../infrastructure/rpc/RpcMessages';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { QueryExecutionState, ResultEndPayload } from '../model/QueryExecution';
import { decodeResultEnd, decodeResultStart } from './ResultEventCodec';
import { WorkspaceExecutionContext } from './WorkspaceExecutionRegistry';

export function acknowledgeRetentionStoppedChunk(context: WorkspaceExecutionContext,
  event: RpcEvent, execution: StatementExecutionHandle | null): boolean {
  if (!context.retentionStopRequested || event.event !== 'rowChunk') return false;
  if (execution !== null) execution.acknowledge(event.sequence);
  return true;
}

export function startWorkspaceResult(context: WorkspaceExecutionContext, event: RpcEvent): void {
  context.results.startResult(event.runId, event.statementId, event.resultSetId,
    event.resultIndex, decodeResultStart(event.dataJson));
  if (context.retentionStopRequested) {
    context.results.markResultForRetentionStop(event.runId, event.statementId,
      event.resultSetId, context.retentionStopState);
  }
}

export function retainWorkspaceChunk(context: WorkspaceExecutionContext, event: RpcEvent,
  execution: StatementExecutionHandle | null): boolean {
  const rows = ResultCodec.decodeRows(event.dataJson,
    context.results.columnCount(event.runId, event.statementId, event.resultSetId));
  const decision = context.results.appendChunk(event.runId, event.statementId,
    event.resultSetId, event.rowOffset, rows);
  if (!decision.accepted) {
    context.pendingChunkEvent = event;
    context.pendingChunkExecution = execution;
    context.retentionBlocked = true;
    if (context.cancelling && !context.forceDisconnectPending) {
      const state = context.timeoutStopRequested ?
        QueryExecutionState.TimedOut : QueryExecutionState.Cancelled;
      context.results.cancelBlockedResult(event.runId, event.statementId,
        event.resultSetId, state);
      context.retentionBlocked = false;
      context.retentionStopRequested = true;
      context.retentionStopState = state;
    }
    return false;
  }
  context.pendingChunkEvent = null;
  context.pendingChunkExecution = null;
  context.retentionBlocked = false;
  context.loadedRows += rows.length;
  return true;
}

export function finishWorkspaceResult(context: WorkspaceExecutionContext,
  event: RpcEvent): ResultEndPayload {
  const resultEnd = decodeResultEnd(event.dataJson);
  context.results.finishResult(event.runId, event.statementId, event.resultSetId, resultEnd);
  return resultEnd;
}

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