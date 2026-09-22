import { worker, ThreadWorkerGlobalScope, MessageEvents, ErrorEvent } from '@kit.ArkTS';
import { systemDateTime } from '@kit.BasicServicesKit';
import { ConnectionConfig, SslConfig, SslMode, DatabaseContext, DbObjectKind, OrcaSqlErrorKind,
  OrcaSqlError, Logger, LogLevel, LogTag, MAX_STATEMENT_TIMEOUT_MS, QueryOptions, QueryResultMeta,
  QueryRowChunk, QueryTruncation, QueryResultSummary, QueryExecutionSummary, ColumnDef } from '@arkdb/mysql';
import type { DbConnection, DbExecutionController, MetadataProvider, DbDriverFactory, QueryResultSink } from '@arkdb/mysql';
import type { DriverCapabilities, ServerMetricsProvider } from '@arkdb/mysql';
import { copyCapabilitiesToRpcResponse, RPC_PROTOCOL_VERSION, RpcEvent, RpcRequest, RpcResponse } from
  '../infrastructure/rpc/RpcMessages';
import { encodeInnoDbMetrics, encodeQueryActivity, encodeReplicationStatus, encodeServerOverview,
  encodeServerProcesses, isMetricsOperation, normalizeMetricsResponse, validateMetricsRequestEnvelope,
  validateMetricsResponseEnvelope } from '../infrastructure/metrics/ServerMetricsRpcCodec';
import { encodeMetadataForeignKeys, encodeMetadataIndexes } from
  '../infrastructure/metadata/MetadataRpcCodec';
import { ResultCodec } from '../infrastructure/rpc/ResultCodec';
import { driverFactoryById } from '../infrastructure/driver/DriverRegistry';
import { SessionOpeningOptions, SessionRegistry } from './SessionRegistry';
import { StreamAckRegistry } from './StreamAckRegistry';
import { ActiveStatementRecord, ActiveStatementRegistry, StatementInterruptKind } from './ActiveStatementRegistry';
import { StatementTimingProgress, StatementTimingTracker } from './StatementTimingTracker';
import { settleCancellationAcknowledgements, terminalErrorKindAfterTruncation } from './StatementInterruptionPolicy';

/**
 * Engine worker — hosts registered @arkdb drivers off the UI thread.
 * Keeps a registry of live connections (one per connId) and serves metadata
 * queries for the object browser. Dispatches on RpcRequest.op.
 */
const workerPort: ThreadWorkerGlobalScope = worker.workerPort;
const sessions: SessionRegistry = new SessionRegistry();
const streamAcks: StreamAckRegistry = new StreamAckRegistry();
const activeStatements: ActiveStatementRegistry = new ActiveStatementRegistry();

class ObjRow {
  name: string = '';
  sub: string = '';
}

class ColumnRow {
  name: string = '';
  nativeTypeName: string = '';
  ordinal: number = 0;
  nullable: boolean = true;
}

class ResultStartData {
  version: number = 1;
  hasRows: boolean = false;
  columns: ColumnDef[] = [];
}

class ResultEndData {
  version: number = 1;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  affectedRows: number = 0;
  lastInsertId: string = '0';
  warningCount: number = 0;
  truncated: boolean = false;
  truncationReason: string = '';
  statusKnown: boolean = true;
  autocommit: boolean = true;
  inTransaction: boolean = false;
}

class ExecutionSummaryData {
  version: number = 1;
  resultSetCount: number = 0;
  rowCount: number = 0;
  rowCountKnown: boolean = true;
  loadedRowCount: number = 0;
  loadedBytes: number = 0;
  executionTimeMs: number = 0;
}

class WorkerQuerySink implements QueryResultSink {
  private request: RpcRequest;
  private acknowledgements: StreamAckRegistry;
  private timing: StatementTimingTracker | null;
  private active: ActiveStatementRecord;
  private nextSequence: number = 1;

  constructor(request: RpcRequest, acknowledgements: StreamAckRegistry,
    timing: StatementTimingTracker | null, active: ActiveStatementRecord) {
    this.request = request;
    this.acknowledgements = acknowledgements;
    this.timing = timing;
    this.active = active;
  }

  async onResultStart(meta: QueryResultMeta): Promise<void> {
    if (this.timing !== null) {
      try {
        const timingProgress = this.timing.markFirstResponse(statementClockMs());
        if (timingProgress !== null) postTimingProgress(this.request, timingProgress);
      } catch (error) {
        logTimingUnavailable(this.request.statementId, 'first response');
      }
    }
    const data = new ResultStartData();
    data.hasRows = meta.hasRows;
    data.columns = meta.columns;
    const event = this.event('resultStart', meta.resultIndex);
    event.dataJson = JSON.stringify(data);
    workerPort.postMessage(event);
  }

