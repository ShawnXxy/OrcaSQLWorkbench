import { worker, MessageEvents, ErrorEvent } from '@kit.ArkTS';
import { ConnectionConfig } from '@arkdb/mysql';
import { TestRequest, RpcResponse } from './RpcMessages';

/** Result of a Test Connection, surfaced to the dialog (main-thread view model). */
export class TestResult {
  ok: boolean = false;
  serverVersion: string = '';
  serverFamily: string = '';
  tlsActive: boolean = false;
  errorMessage: string = '';
}

interface Pending {
  resolve: (r: TestResult) => void;
  reject: (e: Object) => void;
}

/**
 * Promise-based RPC client to the headless engine running in a Worker.
 * Requests are correlated by a monotonically increasing id.
 */
export class CoreClient {
  private w: worker.ThreadWorker;
  private pending: Map<number, Pending> = new Map();
  private nextId: number = 1;

  constructor() {
    this.w = new worker.ThreadWorker('entry/ets/workers/core.worker.ets');
    this.w.onmessage = (e: MessageEvents): void => {
      const resp = e.data as RpcResponse;
      const p = this.pending.get(resp.id);
      if (p !== undefined) {
        this.pending.delete(resp.id);
        p.resolve(toTestResult(resp));
      }
    };
    this.w.onerror = (e: ErrorEvent): void => {
      this.rejectAll(new Error('Worker error: ' + e.message));
    };
  }

  testConnection(cfg: ConnectionConfig, password: string): Promise<TestResult> {
    const id = this.nextId;
    this.nextId = this.nextId + 1;

    const req = new TestRequest();
    req.id = id;
    req.op = 'test';
    req.host = cfg.host;
    req.port = cfg.port;
    req.user = cfg.user;
    req.password = password;
    req.database = cfg.defaultSchema !== undefined ? cfg.defaultSchema : '';
    req.sslMode = String(cfg.ssl.mode);
    req.connectTimeoutMs = cfg.connectTimeoutMs;
    req.charset = cfg.charset;
    req.driverId = cfg.driverId;

    return new Promise<TestResult>(
      (resolve: (r: TestResult) => void, reject: (e: Object) => void): void => {
        this.pending.set(id, { resolve: resolve, reject: reject });
        this.w.postMessage(req);
      });
  }

  private rejectAll(err: Object): void {
    this.pending.forEach((p: Pending): void => {
      p.reject(err);
    });
    this.pending.clear();
  }

  terminate(): void {
    this.w.terminate();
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
