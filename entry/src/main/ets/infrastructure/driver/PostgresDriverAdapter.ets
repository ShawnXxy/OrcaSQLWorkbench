import {
  ArkDbError, ArkDbErrorKind, CancellationOutcome, CatalogInfo, ColumnDef, ColumnInfo,
  ConnectionConfig, ConnectionReuse, ConnectionState, CoreDatabaseSessionStatus,
  CoreQueryExecutionSummary, CoreQueryResultMeta, CoreQueryResultSummary, CoreQueryRowChunk,
  DatabaseContext, DatabaseContextPolicy, DatabaseSessionStatus, DbConnectionFeatures,
  DbObjectInfo, DbObjectKind, DbValueKind, DriverCapabilities, ForeignKeyColumnInfo,
  ForeignKeyInfo, IndexColumnInfo, IndexInfo, QueryCancellationResult, QueryExecutionSummary,
  QueryOptions, QueryResult, QueryResultMeta, QueryResultSummary, QueryRowChunk,
  QueryTruncation, SchemaInfo, ServerFamily, ServerInfo, SslMode, ContextChangeMode
} from '@arkdb/mysql';
import type {
  CoreDbExecutionController, CoreQueryResultSink, CoreSqlValue, DbConnection,
  DbConnectionHealth, DbContextController, DbDriverFactory, DbExecutionController,
  DbStreamingConnection, DbTransactionController, MetadataProvider, QueryResultSink,
  ServerMetricsProvider, SqlValue as MySqlValue
} from '@arkdb/mysql';
import {
  ArkDbError as PgArkDbError, ArkDbErrorKind as PgArkDbErrorKind,
  CancellationOutcome as PgCancellationOutcome,
  CatalogInfo as PgCatalogInfo, ColumnDef as PgColumnDef, ColumnInfo as PgColumnInfo,
  ConnectionReuse as PgConnectionReuse, ConnectionState as PgConnectionState,
  DatabaseContext as PgDatabaseContext, DatabaseSessionStatus as PgDatabaseSessionStatus,
  DbObjectInfo as PgDbObjectInfo, DbObjectKind as PgDbObjectKind,
  DbValueKind as PgDbValueKind, ForeignKeyInfo as PgForeignKeyInfo,
  IndexInfo as PgIndexInfo, PostgresConnection, PostgresConnectionConfig,
  PostgresConnectionOptions, PostgresDriverCapabilities, PostgresError,
  PostgresQueryResult, PostgresSslConfig, PostgresSslMode,
  QueryCancellationResult as PgQueryCancellationResult,
  QueryExecutionSummary as PgQueryExecutionSummary, QueryOptions as PgQueryOptions,
  QueryResultMeta as PgQueryResultMeta, QueryResultSummary as PgQueryResultSummary,
  QueryRowChunk as PgQueryRowChunk, QueryTruncation as PgQueryTruncation,
  SchemaInfo as PgSchemaInfo
} from '@arkdb/postgres';
import type {
  MetadataProvider as PgMetadataProvider,
  QueryResultSink as PgQueryResultSink,
  SqlValue as PgSqlValue
} from '@arkdb/postgres';

export type PostgresConnectionCreator =
  (options: PostgresConnectionOptions) => PostgresConnection;

export function mapSslModeToPostgres(mode: SslMode): PostgresSslMode {
  switch (mode) {
    case SslMode.DISABLED:
      return PostgresSslMode.DISABLED;
    case SslMode.REQUIRED:
      return PostgresSslMode.REQUIRED;
    case SslMode.VERIFY_CA:
      return PostgresSslMode.VERIFY_CA;
    case SslMode.VERIFY_IDENTITY:
      return PostgresSslMode.VERIFY_FULL;
    case SslMode.PREFERRED:
      throw ArkDbError.validation(
        'PostgreSQL does not support SSL mode "preferred". Choose Disabled, Required, Verify CA, or Verify Identity.');
    default:
      throw ArkDbError.validation('Unsupported PostgreSQL SSL mode: ' + String(mode));
  }
}

export function buildPostgresConfig(config: ConnectionConfig): PostgresConnectionConfig {
  const pgConfig = new PostgresConnectionConfig();
  pgConfig.host = config.host;
  pgConfig.port = config.port;
  pgConfig.user = config.user;
  if (config.defaultSchema !== undefined && config.defaultSchema.length > 0) {
    pgConfig.database = config.defaultSchema;
  }
  pgConfig.applicationName = 'OrcaSQL Workbench';
  pgConfig.connectTimeoutMs = config.connectTimeoutMs;
  const ssl = new PostgresSslConfig();
  ssl.mode = mapSslModeToPostgres(config.ssl.mode);
  ssl.caCertPath = config.ssl.caCertPath;
  ssl.clientCertPath = config.ssl.clientCertPath;
  ssl.clientKeyPath = config.ssl.clientKeyPath;
  ssl.tlsVersions = config.ssl.tlsVersions !== undefined ? config.ssl.tlsVersions.slice() : undefined;
  ssl.cipherSuites = config.ssl.cipherSuites;
  pgConfig.ssl = ssl;
  return pgConfig;
}