  async onRows(chunk: QueryRowChunk): Promise<void> {
    const sequence = this.nextSequence++;
    const event = this.event('rowChunk', chunk.resultIndex);
    event.sequence = sequence;
    event.rowOffset = chunk.rowOffset;
    event.encodedBytes = chunk.encodedBytes;
    event.dataJson = ResultCodec.encodeRows(chunk.rows);
    const acknowledged = this.acknowledgements.wait(
      this.request.id, this.request.sessionId, sequence);
    workerPort.postMessage(event);
    await acknowledged;
  }

  async onTruncation(truncation: QueryTruncation): Promise<boolean> {
    return await requestStatementTruncation(this.active);
  }

  async onResultEnd(summary: QueryResultSummary): Promise<void> {
    const data = new ResultEndData();
    data.rowCount = summary.rowCount;
    data.rowCountKnown = summary.rowCountKnown;
    data.loadedRowCount = summary.loadedRowCount;
    data.loadedBytes = summary.loadedBytes;
    data.affectedRows = summary.affectedRows;
    data.lastInsertId = ResultCodec.encodeInt64(summary.lastInsertId);
    data.warningCount = summary.warningCount;
    data.truncated = summary.truncated;
    data.truncationReason = summary.truncationReason;
    data.statusKnown = summary.statusKnown;
    data.autocommit = summary.status.autocommit;
    data.inTransaction = summary.status.inTransaction;
    const event = this.event('resultEnd', summary.resultIndex);
    event.dataJson = JSON.stringify(data);
    workerPort.postMessage(event);
  }

  private event(name: string, resultIndex: number): RpcEvent {
    const event = new RpcEvent();
    event.requestId = this.request.id;
    event.op = this.request.op;
    event.event = name;
    event.profileId = this.request.profileId;
    event.sessionId = this.request.sessionId;
    event.sessionKind = this.request.sessionKind;
    event.runId = this.request.runId;
    event.statementId = this.request.statementId;
    event.resultIndex = resultIndex;
    event.resultSetId = this.request.statementId + ':' + resultIndex;
    return event;
  }
}

workerPort.onmessage = (e: MessageEvents): void => {
  const req = e.data as RpcRequest;
  if (isMetricsOperation(req.op)) {
    try {
      validateMetricsRequestEnvelope(req);
    } catch (error) {
      handleInvalidMetricsRequest(req);
      return;
    }
  }
  if (req.version !== RPC_PROTOCOL_VERSION) {
    handleUnsupportedVersion(req);
    return;
  }
  if (req.op === 'init') {
    handleInit(req);
    return;
  }
  if (req.op === 'chunkAck') {
    streamAcks.acknowledge(req.targetRequestId, req.sequence);
    return;
  }
  if (req.op === 'cancelOpening') {
    if (!Number.isSafeInteger(req.targetRequestId) || req.targetRequestId <= 0) {
      Logger.w(LogTag.Worker, 'Invalid connection opening cancellation');
      return;
    }
    sessions.cancelOpeningRequest(req.targetRequestId).catch((error: Object): void => {
      Logger.w(LogTag.Worker, 'Connection opening cancellation cleanup failed');
    });
    return;
  }
  if (isMetricsOperation(req.op) || req.op === 'shutdownWorker') {
    Logger.d(LogTag.Worker, 'op=' + req.op + ' sessions=' + sessions.size);
  } else {
    Logger.d(LogTag.Worker, 'op=' + req.op + ' connId=' + req.connId + ' sessions=' + sessions.size);
  }
  if (req.op === 'connect') {
    handleConnect(req);
  } else if (req.op === 'openMetricsSession') {
    handleOpenMetricsSession(req);
  } else if (req.op === 'closeMetricsSession') {
    handleCloseMetricsSession(req);
  } else if (req.op === 'readServerOverview') {
    handleReadServerOverview(req);
  } else if (req.op === 'listServerProcesses') {
    handleListServerProcesses(req);
  } else if (req.op === 'readInnoDbMetrics') {
    handleReadInnoDbMetrics(req);
  } else if (req.op === 'readQueryActivity') {
    handleReadQueryActivity(req);
  } else if (req.op === 'readReplicationStatus') {
    handleReadReplicationStatus(req);
  } else if (req.op === 'openEditorSession') {
    handleOpenEditorSession(req);
  } else if (req.op === 'executeStatement') {
    handleExecuteStatement(req);
  } else if (req.op === 'cancelStatement') {
    handleCancelStatement(req);
  } else if (req.op === 'closeEditorSession') {
    handleCloseEditorSession(req);
  } else if (req.op === 'forceDisconnectEditorSession') {
    handleForceDisconnectEditorSession(req);
  } else if (req.op === 'changeSchema' || req.op === 'setAutocommit' ||
    req.op === 'commit' || req.op === 'rollback' || req.op === 'pingSession') {
    handleSessionOperation(req);
  } else if (req.op === 'listDatabases') {
    handleListDatabases(req);
  } else if (req.op === 'listObjects') {
    handleListObjects(req);
  } else if (req.op === 'listColumns') {
    handleListColumns(req);
  } else if (req.op === 'listIndexes') {
    handleListIndexes(req);
  } else if (req.op === 'listForeignKeys') {
    handleListForeignKeys(req);
  } else if (req.op === 'disconnect') {
    handleDisconnect(req);
  } else if (req.op === 'shutdownWorker') {
    handleShutdownWorker(req);
  } else if (req.op === 'test') {
    handleTest(req);
  } else {
    handleUnknownOperation(req);
  }
};

