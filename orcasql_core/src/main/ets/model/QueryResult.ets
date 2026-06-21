/**
 * A decoded cell value (text protocol). Binary/BLOB columns decode to Uint8Array,
 * BIGINT to bigint, DECIMAL/dates stay strings to preserve precision, NULL is null.
 */
export type SqlValue = string | number | bigint | Uint8Array | null;

/** Column metadata from a result set's column-definition packets. */
export class ColumnDef {
  name: string = '';
  table: string = '';
  type: number = 0;                // MySQL column type code
  charset: number = 0;             // collation id
  columnLength: number = 0;
  flags: number = 0;
  decimals: number = 0;
}

/** Outcome of a single statement. */
export class QueryResult {
  columns: ColumnDef[] = [];
  rows: SqlValue[][] = [];
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  executionTimeMs: number = 0;
}
