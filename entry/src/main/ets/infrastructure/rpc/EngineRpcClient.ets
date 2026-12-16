import { AppLogTag } from '../logging/AppLogTag';
import { MessageEvents, ErrorEvent } from '@kit.ArkTS';
import { fileShare } from '@kit.CoreFileKit';
import { ConnectionConfig, ConnectionDeadline, ConnectionTimerPort, SystemConnectionTimerPort,
  DatabaseSessionStatus, InnoDbSnapshot, QueryActivitySnapshot, QueryOptions,
  ReplicationSnapshot, ServerMetricsCategory, ServerOverviewSnapshot, ServerProcessSnapshot, SslMode,
  ArkDbError, ArkDbErrorKind, Logger } from '@arkdb/mysql';
import { MetadataCatalogSource, MetadataColumn, MetadataForeignKey, MetadataIndex, MetadataObject } from
  '../metadata/MetadataModels';
import { decodeMetadataColumns, decodeMetadataForeignKeys, decodeMetadataIndexes, decodeMetadataObjects,
  decodeMetadataSchemas } from '../metadata/MetadataRpcCodec';
import { decodeInnoDbMetrics, decodeQueryActivity, decodeReplicationStatus, decodeServerOverview,
  decodeServerProcesses, isMetricsDataOperation, isMetricsOperation, metricsSessionId,
  validateMetricsRequestEnvelope, validateMetricsResponseEnvelope } from
  '../metrics/ServerMetricsRpcCodec';
import { METRICS_RPC_DEADLINE_MS } from '../metrics/ServerMetricsModels';
import { PendingRpcRegistry, PendingRpcRequest } from './PendingRpcRegistry';
import { RPC_PROTOCOL_VERSION, RpcEvent, RpcRequest, RpcResponse } from './RpcMessages';
import { EngineWorkerPort, ThreadEngineWorkerPort } from './EngineWorkerPort';

export interface EngineRpcTimerPort extends ConnectionTimerPort {}

class SystemEngineRpcTimerPort extends SystemConnectionTimerPort implements EngineRpcTimerPort {}

/** Result of a connect / test, surfaced to the UI (main-thread view model). */
export class TestResult {
  ok: boolean = false;
  serverProduct: string = '';
  serverVersion: string = '';
  serverFamily: string = '';
  tlsActive: boolean = false;
  supportsTransactions: boolean = false;
  supportsStreamingResults: boolean = false;
  supportsMultipleResults: boolean = false;
  supportsGracefulCancel: boolean = false;
  supportsExplain: boolean = false;
  supportsServerMetrics: boolean = false;
  autocommit: boolean = true;
  inTransaction: boolean = false;
  errorMessage: string = '';
}

export class StatementExecutionHandle {
  readonly requestId: number;
  readonly finalResponse: Promise<RpcResponse>;
  private acknowledgeChunk: (sequence: number) => void;
  private workerAvailableCheck: () => boolean;
  private requestWasPostedCheck: () => boolean;
  private active: boolean = true;

  constructor(requestId: number, finalResponse: Promise<RpcResponse>, acknowledgeChunk: (sequence: number) => void,
    workerAvailableCheck: () => boolean = (): boolean => true,
    requestWasPostedCheck: () => boolean = (): boolean => true) {
    this.requestId = requestId;
    this.finalResponse = finalResponse;
    this.acknowledgeChunk = acknowledgeChunk;
    this.workerAvailableCheck = workerAvailableCheck;
    this.requestWasPostedCheck = requestWasPostedCheck;
    finalResponse.then(
      (response: RpcResponse): void => { this.active = false; },
      (error: Object): void => { this.active = false; }
    );
  }

  get workerAvailable(): boolean {
    return this.workerAvailableCheck();
  }

  get requestWasPosted(): boolean {
    return this.requestWasPostedCheck();
  }

  acknowledge(sequence: number): void {
    if (this.active && this.workerAvailable && Number.isSafeInteger(sequence) && sequence >= 0) {
      this.acknowledgeChunk(sequence);
    }
  }
}

/**
 * Promise-based RPC client to the headless engine running in a Worker.
 * Requests are correlated by a monotonically increasing id; each public method
 * maps the raw RpcResponse to its own typed result.
 */
export class EngineRpcClient implements MetadataCatalogSource {
  private w: EngineWorkerPort;
  private timers: EngineRpcTimerPort;
  private activatePermissions: (config: ConnectionConfig) => Promise<void>;
  private pending: PendingRpcRegistry = new PendingRpcRegistry();
  private lifecycleGuards: Map<number, (error: Object) => void> = new Map();
  private nextId: number = 1;
  private nextLifecycleGuardId: number = 1;
  private terminated: boolean = false;
  private shutdownPromise: Promise<void> | null = null;
  private metricsClosePromises: Map<string, Promise<void>> = new Map<string, Promise<void>>();
  private failureListener: (message: string) => void;

