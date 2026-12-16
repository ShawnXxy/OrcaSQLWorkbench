import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { ExecutionSummaryPayload, ResultEndPayload, ResultStartPayload,
  StatementProgressPayload } from '../model/QueryExecution';

const EVENT_VERSION: number = 1;
const MAX_COLUMNS: number = 4096;
const MAX_NAME_CHARS: number = 4096;

interface RawColumn {
  name: string;
  sourceSchema: string;
  sourceTable: string;
  nativeTypeId: string;
  nativeTypeName: string;
  valueKind: string;
  nullable: boolean;
  table?: string;
  type?: number;
  charset?: number;
  columnLength?: number;
  flags?: number;
  decimals?: number;
}

interface RawResultStart {
  version: number;
  hasRows: boolean;
  columns: RawColumn[];
}

interface RawResultEnd {
  version: number;
  rowCount: number;
  rowCountKnown?: boolean;
  loadedRowCount: number;
  loadedBytes: number;
  affectedRows: number;
  lastInsertId: string;
  warningCount: number;
  truncated: boolean;
  truncationReason: string;
  statusKnown?: boolean;
  autocommit: boolean;
  inTransaction: boolean;
}

interface RawExecutionSummary {
  version: number;
  resultSetCount: number;
  rowCount: number;
  rowCountKnown?: boolean;
  loadedRowCount: number;
  loadedBytes: number;
  executionTimeMs: number;
}

export function decodeResultStart(json: string): ResultStartPayload {
  let raw: RawResultStart;
  try {
    raw = JSON.parse(json) as RawResultStart;
  } catch (error) {
    throw new Error('Invalid result-start JSON.');
  }
  if (raw === null || raw.version !== EVENT_VERSION || typeof raw.hasRows !== 'boolean' ||
    !Array.isArray(raw.columns) || raw.columns.length > MAX_COLUMNS) {
    throw new Error('Invalid result-start payload.');
  }
  const payload = new ResultStartPayload();
  payload.hasRows = raw.hasRows;
  for (const rawColumn of raw.columns) {
    payload.columns.push(decodeColumn(rawColumn));
  }
  if (payload.hasRows && payload.columns.length === 0) {
    throw new Error('A row result must include columns.');
  }
  return payload;
}

export function decodeResultEnd(json: string): ResultEndPayload {
  let raw: RawResultEnd;
  try {
    raw = JSON.parse(json) as RawResultEnd;
  } catch (error) {
    throw new Error('Invalid result-end JSON.');
  }
  if (raw === null || raw.version !== EVENT_VERSION || !nonNegativeInteger(raw.rowCount) ||
    !nonNegativeInteger(raw.loadedRowCount) || raw.loadedRowCount > raw.rowCount ||
    !nonNegativeInteger(raw.loadedBytes) || !nonNegativeInteger(raw.affectedRows) ||
    !nonNegativeInteger(raw.warningCount) || typeof raw.lastInsertId !== 'string' ||
    typeof raw.truncated !== 'boolean' || typeof raw.truncationReason !== 'string' ||
    raw.truncationReason.length > 128 || typeof raw.autocommit !== 'boolean' ||
    typeof raw.inTransaction !== 'boolean' ||
    (raw.rowCountKnown !== undefined && typeof raw.rowCountKnown !== 'boolean') ||
    (raw.statusKnown !== undefined && typeof raw.statusKnown !== 'boolean')) {
    throw new Error('Invalid result-end payload.');
  }
  const payload = new ResultEndPayload();
  payload.rowCount = raw.rowCount;
  payload.rowCountKnown = raw.rowCountKnown !== false;
  payload.loadedRowCount = raw.loadedRowCount;
  payload.loadedBytes = raw.loadedBytes;
  payload.affectedRows = raw.affectedRows;
  payload.lastInsertId = ResultCodec.decodeInt64(raw.lastInsertId);
  if (payload.lastInsertId < 0n) throw new Error('Insert id must not be negative.');
  payload.warningCount = raw.warningCount;
  payload.truncated = raw.truncated;
  payload.truncationReason = raw.truncationReason;
  payload.statusKnown = raw.statusKnown !== false;
  payload.autocommit = raw.autocommit;
  payload.inTransaction = raw.inTransaction;
  return payload;
}

export function decodeExecutionSummary(json: string): ExecutionSummaryPayload {
  let raw: RawExecutionSummary;
  try {
    raw = JSON.parse(json) as RawExecutionSummary;
  } catch (error) {
    throw new Error('Invalid execution-summary JSON.');
  }
  if (raw === null || raw.version !== EVENT_VERSION || !nonNegativeInteger(raw.resultSetCount) ||
    !nonNegativeInteger(raw.rowCount) || !nonNegativeInteger(raw.loadedRowCount) ||
    raw.loadedRowCount > raw.rowCount || !nonNegativeInteger(raw.loadedBytes) ||
    !nonNegativeInteger(raw.executionTimeMs) ||
    (raw.rowCountKnown !== undefined && typeof raw.rowCountKnown !== 'boolean')) {
    throw new Error('Invalid execution-summary payload.');
  }
  const payload = new ExecutionSummaryPayload();
  payload.resultSetCount = raw.resultSetCount;
  payload.rowCount = raw.rowCount;
  payload.rowCountKnown = raw.rowCountKnown !== false;
  payload.loadedRowCount = raw.loadedRowCount;
  payload.loadedBytes = raw.loadedBytes;
  payload.executionTimeMs = raw.executionTimeMs;
  return payload;
}

