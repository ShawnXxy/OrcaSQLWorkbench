import { worker, ThreadWorkerGlobalScope, MessageEvents } from '@kit.ArkTS';
import { ConnectionConfig, SslConfig, SslMode, MySqlConnection, OrcaSqlError } from '@arkdb/mysql';
import { TestRequest, RpcResponse } from '../viewmodel/RpcMessages';

/**
 * Engine worker — hosts the headless @arkdb/mysql driver off the UI thread.
 * Handles RPC requests posted by CoreClient and replies with a flat RpcResponse.
 */
const workerPort: ThreadWorkerGlobalScope = worker.workerPort;

workerPort.onmessage = (e: MessageEvents): void => {
  handleTest(e.data as TestRequest);
};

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

async function handleTest(req: TestRequest): Promise<void> {
  const resp = new RpcResponse();
  resp.id = req.id;

  const cfg = new ConnectionConfig();
  cfg.driverId = req.driverId;
  cfg.name = 'test';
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

  const conn = new MySqlConnection(cfg, req.password);
  try {
    await conn.connect();
    await conn.ping();
    resp.ok = true;
    resp.serverVersion = conn.serverInfo.version;
    resp.serverFamily = String(conn.serverInfo.family);
    resp.tlsActive = conn.serverInfo.tlsActive;
  } catch (err) {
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
  try {
    await conn.close();
  } catch (e) {
    // ignore — best-effort close
  }
  workerPort.postMessage(resp);
}
