import { estimateSqlRowsBytes } from '@arkdb/mysql';
import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';
import { ChunkRetentionDecision, ExecutionSummaryPayload, QueryExecutionState, ResultEndPayload,
  ResultSetState, ResultStartPayload, RunResultState, StatementProgressPayload,
  StatementResultState } from '../model/QueryExecution';

export const DEFAULT_WORKSPACE_RESULT_BYTES: number = 64 * 1024 * 1024;

export class WorkspaceResultStore {
  readonly maxRetainedBytes: number;
  runs: RunResultState[] = [];
  retainedBytes: number = 0;

  constructor(maxRetainedBytes: number = DEFAULT_WORKSPACE_RESULT_BYTES) {
    if (!Number.isSafeInteger(maxRetainedBytes) || maxRetainedBytes < 1) {
      throw new Error('Workspace result budget must be a positive integer.');
    }
    this.maxRetainedBytes = maxRetainedBytes;
  }

  beginRun(runId: string, startedAtMs: number = 0): RunResultState {
    if (runId.length === 0 || this.findRun(runId) !== null ||
      !Number.isSafeInteger(startedAtMs) || startedAtMs < 0) {
      throw new Error('A unique run id is required.');
    }
    const retained: RunResultState[] = [];
    for (const run of this.runs) {
      if (run.pinned) retained.push(run);
      else this.retainedBytes -= run.retainedBytes;
    }
    this.runs = retained;
    const run = new RunResultState();
    run.runId = runId;
    run.startedAtMs = startedAtMs;
    run.state = QueryExecutionState.Running;
    this.runs.push(run);
    return run;
  }

  beginStatement(runId: string, statementId: string, ordinal: number,
    startLine: number, endLine: number, documentVersion: number = 0,
    sourceFrom: number = 0, sourceTo: number = 0, startedAtMs: number = 0): StatementResultState {
    const run = this.requireRun(runId);
    if (statementId.length === 0 || this.findStatement(run, statementId) !== null ||
      ordinal !== run.statements.length || startLine < 1 || endLine < startLine ||
      !Number.isSafeInteger(documentVersion) || documentVersion < 0 ||
      !Number.isSafeInteger(sourceFrom) || !Number.isSafeInteger(sourceTo) ||
      sourceFrom < 0 || sourceTo < sourceFrom ||
      !Number.isSafeInteger(startedAtMs) || startedAtMs < 0) {
      throw new Error('Invalid statement result identity.');
    }
    const statement = new StatementResultState();
    statement.statementId = statementId;
    statement.ordinal = ordinal;
    statement.documentVersion = documentVersion;
    statement.sourceFrom = sourceFrom;
    statement.sourceTo = sourceTo;
    statement.startLine = startLine;
    statement.endLine = endLine;
    statement.startedAtMs = startedAtMs;
    statement.state = QueryExecutionState.Running;
    run.statements.push(statement);
    run.state = QueryExecutionState.Running;
    return statement;
  }

  startResult(runId: string, statementId: string, resultSetId: string,
    resultIndex: number, payload: ResultStartPayload): ResultSetState {
    const statement = this.requireStatement(runId, statementId);
    if (resultSetId.length === 0 || resultIndex !== statement.results.length ||
      this.findResult(statement, resultSetId) !== null) {
      throw new Error('Invalid result-set identity.');
    }
    const result = new ResultSetState();
    result.runId = runId;
    result.statementId = statementId;
    result.statementOrdinal = statement.ordinal;
    result.resultSetId = resultSetId;
    result.resultIndex = resultIndex;
    result.hasRows = payload.hasRows;
    result.columns = payload.columns;
    statement.results.push(result);
    return result;
  }

  appendChunk(runId: string, statementId: string, resultSetId: string,
    rowOffset: number, rows: SqlValue[][]): ChunkRetentionDecision {
    const run = this.requireRun(runId);
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if ((result.state !== QueryExecutionState.Running &&
      result.state !== QueryExecutionState.RetentionBlocked) || rowOffset !== result.rows.length) {
      throw new Error('Result chunk is out of order.');
    }
    for (const row of rows) {
      if (row.length !== result.columns.length) {
        throw new Error('Result row column count does not match metadata.');
      }
    }
    const bytes = estimateSqlRowsBytes(rows);
    const decision = new ChunkRetentionDecision();
    decision.requiredBytes = bytes;
    decision.availableBytes = this.maxRetainedBytes - this.retainedBytes;
    if (bytes > decision.availableBytes) {
      result.state = QueryExecutionState.RetentionBlocked;
      statement.state = QueryExecutionState.RetentionBlocked;
      run.state = QueryExecutionState.RetentionBlocked;
      decision.reason = 'workspaceBytes';
      return decision;
    }
    for (const row of rows) result.rows.push(row);
    result.retainedBytes += bytes;
    statement.retainedBytes += bytes;
    run.retainedBytes += bytes;
    this.retainedBytes += bytes;
    result.loadedRowCount = result.rows.length;
    result.state = QueryExecutionState.Running;
    statement.state = QueryExecutionState.Running;
    run.state = QueryExecutionState.Running;
    decision.accepted = true;
    decision.availableBytes = this.maxRetainedBytes - this.retainedBytes;
    return decision;
  }

