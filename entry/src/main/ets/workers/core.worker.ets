import { worker, ThreadWorkerGlobalScope, MessageEvents, ErrorEvent } from '@kit.ArkTS';
import { ConnectionConfig, SslConfig, SslMode, MySqlConnection, OrcaSqlError, Logger, LogLevel, LogTag } from '@arkdb/mysql';
import { RpcRequest, RpcResponse } from '../viewmodel/RpcMessages';

/**
 * Engine worker — hosts the headless @arkdb/mysql driver off the UI thread.
 * Keeps a registry of live connections (one per connId) and serves metadata
 * queries for the object browser. Dispatches on RpcRequest.op.
 */
const workerPort: ThreadWorkerGlobalScope = worker.workerPort;
const sessions: Map<string, MySqlConnection> = new Map();

class ObjRow {
  name: string = '';
  sub: string = '';
}

workerPort.onmessage = (e: MessageEvents): void => {
  const req = e.data as RpcRequest;
  if (req.op === 'init') {
    handleInit(req);
    return;
  }
  Logger.d(LogTag.Worker, 'op=' + req.op + ' connId=' + req.connId + ' sessions=' + sessions.size);
  if (req.op === 'connect') {
    handleConnect(req);
  } else if (req.op === 'listDatabases') {
    handleListDatabases(req);
  } else if (req.op === 'listObjects') {
    handleListObjects(req);
  } else if (req.op === 'disconnect') {
    handleDisconnect(req);
  } else {
    handleTest(req);
  }
};

// Last-resort safety nets: surface anything that escapes a handler's try/catch.
workerPort.onerror = (e: ErrorEvent): void => {
  Logger.e(LogTag.Worker, 'uncaught worker error: ' + e.message);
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
  cfg.name = req.connId.length > 0 ? req.connId : 'session';
  cfg.host = req.host;
  cfg.port = req.port;
  cfg.user = req.user;
  if (req.database.length > 0) {
    cfg.defaultSchema = req.database;
  }
  cfg.connectTimeoutMs = req.connectTimeoutMs;
  cfg.charset = req.charset;
  const ssl = new SslConfig();
  ssl.mode = sslModeFromString(req.sslMode);
  cfg.ssl = ssl;
  return cfg;
}

/** Escape a string literal for safe interpolation into a WHERE clause (OWASP A03). */
function escapeString(s: string): string {
  return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/** Map an object-group kind to its parameter-escaped information_schema query. */
function objectQuery(objectType: string, schema: string): string {
  const s = escapeString(schema);
  if (objectType === 'tables') {
    return 'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ' + s +
      " AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME";
  }
  if (objectType === 'views') {
    return 'SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ' + s + ' ORDER BY TABLE_NAME';
  }
  if (objectType === 'routines') {
    return 'SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ' + s +
      ' ORDER BY ROUTINE_NAME';
  }
  if (objectType === 'triggers') {
    return 'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ' + s + ' ORDER BY TRIGGER_NAME';
  }
  if (objectType === 'events') {
    return 'SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ' + s + ' ORDER BY EVENT_NAME';
  }
  throw OrcaSqlError.protocol('Unknown object type: ' + objectType);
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
  return resp;
}

async function handleTest(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const conn = new MySqlConnection(buildConfig(req), req.password);
  try {
    await conn.connect();
    await conn.ping();
    resp.ok = true;
    resp.serverVersion = conn.serverInfo.version;
    resp.serverFamily = String(conn.serverInfo.family);
    resp.tlsActive = conn.serverInfo.tlsActive;
  } catch (err) {
    applyError(resp, err);
  }
  try {
    await conn.close();
  } catch (e) {
    Logger.d(LogTag.Worker, 'close after test: ' + (e as Error).message);
  }
  workerPort.postMessage(resp);
}

async function handleConnect(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const existing = sessions.get(req.connId);
  if (existing !== undefined) {
    sessions.delete(req.connId);
    try {
      await existing.close();
    } catch (e) {
      Logger.d(LogTag.Worker, 'closing stale session connId=' + req.connId + ': ' + (e as Error).message);
    }
  }
  const conn = new MySqlConnection(buildConfig(req), req.password);
  try {
    await conn.connect();
    sessions.set(req.connId, conn);
    resp.ok = true;
    resp.serverVersion = conn.serverInfo.version;
    resp.serverFamily = String(conn.serverInfo.family);
    resp.tlsActive = conn.serverInfo.tlsActive;
    Logger.i(LogTag.Worker, 'connect OK connId=' + req.connId + ' server=' + resp.serverVersion + ' sessions=' + sessions.size);
  } catch (err) {
    applyError(resp, err);
    Logger.e(LogTag.Worker, 'connect FAILED connId=' + req.connId + ' kind=' + resp.errorKind + ' err=' + resp.errorMessage);
    try {
      await conn.close();
    } catch (e) {
      Logger.d(LogTag.Worker, 'close after failed connect: ' + (e as Error).message);
    }
  }
  workerPort.postMessage(resp);
}

async function handleListDatabases(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const conn = sessions.get(req.connId);
  if (conn === undefined) {
    applyError(resp, OrcaSqlError.protocol('No active session \u2014 reconnect and try again.'));
    workerPort.postMessage(resp);
    return;
  }
  try {
    Logger.d(LogTag.Worker, 'listDatabases connId=' + req.connId);
    const result = await conn.query('SHOW DATABASES');
    const names: string[] = [];
    for (const row of result.rows) {
      const c = row[0];
      names.push(c === null ? '' : (typeof c === 'string' ? c : String(c)));
    }
    resp.ok = true;
    resp.dataJson = JSON.stringify(names);
    Logger.d(LogTag.Worker, 'listDatabases OK rows=' + names.length);
  } catch (err) {
    applyError(resp, err);
    Logger.e(LogTag.Worker, 'listDatabases FAILED kind=' + resp.errorKind + ' err=' + resp.errorMessage);
  }
  workerPort.postMessage(resp);
}

async function handleListObjects(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const conn = sessions.get(req.connId);
  if (conn === undefined) {
    applyError(resp, OrcaSqlError.protocol('No active session \u2014 reconnect and try again.'));
    workerPort.postMessage(resp);
    return;
  }
  try {
    const result = await conn.query(objectQuery(req.objectType, req.schema));
    const withSub = req.objectType === 'routines';
    const rows: ObjRow[] = [];
    for (const row of result.rows) {
      const o = new ObjRow();
      const c = row[0];
      o.name = c === null ? '' : (typeof c === 'string' ? c : String(c));
      if (withSub && row.length > 1) {
        const t = row[1];
        o.sub = t === null ? '' : (typeof t === 'string' ? t : String(t));
      }
      rows.push(o);
    }
    resp.ok = true;
    resp.dataJson = JSON.stringify(rows);
  } catch (err) {
    applyError(resp, err);
  }
  workerPort.postMessage(resp);
}

async function handleDisconnect(req: RpcRequest): Promise<void> {
  const resp = newResponse(req);
  const conn = sessions.get(req.connId);
  if (conn !== undefined) {
    sessions.delete(req.connId);
    try {
      await conn.close();
    } catch (e) {
      Logger.d(LogTag.Worker, 'close on disconnect connId=' + req.connId + ': ' + (e as Error).message);
    }
  }
  resp.ok = true;
  workerPort.postMessage(resp);
}