  get pendingRequestCount(): number {
    return this.pending.size;
  }

  get isTerminated(): boolean {
    return this.terminated;
  }

  constructor(logDir: string, logLevel: number, failureListener: (message: string) => void,
    workerPort: EngineWorkerPort = new ThreadEngineWorkerPort('entry/ets/workers/engine.worker.ets'),
    timerPort: EngineRpcTimerPort = new SystemEngineRpcTimerPort(),
    activatePermissions: (config: ConnectionConfig) => Promise<void> = activateTlsPermissions) {
    this.failureListener = failureListener;
    this.w = workerPort;
    this.timers = timerPort;
    this.activatePermissions = activatePermissions;
    this.w.setMessageHandler((e: MessageEvents): void => {
      const payload = e.data as Object;
      if (payload === null || typeof payload !== 'object') {
        this.failWorker(new Error('Malformed Engine Worker message.'), 'malformed-message');
        return;
      }
      const message = e.data as RpcResponse;
      if (message.messageType === 'event') {
        const event = e.data as RpcEvent;
        if (!validRpcEvent(event)) {
          this.failWorker(new Error('Malformed Engine Worker event.'), 'malformed-message');
          return;
        }
        this.receiveEvent(event);
        return;
      }
      const resp = e.data as RpcResponse;
      if (!validRpcResponse(resp)) {
        this.failWorker(new Error('Malformed Engine Worker response.'), 'malformed-message');
        return;
      }
      if (resp.version !== RPC_PROTOCOL_VERSION) {
        this.failWorker(new Error('Unsupported RPC response version: ' + resp.version),
          'response-version');
        return;
      }
      if (isMetricsOperation(resp.op)) {
        try {
          validateMetricsResponseEnvelope(resp);
        } catch (error) {
          this.failWorker(ArkDbError.protocol('Malformed server metrics response.'), 'metrics-response');
          return;
        }
      }
      const pending = this.pending.get(resp.id);
      if (pending === null) {
        Logger.w(AppLogTag.Rpc, 'no pending for id=' + resp.id);
        return;
      }
      if (!pending.matchesResponse(resp)) {
        this.failWorker(new Error('Engine Worker response context mismatch.'),
          'response-correlation');
        return;
      }
      const p = this.pending.take(resp.id);
      if (p === null) {
        this.failWorker(new Error('Engine Worker response correlation failed.'),
          'response-correlation');
        return;
      }
      if (p.timerId !== 0) this.timers.cancel(p.timerId);
      const dur = Date.now() - p.started;
      Logger.d(AppLogTag.Rpc, '<- ' + resp.op + ' id=' + resp.id + ' ok=' + resp.ok + ' dur=' + dur +
        'ms dataLen=' + resp.dataJson.length +
        (resp.ok ? '' : ' kind=' + resp.errorKind + ' code=' + resp.errorCode));
      p.resolve(resp);
    });
    this.w.setErrorHandler((e: ErrorEvent): void => {
      this.failWorker(new Error('Engine Worker failed.'), 'error', -1, e as Object);
    });
    this.w.setMessageErrorHandler((e: MessageEvents): void => {
      this.failWorker(new Error('Engine Worker message deserialization error.'), 'messageerror');
    });
    this.w.setExitHandler((code: number): void => {
      this.failWorker(new Error('Engine Worker exited.'), 'exit', code);
    });
    // Push logging config to the worker thread (fire-and-forget; no response expected).
    const init = new RpcRequest();
    init.op = 'init';
    init.logDir = logDir;
    init.logLevel = logLevel;
    try {
      this.w.postMessage(init);
    } catch (cause) {
      const error = new Error('Engine Worker post failed.');
      this.failWorker(error, 'post', -1, cause as Object, true);
    }
  }

  guardLifecycle<T>(operation: Promise<T>): Promise<T> {
    if (this.terminated) {
      // The terminal rejection is authoritative; still observe the already-started operation.
      operation.catch((error: Object): void => {});
      return Promise.reject(new Error('Engine Worker disconnected; reconnect to continue.'));
    }
    const guardId = this.nextLifecycleGuardId;
    this.nextLifecycleGuardId++;
    return new Promise<T>((resolve: (value: T) => void, reject: (error: Object) => void): void => {
      let settled = false;
      this.lifecycleGuards.set(guardId, (error: Object): void => {
        if (settled) return;
        settled = true;
        this.lifecycleGuards.delete(guardId);
        reject(error);
      });
      operation.then(
        (value: T): void => {
          if (settled) return;
          settled = true;
          this.lifecycleGuards.delete(guardId);
          if (this.terminated) {
            reject(new Error('Engine Worker disconnected; reconnect to continue.'));
          } else {
            resolve(value);
          }
        },
        (error: Object): void => {
          if (settled) return;
          settled = true;
          this.lifecycleGuards.delete(guardId);
          reject(error);
        }
      );
    });
  }