  finishResult(runId: string, statementId: string, resultSetId: string,
    payload: ResultEndPayload): void {
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    const discarded = result.state === QueryExecutionState.Discarded;
    const stopped = result.state === QueryExecutionState.Cancelled ||
      result.state === QueryExecutionState.TimedOut;
    if (!discarded && !stopped && (result.state === QueryExecutionState.RetentionBlocked ||
      payload.loadedRowCount !== result.rows.length || payload.loadedBytes !== result.retainedBytes)) {
      throw new Error('Result summary does not match retained rows.');
    }
    result.rowCount = payload.rowCount;
    result.rowCountKnown = payload.rowCountKnown;
    result.loadedRowCount = discarded ? 0 : stopped ? result.rows.length : payload.loadedRowCount;
    result.affectedRows = payload.affectedRows;
    result.lastInsertId = payload.lastInsertId;
    result.warningCount = payload.warningCount;
    result.truncated = payload.truncated;
    result.truncationReason = payload.truncationReason;
    result.autocommit = payload.autocommit;
    result.inTransaction = payload.inTransaction;
    result.statusKnown = payload.statusKnown;
    if (!discarded && !stopped) result.state = QueryExecutionState.Succeeded;
    statement.resultSetCount = Math.max(statement.resultSetCount, result.resultIndex + 1);
    statement.rowCount += payload.rowCount;
    statement.rowCountKnown = statement.rowCountKnown && payload.rowCountKnown;
    statement.loadedRowCount += result.loadedRowCount;
    statement.affectedRows += payload.affectedRows;
    if (payload.lastInsertId !== 0n) statement.lastInsertId = payload.lastInsertId;
    statement.warningCount += payload.warningCount;
    if (payload.truncated) {
      statement.truncated = true;
      if (statement.truncationReason.length === 0) statement.truncationReason = payload.truncationReason;
    }
  }

  finishStatement(runId: string, statementId: string, payload: ExecutionSummaryPayload): void {
    const run = this.requireRun(runId);
    const statement = this.requireStatement(runId, statementId);
    if (payload.resultSetCount !== statement.results.length) {
      throw new Error('Execution summary result count does not match streamed results.');
    }
    statement.executionTimeMs = payload.executionTimeMs;
    statement.resultSetCount = payload.resultSetCount;
    statement.rowCountKnown = statement.rowCountKnown && payload.rowCountKnown;
    statement.state = QueryExecutionState.Succeeded;
    run.state = finalRunState(run);
  }

  failStatement(runId: string, statementId: string, errorKind: string,
    errorCode: number, errorSqlState: string, errorMessage: string,
    executionTimeMs: number = 0): void {
    if (!Number.isSafeInteger(executionTimeMs) || executionTimeMs < 0) {
      throw new Error('Invalid failed statement duration.');
    }
    const run = this.requireRun(runId);
    const statement = this.requireStatement(runId, statementId);
    statement.errorKind = errorKind;
    statement.errorCode = errorCode;
    statement.errorSqlState = errorSqlState;
    statement.errorMessage = errorMessage;
    statement.executionTimeMs = executionTimeMs;
    statement.state = errorKind === 'cancelled' ? QueryExecutionState.Cancelled :
      errorKind === 'timeout' ? QueryExecutionState.TimedOut :
      errorKind === 'unknownOutcome' ? QueryExecutionState.UnknownOutcome : QueryExecutionState.Failed;
    for (const result of statement.results) {
      if (result.state === QueryExecutionState.Running ||
        result.state === QueryExecutionState.RetentionBlocked ||
        (result.state === QueryExecutionState.Cancelled &&
          (statement.state === QueryExecutionState.TimedOut ||
            statement.state === QueryExecutionState.UnknownOutcome)) ||
        (result.state === QueryExecutionState.TimedOut && statement.state !== QueryExecutionState.TimedOut) ||
        (!result.statusKnown && result.state === QueryExecutionState.Succeeded)) {
        result.state = statement.state;
      }
    }
    run.state = finalRunState(run);
  }