const postgresInterruptionClassifications: WeakMap<ArkDbError, boolean> =
  new WeakMap<ArkDbError, boolean>();

export function translatePostgresError(err: Object,
  interruptionClassifications: WeakMap<ArkDbError, boolean> = postgresInterruptionClassifications,
  isPgInterruption?: (error: PgArkDbError) => boolean): ArkDbError {
  if (err instanceof ArkDbError) {
    return err;
  }
  if (err instanceof PgArkDbError) {
    const kind = isTerminalPostgresServerError(err) ? ArkDbErrorKind.Protocol : mapPgErrorKind(err.kind);
    const code: number | string | undefined = err.code !== undefined ? err.code : err.nativeCode;
    const message = formatPgErrorMessage(err);
    const translated = new ArkDbError(kind, message, code, err.sqlState);
    if (isPgInterruption !== undefined) {
      interruptionClassifications.set(translated, isPgInterruption(err));
    }
    return translated;
  }
  if (err instanceof Error) {
    return ArkDbError.protocol(err.message.length > 0 ? err.message : 'PostgreSQL driver error.');
  }
  return ArkDbError.protocol(String(err));
}

function isTerminalPostgresServerError(err: PgArkDbError): boolean {
  return err.kind === PgArkDbErrorKind.Server && err instanceof PostgresError &&
    (err.severity === 'FATAL' || err.severity === 'PANIC' ||
      err.localizedSeverity === 'FATAL' || err.localizedSeverity === 'PANIC');
}

function formatPgErrorMessage(err: PgArkDbError): string {
  let message = err.message;
  if (err instanceof PostgresError) {
    if (err.detail !== undefined && err.detail.length > 0) {
      message = message + ' — ' + err.detail;
    }
    if (err.hint !== undefined && err.hint.length > 0) {
      message = message + ' (Hint: ' + err.hint + ')';
    }
  }
  return message;
}

function mapPgErrorKind(kind: PgArkDbErrorKind): ArkDbErrorKind {
  switch (kind) {
    case PgArkDbErrorKind.Network: return ArkDbErrorKind.Network;
    case PgArkDbErrorKind.Tls: return ArkDbErrorKind.Tls;
    case PgArkDbErrorKind.Auth: return ArkDbErrorKind.Auth;
    case PgArkDbErrorKind.Protocol: return ArkDbErrorKind.Protocol;
    case PgArkDbErrorKind.Server: return ArkDbErrorKind.Server;
    case PgArkDbErrorKind.Timeout: return ArkDbErrorKind.Timeout;
    case PgArkDbErrorKind.Cancelled: return ArkDbErrorKind.Cancelled;
    case PgArkDbErrorKind.Validation: return ArkDbErrorKind.Validation;
    case PgArkDbErrorKind.Unsupported: return ArkDbErrorKind.Unsupported;
    default: return ArkDbErrorKind.Protocol;
  }
}

function mapToPgErrorKind(kind: ArkDbErrorKind): PgArkDbErrorKind {
  switch (kind) {
    case ArkDbErrorKind.Network: return PgArkDbErrorKind.Network;
    case ArkDbErrorKind.Tls: return PgArkDbErrorKind.Tls;
    case ArkDbErrorKind.Auth: return PgArkDbErrorKind.Auth;
    case ArkDbErrorKind.Protocol: return PgArkDbErrorKind.Protocol;
    case ArkDbErrorKind.Server: return PgArkDbErrorKind.Server;
    case ArkDbErrorKind.Timeout: return PgArkDbErrorKind.Timeout;
    case ArkDbErrorKind.Cancelled: return PgArkDbErrorKind.Cancelled;
    case ArkDbErrorKind.Validation: return PgArkDbErrorKind.Validation;
    case ArkDbErrorKind.Unsupported: return PgArkDbErrorKind.Unsupported;
    default: return PgArkDbErrorKind.Protocol;
  }
}

