import { RpcResponse } from '../../../infrastructure/rpc/RpcMessages';
import { EditorExecutionStatement } from '../model/EditorBridgeMessages';
import { QueryHistoryEntry, QueryHistoryOutcome } from '../model/QueryHistory';
import { QueryExecutionState } from '../model/QueryExecution';
import { executionOutcomeErrorKind, queryHistoryOutcomeForExecutionError,
  stoppedRunStateForExecution } from './SessionControlPolicy';
import { ExecutionAdvance, ExecutionAdvanceKind, ExecutionCoordinatorState,
  ScriptErrorPolicy } from './SqlExecutionCoordinator';
import { WorkspaceExecutionContext } from './WorkspaceExecutionRegistry';

export enum StatementCancellationOutcome {
  Requested = 'requested',
  CompletionWon = 'completionWon'
}

export class ExecutionFailureSettlement {
  outcomeErrorKind: string = '';
  outcomeMessage: string = '';
  historyOutcome: QueryHistoryOutcome = QueryHistoryOutcome.Failed;
  advance: ExecutionAdvance = new ExecutionAdvance();
  stoppedState: QueryExecutionState = QueryExecutionState.Cancelled;
  stopWasRequested: boolean = false;
  wouldContinue: boolean = false;
}

export class ExecutionHistoryTarget {
  readonly profileName: string;
  readonly schema: string;
  readonly now: () => number;
  readonly append: (entry: QueryHistoryEntry, nowMs: number) => void;

  constructor(profileName: string, schema: string, now: () => number,
    append: (entry: QueryHistoryEntry, nowMs: number) => void) {
    this.profileName = profileName;
    this.schema = schema;
    this.now = now;
    this.append = append;
  }
}

export function beginStatementCancellation(context: WorkspaceExecutionContext,
  statementId: string, timedOut: boolean = false): boolean {
  if (!context.coordinator.requestStop(statementId)) return false;
  if (timedOut && context.retentionBlocked) {
    const event = context.pendingChunkEvent;
    try {
      if (event === null || event.runId !== context.coordinator.runId ||
        event.statementId !== statementId) {
        throw new Error('A matching retention-blocked chunk is required.');
      }
      context.results.cancelBlockedResult(event.runId, event.statementId, event.resultSetId,
        QueryExecutionState.TimedOut);
      context.retentionBlocked = false;
      context.retentionStopRequested = true;
      context.retentionStopState = QueryExecutionState.TimedOut;
    } catch (error) {
      context.coordinator.restoreAfterStopFailure(statementId);
      throw error as Error;
    }
  }
  context.cancelling = true;
  if (timedOut) context.timeoutStopRequested = true;
  return true;
}