  updateStatementTiming(runId: string, statementId: string,
    progress: StatementProgressPayload): void {
    const statement = this.requireStatement(runId, statementId);
    const currentRank = timingPhaseRank(statement.timingPhase);
    const nextRank = timingPhaseRank(progress.phase);
    if (progress.kind !== 'timing' || nextRank <= currentRank ||
      progress.totalTimeMs !== progress.queueTimeMs +
        progress.firstResponseTimeMs + progress.fetchTimeMs ||
      (currentRank >= 1 && progress.queueTimeMs !== statement.queueTimeMs) ||
      (currentRank >= 2 && progress.firstResponseTimeMs !== statement.firstResponseTimeMs) ||
      progress.totalTimeMs < statement.totalTimeMs) {
      throw new Error('Invalid statement timing progression.');
    }
    statement.timingPhase = progress.phase;
    statement.queueTimeMs = progress.queueTimeMs;
    statement.firstResponseTimeMs = progress.firstResponseTimeMs;
    statement.fetchTimeMs = progress.fetchTimeMs;
    statement.totalTimeMs = progress.totalTimeMs;
  }

  columnCount(runId: string, statementId: string, resultSetId: string): number {
    return this.requireResult(this.requireStatement(runId, statementId), resultSetId).columns.length;
  }

  setPinned(runId: string, pinned: boolean): void {
    this.requireRun(runId).pinned = pinned;
  }

  canCloseResult(resultSetId: string): boolean {
    for (const run of this.runs) {
      for (const statement of run.statements) {
        if (this.findResult(statement, resultSetId) !== null) return statementIsTerminal(statement);
      }
    }
    return false;
  }

  closeResult(resultSetId: string): number {
    for (const run of this.runs) {
      for (const statement of run.statements) {
        for (let index = 0; index < statement.results.length; index++) {
          const result = statement.results[index];
          if (result.resultSetId !== resultSetId) continue;
          if (!statementIsTerminal(statement)) {
            throw new Error('Cannot close a streaming result.');
          }
          const released = result.retainedBytes;
          statement.results.splice(index, 1);
          statement.retainedBytes -= released;
          run.retainedBytes -= released;
          this.retainedBytes -= released;
          if (!runHasResults(run)) run.pinned = false;
          return released;
        }
      }
    }
    throw new Error('Unknown result set: ' + resultSetId);
  }

  stopRun(runId: string,
    state: QueryExecutionState = QueryExecutionState.Cancelled): void {
    if (state !== QueryExecutionState.Cancelled && state !== QueryExecutionState.TimedOut &&
      state !== QueryExecutionState.Interrupted) {
      throw new Error('A stopped run must be cancelled, timed out, or interrupted.');
    }
    this.requireRun(runId).state = state;
  }

  releaseOtherResults(runId: string, statementId: string, resultSetId: string): number {
    let released = 0;
    const keptRuns: RunResultState[] = [];
    for (const run of this.runs) {
      if (run.runId !== runId) {
        released += run.retainedBytes;
        continue;
      }
      for (const statement of run.statements) {
        for (const result of statement.results) {
          if (statement.statementId === statementId && result.resultSetId === resultSetId) {
            continue;
          } else {
            released += result.retainedBytes;
            statement.retainedBytes -= result.retainedBytes;
            run.retainedBytes -= result.retainedBytes;
            result.rows = [];
            result.retainedBytes = 0;
            result.released = true;
          }
        }
      }
      keptRuns.push(run);
    }
    this.runs = keptRuns;
    this.retainedBytes -= released;
    return released;
  }

  discardBlockedResult(runId: string, statementId: string, resultSetId: string): number {
    this.prepareDiscardBlockedResult(runId, statementId, resultSetId);
    return this.commitPreparedDiscardResult(runId, statementId, resultSetId);
  }

  prepareDiscardBlockedResult(runId: string, statementId: string, resultSetId: string): void {
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if (result.state !== QueryExecutionState.RetentionBlocked) {
      throw new Error('Only a retention-blocked result can be prepared for discard.');
    }
    result.state = QueryExecutionState.Discarded;
    result.discardPending = true;
  }

  commitPreparedDiscardResult(runId: string, statementId: string, resultSetId: string): number {
    const run = this.requireRun(runId);
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if (result.state !== QueryExecutionState.Discarded || !result.discardPending) {
      throw new Error('Only a prepared discard can be committed.');
    }
    const released = result.retainedBytes;
    result.rows = [];
    result.loadedRowCount = 0;
    result.retainedBytes = 0;
    result.released = true;
    result.discardPending = false;
    statement.retainedBytes -= released;
    run.retainedBytes -= released;
    this.retainedBytes -= released;
    return released;
  }

  cancelBlockedResult(runId: string, statementId: string, resultSetId: string,
    state: QueryExecutionState = QueryExecutionState.Cancelled): void {
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if (result.state !== QueryExecutionState.RetentionBlocked ||
      (state !== QueryExecutionState.Cancelled && state !== QueryExecutionState.TimedOut)) {
      throw new Error('Only a retention-blocked result can be cancelled.');
    }
    result.state = state;
  }