function mapPgConnectionState(state: PgConnectionState): ConnectionState {
  switch (state) {
    case PgConnectionState.Idle: return ConnectionState.Idle;
    case PgConnectionState.Connecting: return ConnectionState.Connecting;
    case PgConnectionState.Authenticating: return ConnectionState.Authenticating;
    case PgConnectionState.Ready: return ConnectionState.Ready;
    case PgConnectionState.Querying: return ConnectionState.Querying;
    case PgConnectionState.Closed: return ConnectionState.Closed;
    case PgConnectionState.Error: return ConnectionState.Error;
    default: return ConnectionState.Error;
  }
}

function mapPgValueKind(kind: PgDbValueKind): DbValueKind {
  switch (kind) {
    case PgDbValueKind.Boolean: return DbValueKind.Boolean;
    case PgDbValueKind.Integer: return DbValueKind.Integer;
    case PgDbValueKind.BigInteger: return DbValueKind.BigInteger;
    case PgDbValueKind.Decimal: return DbValueKind.Decimal;
    case PgDbValueKind.FloatingPoint: return DbValueKind.FloatingPoint;
    case PgDbValueKind.Text: return DbValueKind.Text;
    case PgDbValueKind.Binary: return DbValueKind.Binary;
    case PgDbValueKind.Date: return DbValueKind.Date;
    case PgDbValueKind.Time: return DbValueKind.Time;
    case PgDbValueKind.DateTime: return DbValueKind.DateTime;
    case PgDbValueKind.Json: return DbValueKind.Json;
    case PgDbValueKind.Uuid: return DbValueKind.Uuid;
    case PgDbValueKind.Array: return DbValueKind.Array;
    default: return DbValueKind.Unknown;
  }
}

function mapPgColumnDef(column: PgColumnDef): ColumnDef {
  const mapped = new ColumnDef();
  mapped.name = column.name;
  mapped.sourceCatalog = column.sourceCatalog;
  mapped.sourceSchema = column.sourceSchema;
  mapped.sourceTable = column.sourceTable;
  mapped.nativeTypeId = column.nativeTypeId;
  mapped.nativeTypeName = column.nativeTypeName;
  mapped.valueKind = mapPgValueKind(column.valueKind);
  mapped.nullable = column.nullable;
  mapped.table = column.sourceTable;
  return mapped;
}

function mapPgSessionStatus(status: PgDatabaseSessionStatus): DatabaseSessionStatus {
  const mapped = new DatabaseSessionStatus();
  mapped.known = status.known;
  mapped.autocommit = status.autocommit;
  mapped.inTransaction = status.inTransaction;
  return mapped;
}

function mapPgCoreSessionStatus(status: PgDatabaseSessionStatus): CoreDatabaseSessionStatus {
  const mapped = new CoreDatabaseSessionStatus();
  mapped.known = status.known;
  mapped.autocommit = status.autocommit;
  mapped.inTransaction = status.inTransaction;
  return mapped;
}

function mapPgQueryOptions(options: QueryOptions): PgQueryOptions {
  const mapped = new PgQueryOptions();
  mapped.statementTimeoutMs = options.statementTimeoutMs;
  mapped.maxRows = options.maxRows;
  mapped.maxChunkRows = options.maxChunkRows;
  mapped.maxChunkBytes = options.maxChunkBytes;
  mapped.maxResultBytes = options.maxResultBytes;
  mapped.maxResultSets = options.maxResultSets;
  mapped.maxDrainBytes = options.maxDrainBytes;
  mapped.maxDrainTimeMs = options.maxDrainTimeMs;
  return mapped;
}

function mapPgContextToWorkbench(context: PgDatabaseContext): DatabaseContext {
  const mapped = new DatabaseContext();
  mapped.catalog = context.catalog;
  mapped.schema = context.schema;
  return mapped;
}

function mapPgObjectKindToPg(kind: DbObjectKind): PgDbObjectKind {
  switch (kind) {
    case DbObjectKind.Table: return PgDbObjectKind.Table;
    case DbObjectKind.View: return PgDbObjectKind.View;
    case DbObjectKind.Routine: return PgDbObjectKind.Routine;
    case DbObjectKind.Trigger: return PgDbObjectKind.Trigger;
    case DbObjectKind.Event: return PgDbObjectKind.Event;
    default:
      throw ArkDbError.validation('Unsupported metadata object kind: ' + String(kind));
  }
}

function mapPgObjectKindFromPg(kind: PgDbObjectKind): DbObjectKind {
  switch (kind) {
    case PgDbObjectKind.Table: return DbObjectKind.Table;
    case PgDbObjectKind.View: return DbObjectKind.View;
    case PgDbObjectKind.Routine: return DbObjectKind.Routine;
    case PgDbObjectKind.Trigger: return DbObjectKind.Trigger;
    case PgDbObjectKind.Event: return DbObjectKind.Event;
    default: return DbObjectKind.Table;
  }
}

