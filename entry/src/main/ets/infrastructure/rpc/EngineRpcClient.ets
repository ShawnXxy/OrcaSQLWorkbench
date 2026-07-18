import { worker, MessageEvents, ErrorEvent } from '@kit.ArkTS';
import { ConnectionConfig, OrcaSqlError, OrcaSqlErrorKind, Logger, LogTag } from '@arkdb/mysql';
import { RpcRequest, RpcResponse } from './RpcMessages';

/** Result of a connect / test, surfaced to the UI (main-thread view model). */
export class TestResult {
  ok: boolean = false;
  serverVersion: string = '';
  serverFamily: string = '';
  tlsActive: boolean = false;
  errorMessage: string = '';
}

/** One row of a metadata listing (sub carries e.g. a routine's PROCEDURE/FUNCTION type). */
export interface ObjectRow {
  name: string;
  sub: string;
}

interface Pending {
  resolve: (r: RpcResponse) => void;
  reject: (e: Object) => void;
  started: number;
}

/**
 * Promise-based RPC client to the headless engine running in a Worker.
 * Requests are correlated by a monotonically increasing id; each public method
 * maps the raw RpcResponse to its own typed result.
 */
export class EngineRpcClient {
  private w: worker.ThreadWorker;
  private pending: Map<number, Pending> = new Map();
  private nextId: number = 1;

  constructor(logDir: string, logLevel: number) {
    this.w = new worker.ThreadWorker('entry/ets/workers/engine.worker.ets');
    this.w.onmessage = (e: MessageEvents): void => {
      const resp = e.data as RpcResponse;
      const p = this.pending.get(resp.id);
      if (p !== undefined) {
        this.pending.delete(resp.id);
        const dur = Date.now() - p.started;
        Logger.d(LogTag.Rpc, '<- ' + resp.op + ' id=' + resp.id + ' ok=' + resp.ok + ' dur=' + dur +
          'ms dataLen=' + resp.dataJson.length + (resp.ok ? '' : ' err=' + resp.errorMessage));
        p.resolve(resp);
      } else {
        Logger.w(LogTag.Rpc, 'no pending for id=' + resp.id);
      }
    };
    this.w.onerror = (e: ErrorEvent): void => {
      Logger.e(LogTag.Rpc, 'worker error: ' + e.message);
      this.rejectAll(new Error('Worker error: ' + e.message));
    };
    // Push logging config to the worker thread (fire-and-forget; no response expected).
    const init = new RpcRequest();
    init.op = 'init';
    init.logDir = logDir;
    init.logLevel = logLevel;
    this.w.postMessage(init);
  }

  testConnection(cfg: ConnectionConfig, password: string): Promise<TestResult> {
    const req = new RpcRequest();
    req.op = 'test';
    this.fillConn(req, cfg, password);
    return this.send(req).then((r: RpcResponse): TestResult => toTestResult(r));
  }

  openSession(connId: string, cfg: ConnectionConfig, password: string): Promise<TestResult> {
    const req = new RpcRequest();
    req.op = 'connect';
    req.connId = connId;
    this.fillConn(req, cfg, password);
    return this.send(req).then((r: RpcResponse): TestResult => toTestResult(r));
  }

  listDatabases(connId: string): Promise<string[]> {
    const req = new RpcRequest();
    req.op = 'listDatabases';
    req.connId = connId;
    return this.send(req).then((r: RpcResponse): string[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list databases');
      }
      return JSON.parse(r.dataJson) as string[];
    });
  }

  listObjects(connId: string, schema: string, objectType: string): Promise<ObjectRow[]> {
    const req = new RpcRequest();
    req.op = 'listObjects';
    req.connId = connId;
    req.schema = schema;
    req.objectType = objectType;
    return this.send(req).then((r: RpcResponse): ObjectRow[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list objects');
      }
      return JSON.parse(r.dataJson) as ObjectRow[];
    });
  }

  closeSession(connId: string): Promise<void> {
    const req = new RpcRequest();
    req.op = 'disconnect';
    req.connId = connId;
    return this.send(req).then((r: RpcResponse): void => {});
  }

  terminate(): void {
    this.w.terminate();
  }

  private fillConn(req: RpcRequest, cfg: ConnectionConfig, password: string): void {
    req.host = cfg.host;
    req.port = cfg.port;
    req.user = cfg.user;
    req.password = password;
    req.database = cfg.defaultSchema !== undefined ? cfg.defaultSchema : '';
    req.sslMode = String(cfg.ssl.mode);
    req.connectTimeoutMs = cfg.connectTimeoutMs;
    req.charset = cfg.charset;
    req.autocommit = cfg.autocommit;
    req.driverId = cfg.driverId;
  }

  private send(req: RpcRequest): Promise<RpcResponse> {
    const id = this.nextId;
    this.nextId = this.nextId + 1;
    req.id = id;
    Logger.d(LogTag.Rpc, '-> ' + req.op + ' id=' + id + ' connId=' + req.connId);
    const started = Date.now();
    return new Promise<RpcResponse>(
      (resolve: (r: RpcResponse) => void, reject: (e: Object) => void): void => {
        this.pending.set(id, { resolve: resolve, reject: reject, started: started });
        this.w.postMessage(req);
      });
  }

  private rejectAll(err: Object): void {
    this.pending.forEach((p: Pending): void => {
      p.reject(err);
    });
    this.pending.clear();
  }
}

function toTestResult(r: RpcResponse): TestResult {
  const out = new TestResult();
  out.ok = r.ok;
  out.serverVersion = r.serverVersion;
  out.serverFamily = r.serverFamily;
  out.tlsActive = r.tlsActive;
  out.errorMessage = r.errorMessage;
  return out;
}

function kindFromString(s: string): OrcaSqlErrorKind {
  switch (s) {
    case 'network':
      return OrcaSqlErrorKind.Network;
    case 'tls':
      return OrcaSqlErrorKind.Tls;
    case 'auth':
      return OrcaSqlErrorKind.Auth;
    case 'server':
      return OrcaSqlErrorKind.Server;
    case 'timeout':
      return OrcaSqlErrorKind.Timeout;
    case 'cancelled':
      return OrcaSqlErrorKind.Cancelled;
    case 'validation':
      return OrcaSqlErrorKind.Validation;
    default:
      return OrcaSqlErrorKind.Protocol;
  }
}

/** Rebuild a typed OrcaSqlError from an RpcResponse so kind/code/sqlState survive the bridge. */
function rpcError(r: RpcResponse, fallback: string): OrcaSqlError {
  const msg = r.errorMessage.length > 0 ? r.errorMessage : fallback;
  const code = r.errorCode !== 0 ? r.errorCode : undefined;
  const sqlState = r.errorSqlState.length > 0 ? r.errorSqlState : undefined;
  return new OrcaSqlError(kindFromString(r.errorKind), msg, code, sqlState);
}