  restoreBlockedResultAfterCancelFailure(runId: string,
    statementId: string, resultSetId: string): void {
    const run = this.requireRun(runId);
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if (result.state !== QueryExecutionState.Cancelled &&
      result.state !== QueryExecutionState.TimedOut &&
      !(result.state === QueryExecutionState.Discarded && result.discardPending)) {
      throw new Error('Only a pending retention stop can be restored.');
    }
    result.state = QueryExecutionState.RetentionBlocked;
    result.discardPending = false;
    result.released = false;
    statement.state = QueryExecutionState.RetentionBlocked;
    run.state = QueryExecutionState.RetentionBlocked;
  }

  markResultForRetentionStop(runId: string, statementId: string,
    resultSetId: string, state: QueryExecutionState): void {
    const statement = this.requireStatement(runId, statementId);
    const result = this.requireResult(statement, resultSetId);
    if ((state !== QueryExecutionState.Cancelled && state !== QueryExecutionState.TimedOut &&
      state !== QueryExecutionState.Discarded) ||
      result.state !== QueryExecutionState.Running || result.rows.length !== 0) {
      throw new Error('A new result requires a stopped or discarded retention decision.');
    }
    result.state = state;
    result.released = state === QueryExecutionState.Discarded;
  }

  activeRun(): RunResultState | null {
    return this.runs.length > 0 ? this.runs[this.runs.length - 1] : null;
  }

  activeResult(): ResultSetState | null {
    const run = this.activeRun();
    if (run === null || run.statements.length === 0) return null;
    const statement = run.statements[run.statements.length - 1];
    return statement.results.length > 0 ? statement.results[statement.results.length - 1] : null;
  }

  allResults(): ResultSetState[] {
    const results: ResultSetState[] = [];
    for (const run of this.runs) {
      for (const statement of run.statements) {
        for (const result of statement.results) results.push(result);
      }
    }
    return results;
  }

  resultById(resultSetId: string): ResultSetState | null {
    for (const result of this.allResults()) {
      if (result.resultSetId === resultSetId) return result;
    }
    return null;
  }

  runById(runId: string): RunResultState | null {
    return this.findRun(runId);
  }

  private findRun(runId: string): RunResultState | null {
    for (const run of this.runs) if (run.runId === runId) return run;
    return null;
  }

  private requireRun(runId: string): RunResultState {
    const run = this.findRun(runId);
    if (run === null) throw new Error('Unknown result run: ' + runId);
    return run;
  }

  private findStatement(run: RunResultState, statementId: string): StatementResultState | null {
    for (const statement of run.statements) if (statement.statementId === statementId) return statement;
    return null;
  }

  private requireStatement(runId: string, statementId: string): StatementResultState {
    const statement = this.findStatement(this.requireRun(runId), statementId);
    if (statement === null) throw new Error('Unknown statement result: ' + statementId);
    return statement;
  }

  private findResult(statement: StatementResultState, resultSetId: string): ResultSetState | null {
    for (const result of statement.results) if (result.resultSetId === resultSetId) return result;
    return null;
  }

  private requireResult(statement: StatementResultState, resultSetId: string): ResultSetState {
    const result = this.findResult(statement, resultSetId);
    if (result === null) throw new Error('Unknown result set: ' + resultSetId);
    return result;
  }
}

function finalRunState(run: RunResultState): QueryExecutionState {
  let state = QueryExecutionState.Succeeded;
  for (const statement of run.statements) {
    if (statement.state === QueryExecutionState.UnknownOutcome) return QueryExecutionState.UnknownOutcome;
    if (statement.state === QueryExecutionState.TimedOut) state = QueryExecutionState.TimedOut;
    else if (statement.state === QueryExecutionState.Cancelled && state !== QueryExecutionState.TimedOut) {
      state = QueryExecutionState.Cancelled;
    } else if (statement.state === QueryExecutionState.Failed &&
      state !== QueryExecutionState.TimedOut && state !== QueryExecutionState.Cancelled) {
      state = QueryExecutionState.Failed;
    }
  }
  return state;
}

function runHasResults(run: RunResultState): boolean {
  for (const statement of run.statements) {
    if (statement.results.length > 0) return true;
  }
  return false;
}

function statementIsTerminal(statement: StatementResultState): boolean {
  return statement.state === QueryExecutionState.Succeeded ||
    statement.state === QueryExecutionState.Failed ||
    statement.state === QueryExecutionState.Cancelled ||
    statement.state === QueryExecutionState.TimedOut ||
    statement.state === QueryExecutionState.UnknownOutcome;
}

function timingPhaseRank(phase: string): number {
  if (phase.length === 0) return 0;
  if (phase === 'queueComplete') return 1;
  if (phase === 'firstResponse') return 2;
  if (phase === 'complete') return 3;
  return -1;
}