// Last-resort safety nets: surface anything that escapes a handler's try/catch.
workerPort.onerror = (e: ErrorEvent): void => {
  Logger.e(LogTag.Worker, 'uncaught worker error=' + Logger.errorToken(e as Object));
};
workerPort.onmessageerror = (e: MessageEvents): void => {
  Logger.e(LogTag.Worker, 'message deserialization error');
};

function levelFromNumber(n: number): LogLevel {
  switch (n) {
    case 0:
      return LogLevel.DEBUG;
    case 1:
      return LogLevel.INFO;
    case 2:
      return LogLevel.WARN;
    case 3:
      return LogLevel.ERROR;
    case 4:
      return LogLevel.FATAL;
    default:
      return LogLevel.OFF;
  }
}

/** Bootstrap worker-thread logging from the UI thread's config (level + log dir). */
function handleInit(req: RpcRequest): void {
  const level = levelFromNumber(req.logLevel);
  Logger.setLevel(level);
  if (req.logDir.length > 0) {
    Logger.enableFileSink(req.logDir, 'engine', level);
  }
  Logger.i(LogTag.Worker, 'engine logging ready level=' + req.logLevel);
}

function sslModeFromString(s: string): SslMode {
  if (s === 'disabled') {
    return SslMode.DISABLED;
  }
  if (s === 'required') {
    return SslMode.REQUIRED;
  }
  if (s === 'verify_ca') {
    return SslMode.VERIFY_CA;
  }
  if (s === 'verify_identity') {
    return SslMode.VERIFY_IDENTITY;
  }
  return SslMode.PREFERRED;
}

function buildConfig(req: RpcRequest): ConnectionConfig {
  const cfg = new ConnectionConfig();
  cfg.driverId = req.driverId;
  cfg.name = sessionIdFor(req).length > 0 ? sessionIdFor(req) : 'session';
  cfg.host = req.host;
  cfg.port = req.port;
  cfg.user = req.user;
  if (req.database.length > 0) {
    cfg.defaultSchema = req.database;
  }
  cfg.connectTimeoutMs = req.connectTimeoutMs;
  cfg.charset = req.charset;
  cfg.autocommit = req.autocommit;
  const ssl = new SslConfig();
  ssl.mode = sslModeFromString(req.sslMode);
  ssl.caCertPath = req.sslCaCertPath.length > 0 ? req.sslCaCertPath : undefined;
  ssl.clientCertPath = req.sslClientCertPath.length > 0 ? req.sslClientCertPath : undefined;
  ssl.clientKeyPath = req.sslClientKeyPath.length > 0 ? req.sslClientKeyPath : undefined;
  ssl.tlsVersions = req.sslTlsVersions.length > 0 ? req.sslTlsVersions.split(',') : undefined;
  ssl.cipherSuites = req.sslCipherSuites.length > 0 ? req.sslCipherSuites : undefined;
  cfg.ssl = ssl;
  return cfg;
}

function applyError(resp: RpcResponse, err: Object): void {
  resp.ok = false;
  if (err instanceof OrcaSqlError) {
    resp.errorKind = String(err.kind);
    resp.errorCode = err.code !== undefined ? err.code : 0;
    resp.errorSqlState = err.sqlState !== undefined ? err.sqlState : '';
    resp.errorMessage = err.message;
  } else {
    resp.errorKind = 'protocol';
    const ex = err as Error;
    resp.errorMessage = ex !== null && ex !== undefined && ex.message !== undefined ? ex.message : 'Unknown error';
  }
}

function newResponse(req: RpcRequest): RpcResponse {
  const resp = new RpcResponse();
  resp.id = req.id;
  resp.op = req.op;
  resp.profileId = profileIdFor(req);
  resp.sessionId = sessionIdFor(req);
  resp.sessionKind = req.sessionKind;
  resp.runId = req.runId;
  resp.statementId = req.statementId;
  return resp;
}

function sessionIdFor(req: RpcRequest): string {
  return req.sessionId.length > 0 ? req.sessionId : req.connId;
}

function profileIdFor(req: RpcRequest): string {
  return req.profileId.length > 0 ? req.profileId : req.connId;
}