  testConnection(cfg: ConnectionConfig, password: string, driverId: string = 'mysql'): Promise<TestResult> {
    const req = new RpcRequest();
    req.op = 'test';
    this.fillConn(req, cfg, password, driverId);
    return this.sendOpening(req, cfg).then((r: RpcResponse): TestResult => toTestResult(r));
  }

  openSession(connId: string, cfg: ConnectionConfig, password: string,
    canPost?: () => boolean, driverId: string = 'mysql'): Promise<TestResult> {
    const req = new RpcRequest();
    req.op = 'connect';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    this.fillConn(req, cfg, password, driverId);
    return this.sendOpening(req, cfg, canPost).then((r: RpcResponse): TestResult => toTestResult(r));
  }

  openEditorSession(profileId: string, sessionId: string, tabId: string,
    cfg: ConnectionConfig, password: string, canPost?: () => boolean,
    driverId: string = 'mysql', initialSchema: string = ''): Promise<TestResult> {
    const req = new RpcRequest();
    req.op = 'openEditorSession';
    req.connId = sessionId;
    req.profileId = profileId;
    req.sessionId = sessionId;
    req.sessionKind = 'editor';
    req.tabId = tabId;
    this.fillConn(req, cfg, password, driverId);
    if (initialSchema.length > 0) {
      req.schema = initialSchema;
    }
    return this.sendOpening(req, cfg, canPost).then((r: RpcResponse): TestResult => toTestResult(r));
  }

  openMetricsSession(profileId: string, cfg: ConnectionConfig, password: string,
    driverId: string = 'mysql'): Promise<TestResult> {
    const req = this.metricsRequest('openMetricsSession', profileId);
    this.fillConn(req, cfg, password, driverId);
    return activateTlsPermissions(cfg).then(
      (): Promise<RpcResponse> => this.send(req, undefined, METRICS_RPC_DEADLINE_MS)
    ).then((response: RpcResponse): TestResult => {
      validateMetricsResponseEnvelope(response);
      if (!response.ok) throw rpcError(response, 'Failed to open metrics session');
      return toTestResult(response);
    });
  }