export function recoverFailedStatementCancellation(context: WorkspaceExecutionContext,
  statementId: string, timedOut: boolean = false): boolean {
  if (!context.coordinator.restoreAfterStopFailure(statementId)) return false;
  const hasPreparedRetentionStop =
    context.retentionStopState === QueryExecutionState.Cancelled ||
    context.retentionStopState === QueryExecutionState.TimedOut;
  if (context.retentionStopRequested &&
    hasPreparedRetentionStop) {
    const event = context.pendingChunkEvent;
    if (event !== null && event.runId === context.coordinator.runId &&
      event.statementId === statementId) {
      context.results.restoreBlockedResultAfterCancelFailure(
        event.runId, event.statementId, event.resultSetId);
      context.retentionBlocked = true;
      context.retentionStopRequested = false;
      context.retentionStopState = QueryExecutionState.Pending;
    }
  }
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

export function finishExecutionFailure(context: WorkspaceExecutionContext,
  response: RpcResponse, workerAvailable: boolean, executionTimeMs: number,
  history: ExecutionHistoryTarget | null, resultChanged: () => void): ExecutionFailureSettlement {
  const settlement = applyExecutionFailureResponse(context, response, executionTimeMs);
  resultChanged();
  recordExecutionHistory(context, history, settlement.historyOutcome, response.errorCode,
    response.errorSqlState, executionTimeMs);
  settlement.advance = context.coordinator.completeFailure(response.statementId,
    response.errorKind === 'server', workerAvailable);
  return settlement;
}

function applyExecutionFailureResponse(context: WorkspaceExecutionContext,
  response: RpcResponse, executionTimeMs: number): ExecutionFailureSettlement {
  const settlement = new ExecutionFailureSettlement();
  settlement.outcomeErrorKind = executionOutcomeErrorKind(response.errorKind);
  settlement.outcomeMessage = settlement.outcomeErrorKind === 'unknownOutcome' ?
    'Statement outcome is unknown. ' + (response.errorMessage.length > 0 ?
      response.errorMessage : 'The editor connection failed after execution started.') :
    response.errorMessage;
  context.results.failStatement(response.runId, response.statementId,
    settlement.outcomeErrorKind, response.errorCode, response.errorSqlState,
    settlement.outcomeMessage, executionTimeMs);
  settlement.historyOutcome =
    queryHistoryOutcomeForExecutionError(settlement.outcomeErrorKind);
  settlement.stopWasRequested =
    context.coordinator.state === ExecutionCoordinatorState.CancelRequested;
  const hadRemainingStatements = context.coordinator.hasRemainingStatements;
  settlement.wouldContinue =
    context.scriptErrorPolicy === ScriptErrorPolicy.ContinueAfterError &&
      response.errorKind === 'server' && hadRemainingStatements;
  settlement.stoppedState = stoppedRunStateForExecution(
    settlement.outcomeErrorKind, context.timeoutStopRequested);
  return settlement;
}

export function applyCoordinatedRunResultState(context: WorkspaceExecutionContext,
  runId: string, advance: ExecutionAdvance,
  stoppedState: QueryExecutionState): boolean {
  if (advance.kind !== ExecutionAdvanceKind.Stopped) return false;
  context.results.stopRun(runId, stoppedState);
  return true;
}

export function recordExecutionHistory(context: WorkspaceExecutionContext,
  history: ExecutionHistoryTarget | null, outcome: QueryHistoryOutcome,
  errorCode: number, errorSqlState: string, executionTimeMs: number): void {
  if (history === null) return;
  const nowMs = history.now();
  const entry = buildExecutionHistoryEntry(context, history.profileName, history.schema,
    outcome, errorCode, errorSqlState, executionTimeMs, nowMs);
  if (entry !== null) history.append(entry, nowMs);
}

function buildExecutionHistoryEntry(context: WorkspaceExecutionContext,
  profileName: string, schema: string, outcome: QueryHistoryOutcome,
  errorCode: number, errorSqlState: string, executionTimeMs: number,
  nowMs: number): QueryHistoryEntry | null {
  const runId = context.coordinator.runId;
  const statementId = context.coordinator.activeStatementId;
  const statement: EditorExecutionStatement | null = context.coordinator.activeStatement;
  if (runId.length === 0 || statementId.length === 0 || statement === null) return null;
  const entry = new QueryHistoryEntry();
  entry.id = statementId;
  entry.runId = runId;
  entry.statementOrdinal = statement.ordinal;
  entry.timestampMs = nowMs;
  entry.profileId = context.profileId;
  entry.profileName = profileName;
  entry.schema = schema;
  entry.sql = statement.sql;
  entry.outcome = outcome;
  entry.errorCode = errorCode;
  entry.errorSqlState = errorSqlState;
  entry.executionTimeMs = executionTimeMs > 0 ? executionTimeMs :
    Math.max(0, nowMs - context.coordinator.activeStartedAtMs);
  const run = context.results.runById(runId);
  if (run !== null) {
    for (const resultStatement of run.statements) {
      if (resultStatement.statementId !== statementId) continue;
      for (const result of resultStatement.results) {
        entry.affectedRows = safeHistoryCount(entry.affectedRows, result.affectedRows);
        entry.loadedRowCount = safeHistoryCount(entry.loadedRowCount, result.loadedRowCount);
      }
    }
  }
  return entry;
}

function safeHistoryCount(current: number, next: number): number {
  if (next > Number.MAX_SAFE_INTEGER - current) return Number.MAX_SAFE_INTEGER;
  return current + next;
}