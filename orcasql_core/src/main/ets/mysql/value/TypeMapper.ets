import { ColumnType, Collation } from '../protocol/Constants';
import { ColumnDef, SqlValue } from '../../core/model/QueryResult';
import { utf8Decode } from '../protocol/Charsets';

/**
 * Map a text-protocol field value (raw bytes, or null) to a typed SqlValue.
 * Numbers → number, BIGINT → bigint, DECIMAL/dates → string (precision/TZ-safe),
 * binary/BLOB → Uint8Array, text → decoded string, NULL → null.
 */
export function mapTextValue(col: ColumnDef, raw: Uint8Array | null): SqlValue {
  if (raw === null) {
    return null;
  }
  const t = col.type;
  if (t === ColumnType.TINY || t === ColumnType.SHORT || t === ColumnType.LONG
    || t === ColumnType.INT24 || t === ColumnType.YEAR) {
    return Number(utf8Decode(raw));
  }
  if (t === ColumnType.LONGLONG) {
    return BigInt(utf8Decode(raw));
  }
  if (t === ColumnType.FLOAT || t === ColumnType.DOUBLE) {
    return Number(utf8Decode(raw));
  }
  if (t === ColumnType.DECIMAL || t === ColumnType.NEWDECIMAL) {
    return utf8Decode(raw);
  }
  if (t === ColumnType.DATE || t === ColumnType.DATETIME || t === ColumnType.TIMESTAMP
    || t === ColumnType.TIME || t === ColumnType.NEWDATE) {
    return utf8Decode(raw);
  }
  if (t === ColumnType.BIT) {
    return raw;
  }
  // CHAR/VARCHAR/TEXT/ENUM/SET/JSON/BLOB/GEOMETRY: bytes for the binary collation, else text.
  const isBinary = col.charset === Collation.BINARY;
  return isBinary ? raw : utf8Decode(raw);
}