  closeMetricsSession(profileId: string): Promise<void> {
    const existing = this.metricsClosePromises.get(profileId);
    if (existing !== undefined) return existing;
    const req = this.metricsRequest('closeMetricsSession', profileId);
    const closing = this.send(req, undefined, METRICS_RPC_DEADLINE_MS).then((response: RpcResponse): void => {
      validateMetricsResponseEnvelope(response);
      if (!response.ok) throw rpcError(response, 'Failed to close metrics session');
    });
    this.metricsClosePromises.set(profileId, closing);
    closing.then(
      (): void => { this.clearMetricsClose(profileId, closing); },
      (error: Object): void => { this.clearMetricsClose(profileId, closing); }
    );
    return closing;
  }

  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    return this.sendMetricsRead('readServerOverview', profileId).then(
      (response: RpcResponse): ServerMetricsCategory<ServerOverviewSnapshot> => {
        if (!response.ok) throw rpcError(response, 'Failed to read server overview');
        return decodeServerOverview(response);
      }
    );
  }

  listServerProcesses(profileId: string, limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      return Promise.reject(ArkDbError.validation('Process metrics limit must be between 1 and 100.'));
    }
    const req = this.metricsRequest('listServerProcesses', profileId);
    req.metricsLimit = limit;
    return this.send(req, undefined, METRICS_RPC_DEADLINE_MS).then(
      (response: RpcResponse): ServerMetricsCategory<ServerProcessSnapshot> => {
        if (!response.ok) throw rpcError(response, 'Failed to list server processes');
        return decodeServerProcesses(response);
      }
    );
  }

  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    return this.sendMetricsRead('readInnoDbMetrics', profileId).then(
      (response: RpcResponse): ServerMetricsCategory<InnoDbSnapshot> => {
        if (!response.ok) throw rpcError(response, 'Failed to read InnoDB metrics');
        return decodeInnoDbMetrics(response);
      }
    );
  }

  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    return this.sendMetricsRead('readQueryActivity', profileId).then(
      (response: RpcResponse): ServerMetricsCategory<QueryActivitySnapshot> => {
        if (!response.ok) throw rpcError(response, 'Failed to read query activity');
        return decodeQueryActivity(response);
      }
    );
  }

  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    return this.sendMetricsRead('readReplicationStatus', profileId).then(
      (response: RpcResponse): ServerMetricsCategory<ReplicationSnapshot> => {
        if (!response.ok) throw rpcError(response, 'Failed to read replication status');
        return decodeReplicationStatus(response);
      }
    );
  }

  executeStatement(profileId: string, sessionId: string, runId: string, statementId: string,
    sql: string, options: QueryOptions, onEvent: (event: RpcEvent) => void): StatementExecutionHandle {
    const req = new RpcRequest();
    req.op = 'executeStatement';
    req.profileId = profileId;
    req.sessionId = sessionId;
    req.sessionKind = 'editor';
    req.runId = runId;
    req.statementId = statementId;
    req.sql = sql;
    req.statementTimeoutMs = options.statementTimeoutMs;
    req.maxRows = options.maxRows;
    req.maxChunkRows = options.maxChunkRows;
    req.maxChunkBytes = options.maxChunkBytes;
    req.maxResultBytes = options.maxResultBytes;
    req.maxResultSets = options.maxResultSets;
    req.maxDrainBytes = options.maxDrainBytes;
    req.maxDrainTimeMs = options.maxDrainTimeMs;
    let requestWasPosted = false;
    const finalResponse = this.send(req, onEvent, 0, (): void => {
      requestWasPosted = true;
    });
    return new StatementExecutionHandle(req.id, finalResponse, (sequence: number): void => {
      this.acknowledgeStatementChunk(req, sequence);
    }, (): boolean => !this.terminated, (): boolean => requestWasPosted);
  }

  listDatabases(connId: string): Promise<string[]> {
    const req = new RpcRequest();
    req.op = 'listDatabases';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    return this.send(req, undefined, 30000).then((r: RpcResponse): string[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list databases');
      }
      return decodeMetadataSchemas(r.dataJson);
    });
  }

  listObjects(connId: string, schema: string, objectType: string): Promise<MetadataObject[]> {
    const req = new RpcRequest();
    req.op = 'listObjects';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    req.schema = schema;
    req.objectType = objectType;
    return this.send(req, undefined, 30000).then((r: RpcResponse): MetadataObject[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list objects');
      }
      return decodeMetadataObjects(r.dataJson);
    });
  }

  listColumns(connId: string, schema: string, objectName: string): Promise<MetadataColumn[]> {
    const req = new RpcRequest();
    req.op = 'listColumns';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    req.schema = schema;
    req.objectName = objectName;
    return this.send(req, undefined, 30000).then((r: RpcResponse): MetadataColumn[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list columns');
      }
      return decodeMetadataColumns(r.dataJson);
    });
  }

  listIndexes(connId: string, schema: string, objectName: string): Promise<MetadataIndex[]> {
    const req = new RpcRequest();
    req.op = 'listIndexes';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    req.schema = schema;
    req.objectName = objectName;
    return this.send(req, undefined, 30000).then((r: RpcResponse): MetadataIndex[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list indexes');
      }
      return decodeMetadataIndexes(r.dataJson);
    });
  }

  listForeignKeys(connId: string, schema: string, objectName: string): Promise<MetadataForeignKey[]> {
    const req = new RpcRequest();
    req.op = 'listForeignKeys';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    req.schema = schema;
    req.objectName = objectName;
    return this.send(req, undefined, 30000).then((r: RpcResponse): MetadataForeignKey[] => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to list foreign keys');
      }
      return decodeMetadataForeignKeys(r.dataJson);
    });
  }

  closeSession(connId: string): Promise<void> {
    const req = new RpcRequest();
    req.op = 'disconnect';
    req.connId = connId;
    req.profileId = connId;
    req.sessionId = connId;
    req.sessionKind = 'browser';
    return this.send(req).then((r: RpcResponse): void => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to close profile sessions');
      }
    });
  }

  closeEditorSession(profileId: string, sessionId: string): Promise<void> {
    const req = this.editorSessionRequest('closeEditorSession', profileId, sessionId);
    return this.send(req).then((r: RpcResponse): void => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to close editor session');
      }
    });
  }

  forceDisconnectEditorSession(profileId: string, sessionId: string, statementId: string): Promise<void> {
    const req = this.editorSessionRequest('forceDisconnectEditorSession', profileId, sessionId);
    req.statementId = statementId;
    return this.send(req).then((r: RpcResponse): void => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to force-disconnect editor session');
      }
    });
  }

  changeSchema(profileId: string, sessionId: string, schema: string): Promise<DatabaseSessionStatus> {
    const req = this.editorSessionRequest('changeSchema', profileId, sessionId);
    req.schema = schema;
    return this.sendStatusCommand(req, 'Failed to change schema');
  }

  setAutocommit(profileId: string, sessionId: string, enabled: boolean): Promise<DatabaseSessionStatus> {
    const req = this.editorSessionRequest('setAutocommit', profileId, sessionId);
    req.autocommit = enabled;
    return this.sendStatusCommand(req, 'Failed to change autocommit');
  }

  commit(profileId: string, sessionId: string): Promise<DatabaseSessionStatus> {
    return this.sendStatusCommand(this.editorSessionRequest('commit', profileId, sessionId),
      'Commit failed');
  }

  rollback(profileId: string, sessionId: string): Promise<DatabaseSessionStatus> {
    return this.sendStatusCommand(this.editorSessionRequest('rollback', profileId, sessionId),
      'Rollback failed');
  }

  pingSession(profileId: string, sessionId: string): Promise<DatabaseSessionStatus> {
    return this.sendStatusCommand(this.editorSessionRequest('pingSession', profileId, sessionId),
      'Session ping failed', 30000);
  }

  cancelStatement(profileId: string, sessionId: string, statementId: string): Promise<void> {
    const req = this.editorSessionRequest('cancelStatement', profileId, sessionId);
    req.statementId = statementId;
    return this.send(req).then((r: RpcResponse): void => {
      if (!r.ok) {
        throw rpcError(r, 'Failed to cancel statement');
      }
    });
  }

  terminate(): void {
    this.failWorker(new Error('Engine Worker terminated.'), 'terminate');
  }

  shutdownWorker(): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    if (this.terminated) return Promise.resolve();
    const req = new RpcRequest();
    req.op = 'shutdownWorker';
    this.shutdownPromise = this.send(req, undefined, METRICS_RPC_DEADLINE_MS).then(
      (response: RpcResponse): void => {
        if (!response.ok) throw rpcError(response, 'Engine Worker shutdown failed');
      }
    ).then(
      (): void => {
        this.completeGracefulShutdown();
      },
      (error: Object): void => {
        this.completeGracefulShutdown();
        throw error as Error;
      }
    );
    return this.shutdownPromise;
  }

  private fillConn(req: RpcRequest, cfg: ConnectionConfig, password: string, driverId: string): void {
    req.host = cfg.host;
    req.port = cfg.port;
    req.user = cfg.user;
    req.password = password;
    req.database = cfg.defaultSchema !== undefined ? cfg.defaultSchema : '';
    req.sslMode = String(cfg.ssl.mode);
    req.sslCaCertPath = cfg.ssl.caCertPath !== undefined ? cfg.ssl.caCertPath : '';
    req.sslClientCertPath = cfg.ssl.clientCertPath !== undefined ? cfg.ssl.clientCertPath : '';
    req.sslClientKeyPath = cfg.ssl.clientKeyPath !== undefined ? cfg.ssl.clientKeyPath : '';
    req.sslTlsVersions = cfg.ssl.tlsVersions !== undefined ? cfg.ssl.tlsVersions.join(',') : '';
    req.sslCipherSuites = cfg.ssl.cipherSuites !== undefined ? cfg.ssl.cipherSuites : '';
    req.connectTimeoutMs = cfg.connectTimeoutMs;
    req.autocommit = cfg.autocommit;
    req.driverId = driverId;
  }

  private editorSessionRequest(op: string, profileId: string, sessionId: string): RpcRequest {
    const req = new RpcRequest();
    req.op = op;
    req.profileId = profileId;
    req.sessionId = sessionId;
    req.sessionKind = 'editor';
    return req;
  }

  private metricsRequest(op: string, profileId: string): RpcRequest {
    const req = new RpcRequest();
    const sessionId = metricsSessionId(profileId);
    req.op = op;
    req.connId = sessionId;
    req.profileId = profileId;
    req.sessionId = sessionId;
    req.sessionKind = 'metrics';
    return req;
  }

  private sendMetricsRead(op: string, profileId: string): Promise<RpcResponse> {
    return this.send(this.metricsRequest(op, profileId), undefined, METRICS_RPC_DEADLINE_MS).then(
      (response: RpcResponse): RpcResponse => {
        validateMetricsResponseEnvelope(response);
        return response;
      }
    );
  }

  private sendStatusCommand(req: RpcRequest, fallback: string, timeoutMs: number = 0): Promise<DatabaseSessionStatus> {
    return this.send(req, undefined, timeoutMs).then((r: RpcResponse): DatabaseSessionStatus => {
      if (!r.ok) {
        throw rpcError(r, fallback);
      }
      const status = new DatabaseSessionStatus();
      status.autocommit = r.autocommit;
      status.inTransaction = r.inTransaction;
      return status;
    });
  }

  private send(req: RpcRequest, onEvent?: (event: RpcEvent) => void,
    timeoutMs: number = 0, onPosted?: () => void): Promise<RpcResponse> {
    if (this.terminated) return Promise.reject(new Error('Engine Worker is terminated.'));
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) {
      return Promise.reject(new Error('RPC timeout must be a non-negative integer.'));
    }
    const id = this.nextId;
    this.nextId = this.nextId + 1;
    req.id = id;
    if (isMetricsOperation(req.op)) {
      try {
        validateMetricsRequestEnvelope(req);
      } catch (error) {
        return Promise.reject(error as Error);
      }
    }
    Logger.d(AppLogTag.Rpc, '-> ' + req.op + ' id=' + id + ' connId=' + req.connId);
    const started = Date.now();
    return new Promise<RpcResponse>(
      (resolve: (r: RpcResponse) => void, reject: (e: Object) => void): void => {
        const timerId = timeoutMs > 0 ? this.timers.schedule((): void => {
          this.timeoutRequest(id);
        }, timeoutMs) : 0;
        this.pending.add(new PendingRpcRequest(id, req.op, resolve, reject, started,
          timerId, onEvent, req));
        try {
          this.w.postMessage(req);
          if (onPosted !== undefined) onPosted();
        } catch (error) {
          this.failWorker(new Error('Engine Worker post failed.'), 'post', -1, error as Object);
        }
      });
  }

  private async sendOpening(req: RpcRequest, config: ConnectionConfig,
    canPost?: () => boolean): Promise<RpcResponse> {
    const preflight = new ConnectionDeadline(req.connectTimeoutMs, this.timers);
    req.openDeadlineMs = preflight.expiresAtMs;
    try {
      const snapshot = config.clone();
      await this.guardLifecycle(preflight.wait((): Promise<void> => this.activatePermissions(snapshot)));
      if (canPost !== undefined && !canPost()) throw new Error('Connection request superseded.');
      const remaining = preflight.remainingMs();
      preflight.dispose();
      // The Worker uses the original deadline; this allowance is only for bounded cleanup and delivery.
      const responseDeadline = new ConnectionDeadline(
        Math.min(Number.MAX_SAFE_INTEGER, remaining + 5000), this.timers);
      try {
        return await responseDeadline.wait((): Promise<RpcResponse> => this.send(req));
      } catch (error) {
        if (error instanceof ArkDbError && error.kind === ArkDbErrorKind.Timeout) {
          const pending = this.pending.take(req.id);
          if (pending !== null) pending.reject(error);
          this.cancelOpening(req.id);
        }
        throw error as Error;
      } finally {
        responseDeadline.dispose();
      }
    } finally {
      preflight.dispose();
    }
  }

  private cancelOpening(requestId: number): void {
    if (this.terminated || requestId <= 0) return;
    const cancel = new RpcRequest();
    cancel.op = 'cancelOpening';
    cancel.targetRequestId = requestId;
    try {
      this.w.postMessage(cancel);
    } catch (error) {
      this.failWorker(new Error('Engine Worker post failed.'), 'post', -1, error as Object);
    }
  }

  private timeoutRequest(id: number): void {
    const pending = this.pending.take(id);
    if (pending === null) return;
    const timeout = ArkDbError.timeout('RPC request timed out: ' + pending.op);
    if (isMetricsDataOperation(pending.op) || pending.op === 'openMetricsSession') {
      pending.reject(timeout);
      this.observeMetricsTimeoutCleanup(pending.profileId);
      return;
    }
    pending.reject(timeout);
  }

  private observeMetricsTimeoutCleanup(profileId: string): void {
    this.closeMetricsSession(profileId).then(
      (): void => {},
      (error: Object): void => { Logger.w(AppLogTag.Rpc, 'Server metrics timeout cleanup failed'); }
    );
  }

  private clearMetricsClose(profileId: string, closing: Promise<void>): void {
    if (this.metricsClosePromises.get(profileId) === closing) {
      this.metricsClosePromises.delete(profileId);
    }
  }

  private acknowledgeStatementChunk(execution: RpcRequest, sequence: number): void {
    if (this.terminated) return;
    const ack = new RpcRequest();
    ack.op = 'chunkAck';
    ack.profileId = execution.profileId;
    ack.sessionId = execution.sessionId;
    ack.sessionKind = execution.sessionKind;
    ack.runId = execution.runId;
    ack.statementId = execution.statementId;
    ack.sequence = sequence;
    ack.targetRequestId = execution.id;
    try {
      this.w.postMessage(ack);
    } catch (error) {
      this.failWorker(new Error('Engine Worker post failed.'), 'post', -1, error as Object);
    }
  }

  private receiveEvent(event: RpcEvent): void {
    if (event.version !== RPC_PROTOCOL_VERSION) {
      this.failWorker(new Error('Unsupported RPC event version: ' + event.version),
        'event-version');
      return;
    }
    const pending = this.pending.get(event.requestId);
    if (pending === null) {
      Logger.d(AppLogTag.Rpc, 'ignore late event requestId=' + event.requestId + ' event=' + event.event);
      return;
    }
    if (!pending.matchesEvent(event) || pending.onEvent === undefined) {
      this.failWorker(new Error('Engine Worker event context mismatch.'),
        'event-correlation');
      return;
    }
    if (!pending.acceptEventLifecycle(event)) {
      this.failWorker(new Error('Engine Worker result event lifecycle mismatch.'),
        'event-lifecycle');
      return;
    }
    try {
      pending.onEvent(event);
    } catch (error) {
      this.failWorker(new Error('Engine Worker event consumer failed.'),
        'event-consumer', -1, error as Object);
    }
  }

  private rejectAll(err: Object): void {
    for (const p of this.pending.drain()) {
      if (p.timerId !== 0) this.timers.cancel(p.timerId);
      p.reject(err);
    }
  }

  private rejectLifecycleGuards(error: Object): void {
    const guards: ((error: Object) => void)[] = [];
    this.lifecycleGuards.forEach((reject: (error: Object) => void): void => {
      guards.push(reject);
    });
    this.lifecycleGuards.clear();
    for (const reject of guards) reject(error);
  }

  private completeGracefulShutdown(): void {
    if (this.terminated) return;
    this.terminated = true;
    const closed = new Error('Engine Worker shut down.');
    try {
      this.w.terminate();
    } catch (error) {
      Logger.e(AppLogTag.Rpc, 'worker termination failed error=' + Logger.errorToken(error as Object));
    }
    this.rejectAll(closed);
    this.rejectLifecycleGuards(closed);
  }

  private failWorker(error: Object, signal: string, exitCode: number = -1, cause?: Object,
    deferFailureListener: boolean = false): void {
    if (this.terminated) return;
    this.terminated = true;
    let diagnostic = 'terminal worker failure signal=' + signal;
    if (exitCode >= 0) diagnostic = diagnostic + ' exitCode=' + exitCode;
    if (cause !== undefined) diagnostic = diagnostic + ' cause=' + Logger.errorToken(cause);
    Logger.e(AppLogTag.Rpc, diagnostic + ' error=' + Logger.errorToken(error));
    try {
      this.w.terminate();
    } catch (terminateError) {
      Logger.e(AppLogTag.Rpc, 'worker termination failed error=' +
        Logger.errorToken(terminateError as Object));
    }
    this.rejectAll(error);
    this.rejectLifecycleGuards(error);
    if (deferFailureListener) {
      Promise.resolve<Object>(error).then((deferredError: Object): void => {
        this.notifyFailure(deferredError);
      });
      return;
    }
    this.notifyFailure(error);
  }

  private notifyFailure(error: Object): void {
    try {
      const message = error instanceof Error ? error.message : 'Engine Worker failure.';
      this.failureListener(message);
    } catch (listenerError) {
      Logger.e(AppLogTag.Rpc, 'worker failure listener failed error=' +
        Logger.errorToken(listenerError as Object));
    }
  }
}

