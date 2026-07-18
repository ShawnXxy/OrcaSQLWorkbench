import { PacketChannel } from '../protocol/PacketChannel';
import { PacketReader } from '../protocol/PacketReader';
import { PacketWriter } from '../protocol/PacketWriter';
import { Command, PacketType, Capabilities } from '../protocol/Constants';
import { QueryResult, ColumnDef, SqlValue } from '../../core/model/QueryResult';
import { OrcaSqlError, OrcaSqlErrorKind } from '../../core/model/OrcaSqlError';
import { parseOk, parseErr } from './ResultPackets';
import { parseColumnDef } from './ColumnDefinition';
import { mapTextValue } from '../value/TypeMapper';
import { Logger } from '../../core/diagnostics/Logger';
import { LogTag } from '../../core/diagnostics/LogSink';

/** Build a COM_QUERY command packet for a text SQL statement. */
export function buildComQuery(sql: string): Uint8Array {
  const w = new PacketWriter();
  w.writeUInt8(Command.QUERY);
  w.writeString(sql);
  return w.toUint8Array();
}

/**
 * Parse a COM_QUERY response: OK (no result set) | ERR | LOCAL INFILE (rejected) |
 * column-count → N column definitions → text rows → EOF/OK terminator.
 */
export async function parseResultSet(channel: PacketChannel, capabilities: number): Promise<QueryResult> {
  const result = new QueryResult();
  const first = await channel.readPacket();
  const fb = first.payload.length > 0 ? first.payload[0] : -1;

  if (fb === PacketType.OK) {
    const ok = parseOk(first.payload, capabilities);
    result.affectedRows = Number(ok.affectedRows);
    result.lastInsertId = ok.lastInsertId;
    result.warningCount = ok.warnings;
    Logger.d(LogTag.Query, 'ok affectedRows=' + result.affectedRows + ' warnings=' + result.warningCount);
    return result;
  }
  if (fb === PacketType.ERR) {
    const err = parseErr(first.payload, capabilities);
    throw OrcaSqlError.server(err.message, err.code, err.sqlState);
  }
  if (fb === PacketType.LOCAL_INFILE) {
    Logger.w(LogTag.Query, 'LOCAL INFILE requested by server — rejected (security)');
    throw new OrcaSqlError(OrcaSqlErrorKind.Server,
      'LOCAL INFILE requested by the server is rejected for security.');
  }

  // Result set: first packet is the length-encoded column count.
  const head = first.reader();
  const cntVal = head.readLenEncInt();
  const columnCount = cntVal === null ? 0 : Number(cntVal);
  Logger.d(LogTag.Query, 'result-set cols=' + columnCount);
  const deprecateEof = (capabilities & Capabilities.DEPRECATE_EOF) !== 0;

  const columns: ColumnDef[] = [];
  for (let i = 0; i < columnCount; i++) {
    const colPkt = await channel.readPacket();
    columns.push(parseColumnDef(colPkt.payload));
  }
  result.columns = columns;

  if (!deprecateEof) {
    await channel.readPacket(); // EOF terminating the column definitions
  }

  const rows: SqlValue[][] = [];
  let more = true;
  while (more) {
    const rowPkt = await channel.readPacket();
    const rb = rowPkt.payload.length > 0 ? rowPkt.payload[0] : -1;
    if (rb === PacketType.ERR) {
      const err = parseErr(rowPkt.payload, capabilities);
      throw OrcaSqlError.server(err.message, err.code, err.sqlState);
    }
    if (rb === 0xfe && rowPkt.payload.length < 9) {
      // EOF packet (or DEPRECATE_EOF OK) — end of the result set.
      more = false;
    } else {
      rows.push(parseTextRow(rowPkt.payload, columns));
    }
  }
  result.rows = rows;
  return result;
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
