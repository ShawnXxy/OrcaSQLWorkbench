import { MysqlPacket, MysqlPacketSource } from '../protocol/PacketChannel';
import { PacketReader } from '../protocol/PacketReader';
import { PacketWriter } from '../protocol/PacketWriter';
import { Command, PacketType, Capabilities, StatusFlags } from '../protocol/Constants';
import { QueryResult, ColumnDef, SqlValue } from '../../core/model/QueryResult';
import { DatabaseSessionStatus, QueryExecutionSummary, QueryOptions, QueryResultMeta,
  QueryResultSink, QueryResultSummary, QueryRowChunk } from '../../core/model/QueryStream';
import { OrcaSqlError, OrcaSqlErrorKind } from '../../core/model/OrcaSqlError';
import { parseEof, parseOk, parseErr } from './ResultPackets';
import { parseColumnDef } from './ColumnDefinition';
import { mapTextValue } from '../value/TypeMapper';
import { Logger } from '../../core/diagnostics/Logger';
import { LogTag } from '../../core/diagnostics/LogSink';

/** Build a COM_QUERY command packet for a text SQL statement. */
export function buildComQuery(sql: string): Uint8Array {
  const writer = new PacketWriter();
  writer.writeUInt8(Command.QUERY);
  writer.writeString(sql);
  return writer.toUint8Array();
}

/** Parse a complete COM_QUERY response and emit each result through an awaited sink. */
export async function parseQueryStream(source: MysqlPacketSource, capabilities: number,
  options: QueryOptions, sink: QueryResultSink): Promise<QueryExecutionSummary> {
  validateOptions(options);
  const started = Date.now();
  const execution = new QueryExecutionSummary();
  let first = await source.readPacket();
  let resultIndex = 0;
  let hasMoreResults = true;

  while (hasMoreResults) {
    if (execution.resultSetCount >= options.maxResultSets) {
      throw OrcaSqlError.protocol('Result-set count exceeds configured limit ' + options.maxResultSets);
    }
    const result = await parseOneResult(source, first, capabilities, options, sink, resultIndex);
    execution.resultSetCount += 1;
    execution.rowCount += result.rowCount;
    execution.loadedRowCount += result.loadedRowCount;
    execution.loadedBytes += result.loadedBytes;
    execution.status = result.status.clone();
    hasMoreResults = (result.statusFlags & StatusFlags.MORE_RESULTS_EXISTS) !== 0;
    resultIndex += 1;
    if (hasMoreResults) {
      if (execution.resultSetCount >= options.maxResultSets) {
        throw OrcaSqlError.protocol('Result-set count exceeds configured limit ' + options.maxResultSets);
      }
      first = await source.readPacket();
    }
  }

  execution.executionTimeMs = Date.now() - started;
  return execution;
}

/** Buffered compatibility parser used by metadata and existing callers. */
export async function parseResultSet(source: MysqlPacketSource, capabilities: number): Promise<QueryResult> {
  const collector = new BufferedResultCollector();
  const execution = await parseQueryStream(source, capabilities, new QueryOptions(), collector);
  return collector.result(execution);
}

class ParsedResult {
  statusFlags: number = 0;
  rowCount: number = 0;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  status: DatabaseSessionStatus = new DatabaseSessionStatus();
}

async function parseOneResult(source: MysqlPacketSource, first: MysqlPacket, capabilities: number,
  options: QueryOptions, sink: QueryResultSink, resultIndex: number): Promise<ParsedResult> {
  const firstByte = packetFirstByte(first);
  if (firstByte === PacketType.ERR) {
    throwServerError(first.payload, capabilities);
  }
  if (firstByte === PacketType.LOCAL_INFILE) {
    Logger.w(LogTag.Query, 'LOCAL INFILE requested by server — rejected (security)');
    throw new OrcaSqlError(OrcaSqlErrorKind.Protocol,
      'LOCAL INFILE requested by the server is rejected for security.');
  }
  if (firstByte === PacketType.OK) {
    return await emitOkResult(first, capabilities, sink, resultIndex);
  }
  return await emitRowResult(source, first, capabilities, options, sink, resultIndex);
}

async function emitOkResult(packet: MysqlPacket, capabilities: number, sink: QueryResultSink,
  resultIndex: number): Promise<ParsedResult> {
  const ok = parseOk(packet.payload, capabilities);
  const meta = new QueryResultMeta();
  meta.resultIndex = resultIndex;
  await sink.onResultStart(meta);

  const summary = new QueryResultSummary();
  summary.resultIndex = resultIndex;
  summary.affectedRows = Number(ok.affectedRows);
  summary.lastInsertId = ok.lastInsertId;
  summary.warningCount = ok.warnings;
  summary.status = statusFromFlags(ok.statusFlags);
  await sink.onResultEnd(summary);

  const parsed = new ParsedResult();
  parsed.statusFlags = ok.statusFlags;
  parsed.status = summary.status.clone();
  Logger.d(LogTag.Query, 'ok affectedRows=' + summary.affectedRows + ' warnings=' + summary.warningCount);
  return parsed;
}