export function tlsPermissionUris(config: ConnectionConfig): string[] {
  const uris: string[] = [];
  if (config.ssl.mode === SslMode.DISABLED) return uris;
  if (config.ssl.mode === SslMode.VERIFY_CA || config.ssl.mode === SslMode.VERIFY_IDENTITY) {
    appendPickerUri(uris, config.ssl.caCertPath);
  }
  appendPickerUri(uris, config.ssl.clientCertPath);
  appendPickerUri(uris, config.ssl.clientKeyPath);
  return uris;
}

function appendPickerUri(uris: string[], value: string | undefined): void {
  if (value === undefined || !value.startsWith('file://')) return;
  if (uris.indexOf(value) < 0) uris.push(value);
}

function activateTlsPermissions(config: ConnectionConfig): Promise<void> {
  const policies: fileShare.PolicyInfo[] = [];
  for (const uri of tlsPermissionUris(config)) {
    const policy: fileShare.PolicyInfo = {
      uri: uri,
      operationMode: fileShare.OperationMode.READ_MODE
    };
    policies.push(policy);
  }
  return policies.length > 0 ? fileShare.activatePermission(policies) : Promise.resolve();
}

export function toTestResult(r: RpcResponse): TestResult {
  if (isMetricsOperation(r.op)) validateMetricsResponseEnvelope(r);
  const out = new TestResult();
  out.ok = r.ok;
  out.serverProduct = r.serverProduct;
  out.serverVersion = r.serverVersion;
  out.serverFamily = r.serverFamily;
  out.tlsActive = r.tlsActive;
  out.supportsTransactions = r.supportsTransactions;
  out.supportsStreamingResults = r.supportsStreamingResults;
  out.supportsMultipleResults = r.supportsMultipleResults;
  out.supportsGracefulCancel = r.supportsGracefulCancel;
  out.supportsExplain = r.supportsExplain;
  out.supportsServerMetrics = r.supportsServerMetrics;
  out.autocommit = r.autocommit;
  out.inTransaction = r.inTransaction;
  out.errorMessage = r.errorMessage;
  return out;
}

