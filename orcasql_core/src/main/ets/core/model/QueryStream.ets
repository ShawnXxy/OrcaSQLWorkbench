import { ColumnDef, SqlValue } from './QueryResult';

export class DatabaseSessionStatus {
  autocommit: boolean = true;
  inTransaction: boolean = false;

  clone(): DatabaseSessionStatus {
    const status = new DatabaseSessionStatus();
    status.autocommit = this.autocommit;
    status.inTransaction = this.inTransaction;
    return status;
  }
}

export class QueryOptions {
  maxRows: number = 0;
  maxChunkRows: number = 200;
  maxChunkBytes: number = 256 * 1024;
  maxResultBytes: number = 32 * 1024 * 1024;
  maxResultSets: number = 64;
  maxDrainBytes: number = 32 * 1024 * 1024;
}

export class QueryResultMeta {
  resultIndex: number = 0;
  columns: ColumnDef[] = [];
  hasRows: boolean = false;
}

export class QueryRowChunk {
  resultIndex: number = 0;
  rowOffset: number = 0;
  encodedBytes: number = 0;
  rows: SqlValue[][] = [];
}

export class QueryResultSummary {
  resultIndex: number = 0;
  rowCount: number = 0;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  affectedRows: number = 0;
  lastInsertId: bigint = 0n;
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';
  status: DatabaseSessionStatus = new DatabaseSessionStatus();
}

export class QueryExecutionSummary {
  resultSetCount: number = 0;
  rowCount: number = 0;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  executionTimeMs: number = 0;
  status: DatabaseSessionStatus = new DatabaseSessionStatus();
}

export interface QueryResultSink {
  onResultStart(meta: QueryResultMeta): Promise<void>;
  onRows(chunk: QueryRowChunk): Promise<void>;
  onResultEnd(summary: QueryResultSummary): Promise<void>;
}