function mapPgCancellationOutcome(outcome: PgCancellationOutcome): CancellationOutcome {
  switch (outcome) {
    case PgCancellationOutcome.Requested: return CancellationOutcome.Requested;
    case PgCancellationOutcome.NotRunning: return CancellationOutcome.NotRunning;
    default: return CancellationOutcome.NotRunning;
  }
}

function mapPgConnectionReuse(reuse: PgConnectionReuse): ConnectionReuse {
  switch (reuse) {
    case PgConnectionReuse.NotReady: return ConnectionReuse.NotReady;
    case PgConnectionReuse.Ready: return ConnectionReuse.Ready;
    case PgConnectionReuse.AwaitingCompletion: return ConnectionReuse.AwaitingCompletion;
    case PgConnectionReuse.RequiresSynchronization: return ConnectionReuse.RequiresSynchronization;
    case PgConnectionReuse.Closed: return ConnectionReuse.Closed;
    default: return ConnectionReuse.NotReady;
  }
}

function copyPgSqlRow(row: PgSqlValue[]): CoreSqlValue[] {
  const out: CoreSqlValue[] = [];
  for (const value of row) {
    out.push(value);
  }
  return out;
}

function copyPgRowAsMySqlValues(row: PgSqlValue[]): MySqlValue[] {
  const out: MySqlValue[] = [];
  for (const value of row) {
    if (typeof value === 'boolean') {
      out.push(value ? 'true' : 'false');
    } else {
      out.push(value);
    }
  }
  return out;
}

function mapPgQueryResult(result: PostgresQueryResult): QueryResult {
  const mapped = new QueryResult();
  for (const col of result.columns) {
    mapped.columns.push(mapPgColumnDef(col));
  }
  for (const row of result.rows) {
    mapped.rows.push(copyPgRowAsMySqlValues(row));
  }
  mapped.affectedRows = result.affectedRows;
  mapped.lastInsertId = result.lastInsertId !== undefined ? result.lastInsertId : 0n;
  mapped.warningCount = result.warningCount !== undefined ? result.warningCount : 0;
  mapped.loadedBytes = result.loadedBytes;
  mapped.executionTimeMs = result.executionTimeMs;
  mapped.statusKnown = result.statusKnown;
  mapped.autocommit = result.autocommit;
  mapped.inTransaction = result.inTransaction;
  mapped.truncated = result.truncated;
  mapped.truncationReason = result.truncationReason;
  for (const additional of result.additionalResults) {
    mapped.additionalResults.push(mapPgQueryResult(additional));
  }
  return mapped;
}

class PostgresCoreSinkBridge implements PgQueryResultSink {
  private readonly target: CoreQueryResultSink;

  constructor(target: CoreQueryResultSink) {
    this.target = target;
  }

  async onResultStart(meta: PgQueryResultMeta): Promise<void> {
    const mapped = new CoreQueryResultMeta();
    mapped.resultIndex = meta.resultIndex;
    mapped.hasRows = meta.hasRows;
    for (const column of meta.columns) {
      mapped.columns.push(mapPgColumnDef(column));
    }
    await this.target.onResultStart(mapped);
  }

  async onRows(chunk: PgQueryRowChunk): Promise<void> {
    const mapped = new CoreQueryRowChunk();
    mapped.resultIndex = chunk.resultIndex;
    mapped.rowOffset = chunk.rowOffset;
    mapped.encodedBytes = chunk.encodedBytes;
    for (const row of chunk.rows) {
      mapped.rows.push(copyPgSqlRow(row));
    }
    await this.target.onRows(mapped);
  }

  async onTruncation(truncation: PgQueryTruncation): Promise<boolean> {
    if (this.target.onTruncation === undefined) {
      return false;
    }
    const mapped = new QueryTruncation();
    mapped.resultIndex = truncation.resultIndex;
    mapped.loadedRowCount = truncation.loadedRowCount;
    mapped.loadedBytes = truncation.loadedBytes;
    mapped.reason = truncation.reason;
    return await this.target.onTruncation(mapped);
  }

  async onResultEnd(summary: PgQueryResultSummary): Promise<void> {
    const mapped = new CoreQueryResultSummary();
    mapped.resultIndex = summary.resultIndex;
    mapped.rowCount = summary.rowCount;
    mapped.rowCountKnown = summary.rowCountKnown;
    mapped.loadedRowCount = summary.loadedRowCount;
    mapped.loadedBytes = summary.loadedBytes;
    mapped.affectedRows = summary.affectedRows;
    mapped.lastInsertId = summary.lastInsertId !== undefined ? summary.lastInsertId : 0n;
    mapped.warningCount = summary.warningCount !== undefined ? summary.warningCount : 0;
    mapped.truncated = summary.truncated;
    mapped.truncationReason = summary.truncationReason;
    mapped.statusKnown = summary.statusKnown;
    mapped.status = mapPgCoreSessionStatus(summary.status);
    await this.target.onResultEnd(mapped);
  }
}