async function emitRowResult(source: MysqlPacketSource, first: MysqlPacket, capabilities: number,
  options: QueryOptions, sink: QueryResultSink, resultIndex: number): Promise<ParsedResult> {
  const header = first.reader();
  const countValue = header.readLenEncInt();
  const columnCount = countValue === null ? 0 : Number(countValue);
  const columns: ColumnDef[] = [];
  for (let index = 0; index < columnCount; index += 1) {
    const columnPacket = await source.readPacket();
    if (packetFirstByte(columnPacket) === PacketType.ERR) {
      throwServerError(columnPacket.payload, capabilities);
    }
    columns.push(parseColumnDef(columnPacket.payload));
  }

  const deprecateEof = (capabilities & Capabilities.DEPRECATE_EOF) !== 0;
  if (!deprecateEof) {
    const columnTerminator = await source.readPacket();
    if (packetFirstByte(columnTerminator) === PacketType.ERR) {
      throwServerError(columnTerminator.payload, capabilities);
    }
  }

  const meta = new QueryResultMeta();
  meta.resultIndex = resultIndex;
  meta.columns = columns;
  meta.hasRows = true;
  await sink.onResultStart(meta);
  Logger.d(LogTag.Query, 'result-set index=' + resultIndex + ' cols=' + columnCount);

  let chunkRows: SqlValue[][] = [];
  let chunkBytes = 0;
  let emittedRows = 0;
  let loadedBytes = 0;
  let totalRows = 0;
  let truncationReason = '';
  let drainedBytes = 0;

  while (true) {
    const rowPacket = await source.readPacket();
    const rowFirstByte = packetFirstByte(rowPacket);
    if (rowFirstByte === PacketType.ERR) {
      throwServerError(rowPacket.payload, capabilities);
    }
    if (isResultTerminator(rowPacket)) {
      if (chunkRows.length > 0) {
        await emitChunk(sink, resultIndex, emittedRows - chunkRows.length, chunkBytes, chunkRows);
      }
      return await finishRowResult(rowPacket, capabilities, sink, resultIndex,
        totalRows, emittedRows, loadedBytes, truncationReason);
    }

    totalRows += 1;
    if (truncationReason.length > 0) {
      drainedBytes += rowPacket.payload.length;
      ensureDrainBudget(drainedBytes, options.maxDrainBytes);
      continue;
    }

    if (options.maxRows > 0 && emittedRows >= options.maxRows) {
      truncationReason = 'rowLimit';
      drainedBytes += rowPacket.payload.length;
      ensureDrainBudget(drainedBytes, options.maxDrainBytes);
      continue;
    }

    const row = parseTextRow(rowPacket.payload, columns);
    const rowBytes = estimateRowBytes(row);
    if (loadedBytes + rowBytes > options.maxResultBytes) {
      truncationReason = 'resultBytes';
      drainedBytes += rowPacket.payload.length;
      ensureDrainBudget(drainedBytes, options.maxDrainBytes);
      continue;
    }

    if (chunkRows.length > 0 &&
      (chunkRows.length >= options.maxChunkRows || chunkBytes + rowPacket.payload.length > options.maxChunkBytes)) {
      await emitChunk(sink, resultIndex, emittedRows - chunkRows.length, chunkBytes, chunkRows);
      chunkRows = [];
      chunkBytes = 0;
    }
    chunkRows.push(row);
    chunkBytes += rowPacket.payload.length;
    emittedRows += 1;
    loadedBytes += rowBytes;
  }
}

async function finishRowResult(terminator: MysqlPacket, capabilities: number, sink: QueryResultSink,
  resultIndex: number, totalRows: number, emittedRows: number, loadedBytes: number,
  truncationReason: string): Promise<ParsedResult> {
  let statusFlags = 0;
  let warnings = 0;
  if ((capabilities & Capabilities.DEPRECATE_EOF) !== 0) {
    const ok = parseOk(terminator.payload, capabilities);
    statusFlags = ok.statusFlags;
    warnings = ok.warnings;
  } else {
    const eof = parseEof(terminator.payload);
    statusFlags = eof.statusFlags;
    warnings = eof.warnings;
  }

  const summary = new QueryResultSummary();
  summary.resultIndex = resultIndex;
  summary.rowCount = totalRows;
  summary.loadedRowCount = emittedRows;
  summary.loadedBytes = loadedBytes;
  summary.warningCount = warnings;
  summary.truncated = truncationReason.length > 0;
  summary.truncationReason = truncationReason;
  summary.status = statusFromFlags(statusFlags);
  await sink.onResultEnd(summary);

  const parsed = new ParsedResult();
  parsed.statusFlags = statusFlags;
  parsed.rowCount = totalRows;
  parsed.loadedRowCount = emittedRows;
  parsed.loadedBytes = loadedBytes;
  parsed.status = summary.status.clone();
  return parsed;
}