function validRpcResponse(response: RpcResponse): boolean {
  return response.messageType === 'response' &&
    Number.isSafeInteger(response.version) &&
    Number.isSafeInteger(response.id) && response.id > 0 &&
    typeof response.op === 'string' && response.op.length > 0 &&
    typeof response.ok === 'boolean' &&
    typeof response.profileId === 'string' &&
    typeof response.sessionId === 'string' &&
    typeof response.sessionKind === 'string' &&
    typeof response.runId === 'string' &&
    typeof response.statementId === 'string' &&
    typeof response.driverSucceeded === 'boolean' &&
    typeof response.autocommit === 'boolean' &&
    typeof response.inTransaction === 'boolean' &&
    typeof response.supportsTransactions === 'boolean' &&
    typeof response.supportsStreamingResults === 'boolean' &&
    typeof response.supportsMultipleResults === 'boolean' &&
    typeof response.supportsGracefulCancel === 'boolean' &&
    typeof response.supportsExplain === 'boolean' &&
    typeof response.supportsServerMetrics === 'boolean' &&
    typeof response.serverProduct === 'string' &&
    typeof response.serverVersion === 'string' &&
    typeof response.serverFamily === 'string' &&
    typeof response.tlsActive === 'boolean' &&
    typeof response.dataJson === 'string' &&
    typeof response.errorKind === 'string' &&
    Number.isSafeInteger(response.errorCode) &&
    typeof response.errorSqlState === 'string' &&
    typeof response.errorMessage === 'string';
}

