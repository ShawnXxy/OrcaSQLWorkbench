import { ColumnDef } from '@arkdb/mysql';
import type { CoreSqlValue as SqlValue } from '@arkdb/mysql';

export enum QueryExecutionState {
  Pending = 'pending',
  Running = 'running',
  Succeeded = 'succeeded',
  Failed = 'failed',
  Cancelled = 'cancelled',
  TimedOut = 'timedOut',
  UnknownOutcome = 'unknownOutcome',
  Interrupted = 'interrupted',
  Discarded = 'discarded',
  RetentionBlocked = 'retentionBlocked'
}

export class ResultSetState {
  runId: string = '';
  statementId: string = '';
  statementOrdinal: number = 0;
  resultSetId: string = '';
  resultIndex: number = 0;
  hasRows: boolean = false;
  columns: ColumnDef[] = [];
  rows: SqlValue[][] = [];
  state: QueryExecutionState = QueryExecutionState.Running;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  retainedBytes: number = 0;
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';
  released: boolean = false;
  discardPending: boolean = false;
  autocommit: boolean = true;
  inTransaction: boolean = false;
  statusKnown: boolean = true;
}

export class StatementResultState {
  statementId: string = '';
  ordinal: number = 0;
  documentVersion: number = 0;
  sourceFrom: number = 0;
  sourceTo: number = 0;
  startLine: number = 1;
  endLine: number = 1;
  startedAtMs: number = 0;
  state: QueryExecutionState = QueryExecutionState.Pending;
  results: ResultSetState[] = [];
  resultSetCount: number = 0;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';
  timingPhase: string = '';
  queueTimeMs: number = 0;
  firstResponseTimeMs: number = 0;
  fetchTimeMs: number = 0;
  totalTimeMs: number = 0;
  retainedBytes: number = 0;
  executionTimeMs: number = 0;
  errorKind: string = '';
  errorCode: number = 0;
  errorSqlState: string = '';
  errorMessage: string = '';
}

export class RunResultState {
  runId: string = '';
  startedAtMs: number = 0;
  state: QueryExecutionState = QueryExecutionState.Pending;
  pinned: boolean = false;
  statements: StatementResultState[] = [];
  retainedBytes: number = 0;
}

export enum QueryMessageKind {
  Statement = 'statement',
  Run = 'run'
}

export class QueryMessage {
  id: string = '';
  kind: QueryMessageKind = QueryMessageKind.Statement;
  runId: string = '';
  statementId: string = '';
  ordinal: number = 0;
  timestampMs: number = 0;
  documentVersion: number = 0;
  sourceFrom: number = 0;
  sourceTo: number = 0;
  startLine: number = 1;
  endLine: number = 1;
  state: QueryExecutionState = QueryExecutionState.Pending;
  statementCount: number = 0;
  failureCount: number = 0;
  resultSetCount: number = 0;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  executionTimeMs: number = 0;
  timingPhase: string = '';
  queueTimeMs: number = 0;
  firstResponseTimeMs: number = 0;
  fetchTimeMs: number = 0;
  totalTimeMs: number = 0;
  errorKind: string = '';
  errorCode: number = 0;
  errorSqlState: string = '';
  errorMessage: string = '';
  truncated: boolean = false;
  truncationReason: string = '';
}

export class ResultStartPayload {
  hasRows: boolean = false;
  columns: ColumnDef[] = [];
}

export class ResultEndPayload {
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';
  statusKnown: boolean = true;
  autocommit: boolean = true;
  inTransaction: boolean = false;
}

export class ExecutionSummaryPayload {
  resultSetCount: number = 0;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  executionTimeMs: number = 0;
}

export class ChunkRetentionDecision {
  accepted: boolean = false;
  requiredBytes: number = 0;
  availableBytes: number = 0;
  reason: string = '';
}

export class StatementProgressPayload {
  kind: string = '';
  phase: string = '';
  queueTimeMs: number = 0;
  firstResponseTimeMs: number = 0;
  fetchTimeMs: number = 0;
  totalTimeMs: number = 0;
}