function fillConnectionDetails(resp: RpcResponse, connection: DbConnection,
  capabilities: DriverCapabilities): void {
  // Neutral identity: every driver reports its own product, so no engine-specific
  // branch belongs here. An empty product lets the UI fall back to the configured driver.
  resp.serverProduct = connection.serverInfo.productName;
  resp.serverVersion = connection.serverInfo.version;
  resp.serverFamily = String(connection.serverInfo.family);
  resp.tlsActive = connection.serverInfo.tlsActive;
  resp.autocommit = connection.sessionStatus.autocommit;
  resp.inTransaction = connection.sessionStatus.inTransaction;
  copyCapabilitiesToRpcResponse(resp, capabilities);
}

function handleUnsupportedVersion(req: RpcRequest): void {
  if (req.id === 0) {
    Logger.e(LogTag.Worker, 'ignored unsupported RPC version=' + req.version);
    return;
  }
  const resp = newResponse(req);
  applyError(resp, OrcaSqlError.protocol('Unsupported RPC version: ' + req.version));
  workerPort.postMessage(resp);
}

function handleUnknownOperation(req: RpcRequest): void {
  const resp = newResponse(req);
  applyError(resp, OrcaSqlError.protocol('Unknown RPC operation: ' + req.op));
  workerPort.postMessage(resp);
}