function validRpcEvent(event: RpcEvent): boolean {
  return event.messageType === 'event' &&
    Number.isSafeInteger(event.version) &&
    Number.isSafeInteger(event.requestId) && event.requestId > 0 &&
  event.op === 'executeStatement' &&
    validRpcEventName(event.event) &&
    typeof event.profileId === 'string' &&
    typeof event.sessionId === 'string' &&
    typeof event.sessionKind === 'string' &&
    typeof event.runId === 'string' &&
    typeof event.statementId === 'string' &&
    validRpcEventResultIdentity(event) &&
    validRpcEventSequence(event) &&
    Number.isSafeInteger(event.resultIndex) && event.resultIndex >= 0 &&
    Number.isSafeInteger(event.rowOffset) && event.rowOffset >= 0 &&
    Number.isSafeInteger(event.encodedBytes) && event.encodedBytes >= 0 &&
    typeof event.dataJson === 'string';
}

function validRpcEventName(event: string): boolean {
  return event === 'resultStart' || event === 'rowChunk' ||
    event === 'resultEnd' || event === 'progress';
}

function validRpcEventResultIdentity(event: RpcEvent): boolean {
  return typeof event.resultSetId === 'string' &&
    (event.event === 'progress' || event.resultSetId.length > 0);
}

function validRpcEventSequence(event: RpcEvent): boolean {
  return Number.isSafeInteger(event.sequence) &&
    (event.event === 'rowChunk' ? event.sequence > 0 : event.sequence >= 0);
}