function decodeColumn(raw: RawColumn): ColumnDef {
  if (raw === null || !validText(raw.name) || !validText(raw.sourceSchema, true) ||
    !validText(raw.sourceTable, true) || !validText(raw.nativeTypeId, true) ||
    !validText(raw.nativeTypeName, true) || !validText(raw.valueKind) ||
    (raw.table !== undefined && !validText(raw.table, true)) ||
    typeof raw.nullable !== 'boolean' ||
    (raw.type !== undefined && !nonNegativeInteger(raw.type)) ||
    (raw.charset !== undefined && !nonNegativeInteger(raw.charset)) ||
    (raw.columnLength !== undefined && !nonNegativeInteger(raw.columnLength)) ||
    (raw.flags !== undefined && !nonNegativeInteger(raw.flags)) ||
    (raw.decimals !== undefined && !nonNegativeInteger(raw.decimals))) {
    throw new Error('Invalid result column.');
  }
  const column = new ColumnDef();
  column.name = raw.name;
  column.sourceSchema = raw.sourceSchema;
  column.sourceTable = raw.sourceTable;
  column.nativeTypeId = raw.nativeTypeId;
  column.nativeTypeName = raw.nativeTypeName;
  column.valueKind = valueKindFromString(raw.valueKind);
  column.nullable = raw.nullable;
  column.table = raw.table !== undefined ? raw.table : raw.sourceTable;
  column.type = raw.type !== undefined ? raw.type : 0;
  column.charset = raw.charset !== undefined ? raw.charset : 0;
  column.columnLength = raw.columnLength !== undefined ? raw.columnLength : 0;
  column.flags = raw.flags !== undefined ? raw.flags : 0;
  column.decimals = raw.decimals !== undefined ? raw.decimals : 0;
  return column;
}

function valueKindFromString(value: string): DbValueKind {
  switch (value) {
    case 'boolean': return DbValueKind.Boolean;
    case 'integer': return DbValueKind.Integer;
    case 'big_integer': return DbValueKind.BigInteger;
    case 'decimal': return DbValueKind.Decimal;
    case 'floating_point': return DbValueKind.FloatingPoint;
    case 'text': return DbValueKind.Text;
    case 'binary': return DbValueKind.Binary;
    case 'date': return DbValueKind.Date;
    case 'time': return DbValueKind.Time;
    case 'date_time': return DbValueKind.DateTime;
    case 'json': return DbValueKind.Json;
    case 'uuid': return DbValueKind.Uuid;
    case 'array': return DbValueKind.Array;
    case 'unknown': return DbValueKind.Unknown;
    default: throw new Error('Unknown result value kind: ' + value);
  }
}

function nonNegativeInteger(value: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validText(value: string, emptyAllowed: boolean = false): boolean {
  return typeof value === 'string' && value.length <= MAX_NAME_CHARS && (emptyAllowed || value.length > 0);
}

interface RawStatementProgress {
  version: number;
  kind: string;
  phase?: string;
  queueTimeMs?: number;
  firstResponseTimeMs?: number;
  fetchTimeMs?: number;
  totalTimeMs?: number;
}

export function decodeStatementProgress(json: string): StatementProgressPayload {
  let raw: RawStatementProgress;
  try {
    raw = JSON.parse(json) as RawStatementProgress;
  } catch (error) {
    throw new Error('Invalid statement-progress JSON.');
  }
  if (raw === null || raw.version !== EVENT_VERSION ||
    (raw.kind !== 'timeoutRequested' && raw.kind !== 'timeoutCancelFailed' && raw.kind !== 'timing')) {
    throw new Error('Invalid statement-progress payload.');
  }
  const payload = new StatementProgressPayload();
  payload.kind = raw.kind;
  if (raw.kind === 'timing') {
    if (typeof raw.phase !== 'string' || typeof raw.queueTimeMs !== 'number' ||
      typeof raw.firstResponseTimeMs !== 'number' || typeof raw.fetchTimeMs !== 'number' ||
      typeof raw.totalTimeMs !== 'number') {
      throw new Error('Invalid statement timing progress.');
    }
    const queueTimeMs = raw.queueTimeMs;
    const firstResponseTimeMs = raw.firstResponseTimeMs;
    const fetchTimeMs = raw.fetchTimeMs;
    const totalTimeMs = raw.totalTimeMs;
    if ((raw.phase !== 'queueComplete' && raw.phase !== 'firstResponse' && raw.phase !== 'complete') ||
      !nonNegativeInteger(queueTimeMs) || !nonNegativeInteger(firstResponseTimeMs) ||
      !nonNegativeInteger(fetchTimeMs) || !nonNegativeInteger(totalTimeMs) ||
      totalTimeMs !== queueTimeMs + firstResponseTimeMs + fetchTimeMs ||
      (raw.phase === 'queueComplete' &&
        (firstResponseTimeMs !== 0 || fetchTimeMs !== 0)) ||
      (raw.phase === 'firstResponse' && fetchTimeMs !== 0)) {
      throw new Error('Invalid statement timing progress.');
    }
    payload.phase = raw.phase;
    payload.queueTimeMs = queueTimeMs;
    payload.firstResponseTimeMs = firstResponseTimeMs;
    payload.fetchTimeMs = fetchTimeMs;
    payload.totalTimeMs = totalTimeMs;
  }
  return payload;
}