class PostgresLegacySinkBridge implements PgQueryResultSink {
  private readonly target: QueryResultSink;

  constructor(target: QueryResultSink) {
    this.target = target;
  }

  async onResultStart(meta: PgQueryResultMeta): Promise<void> {
    const mapped = new QueryResultMeta();
    mapped.resultIndex = meta.resultIndex;
    mapped.hasRows = meta.hasRows;
    for (const column of meta.columns) {
      mapped.columns.push(mapPgColumnDef(column));
    }
    await this.target.onResultStart(mapped);
  }

  async onRows(chunk: PgQueryRowChunk): Promise<void> {
    const mapped = new QueryRowChunk();
    mapped.resultIndex = chunk.resultIndex;
    mapped.rowOffset = chunk.rowOffset;
    mapped.encodedBytes = chunk.encodedBytes;
    for (const row of chunk.rows) {
      mapped.rows.push(copyPgRowAsMySqlValues(row));
    }
    await this.target.onRows(mapped);
  }

  async onTruncation(truncation: PgQueryTruncation): Promise<boolean> {
    if (this.target.onTruncation === undefined) {
      return false;
    }
    const mapped = new QueryTruncation();
    mapped.resultIndex = truncation.resultIndex;
    mapped.loadedRowCount = truncation.loadedRowCount;
    mapped.loadedBytes = truncation.loadedBytes;
    mapped.reason = truncation.reason;
    return await this.target.onTruncation(mapped);
  }

  async onResultEnd(summary: PgQueryResultSummary): Promise<void> {
    const mapped = new QueryResultSummary();
    mapped.resultIndex = summary.resultIndex;
    mapped.rowCount = summary.rowCount;
    mapped.rowCountKnown = summary.rowCountKnown;
    mapped.loadedRowCount = summary.loadedRowCount;
    mapped.loadedBytes = summary.loadedBytes;
    mapped.affectedRows = summary.affectedRows;
    mapped.lastInsertId = summary.lastInsertId !== undefined ? summary.lastInsertId : 0n;
    mapped.warningCount = summary.warningCount !== undefined ? summary.warningCount : 0;
    mapped.truncated = summary.truncated;
    mapped.truncationReason = summary.truncationReason;
    mapped.statusKnown = summary.statusKnown;
    mapped.status = mapPgSessionStatus(summary.status);
    await this.target.onResultEnd(mapped);
  }
}

class PostgresStreamingAdapter implements DbStreamingConnection {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  get state(): ConnectionState {
    return this.host.state;
  }

  get serverInfo(): ServerInfo {
    return this.host.serverInfo;
  }

  get features(): DbConnectionFeatures | undefined {
    return this.host.features;
  }

  connect(): Promise<void> {
    return this.host.connect();
  }

  query(sql: string): Promise<QueryResult> {
    return this.host.query(sql);
  }

  close(): Promise<void> {
    return this.host.close();
  }

  queryStream(sql: string, options: QueryOptions,
    sink: CoreQueryResultSink): Promise<CoreQueryExecutionSummary> {
    return this.host.queryStreamCore(sql, options, sink);
  }
}

class PostgresHealthAdapter implements DbConnectionHealth {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  ping(): Promise<void> {
    return this.host.ping();
  }
}

class PostgresContextAdapter implements DbContextController {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  get contextPolicy(): DatabaseContextPolicy {
    const policy = new DatabaseContextPolicy();
    policy.catalogChange = ContextChangeMode.Reconnect;
    policy.schemaChange = ContextChangeMode.InPlace;
    policy.catalogsAreSchemas = false;
    return policy;
  }

  changeContext(context: DatabaseContext): Promise<void> {
    return this.host.changeContext(context);
  }
}

class PostgresTransactionAdapter implements DbTransactionController {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  get sessionStatus(): DatabaseSessionStatus {
    return this.host.sessionStatus;
  }

  begin(): Promise<DatabaseSessionStatus> {
    return this.host.begin();
  }

  commit(): Promise<DatabaseSessionStatus> {
    return this.host.commit();
  }

  rollback(): Promise<DatabaseSessionStatus> {
    return this.host.rollback();
  }
}