function kindFromString(s: string): ArkDbErrorKind {
  switch (s) {
    case 'network':
      return ArkDbErrorKind.Network;
    case 'tls':
      return ArkDbErrorKind.Tls;
    case 'auth':
      return ArkDbErrorKind.Auth;
    case 'server':
      return ArkDbErrorKind.Server;
    case 'timeout':
      return ArkDbErrorKind.Timeout;
    case 'cancelled':
      return ArkDbErrorKind.Cancelled;
    case 'validation':
      return ArkDbErrorKind.Validation;
    case 'unsupported':
      return ArkDbErrorKind.Unsupported;
    default:
      return ArkDbErrorKind.Protocol;
  }
}

/** Rebuild a typed ArkDbError from an RpcResponse so kind/code/sqlState survive the bridge. */
function rpcError(r: RpcResponse, fallback: string): ArkDbError {
  if (isMetricsOperation(r.op)) validateMetricsResponseEnvelope(r);
  const msg = r.errorMessage.length > 0 ? r.errorMessage : fallback;
  const code = r.errorCode !== 0 ? r.errorCode : undefined;
  const sqlState = r.errorSqlState.length > 0 ? r.errorSqlState : undefined;
  return new ArkDbError(kindFromString(r.errorKind), msg, code, sqlState);
}