async function handleTest(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const factory = driverFactoryById(req.driverId);
    const conn = factory.createConnection(buildConfig(req), req.password);
    await sessions.testConnectionRequest(req.id, conn, req.connectTimeoutMs, req.openDeadlineMs);
    resp.ok = true;
    fillConnectionDetails(resp, conn, factory.capabilities);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleConnect(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  let connection: DbConnection | null = null;
  let registryOwnsConnection = false;
  try {
    const profileId = profileIdFor(req);
    const factory: DbDriverFactory = driverFactoryById(req.driverId);
    const conn = factory.createConnection(buildConfig(req), req.password);
    connection = conn;
    const metadata = factory.createMetadataProvider(conn);
    const opening = sessions.openBrowser(sessionIdFor(req), profileId, conn, metadata, -1,
      new SessionOpeningOptions(req.id, req.connectTimeoutMs, req.openDeadlineMs));
    registryOwnsConnection = true;
    await opening;
    resp.ok = true;
    fillConnectionDetails(resp, conn, factory.capabilities);
    Logger.i(LogTag.Worker, 'connect OK connId=' + req.connId + ' server=' + resp.serverVersion + ' sessions=' + sessions.size);
  } catch (err) {
    applyError(resp, err);
    Logger.e(LogTag.Worker, 'connect FAILED connId=' + req.connId + ' kind=' + resp.errorKind);
    if (!registryOwnsConnection && connection !== null) {
      try {
        await connection.close();
      } catch (e) {
        Logger.d(LogTag.Worker, 'close after failed connect error=' + Logger.errorToken(e as Object));
      }
    }
  }
  workerPort.postMessage(resp);
}

async function handleOpenEditorSession(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  let conn: DbConnection | null = null;
  let controlConnection: DbConnection | null = null;
  let editorRegistryOwnsConnection = false;
  try {
    const profileId = profileIdFor(req);
    const factory: DbDriverFactory = driverFactoryById(req.driverId);
    let controller: DbExecutionController | null = null;
    const candidate = factory.createConnection(buildConfig(req), req.password);
    conn = candidate;
    if (factory.capabilities.supportsGracefulCancel) {
      controlConnection = factory.createConnection(buildConfig(req), req.password);
      controller = factory.createExecutionController(controlConnection);
    }
    const opening = sessions.openEditor(sessionIdFor(req), profileId, candidate, -1,
      new SessionOpeningOptions(req.id, req.connectTimeoutMs, req.openDeadlineMs, controlConnection, controller));
    editorRegistryOwnsConnection = true;
    await opening;
    resp.ok = true;
    fillConnectionDetails(resp, candidate, factory.capabilities);
    Logger.i(LogTag.Worker, 'editor session open sessionId=' + sessionIdFor(req) +
      ' profileId=' + profileId);
  } catch (err) {
    applyError(resp, err);
    if (!editorRegistryOwnsConnection && controlConnection !== null) {
      try {
        await controlConnection.close();
      } catch (error) {
        Logger.w(LogTag.Worker, 'close after failed control creation error=' + Logger.errorToken(error));
      }
    }
    if (!editorRegistryOwnsConnection && conn !== null) {
      try {
        await conn.close();
      } catch (error) {
        Logger.d(LogTag.Worker, 'close after failed editor open error=' +
          Logger.errorToken(error as Object));
      }
    }
  }
  workerPort.postMessage(resp);
}

async function handleOpenMetricsSession(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  let conn: DbConnection | null = null;
  let registryOwnsConnection = false;
  try {
    ensureMetricsIdentity(req);
    const factory: DbDriverFactory = driverFactoryById(req.driverId);
    if (!factory.capabilities.supportsServerMetrics) {
      throw OrcaSqlError.validation('Server metrics are not supported by this database driver.');
    }
    const config = buildConfig(req);
    const configErrors = config.validate();
    if (configErrors.length > 0) throw configErrors[0];
    conn = factory.createConnection(config, req.password);
    const provider: ServerMetricsProvider = factory.createServerMetricsProvider(conn);
    registryOwnsConnection = true;
    await sessions.openMetrics(profileIdFor(req), conn, provider);
    resp.ok = true;
    fillConnectionDetails(resp, conn, factory.capabilities);
    Logger.i(LogTag.Worker, 'metrics session open sessions=' + sessions.size);
  } catch (err) {
    applyMetricsError(resp, err);
    Logger.e(LogTag.Worker, 'metrics session open FAILED kind=' + resp.errorKind);
    if (!registryOwnsConnection && conn !== null) {
      try {
        await conn.close();
      } catch (error) {
        Logger.d(LogTag.Worker, 'close after failed metrics open error=' + Logger.errorToken(error as Object));
      }
    }
  }
  postMetricsResponse(resp);
}

function ensureMetricsIdentity(req: RpcRequest): void {
  const expectedSessionId = 'metrics:' + profileIdFor(req);
  if (req.sessionKind !== 'metrics' || req.sessionId !== expectedSessionId || req.connId !== expectedSessionId) {
    throw OrcaSqlError.protocol('Invalid metrics session identity.');
  }
}

async function handleExecuteStatement(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const timing = createStatementTimingTracker(req.statementId);
  if (!Number.isSafeInteger(req.statementTimeoutMs) || req.statementTimeoutMs < 0 ||
    req.statementTimeoutMs > MAX_STATEMENT_TIMEOUT_MS) {
    applyError(resp, OrcaSqlError.validation('statementTimeoutMs must be between 0 and ' +
      MAX_STATEMENT_TIMEOUT_MS + '.'));
    workerPort.postMessage(resp);
    return;
  }
  if (req.statementTimeoutMs > 0 && !sessions.hasControl(profileIdFor(req))) {
    applyError(resp, OrcaSqlError.validation('Statement timeout requires graceful cancellation support.'));
    workerPort.postMessage(resp);
    return;
  }
  let active: ActiveStatementRecord;
  try {
    active = activeStatements.register(req.id, profileIdFor(req), sessionIdFor(req), req.runId, req.statementId);
  } catch (error) {
    applyError(resp, OrcaSqlError.validation('A unique statementId is required.'));
    workerPort.postMessage(resp);
    return;
  }
  let timeoutId = 0;
  if (req.statementTimeoutMs > 0) {
    timeoutId = setTimeout((): void => { requestStatementTimeout(active); }, req.statementTimeoutMs);
  }
  const options = new QueryOptions();
  options.maxRows = req.maxRows;
  options.maxChunkRows = req.maxChunkRows;
  options.maxChunkBytes = req.maxChunkBytes;
  options.maxResultBytes = req.maxResultBytes;
  options.maxResultSets = req.maxResultSets;
  options.maxDrainBytes = req.maxDrainBytes;
  options.maxDrainTimeMs = req.maxDrainTimeMs;
  try {
    const summary = await sessions.withStatement(active,
      async (connection: DbConnection): Promise<QueryExecutionSummary> => {
        try {
          return await connection.queryStream(req.sql, options,
            new WorkerQuerySink(req, streamAcks, timing, active));
        } finally {
          resp.autocommit = connection.sessionStatus.autocommit;
          resp.inTransaction = connection.sessionStatus.inTransaction;
        }
      }, (): void => {
        if (timing === null) return;
        try {
          postTimingProgress(req, timing.markExecutionStarted(statementClockMs()));
        } catch (error) {
          logTimingUnavailable(req.statementId, 'queue');
        }
      });
    const data = new ExecutionSummaryData();
    data.resultSetCount = summary.resultSetCount;
    data.rowCount = summary.rowCount;
    data.rowCountKnown = summary.rowCountKnown;
    data.loadedRowCount = summary.loadedRowCount;
    data.loadedBytes = summary.loadedBytes;
    data.executionTimeMs = summary.executionTimeMs;
    const terminalErrorKind = terminalErrorKindAfterTruncation(
      summary.truncationInterrupted, active.interruptKind);
    if (terminalErrorKind === 'cancelled') {
      applyError(resp, OrcaSqlError.cancelled('Statement cancelled.'));
    } else if (terminalErrorKind === 'timeout') {
      applyError(resp, OrcaSqlError.timeout('Statement timed out.'));
    } else {
      resp.dataJson = JSON.stringify(data);
      resp.ok = true;
    }
  } catch (err) {
    if (active.interruptKind === StatementInterruptKind.Force) {
      applyError(resp, OrcaSqlError.network('Editor session force-disconnected; statement outcome is unknown.'));
    } else if (err instanceof OrcaSqlError && sessions.isInterruptionError(active.profileId, err) &&
      active.interruptKind === StatementInterruptKind.User) {
      applyError(resp, OrcaSqlError.cancelled('Statement cancelled.'));
    } else if (err instanceof OrcaSqlError && sessions.isInterruptionError(active.profileId, err) &&
      active.interruptKind === StatementInterruptKind.Timeout) {
      applyError(resp, OrcaSqlError.timeout('Statement timed out.'));
    } else {
      applyError(resp, err);
    }
  } finally {
    if (timing !== null) {
      try {
        postTimingProgress(req, timing.complete(statementClockMs()));
      } catch (error) {
        logTimingUnavailable(req.statementId, 'completion');
      }
    }
    if (timeoutId !== 0) clearTimeout(timeoutId);
    activeStatements.complete(active);
    streamAcks.rejectRequest(req.id, 'Statement completed before chunk acknowledgement.');
  }
  workerPort.postMessage(resp);
}

function postTimingProgress(req: RpcRequest, progress: StatementTimingProgress): void {
  const event = new RpcEvent();
  event.requestId = req.id;
  event.op = 'executeStatement';
  event.event = 'progress';
  event.profileId = req.profileId;
  event.sessionId = req.sessionId;
  event.sessionKind = req.sessionKind;
  event.runId = req.runId;
  event.statementId = req.statementId;
  event.dataJson = JSON.stringify(progress);
  try {
    workerPort.postMessage(event);
  } catch (error) {
    Logger.w(LogTag.Worker, 'statement timing progress unavailable statementId=' + req.statementId);
  }
}

function statementClockMs(): number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
}