async function emitChunk(sink: QueryResultSink, resultIndex: number, rowOffset: number,
  encodedBytes: number, rows: SqlValue[][]): Promise<void> {
  const chunk = new QueryRowChunk();
  chunk.resultIndex = resultIndex;
  chunk.rowOffset = rowOffset;
  chunk.encodedBytes = encodedBytes;
  chunk.rows = rows;
  await sink.onRows(chunk);
}

class BufferedResultCollector implements QueryResultSink {
  private results: QueryResult[] = [];

  async onResultStart(meta: QueryResultMeta): Promise<void> {
    const result = new QueryResult();
    result.columns = meta.columns;
    this.results.push(result);
    await Promise.resolve();
  }

  async onRows(chunk: QueryRowChunk): Promise<void> {
    const result = this.results[chunk.resultIndex];
    for (const row of chunk.rows) {
      result.rows.push(row);
    }
    await Promise.resolve();
  }

  async onResultEnd(summary: QueryResultSummary): Promise<void> {
    const result = this.results[summary.resultIndex];
    result.affectedRows = summary.affectedRows;
    result.lastInsertId = summary.lastInsertId;
    result.warningCount = summary.warningCount;
    result.loadedBytes = summary.loadedBytes;
    result.autocommit = summary.status.autocommit;
    result.inTransaction = summary.status.inTransaction;
    result.truncated = summary.truncated;
    result.truncationReason = summary.truncationReason;
    await Promise.resolve();
  }

  result(execution: QueryExecutionSummary): QueryResult {
    if (this.results.length === 0) {
      this.results.push(new QueryResult());
    }
    const primary = this.results[0];
    primary.executionTimeMs = execution.executionTimeMs;
    primary.autocommit = execution.status.autocommit;
    primary.inTransaction = execution.status.inTransaction;
    if (this.results.length > 1) {
      primary.additionalResults = this.results.slice(1);
    }
    return primary;
  }
}

function parseTextRow(payload: Uint8Array, columns: ColumnDef[]): SqlValue[] {
  const r = new PacketReader(payload);
  const row: SqlValue[] = [];
  for (let i = 0; i < columns.length; i++) {
    const raw = r.readLenEncBytes(); // null for the 0xfb NULL sentinel
    row.push(mapTextValue(columns[i], raw));
  }
  return row;
}

function statusFromFlags(statusFlags: number): DatabaseSessionStatus {
  const status = new DatabaseSessionStatus();
  status.autocommit = (statusFlags & StatusFlags.AUTOCOMMIT) !== 0;
  status.inTransaction = (statusFlags & StatusFlags.IN_TRANS) !== 0;
  return status;
}

function isResultTerminator(packet: MysqlPacket): boolean {
  return packetFirstByte(packet) === PacketType.EOF && packet.payload.length < 9;
}

function packetFirstByte(packet: MysqlPacket): number {
  return packet.payload.length > 0 ? packet.payload[0] : -1;
}

function throwServerError(payload: Uint8Array, capabilities: number): never {
  const error = parseErr(payload, capabilities);
  throw OrcaSqlError.server(error.message, error.code, error.sqlState);
}

function validateOptions(options: QueryOptions): void {
  if (options.maxRows < 0 || Math.floor(options.maxRows) !== options.maxRows) {
    throw OrcaSqlError.validation('maxRows must be a non-negative integer');
  }
  if (options.maxChunkRows < 1 || Math.floor(options.maxChunkRows) !== options.maxChunkRows) {
    throw OrcaSqlError.validation('maxChunkRows must be a positive integer');
  }
  if (options.maxChunkBytes < 1 || Math.floor(options.maxChunkBytes) !== options.maxChunkBytes) {
    throw OrcaSqlError.validation('maxChunkBytes must be a positive integer');
  }
  if (options.maxResultBytes < 1 || Math.floor(options.maxResultBytes) !== options.maxResultBytes) {
    throw OrcaSqlError.validation('maxResultBytes must be a positive integer');
  }
  if (options.maxResultSets < 1 || Math.floor(options.maxResultSets) !== options.maxResultSets) {
    throw OrcaSqlError.validation('maxResultSets must be a positive integer');
  }
  if (options.maxDrainBytes < 1 || Math.floor(options.maxDrainBytes) !== options.maxDrainBytes) {
    throw OrcaSqlError.validation('maxDrainBytes must be a positive integer');
  }
}

function estimateRowBytes(row: SqlValue[]): number {
  let bytes = 0;
  for (const value of row) {
    if (value === null) {
      bytes += 1;
    } else if (typeof value === 'string') {
      bytes += value.length * 2;
    } else if (typeof value === 'number') {
      bytes += 8;
    } else if (typeof value === 'bigint') {
      bytes += value.toString().length * 2;
    } else {
      bytes += value.length;
    }
  }
  return bytes;
}

function ensureDrainBudget(drainedBytes: number, maxDrainBytes: number): void {
  if (drainedBytes > maxDrainBytes) {
    throw OrcaSqlError.protocol('Truncated result exceeded synchronization drain budget');
  }
}
