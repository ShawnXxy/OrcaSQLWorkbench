import { QueryExecutionState, QueryMessage, QueryMessageKind, ResultSetState,
  RunResultState, StatementResultState } from '../model/QueryExecution';

export { QueryMessageKind } from '../model/QueryExecution';

export class QueryMessageRow {
  key: string = '';
  message: QueryMessage = new QueryMessage();
}

export function buildQueryMessages(runs: RunResultState[]): QueryMessage[] {
  const messages: QueryMessage[] = [];
  for (const run of runs) {
    const statements: QueryMessage[] = [];
    for (const statement of run.statements) {
      const message = statementMessage(run, statement);
      statements.push(message);
      messages.push(message);
    }
    messages.push(runMessage(run, statements));
  }
  return messages;
}

export function buildQueryMessageRows(runs: RunResultState[]): QueryMessageRow[] {
  const rows: QueryMessageRow[] = [];
  for (const message of buildQueryMessages(runs)) {
    const row = new QueryMessageRow();
    row.key = queryMessageRenderKey(message);
    row.message = message;
    rows.push(row);
  }
  return rows;
}

export function queryMessageRenderKey(message: QueryMessage): string {
  return message.id + ':state=' + message.state +
    ':results=' + message.resultSetCount +
    ':rows=' + message.rowCount +
    ':known=' + message.rowCountKnown +
    ':loaded=' + message.loadedRowCount +
    ':affected=' + message.affectedRows +
    ':insert=' + message.lastInsertId.toString() +
    ':warnings=' + message.warningCount +
    ':execution=' + message.executionTimeMs +
    ':timing=' + message.timingPhase + ',' + message.queueTimeMs + ',' +
      message.firstResponseTimeMs + ',' + message.fetchTimeMs + ',' + message.totalTimeMs +
    ':error=' + message.errorKind + ',' + message.errorCode + ',' +
      message.errorSqlState + ',' + message.errorMessage +
    ':truncated=' + message.truncated + ',' + message.truncationReason;
}

export function failureMessageForAttention(messages: QueryMessage[],
  acknowledgedRunId: string): QueryMessage | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const interruptedRun = message.kind === QueryMessageKind.Run &&
      message.state === QueryExecutionState.Interrupted;
    const failedStatement = message.kind === QueryMessageKind.Statement &&
      messageIsFailure(message);
    if (!interruptedRun && !failedStatement) continue;
    return message.runId === acknowledgedRunId ? null : message;
  }
  return null;
}

function statementMessage(run: RunResultState, statement: StatementResultState): QueryMessage {
  const message = new QueryMessage();
  message.id = 'statement:' + statement.statementId;
  message.kind = QueryMessageKind.Statement;
  message.runId = run.runId;
  message.statementId = statement.statementId;
  message.ordinal = statement.ordinal;
  message.timestampMs = statement.startedAtMs;
  message.documentVersion = statement.documentVersion;
  message.sourceFrom = statement.sourceFrom;
  message.sourceTo = statement.sourceTo;
  message.startLine = statement.startLine;
  message.endLine = statement.endLine;
  message.state = statement.state;
  message.statementCount = 1;
  message.executionTimeMs = statement.executionTimeMs;
  message.timingPhase = statement.timingPhase;
  message.queueTimeMs = statement.queueTimeMs;
  message.firstResponseTimeMs = statement.firstResponseTimeMs;
  message.fetchTimeMs = statement.fetchTimeMs;
  message.totalTimeMs = statement.totalTimeMs;
  message.errorKind = statement.errorKind;
  message.errorCode = statement.errorCode;
  message.errorSqlState = statement.errorSqlState;
  message.errorMessage = statement.errorMessage;
  applyStatementTotals(message, statement);
  return message;
}

function runMessage(run: RunResultState, statements: QueryMessage[]): QueryMessage {
  const message = new QueryMessage();
  message.id = 'run:' + run.runId;
  message.kind = QueryMessageKind.Run;
  message.runId = run.runId;
  message.timestampMs = run.startedAtMs;
  message.state = run.state;
  message.statementCount = run.statements.length;
  if (run.statements.length > 0) {
    const first = run.statements[0];
    const last = run.statements[run.statements.length - 1];
    message.documentVersion = first.documentVersion;
    message.sourceFrom = first.sourceFrom;
    message.sourceTo = last.sourceTo;
    message.startLine = first.startLine;
    message.endLine = last.endLine;
  }
  for (const statement of statements) {
    if (messageIsFailure(statement)) {
      message.failureCount++;
    }
    message.executionTimeMs += statement.executionTimeMs;
    if (statement.timingPhase.length > 0) message.timingPhase = 'aggregate';
    message.queueTimeMs += statement.queueTimeMs;
    message.firstResponseTimeMs += statement.firstResponseTimeMs;
    message.fetchTimeMs += statement.fetchTimeMs;
    message.totalTimeMs += statement.totalTimeMs;
    message.resultSetCount += statement.resultSetCount;
    message.rowCount += statement.rowCount;
    message.rowCountKnown = message.rowCountKnown && statement.rowCountKnown;
    message.loadedRowCount += statement.loadedRowCount;
    message.affectedRows += statement.affectedRows;
    if (statement.lastInsertId !== 0n) message.lastInsertId = statement.lastInsertId;
    message.warningCount += statement.warningCount;
    if (statement.truncated) {
      message.truncated = true;
      if (message.truncationReason.length === 0) message.truncationReason = statement.truncationReason;
    }
    if (message.errorMessage.length === 0 && statement.errorMessage.length > 0) {
      message.errorKind = statement.errorKind;
      message.errorCode = statement.errorCode;
      message.errorSqlState = statement.errorSqlState;
      message.errorMessage = statement.errorMessage;
    }
  }
  return message;
}

function applyStatementTotals(message: QueryMessage, statement: StatementResultState): void {
  message.resultSetCount = Math.max(statement.resultSetCount, statement.results.length);
  message.rowCount = statement.rowCount;
  message.rowCountKnown = statement.rowCountKnown;
  message.loadedRowCount = statement.loadedRowCount;
  message.affectedRows = statement.affectedRows;
  message.lastInsertId = statement.lastInsertId;
  message.warningCount = statement.warningCount;
  message.truncated = statement.truncated;
  message.truncationReason = statement.truncationReason;
  let liveRows = 0;
  let liveLoaded = 0;
  let liveAffected = 0;
  let liveWarnings = 0;
  for (const result of statement.results) {
    liveRows += result.rowCount;
    if (!result.rowCountKnown) message.rowCountKnown = false;
    liveLoaded += Math.max(result.loadedRowCount, result.rows.length);
    liveAffected += result.affectedRows;
    liveWarnings += result.warningCount;
    if (result.lastInsertId !== 0n) message.lastInsertId = result.lastInsertId;
    if (result.truncated) {
      message.truncated = true;
      if (message.truncationReason.length === 0) message.truncationReason = result.truncationReason;
    }
  }
  message.rowCount = Math.max(message.rowCount, liveRows);
  message.loadedRowCount = Math.max(message.loadedRowCount, liveLoaded);
  message.affectedRows = Math.max(message.affectedRows, liveAffected);
  message.warningCount = Math.max(message.warningCount, liveWarnings);
}

function messageIsFailure(message: QueryMessage): boolean {
  return message.state === QueryExecutionState.Failed ||
    message.state === QueryExecutionState.Cancelled ||
    message.state === QueryExecutionState.TimedOut ||
    message.state === QueryExecutionState.UnknownOutcome;
}