class PostgresCancellationAdapter implements CoreDbExecutionController {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  cancel(): Promise<QueryCancellationResult> {
    return this.host.cancelStatement();
  }

  isInterruptionError(error: ArkDbError): boolean {
    return this.host.isInterruptionError(error);
  }
}

export class PostgresMetadataAdapter implements MetadataProvider {
  private readonly host: PostgresAdaptedConnection;

  constructor(host: PostgresAdaptedConnection) {
    this.host = host;
  }

  get supportedObjectKinds(): DbObjectKind[] {
    return [DbObjectKind.Table, DbObjectKind.View, DbObjectKind.Routine, DbObjectKind.Trigger];
  }

  async listCatalogs(): Promise<CatalogInfo[]> {
    const provider = this.requireProvider();
    try {
      const catalogs: PgCatalogInfo[] = await provider.listCatalogs();
      const out: CatalogInfo[] = [];
      for (const catalog of catalogs) {
        const info = new CatalogInfo();
        info.name = catalog.name;
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  async listSchemas(catalog: string): Promise<SchemaInfo[]> {
    const provider = this.requireProvider();
    const effectiveCatalog = catalog.length > 0 ? catalog : this.host.connectedDatabase;
    try {
      const schemas: PgSchemaInfo[] = await provider.listSchemas(effectiveCatalog);
      const out: SchemaInfo[] = [];
      for (const schema of schemas) {
        const info = new SchemaInfo();
        info.catalog = schema.catalog;
        info.name = schema.name;
        info.system = schema.system;
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  async listObjects(context: DatabaseContext, kind: DbObjectKind): Promise<DbObjectInfo[]> {
    const provider = this.requireProvider();
    const pgContext = this.toPgContext(context);
    try {
      const objects: PgDbObjectInfo[] = await provider.listObjects(pgContext, mapPgObjectKindToPg(kind));
      const out: DbObjectInfo[] = [];
      for (const object of objects) {
        const info = new DbObjectInfo();
        info.context = mapPgContextToWorkbench(object.context);
        info.name = object.name;
        info.kind = mapPgObjectKindFromPg(object.kind);
        info.subtype = object.subtype;
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  async listColumns(context: DatabaseContext, objectName: string): Promise<ColumnInfo[]> {
    const provider = this.requireProvider();
    const pgContext = this.toPgContext(context);
    try {
      const columns: PgColumnInfo[] = await provider.listColumns(pgContext, objectName);
      const out: ColumnInfo[] = [];
      for (const column of columns) {
        const info = new ColumnInfo();
        info.context = mapPgContextToWorkbench(column.context);
        info.objectName = column.objectName;
        info.name = column.name;
        info.nativeTypeName = column.nativeTypeName;
        info.ordinal = column.ordinal;
        info.nullable = column.nullable;
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  async listIndexes(context: DatabaseContext, objectName: string): Promise<IndexInfo[]> {
    const provider = this.requireProvider();
    const pgContext = this.toPgContext(context);
    try {
      const indexes: PgIndexInfo[] = await provider.listIndexes(pgContext, objectName);
      const out: IndexInfo[] = [];
      for (const index of indexes) {
        const info = new IndexInfo();
        info.context = mapPgContextToWorkbench(index.context);
        info.objectName = index.objectName;
        info.name = index.name;
        info.unique = index.unique;
        info.primary = index.primary;
        info.columns = [];
        for (const col of index.columns) {
          const mappedCol = new IndexColumnInfo();
          mappedCol.name = col.name;
          mappedCol.ordinal = col.ordinal;
          info.columns.push(mappedCol);
        }
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  async listForeignKeys(context: DatabaseContext, objectName: string): Promise<ForeignKeyInfo[]> {
    const provider = this.requireProvider();
    const pgContext = this.toPgContext(context);
    try {
      const foreignKeys: PgForeignKeyInfo[] = await provider.listForeignKeys(pgContext, objectName);
      const out: ForeignKeyInfo[] = [];
      for (const fk of foreignKeys) {
        const info = new ForeignKeyInfo();
        info.context = mapPgContextToWorkbench(fk.context);
        info.objectName = fk.objectName;
        info.name = fk.name;
        info.referencedCatalog = fk.referencedCatalog;
        info.referencedSchema = fk.referencedSchema;
        info.referencedTable = fk.referencedTable;
        info.columns = [];
        for (const col of fk.columns) {
          const mappedCol = new ForeignKeyColumnInfo();
          mappedCol.localName = col.localName;
          mappedCol.referencedName = col.referencedName;
          mappedCol.ordinal = col.ordinal;
          info.columns.push(mappedCol);
        }
        out.push(info);
      }
      return out;
    } catch (error) {
      throw this.host.translateError(error as Object);
    }
  }

  private toPgContext(context: DatabaseContext): PgDatabaseContext {
    const pgContext = new PgDatabaseContext();
    pgContext.catalog = context.catalog.length > 0 ? context.catalog : this.host.connectedDatabase;
    pgContext.schema = context.schema;
    return pgContext;
  }

  private requireProvider(): PgMetadataProvider {
    const provider = this.host.rawMetadataProvider();
    if (provider === undefined) {
      throw ArkDbError.unsupported('PostgreSQL metadata provider is unavailable.');
    }
    return provider;
  }
}

export class PostgresAdaptedConnection implements DbConnection {
  private readonly pg: PostgresConnection;
  readonly connectedDatabase: string;
  readonly features: DbConnectionFeatures = new DbConnectionFeatures();
  private readonly metadataAdapter: PostgresMetadataAdapter;

  constructor(pg: PostgresConnection, connectedDatabase: string) {
    this.pg = pg;
    this.connectedDatabase = connectedDatabase;
    this.metadataAdapter = new PostgresMetadataAdapter(this);
    this.features.streaming = new PostgresStreamingAdapter(this);
    this.features.health = new PostgresHealthAdapter(this);
    this.features.context = new PostgresContextAdapter(this);
    this.features.transactions = new PostgresTransactionAdapter(this);
    this.features.cancellation = new PostgresCancellationAdapter(this);
  }

  rawMetadataProvider(): PgMetadataProvider | undefined {
    return this.pg.features.metadata;
  }

  createMetadataProvider(): PostgresMetadataAdapter {
    return this.metadataAdapter;
  }

  translateError(error: Object): ArkDbError {
    return translatePostgresError(error, postgresInterruptionClassifications,
      (pgErr: PgArkDbError): boolean => this.pg.isInterruptionError(pgErr));
  }

  get state(): ConnectionState {
    return mapPgConnectionState(this.pg.state);
  }

  get serverInfo(): ServerInfo {
    const raw = this.pg.serverInfo;
    const info = new ServerInfo();
    info.driverId = 'postgresql';
    info.productName = raw.productName.length > 0 ? raw.productName : 'PostgreSQL';
    info.version = raw.version;
    info.family = ServerFamily.PostgreSQL;
    info.tlsActive = raw.tlsActive;
    info.connectionHandle = raw.connectionHandle;
    info.defaultEncoding = raw.defaultEncoding;
    info.authPlugin = String(raw.authPlugin);
    return info;
  }

  get sessionStatus(): DatabaseSessionStatus {
    return mapPgSessionStatus(this.pg.sessionStatus);
  }

  async connect(): Promise<void> {
    try {
      await this.pg.connect();
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async ping(): Promise<void> {
    try {
      await this.pg.ping();
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async query(sql: string): Promise<QueryResult> {
    try {
      const result = await this.pg.query(sql);
      return mapPgQueryResult(result);
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async queryStream(sql: string, options: QueryOptions,
    sink: QueryResultSink): Promise<QueryExecutionSummary> {
    try {
      const raw: PgQueryExecutionSummary = await this.pg.queryStream(
        sql, mapPgQueryOptions(options), new PostgresLegacySinkBridge(sink));
      const summary = new QueryExecutionSummary();
      summary.resultSetCount = raw.resultSetCount;
      summary.rowCount = raw.rowCount;
      summary.rowCountKnown = raw.rowCountKnown;
      summary.loadedRowCount = raw.loadedRowCount;
      summary.loadedBytes = raw.loadedBytes;
      summary.executionTimeMs = raw.executionTimeMs;
      summary.statusKnown = raw.statusKnown;
      summary.truncationInterrupted = raw.truncationInterrupted;
      summary.synchronizationDeadlineMs = raw.synchronizationDeadlineMs;
      summary.status = mapPgSessionStatus(raw.status);
      return summary;
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async queryStreamCore(sql: string, options: QueryOptions,
    sink: CoreQueryResultSink): Promise<CoreQueryExecutionSummary> {
    try {
      const raw: PgQueryExecutionSummary = await this.pg.queryStream(
        sql, mapPgQueryOptions(options), new PostgresCoreSinkBridge(sink));
      const summary = new CoreQueryExecutionSummary();
      summary.resultSetCount = raw.resultSetCount;
      summary.rowCount = raw.rowCount;
      summary.rowCountKnown = raw.rowCountKnown;
      summary.loadedRowCount = raw.loadedRowCount;
      summary.loadedBytes = raw.loadedBytes;
      summary.executionTimeMs = raw.executionTimeMs;
      summary.statusKnown = raw.statusKnown;
      summary.truncationInterrupted = raw.truncationInterrupted;
      summary.synchronizationDeadlineMs = raw.synchronizationDeadlineMs;
      summary.status = mapPgCoreSessionStatus(raw.status);
      return summary;
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async changeContext(context: DatabaseContext): Promise<void> {
    const pgContext = new PgDatabaseContext();
    pgContext.catalog = context.catalog.length > 0 ? context.catalog : this.connectedDatabase;
    pgContext.schema = context.schema;
    try {
      await this.pg.changeContext(pgContext);
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  setAutocommit(_enabled: boolean): Promise<DatabaseSessionStatus> {
    return Promise.reject(ArkDbError.unsupported(
      'PostgreSQL does not support session-level autocommit toggling. Use explicit BEGIN, COMMIT, and ROLLBACK statements.'));
  }

  async begin(): Promise<DatabaseSessionStatus> {
    try {
      return mapPgSessionStatus(await this.pg.begin());
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async commit(): Promise<DatabaseSessionStatus> {
    try {
      return mapPgSessionStatus(await this.pg.commit());
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async rollback(): Promise<DatabaseSessionStatus> {
    try {
      return mapPgSessionStatus(await this.pg.rollback());
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  async cancelStatement(): Promise<QueryCancellationResult> {
    try {
      const result: PgQueryCancellationResult = await this.pg.cancel();
      return new QueryCancellationResult(
        mapPgCancellationOutcome(result.outcome),
        mapPgConnectionReuse(result.connectionReuse));
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }

  isInterruptionError(error: ArkDbError): boolean {
    const classified = postgresInterruptionClassifications.get(error);
    if (classified !== undefined) {
      return classified;
    }
    if (error.kind !== ArkDbErrorKind.Server || error.sqlState !== '57014') {
      return false;
    }
    const probe = new PgArkDbError(
      mapToPgErrorKind(error.kind),
      error.message,
      error.code !== undefined ? error.code : error.nativeCode,
      error.sqlState);
    return this.pg.isInterruptionError(probe);
  }

  async close(): Promise<void> {
    try {
      await this.pg.close();
    } catch (error) {
      throw this.translateError(error as Object);
    }
  }
}

export class PostgresDriverAdapterFactory implements DbDriverFactory {
  readonly driverId: string = 'postgresql';
  readonly capabilities: DriverCapabilities;
  private readonly creator: PostgresConnectionCreator;

  constructor(capabilities: PostgresDriverCapabilities, creator: PostgresConnectionCreator) {
    this.creator = creator;
    const caps = new DriverCapabilities();
    caps.supportsTransactions = capabilities.supportsTransactions;
    caps.supportsCatalogs = capabilities.supportsCatalogs;
    caps.supportsSchemas = capabilities.supportsSchemas;
    caps.supportsPreparedStatements = capabilities.supportsPreparedStatements;
    caps.supportsSsl = capabilities.supportsSsl;
    caps.supportsMultipleResults = capabilities.supportsMultipleResults;
    caps.supportsStreamingResults = capabilities.supportsStreamingResults;
    caps.supportsGracefulCancel = capabilities.supportsGracefulCancel;
    caps.supportsExplain = capabilities.supportsExplain;
    caps.supportsMetadata = capabilities.supportsMetadata;
    caps.supportsServerMetrics = capabilities.supportsServerMetrics;
    this.capabilities = caps;
  }

  createConnection(config: ConnectionConfig, password: string): DbConnection {
    const pgConfig = buildPostgresConfig(config);
    const connectedDatabase = pgConfig.database !== undefined && pgConfig.database.length > 0 ?
      pgConfig.database : pgConfig.user;
    try {
      const pgConnection = this.creator(new PostgresConnectionOptions(pgConfig, password));
      return new PostgresAdaptedConnection(pgConnection, connectedDatabase);
    } catch (error) {
      throw translatePostgresError(error as Object);
    }
  }

  createMetadataProvider(connection: DbConnection): MetadataProvider {
    if (!(connection instanceof PostgresAdaptedConnection)) {
      throw ArkDbError.validation('A PostgreSQL connection is required for PostgreSQL metadata.');
    }
    return connection.createMetadataProvider();
  }

  createExecutionController(_controlConnection: DbConnection): DbExecutionController {
    throw ArkDbError.unsupported(
      'PostgreSQL uses connection-bound cancellation instead of a control connection.');
  }

  createServerMetricsProvider(_connection: DbConnection): ServerMetricsProvider {
    throw ArkDbError.unsupported('Server metrics are not supported for PostgreSQL.');
  }
}