function createStatementTimingTracker(statementId: string): StatementTimingTracker | null {
  try {
    return new StatementTimingTracker(statementClockMs());
  } catch (error) {
    logTimingUnavailable(statementId, 'initialization');
    return null;
  }
}

function logTimingUnavailable(statementId: string, phase: string): void {
  Logger.w(LogTag.Worker, 'statement timing ' + phase + ' unavailable statementId=' + statementId);
}

async function handleCloseEditorSession(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    activeStatements.forceAndRemove(profileIdFor(req), sessionIdFor(req));
    streamAcks.rejectSession(sessionIdFor(req), 'Editor session closed.');
    await sessions.closeEditor(sessionIdFor(req));
    resp.ok = true;
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleCloseMetricsSession(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    ensureMetricsIdentity(req);
    await sessions.closeMetricsSession(profileIdFor(req), req.sessionId);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

async function handleReadServerOverview(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const category = await sessions.withServerMetrics(req.profileId, req.sessionId,
      async (metrics: ServerMetricsProvider) => await metrics.readOverview());
    resp.dataJson = encodeServerOverview(req.profileId, req.sessionId, category);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

async function handleListServerProcesses(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    if (!Number.isSafeInteger(req.metricsLimit) || req.metricsLimit < 1 || req.metricsLimit > 100) {
      throw OrcaSqlError.validation('Process metrics limit must be between 1 and 100.');
    }
    const category = await sessions.withServerMetrics(req.profileId, req.sessionId,
      async (metrics: ServerMetricsProvider) => await metrics.listProcesses(req.metricsLimit));
    resp.dataJson = encodeServerProcesses(req.profileId, req.sessionId, category);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

async function handleReadInnoDbMetrics(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const category = await sessions.withServerMetrics(req.profileId, req.sessionId,
      async (metrics: ServerMetricsProvider) => await metrics.readInnoDb());
    resp.dataJson = encodeInnoDbMetrics(req.profileId, req.sessionId, category);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

async function handleReadQueryActivity(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const category = await sessions.withServerMetrics(req.profileId, req.sessionId,
      async (metrics: ServerMetricsProvider) => await metrics.readQueryActivity());
    resp.dataJson = encodeQueryActivity(req.profileId, req.sessionId, category);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

async function handleReadReplicationStatus(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const category = await sessions.withServerMetrics(req.profileId, req.sessionId,
      async (metrics: ServerMetricsProvider) => await metrics.readReplication());
    resp.dataJson = encodeReplicationStatus(req.profileId, req.sessionId, category);
    resp.ok = true;
  } catch (err) {
    applyMetricsError(resp, err);
  }
  postMetricsResponse(resp);
}

function handleInvalidMetricsRequest(req: RpcRequest): void {
  const resp = metricsResponseFor(req);
  applyMetricsError(resp, OrcaSqlError.protocol('Invalid metrics RPC request.'));
  postMetricsResponse(resp);
}

function metricsResponseFor(req: RpcRequest): RpcResponse {
  const resp = new RpcResponse();
  resp.id = Number.isSafeInteger(req.id) && req.id > 0 ? req.id : 1;
  resp.op = isMetricsOperation(req.op) ? req.op : 'readServerOverview';
  resp.profileId = typeof req.profileId === 'string' ? req.profileId : 'invalid';
  resp.sessionId = 'metrics:' + resp.profileId;
  resp.sessionKind = 'metrics';
  resp.ok = false;
  resp.errorKind = 'protocol';
  try {
    validateMetricsResponseEnvelope(resp);
  } catch (error) {
    resp.profileId = 'invalid';
    resp.sessionId = 'metrics:invalid';
  }
  return resp;
}

function applyMetricsError(resp: RpcResponse, err: Object): void {
  resp.ok = false;
  resp.autocommit = true;
  resp.inTransaction = false;
  resp.supportsTransactions = false;
  resp.supportsStreamingResults = false;
  resp.supportsMultipleResults = false;
  resp.supportsGracefulCancel = false;
  resp.supportsExplain = false;
  resp.supportsServerMetrics = false;
  resp.serverProduct = '';
  resp.serverVersion = '';
  resp.serverFamily = '';
  resp.tlsActive = false;
  resp.dataJson = '';
  resp.errorMessage = '';
  resp.errorKind = 'protocol';
  resp.errorCode = 0;
  resp.errorSqlState = '';
  if (err instanceof OrcaSqlError) {
    resp.errorKind = String(err.kind);
    resp.errorCode = err.code !== undefined && Number.isSafeInteger(err.code) ? err.code : 0;
    resp.errorSqlState = err.sqlState !== undefined && err.sqlState.length === 5 ? err.sqlState : '';
  }
}

function postMetricsResponse(resp: RpcResponse): void {
  workerPort.postMessage(normalizeMetricsResponse(resp));
}

async function handleForceDisconnectEditorSession(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const active = activeStatements.get(req.statementId) ??
      sessions.statementForForceDisconnect(profileIdFor(req), sessionIdFor(req), req.statementId);
    if (active !== null && active.profileId === profileIdFor(req) && active.sessionId === sessionIdFor(req)) {
      active.interruptKind = StatementInterruptKind.Force;
      activeStatements.complete(active);
      streamAcks.rejectRequest(active.requestId, 'Editor session force-disconnected.');
      await sessions.forceCloseEditor(active.sessionId, active);
    }
    resp.ok = true;
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleCancelStatement(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const active = activeStatements.requestUser(req.statementId, profileIdFor(req), sessionIdFor(req));
  if (active === null) {
    resp.ok = true;
    workerPort.postMessage(resp);
    return;
  }
  try {
    await active.cancellation.request(
      (): Promise<void> => sessions.cancel(active), true);
    settleCancellationAcknowledgements(active, streamAcks, true);
    resp.ok = true;
  } catch (err) {
    settleCancellationAcknowledgements(active, streamAcks, false);
    activeStatements.clearInterrupt(active, StatementInterruptKind.User);
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

function requestStatementTimeout(expected: ActiveStatementRecord): void {
  const active = activeStatements.requestTimeout(expected);
  if (active === null) return;
  postStatementProgress(active, 'timeoutRequested');
  active.cancellation.request(
    (): Promise<void> => sessions.cancel(active), true).then(
    (): void => {
      settleCancellationAcknowledgements(active, streamAcks, true);
    },
    (error: Object): void => {
      settleCancellationAcknowledgements(active, streamAcks, false);
      activeStatements.clearInterrupt(active, StatementInterruptKind.Timeout);
      postStatementProgress(active, 'timeoutCancelFailed');
      Logger.w(LogTag.Worker, 'statement timeout cancellation failed statementId=' + active.statementId);
    }
  );
}

async function requestStatementTruncation(expected: ActiveStatementRecord): Promise<boolean> {
  const active = activeStatements.requestTruncation(expected);
  if (active === null) return false;
  try {
    await active.cancellation.request(
      (): Promise<void> => sessions.cancel(active), false);
    settleCancellationAcknowledgements(active, streamAcks, true);
    return true;
  } catch (error) {
    settleCancellationAcknowledgements(active, streamAcks, false);
    activeStatements.clearInterrupt(active, StatementInterruptKind.Truncation);
    Logger.w(LogTag.Worker, 'statement truncation cancellation unavailable statementId=' + active.statementId);
    return false;
  }
}

function postStatementProgress(active: ActiveStatementRecord, kind: string): void {
  const event = new RpcEvent();
  event.requestId = active.requestId;
  event.op = 'executeStatement';
  event.event = 'progress';
  event.profileId = active.profileId;
  event.sessionId = active.sessionId;
  event.sessionKind = 'editor';
  event.runId = active.runId;
  event.statementId = active.statementId;
  event.dataJson = '{"version":1,"kind":"' + kind + '"}';
  workerPort.postMessage(event);
}

async function handleSessionOperation(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    await sessions.withConnection(sessionIdFor(req), async (connection: DbConnection): Promise<void> => {
      if (req.op === 'changeSchema') {
        const context = new DatabaseContext();
        context.schema = req.schema;
        await connection.changeContext(context);
      } else if (req.op === 'setAutocommit') {
        await connection.setAutocommit(req.autocommit);
      } else if (req.op === 'commit') {
        await connection.commit();
      } else if (req.op === 'rollback') {
        await connection.rollback();
      } else {
        await connection.ping();
      }
      resp.autocommit = connection.sessionStatus.autocommit;
      resp.inTransaction = connection.sessionStatus.inTransaction;
    });
    resp.ok = true;
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleListDatabases(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    Logger.d(LogTag.Worker, 'listDatabases connId=' + req.connId);
    const schemas = await sessions.withMetadata(sessionIdFor(req),
      async (metadata: MetadataProvider) => await metadata.listSchemas(''));
    const names: string[] = [];
    for (const schema of schemas) {
      names.push(schema.name);
    }
    resp.ok = true;
    resp.dataJson = JSON.stringify(names);
    Logger.d(LogTag.Worker, 'listDatabases OK rows=' + names.length);
  } catch (err) {
    applyError(resp, err);
    Logger.e(LogTag.Worker, 'listDatabases FAILED kind=' + resp.errorKind);
  }
  workerPort.postMessage(resp);
}

async function handleListObjects(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const context = new DatabaseContext();
    context.schema = req.schema;
    const kind = objectKindFromString(req.objectType);
    const objects = await sessions.withMetadata(sessionIdFor(req),
      async (metadata: MetadataProvider) => await metadata.listObjects(context, kind));
    const rows: ObjRow[] = [];
    for (const object of objects) {
      const o = new ObjRow();
      o.name = object.name;
      o.sub = object.subtype;
      rows.push(o);
    }
    resp.ok = true;
    resp.dataJson = JSON.stringify(rows);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleListColumns(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const context = new DatabaseContext();
    context.schema = req.schema;
    const columns = await sessions.withMetadata(sessionIdFor(req),
      async (metadata: MetadataProvider) => await metadata.listColumns(context, req.objectName));
    const rows: ColumnRow[] = [];
    for (const column of columns) {
      const row = new ColumnRow();
      row.name = column.name;
      row.nativeTypeName = column.nativeTypeName;
      row.ordinal = column.ordinal;
      row.nullable = column.nullable;
      rows.push(row);
    }
    resp.ok = true;
    resp.dataJson = JSON.stringify(rows);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleListIndexes(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const context = new DatabaseContext();
    context.schema = req.schema;
    const indexes = await sessions.withMetadata(sessionIdFor(req),
      async (metadata: MetadataProvider) => await metadata.listIndexes(context, req.objectName));
    resp.ok = true;
    resp.dataJson = encodeMetadataIndexes(indexes);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleListForeignKeys(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const context = new DatabaseContext();
    context.schema = req.schema;
    const foreignKeys = await sessions.withMetadata(sessionIdFor(req),
      async (metadata: MetadataProvider) => await metadata.listForeignKeys(context, req.objectName));
    resp.ok = true;
    resp.dataJson = encodeMetadataForeignKeys(foreignKeys);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleDisconnect(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    const sessionIds = sessions.sessionIdsForProfile(profileIdFor(req));
    for (const sessionId of sessionIds) {
      activeStatements.forceAndRemove(profileIdFor(req), sessionId);
      streamAcks.rejectSession(sessionId, 'Profile disconnected.');
    }
    await sessions.closeProfile(profileIdFor(req));
    resp.ok = true;
  } catch (error) {
    applyError(resp, error as Object);
    Logger.d(LogTag.Worker, 'close on disconnect connId=' + req.connId +
      ' error=' + Logger.errorToken(error as Object));
  }
  workerPort.postMessage(resp);
}

async function handleShutdownWorker(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  try {
    await sessions.closeAll((profileId: string, sessionId: string): void => {
      activeStatements.forceAndRemove(profileId, sessionId);
      streamAcks.rejectSession(sessionId, 'Worker shutdown.');
    });
    resp.ok = true;
  } catch (err) {
    applyError(resp, err);
    Logger.d(LogTag.Worker, 'close on worker shutdown error=' + Logger.errorToken(err as Object));
  }
  workerPort.postMessage(resp);
}

function objectKindFromString(objectType: string): DbObjectKind {
  if (objectType === 'tables') return DbObjectKind.Table;
  if (objectType === 'views') return DbObjectKind.View;
  if (objectType === 'routines') return DbObjectKind.Routine;
  if (objectType === 'triggers') return DbObjectKind.Trigger;
  if (objectType === 'events') return DbObjectKind.Event;
  throw OrcaSqlError.validation('Unknown object type: ' + objectType);
}
