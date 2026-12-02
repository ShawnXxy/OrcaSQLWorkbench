import { describe, it, expect } from '@ohos/hypium';
import { CancellationOutcome, CatalogInfo, ColumnDef, ColumnInfo, ConnectionReuse, ConnectionState,
  DatabaseContext, DatabaseSessionStatus,
  DbObjectInfo, DbObjectKind, DbValueKind, estimateSqlRowsBytes, ForeignKeyInfo, IndexInfo,
  QueryCancellationResult, QueryExecutionSummary, QueryOptions, QueryResult, SchemaInfo,
  QueryResultMeta, QueryRowChunk, QueryResultSummary,
  ServerInfo, ServerMetricsCategory, ServerOverviewSnapshot, ServerProcessSnapshot, InnoDbSnapshot,
  ArkDbError, ArkDbErrorKind,
  QueryActivitySnapshot, ReplicationSnapshot } from '@arkdb/mysql';
import type { ConnectionTimerPort, DbConnection, DbExecutionController, MetadataProvider, QueryResultSink,
  ServerMetricsProvider, SqlValue } from '@arkdb/mysql';
import { EngineRpcClient, StatementExecutionHandle } from
  '../../main/ets/infrastructure/rpc/EngineRpcClient';
import { RpcEvent, RpcRequest, RpcResponse } from '../../main/ets/infrastructure/rpc/RpcMessages';
import { ResultCodec } from '../../main/ets/infrastructure/rpc/ResultCodec';
import { PrivateFileSystem } from
  '../../main/ets/features/sql-editor/data/PrivateFileSystem';
import { QueryHistoryStore } from
  '../../main/ets/features/sql-editor/data/QueryHistoryStore';
import { EditorExecutionStatement } from
  '../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { QueryHistoryEntry, QueryHistoryLimits, QueryHistoryOutcome } from
  '../../main/ets/features/sql-editor/model/QueryHistory';
import { QueryExecutionState } from
  '../../main/ets/features/sql-editor/model/QueryExecution';
import { beginStatementCancellation, ExecutionHistoryTarget, finishExecutionFailure } from
  '../../main/ets/features/sql-editor/services/CancellationPolicy';
import { buildQueryMessageRows, buildQueryMessages } from
  '../../main/ets/features/sql-editor/services/QueryMessages';
import { decodeStatementProgress } from '../../main/ets/features/sql-editor/services/ResultEventCodec';
import { acknowledgeRetentionStoppedChunk, finishWorkspaceResult, retainWorkspaceChunk,
  startWorkspaceResult } from '../../main/ets/features/sql-editor/services/RetentionPressurePolicy';
import { ExecutionAdvanceKind } from
  '../../main/ets/features/sql-editor/services/SqlExecutionCoordinator';
import { WorkspaceExecutionContext } from
  '../../main/ets/features/sql-editor/services/WorkspaceExecutionRegistry';
import { DEFAULT_WORKSPACE_RESULT_BYTES } from
  '../../main/ets/features/sql-editor/services/WorkspaceResultStore';
import { ConnectionCancellationController, SessionOpeningOptions, SessionRegistry } from
  '../../main/ets/workers/SessionRegistry';
import { ActiveStatementRecord, ActiveStatementRegistry, StatementInterruptKind,
  StatementInterruptSettlement } from
  '../../main/ets/workers/ActiveStatementRegistry';
import { applyCompletedExecutionResponse, executionErrorAfterInterruption,
  settleCancellationAcknowledgements,
  terminalErrorKindForCompletedExecution } from
  '../../main/ets/workers/StatementInterruptionPolicy';
import { StreamAckRegistry } from '../../main/ets/workers/StreamAckRegistry';
import { FakeEngineWorkerPort } from '../infrastructure/rpc/FakeEngineWorkerPort';

class FakeSelfCancelController implements ConnectionCancellationController {
  cancelCalls: number = 0;
  outcome: CancellationOutcome = CancellationOutcome.Requested;
  reuse: ConnectionReuse = ConnectionReuse.AwaitingCompletion;

  async cancel(): Promise<QueryCancellationResult> {
    this.cancelCalls++;
    return new QueryCancellationResult(this.outcome, this.reuse);
  }

  isInterruptionError(error: ArkDbError): boolean {
    return error.kind === ArkDbErrorKind.Server && error.sqlState === '57014';
  }
}

class Deferred {
  readonly promise: Promise<void>;
  private complete: () => void = (): void => {};

  constructor() {
    this.promise = new Promise<void>((resolve: () => void): void => {
      this.complete = resolve;
    });
  }

  resolve(): void {
    this.complete();
  }
}

class MemoryHistoryFileSystem implements PrivateFileSystem {
  private files: Map<string, string> = new Map<string, string>();
  private directories: Set<string> = new Set<string>();

  exists(path: string): boolean {
    return this.files.has(path) || this.directories.has(path);
  }

  statSize(path: string): number {
    const value = this.files.get(path);
    if (value === undefined) throw new Error('Missing history file.');
    return value.length;
  }

  readText(path: string): string {
    const value = this.files.get(path);
    if (value === undefined) throw new Error('Missing history file.');
    return value;
  }

  writeDurable(path: string, text: string): void {
    this.files.set(path, text);
  }

  rename(from: string, to: string): void {
    const value = this.readText(from);
    this.files.set(to, value);
    this.files.delete(from);
  }

  list(directory: string): string[] {
    const names: string[] = [];
    const prefix = directory + '/';
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const name = path.substring(prefix.length);
      if (!name.includes('/')) names.push(name);
    }
    return names;
  }

  mkdir(path: string): void {
    this.directories.add(path);
  }

  unlink(path: string): void {
    this.files.delete(path);
  }
}

class FakeQuerySink implements QueryResultSink {
  readonly rows: SqlValue[][] = [];
  meta: QueryResultMeta | null = null;
  summary: QueryResultSummary | null = null;

  async onResultStart(meta: QueryResultMeta): Promise<void> {
    this.meta = meta;
  }

  async onRows(chunk: QueryRowChunk): Promise<void> {
    for (const row of chunk.rows) this.rows.push(row);
  }

  async onResultEnd(summary: QueryResultSummary): Promise<void> {
    this.summary = summary;
  }
}

class FakeConnection implements DbConnection {
  readonly serverInfo: ServerInfo = new ServerInfo();
  readonly sessionStatus: DatabaseSessionStatus = new DatabaseSessionStatus();
  state: ConnectionState = ConnectionState.Idle;
  failClose: boolean = false;
  connectCount: number = 0;
  closeCount: number = 0;
  queryStreamCount: number = 0;
  lastSql: string = '';
  readonly closed: Deferred = new Deferred();
  closeOrder: string[] | null = null;
  closeLabel: string = '';

  constructor(handle: string) {
    this.serverInfo.connectionHandle = handle;
  }

  async connect(): Promise<void> {
    this.connectCount++;
    this.state = ConnectionState.Ready;
  }

  async ping(): Promise<void> {}

  async query(sql: string): Promise<QueryResult> {
    return new QueryResult();
  }

  async queryStream(sql: string, options: QueryOptions,
    sink: QueryResultSink): Promise<QueryExecutionSummary> {
    this.queryStreamCount++;
    this.lastSql = sql;
    const execution = new QueryExecutionSummary();
    if (sql === 'SELECT 7') {
      const column = new ColumnDef();
      column.name = '7';
      column.valueKind = DbValueKind.Integer;
      const meta = new QueryResultMeta();
      meta.hasRows = true;
      meta.columns = [column];
      await sink.onResultStart(meta);
      const chunk = new QueryRowChunk();
      chunk.rows = [[7]];
      chunk.encodedBytes = estimateSqlRowsBytes(chunk.rows);
      await sink.onRows(chunk);
      const summary = new QueryResultSummary();
      summary.rowCount = 1;
      summary.loadedRowCount = 1;
      summary.loadedBytes = chunk.encodedBytes;
      summary.status = this.sessionStatus;
      await sink.onResultEnd(summary);
      execution.resultSetCount = 1;
      execution.rowCount = 1;
      execution.loadedRowCount = 1;
      execution.loadedBytes = chunk.encodedBytes;
    }
    return execution;
  }

  async changeContext(context: DatabaseContext): Promise<void> {}

  async setAutocommit(enabled: boolean): Promise<DatabaseSessionStatus> {
    this.sessionStatus.autocommit = enabled;
    return this.sessionStatus;
  }

  async commit(): Promise<DatabaseSessionStatus> {
    return this.sessionStatus;
  }

  async rollback(): Promise<DatabaseSessionStatus> {
    return this.sessionStatus;
  }

  async close(): Promise<void> {
    this.closeCount++;
    this.state = ConnectionState.Closed;
    this.closed.resolve();
    if (this.closeOrder !== null) this.closeOrder.push(this.closeLabel);
    if (this.failClose) throw new Error('close failed');
  }
}

class GatedConnectConnection extends FakeConnection {
  readonly connectStarted: Deferred = new Deferred();
  readonly connectGate: Deferred = new Deferred();

  async connect(): Promise<void> {
    this.connectCount++;
    this.connectStarted.resolve();
    await this.connectGate.promise;
    this.state = ConnectionState.Ready;
  }
}

class GatedCloseConnection extends FakeConnection {
  readonly closeStarted: Deferred = new Deferred();
  readonly closeGate: Deferred = new Deferred();

  async close(): Promise<void> {
    this.closeCount++;
    this.closeStarted.resolve();
    await this.closeGate.promise;
    this.state = ConnectionState.Closed;
    this.closed.resolve();
    if (this.closeOrder !== null) this.closeOrder.push(this.closeLabel);
    if (this.failClose) throw new Error('close failed');
  }
}

class GatedPingConnection extends FakeConnection {
  readonly pingStarted: Deferred = new Deferred();
  readonly pingGate: Deferred = new Deferred();

  async ping(): Promise<void> {
    this.pingStarted.resolve();
    await this.pingGate.promise;
  }
}

class GatedQueryConnection extends FakeConnection {
  readonly queryStarted: Deferred = new Deferred();
  readonly queryGate: Deferred = new Deferred();

  async queryStream(sql: string, options: QueryOptions,
    sink: QueryResultSink): Promise<QueryExecutionSummary> {
    this.queryStarted.resolve();
    await this.queryGate.promise;
    return await super.queryStream(sql, options, sink);
  }
}

class RetentionPressureConnection extends FakeConnection {
  readonly blockedChunkPosted: Deferred = new Deferred();

  async queryStream(sql: string, options: QueryOptions,
    sink: QueryResultSink): Promise<QueryExecutionSummary> {
    if (sql === 'SELECT 7') return await super.queryStream(sql, options, sink);
    this.queryStreamCount++;
    this.lastSql = sql;
    const column = new ColumnDef();
    column.name = 'value';
    column.valueKind = DbValueKind.Integer;
    const meta = new QueryResultMeta();
    meta.hasRows = true;
    meta.columns = [column];
    await sink.onResultStart(meta);
    const first = new QueryRowChunk();
    first.rows = [[11]];
    first.encodedBytes = estimateSqlRowsBytes(first.rows);
    await sink.onRows(first);
    const second = new QueryRowChunk();
    second.rowOffset = 1;
    second.rows = [[22]];
    second.encodedBytes = estimateSqlRowsBytes(second.rows);
    const blocked = sink.onRows(second);
    this.blockedChunkPosted.resolve();
    await blocked;
    const third = new QueryRowChunk();
    third.rowOffset = 2;
    third.rows = [[33]];
    third.encodedBytes = estimateSqlRowsBytes(third.rows);
    await sink.onRows(third);
    const result = new QueryResultSummary();
    result.rowCount = 3;
    result.loadedRowCount = 3;
    result.loadedBytes = first.encodedBytes + second.encodedBytes + third.encodedBytes;
    result.status = this.sessionStatus;
    await sink.onResultEnd(result);
    const nextMeta = new QueryResultMeta();
    nextMeta.resultIndex = 1;
    nextMeta.hasRows = true;
    nextMeta.columns = [column];
    await sink.onResultStart(nextMeta);
    const later = new QueryRowChunk();
    later.resultIndex = 1;
    later.rows = [[44]];
    later.encodedBytes = estimateSqlRowsBytes(later.rows);
    await sink.onRows(later);
    const nextResult = new QueryResultSummary();
    nextResult.resultIndex = 1;
    nextResult.rowCount = 1;
    nextResult.loadedRowCount = 1;
    nextResult.loadedBytes = later.encodedBytes;
    nextResult.status = this.sessionStatus;
    await sink.onResultEnd(nextResult);
    const summary = new QueryExecutionSummary();
    summary.resultSetCount = 2;
    summary.rowCount = 4;
    summary.loadedRowCount = 4;
    summary.loadedBytes = result.loadedBytes + later.encodedBytes;
    return summary;
  }
}

class TestResultEndData {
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

class RpcQuerySink implements QueryResultSink {
  private readonly request: RpcRequest;
  private readonly worker: FakeEngineWorkerPort;
  private readonly acknowledgements: StreamAckRegistry;
  private readonly releaseUnacknowledgedAfter: number;
  private nextSequence: number = 1;
  forcedReleases: number = 0;

  constructor(request: RpcRequest, worker: FakeEngineWorkerPort,
    acknowledgements: StreamAckRegistry, releaseUnacknowledgedAfter: number = 0) {
    this.request = request;
    this.worker = worker;
    this.acknowledgements = acknowledgements;
    this.releaseUnacknowledgedAfter = releaseUnacknowledgedAfter;
  }

  async onResultStart(meta: QueryResultMeta): Promise<void> {
    const event = this.event('resultStart', meta.resultIndex);
    event.dataJson = '{"version":1,"hasRows":true,"columns":[' +
      '{"name":"value","sourceSchema":"","sourceTable":"","nativeTypeId":"",' +
      '"nativeTypeName":"","valueKind":"integer","nullable":true,"table":"",' +
      '"type":0,"charset":0,"columnLength":0,"flags":0,"decimals":0}]}';
    this.worker.emitMessage(event);
  }

  async onRows(chunk: QueryRowChunk): Promise<void> {
    const event = this.event('rowChunk', chunk.resultIndex);
    event.sequence = this.nextSequence++;
    event.rowOffset = chunk.rowOffset;
    event.encodedBytes = chunk.encodedBytes;
    event.dataJson = ResultCodec.encodeRows(chunk.rows);
    const acknowledged = this.acknowledgements.wait(
      this.request.id, this.request.sessionId, event.sequence);
    const postedBefore = this.worker.postedCount();
    this.worker.emitMessage(event);
    if (this.worker.postedCount() > postedBefore) {
      const ack = this.worker.postedRequest(postedBefore);
      if (ack.op === 'chunkAck') {
        this.acknowledgements.acknowledge(ack.targetRequestId, ack.sequence);
      }
    }
    if (this.releaseUnacknowledgedAfter > 0 &&
      event.sequence >= this.releaseUnacknowledgedAfter && this.acknowledgements.size > 0) {
      this.forcedReleases++;
      this.acknowledgements.releaseRequest(this.request.id);
    }
    await acknowledged;
  }

  async onResultEnd(summary: QueryResultSummary): Promise<void> {
    const data = new TestResultEndData();
    data.rowCount = summary.rowCount;
    data.rowCountKnown = summary.rowCountKnown;
    data.loadedRowCount = summary.loadedRowCount;
    data.loadedBytes = summary.loadedBytes;
    data.affectedRows = summary.affectedRows;
    data.lastInsertId = summary.lastInsertId.toString();
    data.warningCount = summary.warningCount;
    data.truncated = summary.truncated;
    data.truncationReason = summary.truncationReason;
    data.statusKnown = summary.statusKnown;
    data.autocommit = summary.status.autocommit;
    data.inTransaction = summary.status.inTransaction;
    const event = this.event('resultEnd', summary.resultIndex);
    event.dataJson = JSON.stringify(data);
    this.worker.emitMessage(event);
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

class RetentionStreamConsumer {
  readonly context: WorkspaceExecutionContext;
  error: string = '';

  constructor(context: WorkspaceExecutionContext) {
    this.context = context;
  }

  receive(event: RpcEvent): void {
    const execution = this.context.activeExecution;
    if (execution === null || execution.requestId !== event.requestId) return;
    try {
      if (acknowledgeRetentionStoppedChunk(this.context, event, execution)) return;
      if (event.event === 'resultStart') {
        startWorkspaceResult(this.context, event);
      } else if (event.event === 'rowChunk') {
        if (retainWorkspaceChunk(this.context, event, execution)) execution.acknowledge(event.sequence);
      } else if (event.event === 'progress') {
        const progress = decodeStatementProgress(event.dataJson);
        if (progress.kind === 'timeoutRequested') {
          beginStatementCancellation(this.context, this.context.coordinator.activeStatementId, true);
        }
      } else if (event.event === 'resultEnd') {
        finishWorkspaceResult(this.context, event);
      }
    } catch (error) {
      this.error = (error as Error).message;
      throw error as Error;
    }
  }
}

class OpeningTimerTask {
  at: number;
  handler: () => void;

  constructor(at: number, handler: () => void) {
    this.at = at;
    this.handler = handler;
  }
}

class OpeningTimers implements ConnectionTimerPort {
  now: number = 1000;
  private nextId: number = 1;
  private tasks: Map<number, OpeningTimerTask> = new Map();

  nowMs(): number {
    return this.now;
  }

  schedule(handler: () => void, timeoutMs: number): number {
    const id = this.nextId++;
    this.tasks.set(id, new OpeningTimerTask(this.now + timeoutMs, handler));
    return id;
  }

  cancel(timerId: number): void {
    this.tasks.delete(timerId);
  }

  advance(ms: number): void {
    this.now += ms;
    const due: number[] = [];
    this.tasks.forEach((task: OpeningTimerTask, id: number): void => {
      if (task.at <= this.now) due.push(id);
    });
    for (const id of due) {
      const task = this.tasks.get(id);
      this.tasks.delete(id);
      if (task !== undefined) task.handler();
    }
  }
}

class OpeningOutcome {
  settled: boolean = false;
  error: ArkDbError | null = null;

  observe(operation: Promise<void>): Promise<void> {
    return operation.then((): void => { this.settled = true; }, (error: Object): void => {
      this.settled = true;
      this.error = error as ArkDbError;
    });
  }
}

class FailingConnectConnection extends FakeConnection {
  async connect(): Promise<void> {
    throw new Error('connect failed');
  }
}

class AssignedHandleConnection extends FakeConnection {
  constructor() {
    super('');
  }

  async connect(): Promise<void> {
    await super.connect();
    this.serverInfo.connectionHandle = 'assigned-on-connect';
  }
}

class FakeMetadataProvider implements MetadataProvider {
  async listCatalogs(): Promise<CatalogInfo[]> {
    return [];
  }

  async listSchemas(catalog: string): Promise<SchemaInfo[]> {
    return [];
  }

  async listObjects(context: DatabaseContext, kind: DbObjectKind): Promise<DbObjectInfo[]> {
    return [];
  }

  async listColumns(context: DatabaseContext, objectName: string): Promise<ColumnInfo[]> {
    return [];
  }

  async listIndexes(context: DatabaseContext, objectName: string): Promise<IndexInfo[]> {
    return [];
  }

  async listForeignKeys(context: DatabaseContext, objectName: string): Promise<ForeignKeyInfo[]> {
    return [];
  }
}

class FakeExecutionController implements DbExecutionController {
  readonly cancelledHandles: string[] = [];
  interruptionErrorCode: number = 0;

  async cancel(connectionHandle: string): Promise<void> {
    this.cancelledHandles.push(connectionHandle);
  }

  isInterruptionError(error: ArkDbError): boolean {
    return this.interruptionErrorCode !== 0 && error.code === this.interruptionErrorCode;
  }
}

class GatedExecutionController extends FakeExecutionController {
  readonly started: Deferred = new Deferred();
  readonly gate: Deferred = new Deferred();
  failure: ArkDbError | null = null;

  async cancel(connectionHandle: string): Promise<void> {
    await super.cancel(connectionHandle);
    this.started.resolve();
    await this.gate.promise;
    if (this.failure !== null) throw this.failure;
  }
}

class EffectBeforeAcknowledgementController extends FakeExecutionController {
  readonly effectApplied: Deferred = new Deferred();
  readonly acknowledgementGate: Deferred = new Deferred();
  private readonly queryGate: Deferred;

  constructor(queryGate: Deferred) {
    super();
    this.queryGate = queryGate;
  }

  async cancel(connectionHandle: string): Promise<void> {
    await super.cancel(connectionHandle);
    this.queryGate.resolve();
    this.effectApplied.resolve();
    await this.acknowledgementGate.promise;
  }
}

class FakeServerMetricsProvider implements ServerMetricsProvider {
  private connection: FakeConnection;
  readonly started: Deferred = new Deferred();
  readonly release: Deferred = new Deferred();
  closeRejectsActiveRead: boolean = false;
  readCount: number = 0;

  constructor(connection: FakeConnection) {
    this.connection = connection;
  }

  async readOverview(): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    this.readCount++;
    this.started.resolve();
    if (this.closeRejectsActiveRead) {
      await this.connection.closed.promise;
      throw new Error('metrics connection closed');
    }
    await this.release.promise;
    if (this.connection.state === ConnectionState.Closed) throw new Error('metrics connection closed');
    return new ServerMetricsCategory<ServerOverviewSnapshot>();
  }

  async listProcesses(limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    return new ServerMetricsCategory<ServerProcessSnapshot>();
  }

  async readInnoDb(): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    return new ServerMetricsCategory<InnoDbSnapshot>();
  }

  async readQueryActivity(): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    return new ServerMetricsCategory<QueryActivitySnapshot>();
  }

  async readReplication(): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    return new ServerMetricsCategory<ReplicationSnapshot>();
  }
}

async function verifyQueuedInterruption(timedOut: boolean, recognized: boolean = true): Promise<void> {
  const registry = new SessionRegistry();
  const statements = new ActiveStatementRegistry();
  const controller = new FakeExecutionController();
  controller.interruptionErrorCode = 1317;
  const editor = new FakeConnection('902');
  await openEditorRequest(registry, 901, 'editor', 'profile', editor,
    new FakeConnection('control'), controller, 1000);
  const controlStarted = new Deferred();
  const controlGate = new Deferred();
  const busyControl = registry.withConnection('control:profile',
    async (connection: DbConnection): Promise<void> => {
      controlStarted.resolve();
      await controlGate.promise;
    });
  await controlStarted.promise;
  const active = statements.register(902, 'profile', 'editor', 'run', 'statement');
  const started = new Deferred();
  const executionGate = new Deferred();
  let executionError: ArkDbError | null = null;
  const execution = registry.withStatement(active,
    async (connection: DbConnection): Promise<void> => {
      started.resolve();
      await executionGate.promise;
      throw ArkDbError.server('Statement failed.', recognized ? 1317 : 1064,
        recognized ? '70100' : '42000');
    }).catch((error: Object): void => {
      executionError = error as ArkDbError;
    });
  await started.promise;
  const interrupted = timedOut ? statements.requestTimeout(active)! :
    statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
  const cancellation = interrupted.cancellation.request(
    (): Promise<void> => registry.cancel(interrupted), true);

  executionGate.resolve();
  await execution;
  const kindBeforeControlRelease = active.interruptKind;
  const settlementBeforeControlRelease = active.interruptSettlement;
  const workerError = executionErrorAfterInterruption(executionError!, active,
    registry.isInterruptionError(active.profileId, executionError!)) as ArkDbError;
  statements.complete(active);
  const next = statements.register(903, 'profile', 'editor', 'next-run', 'next-statement');
  const nextStarted = new Deferred();
  const nextGate = new Deferred();
  let reusedSameConnection = false;
  const nextExecution = registry.withStatement(next,
    async (connection: DbConnection): Promise<void> => {
      reusedSameConnection = connection === editor;
      nextStarted.resolve();
      await nextGate.promise;
    });
  await nextStarted.promise;
  controlGate.resolve();
  await Promise.all([busyControl, cancellation]);
  const kindAfterControlRelease = active.interruptKind;
  const settlementAfterControlRelease = active.interruptSettlement;
  const workerErrorAfterControlRelease = executionErrorAfterInterruption(executionError!, active,
    registry.isInterruptionError(active.profileId, executionError!)) as ArkDbError;
  nextGate.resolve();
  await nextExecution;
  await registry.closeAll();

  const expectedError = recognized ? (timedOut ? 'timeout' : 'cancelled') : 'server';
  expect(String(workerError.kind)).assertEqual(expectedError);
  expect(String(workerErrorAfterControlRelease.kind)).assertEqual(expectedError);
  expect(kindBeforeControlRelease).assertEqual(timedOut ?
    StatementInterruptKind.Timeout : StatementInterruptKind.User);
  expect(settlementBeforeControlRelease).assertEqual(StatementInterruptSettlement.Pending);
  expect(kindAfterControlRelease).assertEqual(timedOut ?
    StatementInterruptKind.Timeout : StatementInterruptKind.User);
  expect(settlementAfterControlRelease).assertEqual(StatementInterruptSettlement.NotDispatched);
  expect(controller.cancelledHandles.length).assertEqual(0);
  expect(reusedSameConnection).assertTrue();
}

async function verifyDelayedAcceptedInterrupt(timedOut: boolean,
  sql: string = 'SELECT SLEEP(120)'): Promise<void> {
  const registry = new SessionRegistry();
  const statements = new ActiveStatementRegistry();
  const editor = new GatedQueryConnection('515');
  editor.sessionStatus.autocommit = false;
  editor.sessionStatus.inTransaction = true;
  const controller = new EffectBeforeAcknowledgementController(editor.queryGate);
  await openEditorRequest(registry, 514, 'editor', 'profile', editor,
    new FakeConnection('control'), controller, 1000);
  const ids = ['run', 'statement'];
  let idIndex = 0;
  const context = new WorkspaceExecutionContext('tab', 'profile',
    (): string => ids[idIndex++], (): number => 10);
  const planned = new EditorExecutionStatement();
  planned.ordinal = 0;
  planned.from = 0;
  planned.to = sql.length;
  planned.startLine = 1;
  planned.endLine = 1;
  planned.sql = sql;
  const dispatch = context.coordinator.start([planned]);
  context.results.beginRun(dispatch.runId, dispatch.startedAtMs);
  context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1,
    1, 0, sql.length, dispatch.startedAtMs);
  const active = statements.register(515, 'profile', 'editor', dispatch.runId, dispatch.statementId);
  let responseArrived = false;
  const execution = registry.withStatement(active,
    (connection: DbConnection): Promise<QueryExecutionSummary> =>
      connection.queryStream(planned.sql, new QueryOptions(), new FakeQuerySink()));
  execution.then((summary: QueryExecutionSummary): void => { responseArrived = true; });
  await editor.queryStarted.promise;
  const interrupted = timedOut ? statements.requestTimeout(active)! :
    statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
  expect(beginStatementCancellation(context, dispatch.statementId, timedOut)).assertTrue();
  const cancellation = interrupted.cancellation.request(
    (): Promise<void> => registry.cancel(interrupted), true);
  await controller.effectApplied.promise;
  for (let turn = 0; turn < 16 && !active.executionFinished; turn++) await Promise.resolve();
  const driverFinishedBeforeAck = active.executionFinished;
  const settlementBeforeAck = active.interruptSettlement;
  const ownerBeforeAck = active.interruptKind;
  let queuedCommandStarted = false;
  const queuedCommand = registry.withConnection('editor',
    async (connection: DbConnection): Promise<void> => {
      queuedCommandStarted = true;
      await connection.ping();
    });
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  const responseBeforeAck = responseArrived;
  const commandBeforeAck = queuedCommandStarted;
  controller.acknowledgementGate.resolve();
  await Promise.all([execution, cancellation, queuedCommand]);
  const response = new RpcResponse();
  response.runId = dispatch.runId;
  response.statementId = dispatch.statementId;
  response.autocommit = editor.sessionStatus.autocommit;
  response.inTransaction = editor.sessionStatus.inTransaction;
  applyCompletedExecutionResponse(response, '{}', active);
  statements.complete(active);
  const firstExecutionCount = editor.queryStreamCount;
  const firstExecutedSql = editor.lastSql;
  const historyFiles = new MemoryHistoryFileSystem();
  const limits = new QueryHistoryLimits();
  const historyStore = new QueryHistoryStore('/private', limits, historyFiles);
  const history = new ExecutionHistoryTarget('Profile', 'schema', (): number => 100,
    (entry: QueryHistoryEntry, now: number): void => { historyStore.append(entry, now); });
  if (!response.ok) {
    finishExecutionFailure(context, response, true, 37, history,
      (): void => { context.resultRevision++; });
  }
  const messages = buildQueryMessages(context.results.runs);
  const persisted = new QueryHistoryStore('/private', limits, historyFiles).load(100);
  const next = statements.register(516, 'profile', 'editor', 'next-run', 'next-statement');
  const nextResult = new FakeQuerySink();
  let reused = false;
  await registry.withStatement(next, (connection: DbConnection): Promise<QueryExecutionSummary> => {
    reused = connection === editor;
    return connection.queryStream('SELECT 7', new QueryOptions(), nextResult);
  });
  statements.complete(next);
  await registry.closeAll();

  const expectedState = timedOut ? QueryExecutionState.TimedOut : QueryExecutionState.Cancelled;
  expect(driverFinishedBeforeAck).assertTrue();
  expect(responseBeforeAck).assertFalse();
  expect(commandBeforeAck).assertFalse();
  expect(settlementBeforeAck).assertEqual(StatementInterruptSettlement.Dispatched);
  expect(ownerBeforeAck).assertEqual(timedOut ? StatementInterruptKind.Timeout : StatementInterruptKind.User);
  expect(response.errorKind).assertEqual(timedOut ? 'timeout' : 'cancelled');
  expect(response.ok).assertFalse();
  expect(response.autocommit).assertFalse();
  expect(response.inTransaction).assertTrue();
  expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
  expect(context.results.activeRun()!.state).assertEqual(expectedState);
  expect(context.results.activeRun()!.statements[0].state).assertEqual(expectedState);
  expect(messages[0].state).assertEqual(expectedState);
  expect(messages[1].state).assertEqual(expectedState);
  expect(persisted.length).assertEqual(1);
  expect(persisted[0].outcome).assertEqual(timedOut ?
    QueryHistoryOutcome.TimedOut : QueryHistoryOutcome.Cancelled);
  expect(persisted[0].id).assertEqual(dispatch.statementId);
  expect(persisted[0].sql).assertEqual(sql);
  expect(firstExecutionCount).assertEqual(1);
  expect(firstExecutedSql).assertEqual(sql);
  expect(reused).assertTrue();
  expect(nextResult.rows[0][0]).assertEqual(7);
}

function streamEvent(request: RpcRequest, name: string): RpcEvent {
  const event = new RpcEvent();
  event.requestId = request.id;
  event.op = request.op;
  event.event = name;
  event.profileId = request.profileId;
  event.sessionId = request.sessionId;
  event.sessionKind = request.sessionKind;
  event.runId = request.runId;
  event.statementId = request.statementId;
  return event;
}

function streamResponse(request: RpcRequest): RpcResponse {
  const response = new RpcResponse();
  response.id = request.id;
  response.op = request.op;
  response.profileId = request.profileId;
  response.sessionId = request.sessionId;
  response.sessionKind = request.sessionKind;
  response.runId = request.runId;
  response.statementId = request.statementId;
  return response;
}

export default function sessionRegistryTest() {
  describe('SessionRegistry', () => {
    it('commitsTheHandleReportedByTheCompletedOpening', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      await openEditorRequest(registry, 100, 'editor', 'profile', new AssignedHandleConnection(),
        null, null, 25);
      expect(registry.connectionHandle('editor')).assertEqual('assigned-on-connect');
    });

    it('cleansUpCandidatesWhenControlOwnershipIsIncomplete', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      const editor = new FakeConnection('editor');
      const control = new FakeConnection('control');
      const outcome = new OpeningOutcome();
      await outcome.observe(openEditorRequest(registry, 101, 'editor', 'profile', editor, control, null, 25));
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Validation);
      expect(editor.connectCount).assertEqual(0);
      expect(control.connectCount).assertEqual(0);
      expect(editor.closeCount).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('cleansUpAStalledTestConnectionWithoutClosingUnrelatedSessions', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const unrelated = new FakeConnection('unrelated');
      await registry.openEditor('unrelated', 'other-profile', unrelated);
      const candidate = new GatedConnectConnection('test');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(registry.testConnectionRequest(1, candidate, 25));
      await candidate.connectStarted.promise;
      timers.advance(25);
      await opening;

      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(candidate.closeCount).assertEqual(1);
      expect(unrelated.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(1);
      candidate.connectGate.resolve();
      await flush();
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      await registry.withConnection('unrelated', (connection: DbConnection): Promise<void> => connection.ping());
    });

    it('includesTestConnectionPingInTheOriginalOpeningBudget', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const candidate = new GatedPingConnection('test-ping');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(registry.testConnectionRequest(2, candidate, 25));
      await candidate.pingStarted.promise;
      timers.advance(25);
      await opening;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(candidate.closeCount).assertEqual(1);
      candidate.pingGate.resolve();
      await flush();
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
    });

    it('invokesTestConnectionOnVerifiedBeforeClosingTheTransientConnection', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const candidate = new FakeConnection('pg-test');
      candidate.serverInfo.productName = 'PostgreSQL';
      candidate.serverInfo.version = '16.16';
      candidate.serverInfo.tlsActive = true;
      let capturedVersion = '';
      let capturedTls = false;
      let closeCountDuringCallback = -1;
      await registry.testConnectionRequest(3, candidate, 25, 0, (verified: DbConnection): void => {
        capturedVersion = verified.serverInfo.version;
        capturedTls = verified.serverInfo.tlsActive;
        closeCountDuringCallback = candidate.closeCount;
      });
      expect(closeCountDuringCallback).assertEqual(0);
      expect(capturedVersion).assertEqual('16.16');
      expect(capturedTls).assertTrue();
      expect(candidate.closeCount).assertEqual(1);
    });

    it('rejectsAQueuedExpiredOpeningBeforeReplacingItsExistingSession', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const existing = new FakeConnection('browser');
      await registry.openBrowser('browser', 'profile', existing, new FakeMetadataProvider());
      const gate = new Deferred();
      const busy = registry.withConnection('browser',
        (connection: DbConnection): Promise<void> => gate.promise);
      const candidate = new FakeConnection('replacement');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(openBrowserRequest(registry, 3, 'browser', 'profile', candidate,
        new FakeMetadataProvider(), 25));
      await flush();
      timers.advance(25);
      await opening;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(candidate.connectCount).assertEqual(0);
      expect(candidate.closeCount).assertEqual(1);
      expect(existing.closeCount).assertEqual(0);
      gate.resolve();
      await busy;
      await flush();
      expect(candidate.connectCount).assertEqual(0);
      expect(existing.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(1);
    });

    it('cleansUpBothCandidatesWhenControlOpeningTimesOut', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const editor = new FakeConnection('editor');
      const control = new GatedConnectConnection('control');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(openEditorRequest(registry, 4, 'editor', 'profile', editor,
        control, new FakeExecutionController(), 25));
      await control.connectStarted.promise;
      timers.advance(25);
      await opening;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(editor.connectCount).assertEqual(0);
      expect(editor.closeCount).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
      control.connectGate.resolve();
      await flush();
      expect(editor.connectCount).assertEqual(0);
      expect(registry.size).assertEqual(0);
    });

    it('sharesOneDeadlineAcrossControlAndEditorOpening', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const editor = new GatedConnectConnection('editor');
      const control = new GatedConnectConnection('control');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(openEditorRequest(registry, 5, 'editor', 'profile', editor,
        control, new FakeExecutionController(), 25));
      await control.connectStarted.promise;
      timers.advance(15);
      control.connectGate.resolve();
      await editor.connectStarted.promise;
      timers.advance(10);
      await opening;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(editor.closeCount).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
      editor.connectGate.resolve();
      await flush();
      expect(registry.size).assertEqual(0);
    });

    it('releasesOnlyTheTimedOutEditorsSharedControlReference', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const retained = new FakeConnection('control');
      const first = new FakeConnection('editor-first');
      await openEditorRequest(registry, 6, 'first', 'profile', first, retained,
        new FakeExecutionController(), 25);
      const unused = new FakeConnection('unused-control');
      const candidate = new GatedConnectConnection('editor-second');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(openEditorRequest(registry, 7, 'second', 'profile', candidate,
        unused, new FakeExecutionController(), 25));
      await candidate.connectStarted.promise;
      timers.advance(25);
      await opening;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(unused.closeCount).assertEqual(1);
      expect(retained.closeCount).assertEqual(0);
      expect(candidate.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(2);
      expect(registry.hasControl('profile')).assertTrue();
      await registry.withConnection('first', (connection: DbConnection): Promise<void> => connection.ping());
      candidate.connectGate.resolve();
      await registry.closeEditor('first');
      expect(retained.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('doesNotReleaseAnotherEditorsControlWhenCloseOvertakesOpeningCompletion', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      const control = new FakeConnection('shared');
      await openEditorRequest(registry, 22, 'first', 'profile', new FakeConnection('first'),
        control, new FakeExecutionController(), 25);
      const candidate = new GatedConnectConnection('second');
      const outcome = new OpeningOutcome();
      const opening = outcome.observe(openEditorRequest(registry, 23, 'second', 'profile', candidate,
        new FakeConnection('unused'), new FakeExecutionController(), 25));
      await candidate.connectStarted.promise;
      const closing = registry.closeEditor('second');
      candidate.connectGate.resolve();
      await Promise.all([opening, closing]);

      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Cancelled);
      expect(control.closeCount).assertEqual(0);
      expect(registry.hasControl('profile')).assertTrue();
      expect(registry.size).assertEqual(2);
      await registry.withConnection('first', (connection: DbConnection): Promise<void> => connection.ping());
      await registry.closeEditor('first');
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('releasesOnlyTheClosingOpeningsReferenceWhenItsSocketCleanupFails', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      const control = new FakeConnection('shared');
      await openEditorRequest(registry, 24, 'first', 'profile', new FakeConnection('first'),
        control, new FakeExecutionController(), 25);
      const candidate = new GatedConnectConnection('second');
      candidate.failClose = true;
      const openingOutcome = new OpeningOutcome();
      const opening = openingOutcome.observe(openEditorRequest(registry, 25, 'second', 'profile', candidate,
        new FakeConnection('unused'), new FakeExecutionController(), 25));
      await candidate.connectStarted.promise;
      const closeOutcome = new OpeningOutcome();
      const closing = closeOutcome.observe(registry.closeEditor('second'));
      candidate.connectGate.resolve();
      await Promise.all([opening, closing]);

      expect(openingOutcome.error!.kind).assertEqual(ArkDbErrorKind.Cancelled);
      expect(closeOutcome.error !== null).assertTrue();
      expect(control.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(2);
      await registry.closeEditor('first');
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('allowsAnIndependentOpeningAfterASharedControlCandidateExpires', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const stalled = new GatedConnectConnection('stalled-control');
      const failed = new OpeningOutcome();
      const first = failed.observe(openEditorRequest(registry, 8, 'first', 'profile',
        new FakeConnection('first'), stalled, new FakeExecutionController(), 25));
      await stalled.connectStarted.promise;
      const retained = new FakeConnection('replacement-control');
      const second = openEditorRequest(registry, 9, 'second', 'profile', new FakeConnection('second'),
        retained, new FakeExecutionController(), 100);
      timers.advance(25);
      await first;
      await second;
      expect(failed.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(stalled.closeCount).assertEqual(1);
      expect(retained.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(2);
      stalled.connectGate.resolve();
      await flush();
      await registry.closeEditor('second');
      expect(retained.closeCount).assertEqual(1);
    });

    it('rejectsDelayedRequestsBeforeConnectingAndClosesTheirCandidates', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const candidate = new FakeConnection('delayed');
      const outcome = new OpeningOutcome();
      await outcome.observe(openBrowserRequest(registry, 10, 'browser', 'profile', candidate,
        new FakeMetadataProvider(), 25, timers.now));
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(candidate.connectCount).assertEqual(0);
      expect(candidate.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('cancelsOnlyTheMatchingCompletedOpeningWhenTheUiMissesSuccess', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      const first = new FakeConnection('first');
      await openBrowserRequest(registry, 11, 'browser', 'profile', first, new FakeMetadataProvider(), 25);
      const replacement = new FakeConnection('second');
      await openBrowserRequest(registry, 12, 'browser', 'profile', replacement, new FakeMetadataProvider(), 25);
      await registry.cancelOpeningRequest(11);
      expect(first.closeCount).assertEqual(1);
      expect(replacement.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(1);
      await registry.cancelOpeningRequest(12);
      await registry.cancelOpeningRequest(12);
      expect(replacement.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('joinsRetiredEditorCleanupAndReleasesBothReferencesWhenReplacementExpires', 0, async () => {
      const timers = new OpeningTimers();
      const registry = new SessionRegistry(timers);
      const control = new FakeConnection('shared');
      const previous = new GatedCloseConnection('previous');
      await openEditorRequest(registry, 20, 'editor', 'profile', previous,
        control, new FakeExecutionController(), 25);
      const candidate = new FakeConnection('candidate');
      const unused = new FakeConnection('unused');
      const outcome = new OpeningOutcome();
      const replacement = outcome.observe(openEditorRequest(registry, 21, 'editor', 'profile', candidate,
        unused, new FakeExecutionController(), 25));
      await previous.closeStarted.promise;
      timers.advance(25);
      await flush();
      expect(candidate.connectCount).assertEqual(0);
      expect(control.closeCount).assertEqual(1);
      expect(outcome.settled).assertFalse();
      timers.advance(3000);
      await replacement;
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Timeout);
      expect(outcome.error!.message.indexOf('cleanup failed') >= 0).assertTrue();
      expect(previous.closeCount).assertEqual(1);
      expect(candidate.closeCount).assertEqual(1);
      expect(unused.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
      previous.closeGate.resolve();
      await flush();
      expect(candidate.connectCount).assertEqual(0);
      expect(registry.size).assertEqual(0);
    });

    it('cancelsACompletedEditorWithoutClosingAnotherEditorsControl', 0, async () => {
      const registry = new SessionRegistry(new OpeningTimers());
      const control = new FakeConnection('shared');
      await openEditorRequest(registry, 13, 'first', 'profile', new FakeConnection('first'),
        control, new FakeExecutionController(), 25);
      await openEditorRequest(registry, 14, 'second', 'profile', new FakeConnection('second'),
        new FakeConnection('unused'), new FakeExecutionController(), 25);
      await registry.cancelOpeningRequest(13);
      expect(control.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(2);
      await registry.closeEditor('second');
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('reportsCleanupRejectionAndNonSettlementInsteadOfSuccessfulOpening', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const timers = new OpeningTimers();
        const registry = new SessionRegistry(timers);
        const candidate = new GatedCloseConnection('cleanup');
        candidate.failClose = mode === 0;
        const outcome = new OpeningOutcome();
        const operation = outcome.observe(registry.testConnectionRequest(15 + mode, candidate, 25));
        await candidate.closeStarted.promise;
        if (mode === 0) candidate.closeGate.resolve();
        else timers.advance(3000);
        await operation;
        expect(outcome.error !== null).assertTrue();
        expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Network);
        expect(outcome.error!.message.indexOf('cleanup') >= 0).assertTrue();
        expect(candidate.closeCount).assertEqual(1);
        expect(registry.size).assertEqual(0);
        candidate.closeGate.resolve();
        await flush();
        expect(outcome.error !== null).assertTrue();
      }
    });

    it('serializesOneSessionAndAllowsDifferentSessionsToProgress', 0, async () => {
      const registry = new SessionRegistry();
      await registry.openEditor('editor-a', 'profile', new FakeConnection('11'));
      await registry.openEditor('editor-b', 'profile', new FakeConnection('12'));
      const gate = new Deferred();
      const events: string[] = [];

      const firstA = registry.withConnection('editor-a', async (connection: DbConnection): Promise<void> => {
        events.push('a1-start');
        await gate.promise;
        events.push('a1-end');
      });
      const secondA = registry.withConnection('editor-a', async (connection: DbConnection): Promise<void> => {
        events.push('a2');
      }, (): void => { events.push('a2-dequeued'); });
      const firstB = registry.withConnection('editor-b', async (connection: DbConnection): Promise<void> => {
        events.push('b');
      });

      await firstB;
      expect(events.indexOf('a1-start') >= 0).assertTrue();
      expect(events.indexOf('b') >= 0).assertTrue();
      expect(events.indexOf('a2-dequeued')).assertEqual(-1);
      expect(events.indexOf('a2')).assertEqual(-1);
      gate.resolve();
      await firstA;
      await secondA;
      expect(events.indexOf('a2-dequeued') > events.indexOf('a1-end')).assertTrue();
      expect(events.indexOf('a2') > events.indexOf('a2-dequeued')).assertTrue();
      expect(events.indexOf('a2') > events.indexOf('a1-end')).assertTrue();
    });

    it('doesNotDispatchAQueuedCancellationAfterItsStatementCompletes', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new FakeExecutionController();
      await openEditorRequest(registry, 200, 'editor', 'profile', new FakeConnection('201'),
        new FakeConnection('control'), controller, 1000);
      const controlGate = new Deferred();
      const busyControl = registry.withConnection('control:profile',
        (connection: DbConnection): Promise<void> => controlGate.promise);
      const firstStarted = new Deferred();
      const firstGate = new Deferred();
      const active = new ActiveStatementRecord(201, 'profile', 'editor', 'run', 'first');
      const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        firstStarted.resolve();
        await firstGate.promise;
      });
      await firstStarted.promise;
      const cancellation = registry.cancel(active);
      firstGate.resolve();
      await first;

      const secondStarted = new Deferred();
      const secondGate = new Deferred();
      const next = new ActiveStatementRecord(202, 'profile', 'editor', 'run', 'second');
      const second = registry.withStatement(next, async (connection: DbConnection): Promise<void> => {
        secondStarted.resolve();
        await secondGate.promise;
      });
      await secondStarted.promise;
      controlGate.resolve();
      await busyControl;
      await cancellation;
      secondGate.resolve();
      await second;
      await registry.closeEditor('editor');

      expect(controller.cancelledHandles.length).assertEqual(0);
    });

    it('holdsSessionReuseUntilADispatchedCancellationSettles', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      await openEditorRequest(registry, 210, 'editor', 'profile', new FakeConnection('211'),
        new FakeConnection('control'), controller, 1000);
      await registry.openEditor('independent', 'profile', new FakeConnection('independent'));
      const active = new ActiveStatementRecord(211, 'profile', 'editor', 'run', 'first');
      const firstStarted = new Deferred();
      const firstGate = new Deferred();
      let firstSettled = false;
      const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        firstStarted.resolve();
        await firstGate.promise;
      }).then((): void => { firstSettled = true; });
      await firstStarted.promise;
      const cancellation = active.cancellation.request(
        (): Promise<void> => registry.cancel(active), true);
      await controller.started.promise;
      firstGate.resolve();
      let secondStarted = false;
      const next = new ActiveStatementRecord(212, 'profile', 'editor', 'run', 'second');
      const second = registry.withStatement(next, async (connection: DbConnection): Promise<void> => {
        secondStarted = true;
      });
      await registry.withConnection('independent',
        (connection: DbConnection): Promise<void> => connection.ping());
      await flush();
      const completedBeforeCancellation = firstSettled;
      const reusedBeforeCancellation = secondStarted;
      controller.gate.resolve();
      await Promise.all([first, second, cancellation]);
      await registry.closeEditor('editor');

      expect(completedBeforeCancellation).assertFalse();
      expect(reusedBeforeCancellation).assertFalse();
      expect(secondStarted).assertTrue();
      expect(controller.cancelledHandles.length).assertEqual(1);
    });

    it('retiresOnlyTheTargetAfterAnUncertainCancellationAndWaitsForCleanup', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.network('Control response was lost.');
      const editor = new GatedCloseConnection('221');
      const control = new FakeConnection('control');
      await openEditorRequest(registry, 220, 'editor', 'profile', editor, control, controller, 1000);
      await openEditorRequest(registry, 221, 'independent', 'profile', new FakeConnection('222'),
        new FakeConnection('unused'), new FakeExecutionController(), 1000);
      const active = new ActiveStatementRecord(222, 'profile', 'editor', 'run', 'first');
      const firstStarted = new Deferred();
      const firstGate = new Deferred();
      const firstOutcome = new OpeningOutcome();
      const first = firstOutcome.observe(registry.withStatement(active,
        async (connection: DbConnection): Promise<void> => {
          firstStarted.resolve();
          await firstGate.promise;
        }));
      await firstStarted.promise;
      const cancelOutcome = new OpeningOutcome();
      const cancellation = cancelOutcome.observe(active.cancellation.request(
        (): Promise<void> => registry.cancel(active), true));
      await controller.started.promise;
      firstGate.resolve();
      let secondStarted = false;
      const secondOutcome = new OpeningOutcome();
      const next = new ActiveStatementRecord(223, 'profile', 'editor', 'run', 'second');
      const second = secondOutcome.observe(registry.withStatement(next,
        async (connection: DbConnection): Promise<void> => { secondStarted = true; }));
      controller.gate.resolve();
      await flush();
      const closesBeforeCleanup = editor.closeCount;
      const cancelledBeforeCleanup = cancelOutcome.settled;
      editor.closeGate.resolve();
      await Promise.all([first, second, cancellation]);
      await registry.withConnection('independent',
        (connection: DbConnection): Promise<void> => connection.ping());
      const sharedClosesBeforeRelease = control.closeCount;
      await registry.closeEditor('independent');

      expect(closesBeforeCleanup).assertEqual(1);
      expect(cancelledBeforeCleanup).assertFalse();
      expect(firstOutcome.error!.kind).assertEqual(ArkDbErrorKind.Network);
      expect(cancelOutcome.error !== null).assertTrue();
      expect(secondOutcome.error !== null).assertTrue();
      expect(secondStarted).assertFalse();
      expect(editor.closeCount).assertEqual(1);
      expect(sharedClosesBeforeRelease).assertEqual(0);
      expect(control.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('ignoresAnOldForceDisconnectAfterTheSessionIsReopened', 0, async () => {
      const registry = new SessionRegistry();
      await registry.openEditor('editor', 'profile', new FakeConnection('231'));
      const previous = new ActiveStatementRecord(231, 'profile', 'editor', 'old-run', 'first');
      await registry.withStatement(previous, (connection: DbConnection): Promise<void> => connection.ping());
      await registry.closeEditor('editor');
      const replacement = new FakeConnection('231');
      await registry.openEditor('editor', 'profile', replacement);
      const active = new ActiveStatementRecord(232, 'profile', 'editor', 'new-run', 'second');
      const started = new Deferred();
      const gate = new Deferred();
      const running = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;

      await registry.forceCloseEditor(previous.sessionId, previous);
      const replacementCloses = replacement.closeCount;
      gate.resolve();
      await running;
      await registry.closeEditor('editor');

      expect(replacementCloses).assertEqual(0);
    });

    it('forceDisconnectsTheOriginatingSessionWhenItsStatementCompletesFirst', 0, async () => {
      const registry = new SessionRegistry();
      const editor = new FakeConnection('235');
      const control = new FakeConnection('control');
      await openEditorRequest(registry, 234, 'editor', 'profile', editor,
        control, new FakeExecutionController(), 1000);
      const active = new ActiveStatementRecord(235, 'profile', 'editor', 'run', 'statement');
      await registry.withStatement(active, (connection: DbConnection): Promise<void> => connection.ping());

      const completed = registry.statementForForceDisconnect('profile', 'editor', 'statement');
      expect(completed === active).assertTrue();
      await registry.forceCloseEditor('editor', completed);
      const editorCloses = editor.closeCount;
      const remaining = registry.size;
      await registry.closeAll();

      expect(editorCloses).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(remaining).assertEqual(0);
    });

    it('doesNotForceDisconnectALaterSessionCommand', 0, async () => {
      const registry = new SessionRegistry();
      const editor = new FakeConnection('237');
      await registry.openEditor('editor', 'profile', editor);
      const previous = new ActiveStatementRecord(237, 'profile', 'editor', 'run', 'statement');
      await registry.withStatement(previous, (connection: DbConnection): Promise<void> => connection.ping());
      const started = new Deferred();
      const gate = new Deferred();
      const command = registry.withConnection('editor', async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
        await connection.commit();
      });
      await started.promise;
      await registry.forceCloseEditor('editor', previous);
      const closesDuringCommand = editor.closeCount;
      gate.resolve();
      await command;
      await registry.closeEditor('editor');

      expect(closesDuringCommand).assertEqual(0);
    });

    it('cancelsAQueuedStatementWithoutInterruptingTheRunningStatement', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new FakeExecutionController();
        await openEditorRequest(registry, 240, 'editor', 'profile', new FakeConnection('241'),
          new FakeConnection('control'), controller, 1000);
        const active = statements.register(241, 'profile', 'editor', 'run', 'first');
        const started = new Deferred();
        const gate = new Deferred();
        const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
          started.resolve();
          await gate.promise;
        });
        await started.promise;
        const next = statements.register(242, 'profile', 'editor', 'run', 'second');
        let nextRan = false;
        const outcome = new OpeningOutcome();
        const queued = outcome.observe(registry.withStatement(next,
          async (connection: DbConnection): Promise<void> => { nextRan = true; }));
        if (mode === 0) statements.requestUser(next.statementId, next.profileId, next.sessionId);
        else statements.requestTimeout(next);
        await next.cancellation.request((): Promise<void> => registry.cancel(next), true);
        const activeIntent = active.interruptKind;
        gate.resolve();
        await Promise.all([first, queued]);
        await registry.closeEditor('editor');

        expect(nextRan).assertFalse();
        expect(activeIntent).assertEqual(StatementInterruptKind.None);
        expect(controller.cancelledHandles.length).assertEqual(0);
        expect(outcome.error!.kind).assertEqual(mode === 0 ?
          ArkDbErrorKind.Cancelled : ArkDbErrorKind.Timeout);
      }
    });

    it('keepsSuccessfulCompletionWhenQueuedCancellationNeverDispatches', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new FakeExecutionController();
        await openEditorRequest(registry, 245, 'editor', 'profile', new FakeConnection('246'),
          new FakeConnection('control'), controller, 1000);
        const controlGate = new Deferred();
        const busyControl = registry.withConnection('control:profile',
          (connection: DbConnection): Promise<void> => controlGate.promise);
        const active = statements.register(246, 'profile', 'editor', 'run', 'statement');
        const started = new Deferred();
        const executionGate = new Deferred();
        const execution = registry.withStatement(active,
          async (connection: DbConnection): Promise<QueryExecutionSummary> => {
            started.resolve();
            await executionGate.promise;
            return new QueryExecutionSummary();
          });
        await started.promise;
        const requested = mode === 0 ?
          statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
          statements.requestTimeout(active)!;
        const cancellation = requested.cancellation.request(
          (): Promise<void> => registry.cancel(requested), true);

        executionGate.resolve();
        await execution;
        const response = new RpcResponse();
        applyCompletedExecutionResponse(response, '{}', active);
        let reused = false;
        await registry.withConnection('editor', async (connection: DbConnection): Promise<void> => {
          reused = true;
          await connection.ping();
        });
        controlGate.resolve();
        await Promise.all([busyControl, cancellation]);
        await registry.closeAll();

        expect(response.ok).assertTrue();
        expect(response.errorKind).assertEqual('');
        expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.CompletionWon);
        expect(controller.cancelledHandles.length).assertEqual(0);
        expect(reused).assertTrue();
      }
    });

    it('reportsUserCancellationWhenDriverSuccessPrecedesAcceptedAcknowledgement', 0, async () => {
      await verifyDelayedAcceptedInterrupt(false);
    });

    it('reportsTimeoutWhenDriverSuccessPrecedesAcceptedAcknowledgement', 0, async () => {
      await verifyDelayedAcceptedInterrupt(true);
    });

    it('doesNotReplayWritesWhenDelayedCancellationIsAccepted', 0, async () => {
      await verifyDelayedAcceptedInterrupt(false, 'UPDATE items SET value = 2');
    });

    it('settlesTimeoutDuringRetentionPressureWithoutTerminatingTheWorker', 0, async () => {
      const registry = new SessionRegistry();
      const statements = new ActiveStatementRegistry();
      const editor = new RetentionPressureConnection('611');
      const controller = new FakeExecutionController();
      await openEditorRequest(registry, 610, 'editor', 'profile', editor,
        new FakeConnection('control'), controller, 1000);
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const acknowledgements = new StreamAckRegistry();
      const ids = ['run', 'statement'];
      let idIndex = 0;
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids[idIndex++], (): number => 10);
      const planned = new EditorExecutionStatement();
      planned.ordinal = 0;
      planned.from = 0;
      planned.to = 8;
      planned.startLine = 1;
      planned.endLine = 1;
      planned.sql = 'SELECT 1';
      const dispatch = context.coordinator.start([planned]);
      context.results.beginRun(dispatch.runId, dispatch.startedAtMs);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 12;
      const consumer = new RetentionStreamConsumer(context);
      const handle = client.executeStatement('profile', 'editor', dispatch.runId, dispatch.statementId,
        planned.sql, new QueryOptions(), (event: RpcEvent): void => { consumer.receive(event); });
      context.activeExecution = handle;
      const finalResponse = handle.finalResponse.then(
        (response: RpcResponse): RpcResponse | null => response,
        (error: Object): RpcResponse | null => null);
      const request = worker.postedRequest(1);
      const active = statements.register(request.id, 'profile', 'editor',
        dispatch.runId, dispatch.statementId);
      const sink = new RpcQuerySink(request, worker, acknowledgements, 3);
      const execution = registry.withStatement(active,
        (connection: DbConnection): Promise<QueryExecutionSummary> =>
          connection.queryStream(planned.sql, new QueryOptions(), sink));
      await editor.blockedChunkPosted.promise;
      const blockedBeforeTimeout = context.retentionBlocked;
      const retainedBeforeTimeout = context.results.retainedBytes;
      const blockedAckCount = acknowledgements.size;
      const timeout = statements.requestTimeout(active)!;
      const progress = streamEvent(request, 'progress');
      progress.dataJson = '{"version":1,"kind":"timeoutRequested"}';
      worker.emitMessage(progress);
      await timeout.cancellation.request((): Promise<void> => registry.cancel(timeout), true);
      settleCancellationAcknowledgements(timeout, acknowledgements, true);
      const ackCountAfterCancellation = acknowledgements.size;
      await execution;
      const response = streamResponse(request);
      applyCompletedExecutionResponse(response, '{}', active);
      statements.complete(active);
      worker.emitMessage(response);
      const terminal = await finalResponse;
      const entries: QueryHistoryEntry[] = [];
      let nextValue = -1;
      let reused = false;
      let nextOk = false;
      if (terminal !== null) {
        const history = new ExecutionHistoryTarget('Profile', 'schema', (): number => 100,
          (entry: QueryHistoryEntry, now: number): void => { entries.push(entry); });
        finishExecutionFailure(context, terminal, true, 37, history,
          (): void => { context.resultRevision++; });
        context.activeExecution = null;
        const nextRequestIndex = worker.postedCount();
        let nextHandle: StatementExecutionHandle | null = null;
        nextHandle = client.executeStatement('profile', 'editor', 'next-run', 'next-statement',
          'SELECT 7', new QueryOptions(), (event: RpcEvent): void => {
            if (event.event === 'rowChunk') {
              nextValue = ResultCodec.decodeRows(event.dataJson, 1)[0][0] as number;
              nextHandle!.acknowledge(event.sequence);
            }
          });
        const nextRequest = worker.postedRequest(nextRequestIndex);
        const next = statements.register(nextRequest.id, 'profile', 'editor', 'next-run', 'next-statement');
        await registry.withStatement(next, (connection: DbConnection): Promise<QueryExecutionSummary> => {
          reused = connection === editor;
          return connection.queryStream('SELECT 7', new QueryOptions(),
            new RpcQuerySink(nextRequest, worker, acknowledgements));
        });
        const nextResponse = streamResponse(nextRequest);
        nextResponse.ok = true;
        worker.emitMessage(nextResponse);
        nextOk = (await nextHandle.finalResponse).ok;
        statements.complete(next);
      }
      const terminationCount = worker.terminationCount();
      const messages = buildQueryMessages(context.results.runs);
      const result = context.results.resultById(dispatch.statementId + ':0')!;
      await registry.closeAll();
      client.terminate();

      expect(blockedBeforeTimeout).assertTrue();
      expect(blockedAckCount).assertEqual(1);
      expect(ackCountAfterCancellation).assertEqual(0);
      expect(consumer.error).assertEqual('');
      expect(terminationCount).assertEqual(0);
      expect(sink.forcedReleases).assertEqual(0);
      expect(terminal === null).assertFalse();
      expect(terminal!.errorKind).assertEqual('timeout');
      expect(result.state).assertEqual(QueryExecutionState.TimedOut);
      expect(result.rows.length).assertEqual(1);
      expect(result.rows[0][0]).assertEqual(11);
      expect(result.loadedRowCount).assertEqual(1);
      expect(context.results.resultById(dispatch.statementId + ':1')!.state)
        .assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.resultById(dispatch.statementId + ':1')!.rows.length).assertEqual(0);
      expect(context.results.retainedBytes).assertEqual(retainedBeforeTimeout);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.activeRun()!.statements[0].state).assertEqual(QueryExecutionState.TimedOut);
      expect(messages[0].state).assertEqual(QueryExecutionState.TimedOut);
      expect(messages[1].state).assertEqual(QueryExecutionState.TimedOut);
      expect(messages[0].loadedRowCount).assertEqual(1);
      expect(messages[0].resultSetCount).assertEqual(2);
      expect(entries.length).assertEqual(1);
      expect(entries[0].outcome).assertEqual(QueryHistoryOutcome.TimedOut);
      expect(entries[0].loadedRowCount).assertEqual(1);
      expect(reused).assertTrue();
      expect(nextOk).assertTrue();
      expect(nextValue).assertEqual(7);
    });

    it('reportsUserCancellationWhenInterruptionPrecedesQueuedControlDispatch', 0, async () => {
      await verifyQueuedInterruption(false);
      await verifyQueuedInterruption(false, false);
    });

    it('reportsTimeoutWhenInterruptionPrecedesQueuedControlDispatch', 0, async () => {
      await verifyQueuedInterruption(true);
      await verifyQueuedInterruption(true, false);
    });

    it('keepsSuccessfulCompletionWhenDispatchedCancellationIsRefused', 0, async () => {
      const registry = new SessionRegistry();
      const statements = new ActiveStatementRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.server('Cancellation denied.', 1227, '42000');
      await openEditorRequest(registry, 247, 'editor', 'profile', new FakeConnection('248'),
        new FakeConnection('control'), controller, 1000);
      const active = statements.register(248, 'profile', 'editor', 'run', 'statement');
      const started = new Deferred();
      const executionGate = new Deferred();
      const execution = registry.withStatement(active,
        async (connection: DbConnection): Promise<QueryExecutionSummary> => {
          started.resolve();
          await executionGate.promise;
          return new QueryExecutionSummary();
        });
      await started.promise;
      const requested = statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
      let cancellationRejected = false;
      const cancellation = requested.cancellation.request(
        (): Promise<void> => registry.cancel(requested), true).catch((error: Object): void => {
        cancellationRejected = true;
      });
      await controller.started.promise;

      controller.gate.resolve();
      await cancellation;
      executionGate.resolve();
      await execution;
      const response = new RpcResponse();
      applyCompletedExecutionResponse(response, '{}', active);
      await registry.withConnection('editor',
        (connection: DbConnection): Promise<void> => connection.ping());
      await registry.closeAll();

      expect(cancellationRejected).assertTrue();
      expect(response.ok).assertTrue();
      expect(response.errorKind).assertEqual('');
      expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Refused);
      expect(controller.cancelledHandles.length).assertEqual(2);
    });

    it('keepsSuccessfulCompletionWhenCancelRefusalArrivesAfterCompletion', 0,
      async () => {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new GatedExecutionController();
        controller.failure = ArkDbError.server('Cancellation denied.', 1227, '42000');
        await openEditorRequest(registry, 249, 'editor', 'profile', new FakeConnection('250'),
          new FakeConnection('control'), controller, 1000);
        const active = statements.register(250, 'profile', 'editor', 'run', 'statement');
        const started = new Deferred();
        const executionGate = new Deferred();
        const execution = registry.withStatement(active,
          async (connection: DbConnection): Promise<QueryExecutionSummary> => {
            started.resolve();
            await executionGate.promise;
            return new QueryExecutionSummary();
          });
        await started.promise;
        const requested = statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
        let cancellationRejected = false;
        const cancellation = requested.cancellation.request(
          (): Promise<void> => registry.cancel(requested), true).catch((error: Object): void => {
          cancellationRejected = true;
        });
        await controller.started.promise;

        executionGate.resolve();
        for (let turn = 0; turn < 16 && !active.executionFinished; turn++) {
          await Promise.resolve();
        }
        const completedBeforeAcknowledgement = active.executionFinished;
        controller.gate.resolve();
        await Promise.all([execution, cancellation]);
        const response = new RpcResponse();
        applyCompletedExecutionResponse(response, '{}', active);
        await registry.closeAll();

        expect(completedBeforeAcknowledgement).assertTrue();
        expect(cancellationRejected).assertTrue();
        expect(response.ok).assertTrue();
        expect(response.errorKind).assertEqual('');
        expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Refused);
      });

    it('keepsDelayedUncertainCancellationUnknownAfterDriverSuccess', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const editor = new FakeConnection('520');
        const controller = new GatedExecutionController();
        controller.failure = ArkDbError.network('Control response was lost.');
        await openEditorRequest(registry, 519 + mode, 'editor', 'profile', editor,
          new FakeConnection('control'), controller, 1000);
        const active = statements.register(520 + mode, 'profile', 'editor',
          'run-' + mode, 'statement-' + mode);
        const started = new Deferred();
        const executionGate = new Deferred();
        const outcome = new OpeningOutcome();
        const execution = outcome.observe(registry.withStatement(active,
          async (connection: DbConnection): Promise<void> => {
            started.resolve();
            await executionGate.promise;
          }));
        await started.promise;
        const interrupted = mode === 0 ?
          statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
          statements.requestTimeout(active)!;
        const cancelOutcome = new OpeningOutcome();
        const cancellation = cancelOutcome.observe(interrupted.cancellation.request(
          (): Promise<void> => registry.cancel(interrupted), true));
        await controller.started.promise;
        executionGate.resolve();
        for (let turn = 0; turn < 16 && !active.executionFinished; turn++) await Promise.resolve();
        const finishedBeforeAck = active.executionFinished;
        controller.gate.resolve();
        await Promise.all([execution, cancellation]);
        const error = executionErrorAfterInterruption(outcome.error!, active, false) as ArkDbError;
        let reused = false;
        try {
          await registry.withConnection('editor', async (connection: DbConnection): Promise<void> => {
            reused = true;
          });
        } catch (failure) {
        }
        await registry.closeAll();

        expect(finishedBeforeAck).assertTrue();
        expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Unknown);
        expect(error.kind).assertEqual(ArkDbErrorKind.Network);
        expect(cancelOutcome.error !== null).assertTrue();
        expect(editor.closeCount).assertEqual(1);
        expect(reused).assertFalse();
      }
    });

    it('preservesNewerForceIntentWhenGracefulCancellationIsRefused', 0, async () => {
      const registry = new SessionRegistry();
      const statements = new ActiveStatementRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.server('Cancellation denied.', 1227, '42000');
      await openEditorRequest(registry, 251, 'editor', 'profile', new FakeConnection('252'),
        new FakeConnection('control'), controller, 1000);
      const active = statements.register(252, 'profile', 'editor', 'run', 'statement');
      const started = new Deferred();
      const executionGate = new Deferred();
      const execution = registry.withStatement(active,
        async (connection: DbConnection): Promise<void> => {
          started.resolve();
          await executionGate.promise;
          throw ArkDbError.network('Execution ended after force disconnect.');
        }).catch((error: Object): void => {});
      await started.promise;
      const requested = statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
      let cancellationRejected = false;
      const cancellation = requested.cancellation.request(
        (): Promise<void> => registry.cancel(requested), true).catch((error: Object): void => {
        cancellationRejected = true;
      });
      await controller.started.promise;

      expect(statements.forceAndRemove('profile', 'editor', active.statementId).length).assertEqual(1);
      controller.gate.resolve();
      executionGate.resolve();
      await Promise.all([execution, cancellation]);
      const workerError = executionErrorAfterInterruption(
        ArkDbError.server('Late statement failure.', 1317, '70100'), active, false) as ArkDbError;
      await registry.closeAll();

      expect(cancellationRejected).assertTrue();
      expect(active.interruptKind).assertEqual(StatementInterruptKind.Force);
      expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Unknown);
      expect(workerError.kind).assertEqual(ArkDbErrorKind.Network);
      expect(workerError.message).assertEqual(
        'Editor session force-disconnected; statement outcome is unknown.');
    });

    it('retainsUserAndTimeoutOwnershipWhenInterruptionErrorArrivesBeforeAcknowledgement', 0,
      async () => {
        for (let mode = 0; mode < 2; mode++) {
          const registry = new SessionRegistry();
          const statements = new ActiveStatementRegistry();
          const controller = new GatedExecutionController();
          controller.interruptionErrorCode = 1317;
          await openEditorRequest(registry, 253 + mode, 'editor', 'profile',
            new FakeConnection('254'), new FakeConnection('control'), controller, 1000);
          const active = statements.register(254 + mode, 'profile', 'editor',
            'run-' + mode, 'statement-' + mode);
          const started = new Deferred();
          const executionGate = new Deferred();
          let executionError: ArkDbError | null = null;
          const execution = registry.withStatement(active,
            async (connection: DbConnection): Promise<void> => {
              started.resolve();
              await executionGate.promise;
              throw ArkDbError.server('Statement interrupted.', 1317, '70100');
            }).catch((error: Object): void => {
              executionError = error as ArkDbError;
            });
          await started.promise;
          const interrupted = mode === 0 ?
            statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
            statements.requestTimeout(active)!;
          const cancellation = interrupted.cancellation.request(
            (): Promise<void> => registry.cancel(interrupted), true);
          await controller.started.promise;

          executionGate.resolve();
          for (let turn = 0; turn < 16 && !active.executionFinished; turn++) {
            await Promise.resolve();
          }
          const errorArrivedBeforeAcknowledgement = active.executionFinished;
          controller.gate.resolve();
          await Promise.all([execution, cancellation]);
          const workerError = executionErrorAfterInterruption(executionError!, active,
            registry.isInterruptionError(active.profileId, executionError!)) as ArkDbError;
          await registry.closeAll();

          expect(errorArrivedBeforeAcknowledgement).assertTrue();
          expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
          expect(active.interruptKind).assertEqual(mode === 0 ?
            StatementInterruptKind.User : StatementInterruptKind.Timeout);
          expect(workerError.kind).assertEqual(mode === 0 ?
            ArkDbErrorKind.Cancelled : ArkDbErrorKind.Timeout);
        }
      });

    it('preservesDispatchedTruncationSettlementWhenPromotedToStopOrTimeout', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new GatedExecutionController();
        await openEditorRequest(registry, 257 + mode, 'editor', 'profile',
          new FakeConnection('258'), new FakeConnection('control'), controller, 1000);
        const active = statements.register(258 + mode, 'profile', 'editor',
          'run-' + mode, 'statement-' + mode);
        const started = new Deferred();
        const executionGate = new Deferred();
        const execution = registry.withStatement(active,
          async (connection: DbConnection): Promise<QueryExecutionSummary> => {
            started.resolve();
            await executionGate.promise;
            return new QueryExecutionSummary();
          });
        await started.promise;
        const truncation = statements.requestTruncation(active)!;
        const cancellation = truncation.cancellation.request(
          (): Promise<void> => registry.cancel(truncation), false);
        await controller.started.promise;
        const promoted = mode === 0 ?
          statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
          statements.requestTimeout(active)!;
        const joined = promoted.cancellation.request(
          (): Promise<void> => registry.cancel(promoted), true);

        controller.gate.resolve();
        await Promise.all([cancellation, joined]);
        executionGate.resolve();
        await execution;
        const response = new RpcResponse();
        applyCompletedExecutionResponse(response, '{}', active);
        await registry.closeAll();

        expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
        expect(response.ok).assertFalse();
        expect(response.errorKind).assertEqual(mode === 0 ? 'cancelled' : 'timeout');
      }
    });

    it('keepsPromotedTruncationOwnerWhenDriverSuccessPrecedesAcknowledgement', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new GatedExecutionController();
        await openEditorRequest(registry, 530 + mode, 'editor', 'profile',
          new FakeConnection('531'), new FakeConnection('control'), controller, 1000);
        const active = statements.register(531 + mode, 'profile', 'editor',
          'run-' + mode, 'statement-' + mode);
        const started = new Deferred();
        const executionGate = new Deferred();
        const execution = registry.withStatement(active,
          async (connection: DbConnection): Promise<QueryExecutionSummary> => {
            started.resolve();
            await executionGate.promise;
            return new QueryExecutionSummary();
          });
        await started.promise;
        const truncation = statements.requestTruncation(active)!;
        const cancellation = truncation.cancellation.request(
          (): Promise<void> => registry.cancel(truncation), false);
        await controller.started.promise;
        const promoted = mode === 0 ?
          statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
          statements.requestTimeout(active)!;
        const joined = promoted.cancellation.request(
          (): Promise<void> => registry.cancel(promoted), true);
        executionGate.resolve();
        for (let turn = 0; turn < 16 && !active.executionFinished; turn++) await Promise.resolve();
        const finishedBeforeAck = active.executionFinished;
        const ownerBeforeAck = active.interruptKind;
        controller.gate.resolve();
        await Promise.all([execution, cancellation, joined]);
        const response = new RpcResponse();
        applyCompletedExecutionResponse(response, '{}', active);
        await registry.closeAll();

        expect(finishedBeforeAck).assertTrue();
        expect(ownerBeforeAck).assertEqual(mode === 0 ?
          StatementInterruptKind.User : StatementInterruptKind.Timeout);
        expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
        expect(response.ok).assertFalse();
        expect(response.errorKind).assertEqual(mode === 0 ? 'cancelled' : 'timeout');
      }
    });

    it('coalescesTruncationPromotedToStopOrTimeoutOnTheSameStatement', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new GatedExecutionController();
        await openEditorRequest(registry, 250, 'editor', 'profile', new FakeConnection('251'),
          new FakeConnection('control'), controller, 1000);
        const active = statements.register(251, 'profile', 'editor', 'run', 'statement');
        const statement = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
          const truncation = statements.requestTruncation(active)!;
          await truncation.cancellation.request((): Promise<void> => registry.cancel(truncation), false);
        });
        await controller.started.promise;
        const promoted = mode === 0 ?
          statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
          statements.requestTimeout(active)!;
        const cancellation = promoted.cancellation.request((): Promise<void> => registry.cancel(promoted), true);
        const duplicate = promoted.cancellation.request((): Promise<void> => registry.cancel(promoted), true);
        controller.gate.resolve();
        await Promise.all([statement, cancellation, duplicate]);
        await active.cancellation.request((): Promise<void> => registry.cancel(active), true);
        await registry.withConnection('editor',
          (connection: DbConnection): Promise<void> => connection.ping());
        await registry.closeEditor('editor');

        expect(controller.cancelledHandles.length).assertEqual(1);
        expect(terminalErrorKindForCompletedExecution(active.interruptKind))
          .assertEqual(mode === 0 ? 'cancelled' : 'timeout');
      }
    });

    it('settlesAcceptedSuccessfulInterruptsThroughWorkerWorkspaceMessagesHistoryAndReuse', 0,
      async () => {
        for (let mode = 0; mode < 2; mode++) {
          const registry = new SessionRegistry();
          const statements = new ActiveStatementRegistry();
          const controller = new GatedExecutionController();
          const editor = new GatedQueryConnection('255');
          await openEditorRequest(registry, 254 + mode, 'editor', 'profile', editor,
            new FakeConnection('control'), controller, 1000);
          const ids: string[] = ['run-' + mode, 'statement-' + mode];
          let idIndex = 0;
          const context = new WorkspaceExecutionContext('tab', 'profile',
            (): string => {
              const id = ids[idIndex];
              idIndex++;
              return id;
            }, (): number => 10);
          const planned = new EditorExecutionStatement();
          planned.ordinal = 0;
          planned.from = 0;
          planned.to = 17;
          planned.startLine = 1;
          planned.endLine = 1;
          planned.sql = 'SELECT SLEEP(120)';
          const dispatch = context.coordinator.start([planned]);
          context.results.beginRun(dispatch.runId, dispatch.startedAtMs);
          context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1,
            1, 0, 17, dispatch.startedAtMs);
          context.resultRevision = 1;
          const runningRows = buildQueryMessageRows(context.results.runs);
          const active = statements.register(255 + mode, 'profile', 'editor',
            dispatch.runId, dispatch.statementId);
          const execution = registry.withStatement(active,
            async (connection: DbConnection): Promise<QueryExecutionSummary> => {
              return await connection.queryStream('SELECT SLEEP(120)', new QueryOptions(),
                new FakeQuerySink());
            });
          await editor.queryStarted.promise;
          const interrupted = mode === 0 ?
            statements.requestUser(active.statementId, active.profileId, active.sessionId)! :
            statements.requestTimeout(active)!;
          expect(beginStatementCancellation(context, dispatch.statementId, mode === 1)).assertTrue();
          const cancellation = interrupted.cancellation.request(
            (): Promise<void> => registry.cancel(interrupted), true);
          await controller.started.promise;

          controller.gate.resolve();
          await cancellation;
          editor.queryGate.resolve();
          const summary = await execution;
          const response = new RpcResponse();
          response.runId = dispatch.runId;
          response.statementId = dispatch.statementId;
          applyCompletedExecutionResponse(response, '{}', active);
          statements.complete(active);
          const executionTimeMs = 37;
          const historyFiles = new MemoryHistoryFileSystem();
          const historyLimits = new QueryHistoryLimits();
          const historyStore = new QueryHistoryStore('/private', historyLimits, historyFiles);
          let historySaved = false;
          let activeAtHistoryWrite = '';
          const historyTarget = new ExecutionHistoryTarget('Profile', 'schema', (): number => 100,
            (entry: QueryHistoryEntry, now: number): void => {
              activeAtHistoryWrite = context.coordinator.activeStatementId;
              historySaved = historyStore.append(entry, now);
            });
          const settlement = finishExecutionFailure(context, response, true, executionTimeMs,
            historyTarget, (): void => { context.resultRevision++; });
          const terminalRows = buildQueryMessageRows(context.results.runs);
          const terminalMessages = buildQueryMessages(context.results.runs);
          const persisted = new QueryHistoryStore('/private', historyLimits, historyFiles).load(100);
          const expectedState = mode === 0 ?
            QueryExecutionState.Cancelled : QueryExecutionState.TimedOut;
          const expectedHistory = mode === 0 ?
            QueryHistoryOutcome.Cancelled : QueryHistoryOutcome.TimedOut;
          expect(summary.truncationInterrupted).assertFalse();
          expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
          expect(response.ok).assertFalse();
          expect(response.errorKind).assertEqual(mode === 0 ? 'cancelled' : 'timeout');
          expect(settlement.advance.kind).assertEqual(ExecutionAdvanceKind.Stopped);
          expect(context.results.activeRun()!.state).assertEqual(expectedState);
          expect(context.results.activeRun()!.statements[0].state).assertEqual(expectedState);
          expect(terminalMessages[0].state).assertEqual(expectedState);
          expect(terminalMessages[1].state).assertEqual(expectedState);
          expect(historySaved).assertTrue();
          expect(activeAtHistoryWrite).assertEqual(dispatch.statementId);
          expect(persisted.length).assertEqual(1);
          expect(persisted[0].id).assertEqual(dispatch.statementId);
          expect(persisted[0].runId).assertEqual(dispatch.runId);
          expect(persisted[0].sql).assertEqual('SELECT SLEEP(120)');
          expect(persisted[0].outcome).assertEqual(expectedHistory);
          expect(persisted[0].profileName).assertEqual('Profile');
          expect(persisted[0].schema).assertEqual('schema');
          expect(persisted[0].executionTimeMs).assertEqual(executionTimeMs);
          expect(runningRows[0].message.state).assertEqual(QueryExecutionState.Running);
          expect(terminalRows[0].message.state).assertEqual(expectedState);
          expect(runningRows[0].key === terminalRows[0].key).assertFalse();
          expect(controller.cancelledHandles.length).assertEqual(1);
          expect(controller.cancelledHandles[0]).assertEqual('255');

          const next = statements.register(355 + mode, 'profile', 'editor',
            'next-run-' + mode, 'next-statement-' + mode);
          const nextResult = new FakeQuerySink();
          let reusedSameConnection = false;
          const nextSummary = await registry.withStatement(next,
            async (connection: DbConnection): Promise<QueryExecutionSummary> => {
              reusedSameConnection = connection === editor;
              return await connection.queryStream('SELECT 7', new QueryOptions(),
                nextResult);
            });
          statements.complete(next);
          expect(editor.queryStreamCount).assertEqual(2);
          expect(editor.lastSql).assertEqual('SELECT 7');
          expect(reusedSameConnection).assertTrue();
          expect(editor.connectCount).assertEqual(1);
          expect(editor.closeCount).assertEqual(0);
          expect(nextResult.meta!.columns[0].name).assertEqual('7');
          expect(nextResult.rows.length).assertEqual(1);
          expect(nextResult.rows[0][0]).assertEqual(7);
          expect(nextResult.summary!.loadedRowCount).assertEqual(1);
          expect(nextSummary.loadedRowCount).assertEqual(1);
          await registry.closeAll();
        }
      });

    it('supportsConnectionBoundCancellationAndAfterConnectInitialSchemaWithoutControlSession', 0, async () => {
      const registry = new SessionRegistry();
      const statements = new ActiveStatementRegistry();
      const selfCancel = new FakeSelfCancelController();
      const editor = new FakeConnection('pg-1');
      let appliedSchema = '';
      await registry.openEditor('pg-editor', 'pg-profile', editor, -1,
        new SessionOpeningOptions(259, 1000, 0, null, null, selfCancel,
          async (connection: DbConnection): Promise<void> => {
            const ctx = new DatabaseContext();
            ctx.schema = 'analytics';
            await connection.changeContext(ctx);
            appliedSchema = ctx.schema;
          }));

      expect(appliedSchema).assertEqual('analytics');
      expect(registry.hasControl('pg-profile', 'pg-editor')).assertTrue();
      expect(registry.isInterruptionError('pg-profile',
        ArkDbError.server('canceling statement', '57014', '57014'), 'pg-editor')).assertTrue();
      expect(registry.isInterruptionError('pg-profile',
        ArkDbError.server('syntax error', '42601', '42601'), 'pg-editor')).assertFalse();

      const active = statements.register(260, 'pg-profile', 'pg-editor', 'pg-run', 'pg-stmt');
      const started = new Deferred();
      const gate = new Deferred();
      const execution = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const requested = statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
      await requested.cancellation.request((): Promise<void> => registry.cancel(requested), true);
      gate.resolve();
      await execution;
      await registry.closeAll();

      expect(selfCancel.cancelCalls).assertEqual(1);
      expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.Accepted);
    });

    it('treatsConnectionBoundNotRunningAsUndispatchedAndRetiresRequiresSynchronization', 0, async () => {
      const registry = new SessionRegistry();
      const statements = new ActiveStatementRegistry();
      const notRunning = new FakeSelfCancelController();
      notRunning.outcome = CancellationOutcome.NotRunning;
      notRunning.reuse = ConnectionReuse.Ready;
      const editor = new FakeConnection('pg-nr');
      await registry.openEditor('pg-editor-nr', 'pg-profile', editor, -1,
        new SessionOpeningOptions(261, 1000, 0, null, null, notRunning));
      const active = statements.register(262, 'pg-profile', 'pg-editor-nr', 'run-nr', 'stmt-nr');
      const started = new Deferred();
      const gate = new Deferred();
      const execution = registry.withStatement(active, async (_connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const requested = statements.requestUser(active.statementId, active.profileId, active.sessionId)!;
      await requested.cancellation.request((): Promise<void> => registry.cancel(requested), true);
      gate.resolve();
      await execution;
      const response = new RpcResponse();
      applyCompletedExecutionResponse(response, '{}', active);
      expect(active.interruptSettlement).assertEqual(StatementInterruptSettlement.NotDispatched);
      expect(response.ok).assertTrue();
      expect(editor.closeCount).assertEqual(0);

      const unsync = new FakeSelfCancelController();
      unsync.outcome = CancellationOutcome.Requested;
      unsync.reuse = ConnectionReuse.RequiresSynchronization;
      const editor2 = new FakeConnection('pg-us');
      await registry.openEditor('pg-editor-us', 'pg-profile', editor2, -1,
        new SessionOpeningOptions(263, 1000, 0, null, null, unsync));
      const active2 = statements.register(264, 'pg-profile', 'pg-editor-us', 'run-us', 'stmt-us');
      const started2 = new Deferred();
      const gate2 = new Deferred();
      const execution2 = registry.withStatement(active2, async (_connection: DbConnection): Promise<void> => {
        started2.resolve();
        await gate2.promise;
      }).catch((_error: Object): void => {});
      await started2.promise;
      const requested2 = statements.requestUser(active2.statementId, active2.profileId, active2.sessionId)!;
      let cancelFailed = false;
      try {
        await requested2.cancellation.request((): Promise<void> => registry.cancel(requested2), true);
      } catch (_error) {
        cancelFailed = true;
      }
      gate2.resolve();
      await execution2;
      await registry.closeAll();

      expect(cancelFailed).assertTrue();
      expect(active2.interruptSettlement).assertEqual(StatementInterruptSettlement.Unknown);
      expect(editor2.closeCount).assertEqual(1);
    });

    it('doesNotDispatchAnOldQueuedCancellationIntoAReopenedSession', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new FakeExecutionController();
      const editor = new FakeConnection('261');
      const control = new FakeConnection('control');
      await openEditorRequest(registry, 260, 'editor', 'profile', editor, control, controller, 1000);
      await openEditorRequest(registry, 261, 'independent', 'profile', new FakeConnection('262'),
        new FakeConnection('unused'), new FakeExecutionController(), 1000);
      const controlGate = new Deferred();
      const busy = registry.withConnection('control:profile',
        (connection: DbConnection): Promise<void> => controlGate.promise);
      const active = new ActiveStatementRecord(262, 'profile', 'editor', 'run', 'first');
      const started = new Deferred();
      const gate = new Deferred();
      const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const cancellation = active.cancellation.request((): Promise<void> => registry.cancel(active), true);
      const closing = registry.forceCloseEditor('editor', active);
      await editor.closed.promise;
      gate.resolve();
      await first;
      const replacement = new FakeConnection('261');
      await registry.openEditor('editor', 'profile', replacement);
      const next = new ActiveStatementRecord(263, 'profile', 'editor', 'new-run', 'second');
      const nextStarted = new Deferred();
      const nextGate = new Deferred();
      const second = registry.withStatement(next, async (connection: DbConnection): Promise<void> => {
        nextStarted.resolve();
        await nextGate.promise;
      });
      await nextStarted.promise;
      controlGate.resolve();
      await Promise.all([busy, closing, cancellation]);
      await registry.cancel(active);
      const replacementCloses = replacement.closeCount;
      const sharedCloses = control.closeCount;
      nextGate.resolve();
      await second;
      await registry.closeAll();

      expect(controller.cancelledHandles.length).assertEqual(0);
      expect(replacementCloses).assertEqual(0);
      expect(sharedCloses).assertEqual(0);
      expect(editor.closeCount).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
    });

    it('waitsForDispatchedCancellationWhenForceDisconnectAndReopenRace', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      const editor = new FakeConnection('271');
      const control = new FakeConnection('control');
      await openEditorRequest(registry, 270, 'editor', 'profile', editor, control, controller, 1000);
      const active = new ActiveStatementRecord(271, 'profile', 'editor', 'run', 'first');
      const started = new Deferred();
      const gate = new Deferred();
      const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const cancellation = active.cancellation.request((): Promise<void> => registry.cancel(active), true);
      await controller.started.promise;
      gate.resolve();
      await flush();
      const closed = new OpeningOutcome();
      const closing = closed.observe(registry.forceCloseEditor('editor', active));
      await editor.closed.promise;
      const replacement = new FakeConnection('272');
      const replacementControl = new FakeConnection('replacement-control');
      const reopening = openEditorRequest(registry, 272, 'editor', 'profile', replacement,
        replacementControl, new FakeExecutionController(), 1000);
      await flush();
      const reopenedBeforeTerminal = replacement.connectCount;
      const closedBeforeTerminal = closed.settled;
      controller.gate.resolve();
      await Promise.all([first, cancellation, closing, reopening]);
      await registry.cancel(active);
      await registry.forceCloseEditor('editor', active);
      const replacementCloses = replacement.closeCount;
      await registry.closeEditor('editor');

      expect(reopenedBeforeTerminal).assertEqual(0);
      expect(closedBeforeTerminal).assertFalse();
      expect(replacementCloses).assertEqual(0);
      expect(controller.cancelledHandles.length).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(replacementControl.closeCount).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('preservesNaturalCompletionAndTransactionStateAfterADefinitiveCancelRefusal', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.server('Cancellation denied.', 1227, '42000');
      const editor = new FakeConnection('281');
      editor.sessionStatus.autocommit = false;
      editor.sessionStatus.inTransaction = true;
      await openEditorRequest(registry, 280, 'editor', 'profile', editor,
        new FakeConnection('control'), controller, 1000);
      const active = new ActiveStatementRecord(281, 'profile', 'editor', 'run', 'first');
      const started = new Deferred();
      const gate = new Deferred();
      const first = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const cancelOutcome = new OpeningOutcome();
      const cancellation = cancelOutcome.observe(active.cancellation.request(
        (): Promise<void> => registry.cancel(active), true));
      await controller.started.promise;
      gate.resolve();
      await flush();
      controller.gate.resolve();
      await Promise.all([first, cancellation]);
      await registry.withConnection('editor', (connection: DbConnection): Promise<void> => connection.ping());
      const closesAfterRefusal = editor.closeCount;
      await registry.closeEditor('editor');

      expect(cancelOutcome.error !== null).assertTrue();
      expect(cancelOutcome.error!.kind).assertEqual(ArkDbErrorKind.Server);
      expect(closesAfterRefusal).assertEqual(0);
      expect(editor.sessionStatus.autocommit).assertFalse();
      expect(editor.sessionStatus.inTransaction).assertTrue();
      expect(controller.cancelledHandles.length).assertEqual(1);
    });

    it('preservesDefinitiveFailureWhenTheStatementFinishesWithItsRetryQueued', 0, async () => {
      for (let mode = 0; mode < 2; mode++) {
        const registry = new SessionRegistry();
        const statements = new ActiveStatementRegistry();
        const controller = new GatedExecutionController();
        controller.failure = mode === 0 ? ArkDbError.server('Cancellation denied.', 1227, '42000') :
          ArkDbError.validation('Control handle rejected.');
        const editor = new FakeConnection('285');
        await openEditorRequest(registry, 284, 'editor', 'profile', editor,
          new FakeConnection('control'), controller, 1000);
        const active = statements.register(285, 'profile', 'editor', 'run', 'statement');
        const started = new Deferred();
        const gate = new Deferred();
        const statement = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
          started.resolve();
          await gate.promise;
        });
        await started.promise;
        if (mode === 0) statements.requestUser(active.statementId, active.profileId, active.sessionId);
        else statements.requestTimeout(active);
        const outcome = new OpeningOutcome();
        const cancellation = outcome.observe(active.cancellation.request(
          (): Promise<void> => registry.cancel(active), true));
        await controller.started.promise;
        const controlStarted = new Deferred();
        const controlGate = new Deferred();
        const busy = registry.withConnection('control:profile', async (connection: DbConnection): Promise<void> => {
          controlStarted.resolve();
          await controlGate.promise;
        });
        controller.gate.resolve();
        await controlStarted.promise;
        await flush();
        gate.resolve();
        await statement;
        controlGate.resolve();
        await Promise.all([busy, cancellation]);
        const editorCloses = editor.closeCount;
        await registry.closeEditor('editor');

        expect(outcome.error !== null).assertTrue();
        expect(outcome.error!.kind).assertEqual(mode === 0 ?
          ArkDbErrorKind.Server : ArkDbErrorKind.Validation);
        expect(editorCloses).assertEqual(0);
        expect(controller.cancelledHandles.length).assertEqual(1);
      }
    });

    it('clearsADefinitiveFailureOnlyAfterAnActuallyDispatchedRetrySucceeds', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.server('Cancellation refused.', 1227, '42000');
      await openEditorRequest(registry, 286, 'editor', 'profile', new FakeConnection('287'),
        new FakeConnection('control'), controller, 1000);
      const active = new ActiveStatementRecord(287, 'profile', 'editor', 'run', 'statement');
      const started = new Deferred();
      const gate = new Deferred();
      const statement = registry.withStatement(active, async (connection: DbConnection): Promise<void> => {
        started.resolve();
        await gate.promise;
      });
      await started.promise;
      const cancellation = active.cancellation.request((): Promise<void> => registry.cancel(active), true);
      await controller.started.promise;
      const controlStarted = new Deferred();
      const controlGate = new Deferred();
      const busy = registry.withConnection('control:profile', async (connection: DbConnection): Promise<void> => {
        controlStarted.resolve();
        await controlGate.promise;
      });
      controller.gate.resolve();
      await controlStarted.promise;
      await flush();
      expect(active.cancellationFailure!.kind).assertEqual(ArkDbErrorKind.Server);
      controller.failure = null;
      controlGate.resolve();
      await Promise.all([busy, cancellation]);
      gate.resolve();
      await statement;
      await registry.closeEditor('editor');

      expect(active.cancellationFailure === null).assertTrue();
      expect(active.cancellation.succeeded).assertTrue();
      expect(controller.cancelledHandles.length).assertEqual(2);
    });

    it('finishesAnInvalidatedStatementBlockedOnChunkAcknowledgement', 0, async () => {
      const registry = new SessionRegistry();
      const acknowledgements = new StreamAckRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.timeout('Control response timed out.');
      const editor = new FakeConnection('291');
      await openEditorRequest(registry, 290, 'editor', 'profile', editor,
        new FakeConnection('control'), controller, 1000);
      const active = new ActiveStatementRecord(291, 'profile', 'editor', 'run', 'statement');
      const started = new Deferred();
      const outcome = new OpeningOutcome();
      const statement = outcome.observe(registry.withStatement(active,
        async (connection: DbConnection): Promise<void> => {
          const acknowledged = acknowledgements.wait(active.requestId, active.sessionId, 1);
          started.resolve();
          await acknowledged;
        }));
      await started.promise;
      const cancellation = active.cancellation.request((): Promise<void> => registry.cancel(active), true).then(
        (): void => { settleCancellationAcknowledgements(active, acknowledgements, true); },
        (error: Object): void => { settleCancellationAcknowledgements(active, acknowledgements, false); });
      await controller.started.promise;
      controller.gate.resolve();
      await cancellation;
      await flush();
      const settledWithoutUiAck = outcome.settled;
      acknowledgements.rejectRequest(active.requestId, 'Test cleanup.');
      await statement;

      expect(settledWithoutUiAck).assertTrue();
      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Network);
      expect(acknowledgements.size).assertEqual(0);
      expect(editor.closeCount).assertEqual(1);
      expect(controller.cancelledHandles.length).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('reportsCleanupFailureAfterUncertainCancellationWithoutReusingTheEditor', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = ArkDbError.protocol('Control response was incomplete.');
      const editor = new FakeConnection('301');
      editor.failClose = true;
      const control = new FakeConnection('control');
      await openEditorRequest(registry, 300, 'editor', 'profile', editor, control, controller, 1000);
      const active = new ActiveStatementRecord(301, 'profile', 'editor', 'run', 'statement');
      const started = new Deferred();
      const gate = new Deferred();
      const outcome = new OpeningOutcome();
      const statement = outcome.observe(registry.withStatement(active,
        async (connection: DbConnection): Promise<void> => {
          started.resolve();
          await gate.promise;
        }));
      await started.promise;
      const cancelOutcome = new OpeningOutcome();
      const cancellation = cancelOutcome.observe(active.cancellation.request(
        (): Promise<void> => registry.cancel(active), true));
      await controller.started.promise;
      gate.resolve();
      controller.gate.resolve();
      await Promise.all([statement, cancellation]);

      expect(outcome.error!.kind).assertEqual(ArkDbErrorKind.Network);
      expect(cancelOutcome.error!.message.indexOf('cleanup failed') >= 0).assertTrue();
      expect(editor.closeCount).assertEqual(1);
      expect(control.closeCount).assertEqual(1);
      expect(controller.cancelledHandles.length).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('serializesMetadataOnlyOnBrowserSessions', 0, async () => {
      const registry = new SessionRegistry();
      const provider = new FakeMetadataProvider();
      await registry.openBrowser('browser', 'profile', new FakeConnection('13'), provider);
      await registry.openEditor('editor', 'profile', new FakeConnection('14'));
      const started = new Deferred();
      const gate = new Deferred();
      const events: string[] = [];

      const first = registry.withMetadata('browser', async (metadata: MetadataProvider): Promise<void> => {
        events.push('first-start');
        started.resolve();
        await gate.promise;
        events.push('first-end');
      });
      const second = registry.withMetadata('browser', async (metadata: MetadataProvider): Promise<void> => {
        events.push('second');
      });
      await started.promise;
      expect(events.indexOf('second')).assertEqual(-1);
      gate.resolve();
      await first;
      await second;
      expect(events.indexOf('second') > events.indexOf('first-end')).assertTrue();

      let rejected = false;
      try {
        await registry.withMetadata('editor', async (metadata: MetadataProvider): Promise<void> => {});
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });

    it('closesAnEditorCandidateRejectedForAReservedMetricsIdentity', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('15');
      let rejected = false;

      try {
        await registry.openEditor('metrics:profile', 'profile', connection);
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(connection.connectCount).assertEqual(0);
      expect(connection.closeCount).assertEqual(1);
    });

    it('forceClosesEditorOutsideItsBusyQueue', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('21');
      await registry.openEditor('editor-force', 'profile', connection);
      const started = new Deferred();
      const gate = new Deferred();
      const operation = registry.withConnection('editor-force',
        async (active: DbConnection): Promise<void> => {
          started.resolve();
          await gate.promise;
        });

      await started.promise;
      await registry.forceCloseEditor('editor-force');
      expect(connection.state).assertEqual(ConnectionState.Closed);
      gate.resolve();
      await operation;

      let rejected = false;
      try {
        await registry.withConnection('editor-force', async (active: DbConnection): Promise<void> => {});
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });

    it('doesNotSkipConnectionWorkWhenDequeuedObserverFails', 0, async () => {
      const registry = new SessionRegistry();
      await registry.openEditor('editor-observer', 'profile', new FakeConnection('25'));
      let executed = false;

      await registry.withConnection('editor-observer',
        async (connection: DbConnection): Promise<void> => { executed = true; },
        (): void => { throw new Error('observer failed'); });

      expect(executed).assertTrue();
    });

    it('closesEveryProfileSessionWhenOneCloseFails', 0, async () => {
      const registry = new SessionRegistry();
      const first = new FakeConnection('31');
      const second = new FakeConnection('32');
      first.failClose = true;
      await registry.openEditor('editor-first', 'profile', first);
      await registry.openEditor('editor-second', 'profile', second);

      let rejected = false;
      try {
        await registry.closeProfile('profile');
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(first.state).assertEqual(ConnectionState.Closed);
      expect(second.state).assertEqual(ConnectionState.Closed);
      expect(registry.size).assertEqual(0);
    });

    it('keepsOneStableMetricsSessionPerProfile', 0, async () => {
      const registry = new SessionRegistry();
      const firstConnection = new FakeConnection('41');
      const secondConnection = new FakeConnection('42');
      const firstProvider = new FakeServerMetricsProvider(firstConnection);
      const secondProvider = new FakeServerMetricsProvider(secondConnection);

      await registry.openMetrics('profile', firstConnection, firstProvider);
      await registry.openMetrics('profile', secondConnection, secondProvider);
      const sessionIds = registry.sessionIdsForProfile('profile');
      const usesSecondProvider = await registry.withServerMetrics('profile', 'metrics:profile',
        async (provider: ServerMetricsProvider): Promise<boolean> => {
          return provider === secondProvider;
        });

      expect(sessionIds.length).assertEqual(1);
      expect(sessionIds[0]).assertEqual('metrics:profile');
      expect(usesSecondProvider).assertTrue();
      expect(firstConnection.state).assertEqual(ConnectionState.Closed);
      expect(secondConnection.state).assertEqual(ConnectionState.Ready);
    });

    it('serializesMetricsWorkWithoutBlockingEditorSessions', 0, async () => {
      const registry = new SessionRegistry();
      const metricsConnection = new FakeConnection('51');
      const provider = new FakeServerMetricsProvider(metricsConnection);
      const gate = new Deferred();
      const events: string[] = [];
      await registry.openMetrics('profile', metricsConnection, provider);
      await registry.openEditor('editor-independent', 'profile', new FakeConnection('52'));

      const firstMetrics = registry.withServerMetrics('profile', 'metrics:profile',
        async (active: ServerMetricsProvider): Promise<void> => {
          events.push('metrics-1-start');
          await gate.promise;
          events.push('metrics-1-end');
        });
      const secondMetrics = registry.withServerMetrics('profile', 'metrics:profile',
        async (active: ServerMetricsProvider): Promise<void> => {
          events.push('metrics-2');
        });
      await registry.withConnection('editor-independent', async (connection: DbConnection): Promise<void> => {
        events.push('editor');
      });

      expect(events.indexOf('editor') >= 0).assertTrue();
      expect(events.indexOf('metrics-2')).assertEqual(-1);
      gate.resolve();
      await firstMetrics;
      await secondMetrics;
      expect(events.indexOf('metrics-2') > events.indexOf('metrics-1-end')).assertTrue();
    });

    it('directMetricsCloseRejectsActiveAndQueuedMetricsWork', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('61');
      const provider = new FakeServerMetricsProvider(connection);
      provider.closeRejectsActiveRead = true;
      await registry.openMetrics('profile', connection, provider);

      const activeRead = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          await metrics.readOverview();
        });
      await provider.started.promise;
      const queuedRead = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          await metrics.readOverview();
        });
      await registry.closeMetricsSession('profile', 'metrics:profile');

      let activeRejected = false;
      try {
        await activeRead;
      } catch (error) {
        activeRejected = true;
      }
      let queuedRejected = false;
      try {
        await queuedRead;
      } catch (error) {
        queuedRejected = true;
      }
      await registry.closeMetricsSession('profile', 'metrics:profile');

      expect(activeRejected).assertTrue();
      expect(queuedRejected).assertTrue();
      expect(connection.state).assertEqual(ConnectionState.Closed);
      expect(registry.size).assertEqual(0);
    });

    it('cancelsQueuedMetricsOpenWhenDirectCloseWinsAndWaitsBeforeReopen', 0, async () => {
      const registry = new SessionRegistry();
      const firstConnection = new GatedConnectConnection('71');
      const secondConnection = new GatedConnectConnection('72');
      const open = registry.openMetrics('profile', firstConnection,
        new FakeServerMetricsProvider(firstConnection));
      await firstConnection.connectStarted.promise;
      await registry.closeMetricsSession('profile', 'metrics:profile');
      const reopen = registry.openMetrics('profile', secondConnection,
        new FakeServerMetricsProvider(secondConnection));

      let secondStartedEarly = false;
      secondConnection.connectStarted.promise.then((): void => { secondStartedEarly = true; });
      await Promise.resolve();
      expect(secondStartedEarly).assertFalse();
      firstConnection.connectGate.resolve();
      let openRejected = false;
      try {
        await open;
      } catch (error) {
        openRejected = true;
      }
      await secondConnection.connectStarted.promise;
      secondConnection.connectGate.resolve();
      await reopen;

      expect(openRejected).assertTrue();
      expect(firstConnection.state).assertEqual(ConnectionState.Closed);
      expect(secondConnection.state).assertEqual(ConnectionState.Ready);
    });

    it('closesMetricsBeforeOtherProfileSessionsAndContinuesAfterFailures', 0, async () => {
      const registry = new SessionRegistry();
      const closeOrder: string[] = [];
      const metricsConnection = new FakeConnection('81');
      const browserConnection = new FakeConnection('82');
      const editorConnection = new FakeConnection('83');
      metricsConnection.closeOrder = closeOrder;
      metricsConnection.closeLabel = 'metrics';
      metricsConnection.failClose = true;
      browserConnection.closeOrder = closeOrder;
      browserConnection.closeLabel = 'browser';
      editorConnection.closeOrder = closeOrder;
      editorConnection.closeLabel = 'editor';
      await registry.openBrowser('browser', 'profile', browserConnection, new FakeMetadataProvider());
      await registry.openEditor('editor', 'profile', editorConnection);
      await registry.openMetrics('profile', metricsConnection, new FakeServerMetricsProvider(metricsConnection));

      let rejected = false;
      try {
        await registry.closeProfile('profile');
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(closeOrder[0]).assertEqual('metrics');
      expect(closeOrder.indexOf('browser') > 0).assertTrue();
      expect(closeOrder.indexOf('editor') > 0).assertTrue();
      expect(registry.size).assertEqual(0);
    });

    it('closeAllDrainsMetricsStateForWorkerShutdown', 0, async () => {
      const registry = new SessionRegistry();
      const firstMetrics = new FakeConnection('91');
      const secondMetrics = new FakeConnection('92');
      const editor = new FakeConnection('93');
      await registry.openMetrics('profile-a', firstMetrics, new FakeServerMetricsProvider(firstMetrics));
      await registry.openMetrics('profile-b', secondMetrics, new FakeServerMetricsProvider(secondMetrics));
      await registry.openEditor('editor', 'profile-a', editor);

      await registry.closeAll();

      expect(firstMetrics.state).assertEqual(ConnectionState.Closed);
      expect(secondMetrics.state).assertEqual(ConnectionState.Closed);
      expect(editor.state).assertEqual(ConnectionState.Closed);
      expect(registry.size).assertEqual(0);
    });

    it('cleansUpFailedMetricsOpenWithoutReplayingQueuedWork', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FailingConnectConnection('101');
      const provider = new FakeServerMetricsProvider(connection);
      let queuedRan = false;

      const open = registry.openMetrics('profile', connection, provider);
      const queued = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          queuedRan = true;
        });

      let openRejected = false;
      try {
        await open;
      } catch (error) {
        openRejected = true;
      }
      let queuedRejected = false;
      try {
        await queued;
      } catch (error) {
        queuedRejected = true;
      }

      expect(openRejected).assertTrue();
      expect(queuedRejected).assertTrue();
      expect(queuedRan).assertFalse();
      expect(registry.size).assertEqual(0);
    });

    it('rejectsMetricsCloseWithMismatchedIdentity', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('111');
      await registry.openMetrics('profile', connection, new FakeServerMetricsProvider(connection));
      let errorKind = '';

      try {
        await registry.closeMetricsSession('profile', 'metrics:other-profile');
      } catch (error) {
        if (error instanceof ArkDbError) errorKind = String(error.kind);
      }

      expect(errorKind).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(connection.state).assertEqual(ConnectionState.Ready);
    });

    it('waitsForDirectMetricsCloseBeforeReopening', 0, async () => {
      const registry = new SessionRegistry();
      const firstConnection = new GatedCloseConnection('112');
      const secondConnection = new FakeConnection('113');
      await registry.openMetrics('profile', firstConnection, new FakeServerMetricsProvider(firstConnection));

      const close = registry.closeMetricsSession('profile', 'metrics:profile');
      await firstConnection.closeStarted.promise;
      const reopen = registry.openMetrics('profile', secondConnection,
        new FakeServerMetricsProvider(secondConnection));
      await Promise.resolve();
      await Promise.resolve();
      const connectedBeforeCloseSettled = secondConnection.connectCount;
      firstConnection.closeGate.resolve();
      await close;
      await reopen;

      expect(connectedBeforeCloseSettled).assertEqual(0);
      expect(secondConnection.state).assertEqual(ConnectionState.Ready);
    });

    it('cancelsQueuedMetricsOpenWhenDirectCloseFollowsReservation', 0, async () => {
      const registry = new SessionRegistry();
      const currentConnection = new FakeConnection('114');
      const gate = new Deferred();
      const started = new Deferred();
      await registry.openMetrics('profile', currentConnection,
        new FakeServerMetricsProvider(currentConnection));
      const activeWork = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          started.resolve();
          await gate.promise;
        });
      await started.promise;
      const candidateConnection = new FakeConnection('115');
      const open = registry.openMetrics('profile', candidateConnection,
        new FakeServerMetricsProvider(candidateConnection));

      await registry.closeMetricsSession('profile', 'metrics:profile');
      gate.resolve();
      await activeWork;
      let rejected = false;
      try {
        await open;
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(candidateConnection.connectCount).assertEqual(0);
    });

    it('surfacesReplacementCloseFailureBeforeOpeningCandidate', 0, async () => {
      const registry = new SessionRegistry();
      const firstConnection = new FakeConnection('116');
      firstConnection.failClose = true;
      const secondConnection = new FakeConnection('117');
      await registry.openMetrics('profile', firstConnection, new FakeServerMetricsProvider(firstConnection));
      let rejected = false;

      try {
        await registry.openMetrics('profile', secondConnection, new FakeServerMetricsProvider(secondConnection));
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(secondConnection.connectCount).assertEqual(0);
      expect(registry.size).assertEqual(0);
    });

    it('cancelsReplacementWhenExternalCloseArrivesDuringReplacementClose', 0, async () => {
      const registry = new SessionRegistry();
      const currentConnection = new GatedCloseConnection('117a');
      const candidateConnection = new FakeConnection('117b');
      await registry.openMetrics('profile', currentConnection,
        new FakeServerMetricsProvider(currentConnection));

      const replacement = registry.openMetrics('profile', candidateConnection,
        new FakeServerMetricsProvider(candidateConnection));
      await currentConnection.closeStarted.promise;
      const externalClose = registry.closeMetricsSession('profile', 'metrics:profile');
      currentConnection.closeGate.resolve();

      let replacementRejected = false;
      try {
        await replacement;
      } catch (error) {
        replacementRejected = true;
      }
      await externalClose;

      expect(replacementRejected).assertTrue();
      expect(candidateConnection.connectCount).assertEqual(0);
      expect(registry.size).assertEqual(0);
    });

    it('directlyClosesActiveMetricsAndEditorSessionsDuringCloseAll', 0, async () => {
      const registry = new SessionRegistry();
      const metricsConnection = new FakeConnection('118');
      const provider = new FakeServerMetricsProvider(metricsConnection);
      provider.closeRejectsActiveRead = true;
      const editorConnection = new GatedCloseConnection('119');
      const editorGate = new Deferred();
      await registry.openMetrics('profile', metricsConnection, provider);
      await registry.openEditor('editor', 'profile', editorConnection);
      const metricsRead = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          await metrics.readOverview();
        });
      await provider.started.promise;
      const editorWork = registry.withConnection('editor', async (connection: DbConnection): Promise<void> => {
        await editorGate.promise;
      });
      await Promise.resolve();

      const closeAll = registry.closeAll();
      await metricsConnection.closed.promise;
      await Promise.resolve();
      await Promise.resolve();
      const editorCloseStartedDuringWork = editorConnection.closeCount === 1;
      editorGate.resolve();
      editorConnection.closeGate.resolve();
      let metricsRejected = false;
      try {
        await metricsRead;
      } catch (error) {
        metricsRejected = true;
      }
      await editorWork;
      await closeAll;

      expect(editorCloseStartedDuringWork).assertTrue();
      expect(metricsRejected).assertTrue();
      expect(registry.size).assertEqual(0);
    });

    it('waitsForActiveAndQueuedMetricsWorkBeforeCloseAllResolves', 0, async () => {
      const registry = new SessionRegistry();
      const metricsConnection = new GatedCloseConnection('119a');
      const activeStarted = new Deferred();
      const activeRelease = new Deferred();
      await registry.openMetrics('profile', metricsConnection,
        new FakeServerMetricsProvider(metricsConnection));
      const activeWork = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          activeStarted.resolve();
          await metricsConnection.closed.promise;
          await activeRelease.promise;
          throw new Error('metrics connection closed');
        });
      await activeStarted.promise;
      let queuedRan = false;
      const queuedWork = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          queuedRan = true;
        });
      let closeAllSettled = false;
      const closeAll = registry.closeAll();
      closeAll.then(
        (): void => { closeAllSettled = true; },
        (): void => { closeAllSettled = true; }
      );

      await metricsConnection.closeStarted.promise;
      metricsConnection.closeGate.resolve();
      await metricsConnection.closed.promise;
      for (let index = 0; index < 10; index++) {
        await Promise.resolve();
      }

      expect(closeAllSettled).assertFalse();
      activeRelease.resolve();
      let activeRejected = false;
      try {
        await activeWork;
      } catch (error) {
        activeRejected = true;
      }
      let queuedRejected = false;
      try {
        await queuedWork;
      } catch (error) {
        queuedRejected = true;
      }
      await closeAll;

      expect(activeRejected).assertTrue();
      expect(queuedRejected).assertTrue();
      expect(queuedRan).assertFalse();
    });

    it('doesNotRecloseHistoricalMetricsSession', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('120');
      await registry.openMetrics('profile', connection, new FakeServerMetricsProvider(connection));

      await registry.closeMetricsSession('profile', 'metrics:profile');
      await Promise.resolve();
      await registry.closeMetricsSession('profile', 'metrics:profile');

      expect(connection.closeCount).assertEqual(1);
    });

    it('rejectsGeneralConnectionWorkOnMetricsSessions', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('121');
      await registry.openMetrics('profile', connection, new FakeServerMetricsProvider(connection));
      let operationRan = false;
      let rejected = false;

      try {
        await registry.withConnection('metrics:profile', async (active: DbConnection): Promise<void> => {
          operationRan = true;
        });
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(operationRan).assertFalse();
    });

    it('rearmsMetricsLifecycleCleanupWhenQueueTailTurnsOver', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new FakeConnection('122');
      connection.failClose = true;
      const activeStarted = new Deferred();
      const activeRelease = new Deferred();
      await registry.openMetrics('profile', connection, new FakeServerMetricsProvider(connection));
      const activeWork = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {
          activeStarted.resolve();
          await activeRelease.promise;
        });
      await activeStarted.promise;
      let closeRejected = false;
      try {
        await registry.closeMetricsSession('profile', 'metrics:profile');
      } catch (error) {
        closeRejected = true;
      }
      const firstQueued = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {});
      const secondQueued = registry.withServerMetrics('profile', 'metrics:profile',
        async (metrics: ServerMetricsProvider): Promise<void> => {});

      activeRelease.resolve();
      await activeWork;
      let firstQueuedRejected = false;
      try {
        await firstQueued;
      } catch (error) {
        firstQueuedRejected = true;
      }
      let secondQueuedRejected = false;
      try {
        await secondQueued;
      } catch (error) {
        secondQueuedRejected = true;
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      const replacementConnection = new FakeConnection('123');
      await registry.openMetrics('profile', replacementConnection,
        new FakeServerMetricsProvider(replacementConnection));

      expect(closeRejected).assertTrue();
      expect(firstQueuedRejected).assertTrue();
      expect(secondQueuedRejected).assertTrue();
      expect(replacementConnection.connectCount).assertEqual(1);
      expect(replacementConnection.state).assertEqual(ConnectionState.Ready);
    });

    it('waitsForAnOpeningBrowserBeforeProfileCloseCompletesAndRejectsTheStaleOpen', 0, async () => {
      const registry = new SessionRegistry();
      const connection = new GatedConnectConnection('124');
      const generation = registry.captureProfileOpenGeneration('profile');
      const opening = registry.openBrowser('browser', 'profile', connection,
        new FakeMetadataProvider(), generation);
      await connection.connectStarted.promise;
      let closeSettled = false;
      const close = registry.closeProfile('profile').then(
        (): void => { closeSettled = true; },
        (): void => { closeSettled = true; }
      );

      await flush();
      const closedBeforeOpenSettled = closeSettled;
      connection.connectGate.resolve();
      let openingCancelled = false;
      try {
        await opening;
      } catch (error) {
        const openingError = error as Object;
        openingCancelled = openingError instanceof ArkDbError &&
          openingError.kind === ArkDbErrorKind.Cancelled;
      }
      await close;

      expect(closedBeforeOpenSettled).assertFalse();
      expect(openingCancelled).assertTrue();
      expect(connection.state).assertEqual(ConnectionState.Closed);
      expect(registry.size).assertEqual(0);
    });

    it('closesOpeningEditorAndControlSessionsBeforeTeardownAndAllowsALaterProfileReopen', 0,
      async () => {
        const registry = new SessionRegistry();
        const control = new FakeConnection('125');
        const editor = new GatedConnectConnection('126');
        const generation = registry.captureProfileOpenGeneration('profile');
        await registry.retainControl('profile', control, new FakeExecutionController(), generation);
        const opening = registry.openEditor('editor', 'profile', editor, generation);
        await editor.connectStarted.promise;
        let closeSettled = false;
        const close = registry.closeProfile('profile').then(
          (): void => { closeSettled = true; },
          (): void => { closeSettled = true; }
        );

        await flush();
        const closedBeforeEditorSettled = closeSettled;
        editor.connectGate.resolve();
        let openingCancelled = false;
        try {
          await opening;
        } catch (error) {
          const openingError = error as Object;
          openingCancelled = openingError instanceof ArkDbError &&
            openingError.kind === ArkDbErrorKind.Cancelled;
        }
        await close;

        const replacementControl = new FakeConnection('127');
        const replacementGeneration = registry.captureProfileOpenGeneration('profile');
        await registry.retainControl('profile', replacementControl, new FakeExecutionController(),
          replacementGeneration);
        await registry.releaseControl('profile', generation);

        const reopened = new FakeConnection('127');
        const reopenGeneration = registry.captureProfileOpenGeneration('profile');
        await registry.openBrowser('browser-reopened', 'profile', reopened,
          new FakeMetadataProvider(), reopenGeneration);

        expect(closedBeforeEditorSettled).assertFalse();
        expect(openingCancelled).assertTrue();
        expect(control.state).assertEqual(ConnectionState.Closed);
        expect(editor.state).assertEqual(ConnectionState.Closed);
        expect(replacementControl.state).assertEqual(ConnectionState.Ready);
        expect(registry.hasControl('profile')).assertTrue();
        await registry.releaseControl('profile', replacementGeneration);
        expect(registry.hasControl('profile')).assertFalse();
        expect(reopened.state).assertEqual(ConnectionState.Ready);
        expect(registry.sessionIdsForProfile('profile').length).assertEqual(1);
      });
  });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}

function openBrowserRequest(registry: SessionRegistry, requestId: number, sessionId: string,
  profileId: string, connection: DbConnection, metadata: MetadataProvider,
  timeoutMs: number, expiresAtMs: number = 0): Promise<void> {
  return registry.openBrowser(sessionId, profileId, connection, metadata, -1,
    new SessionOpeningOptions(requestId, timeoutMs, expiresAtMs));
}

function openEditorRequest(registry: SessionRegistry, requestId: number, sessionId: string,
  profileId: string, connection: DbConnection, control: DbConnection | null,
  controller: DbExecutionController | null, timeoutMs: number, expiresAtMs: number = 0): Promise<void> {
  return registry.openEditor(sessionId, profileId, connection, -1,
    new SessionOpeningOptions(requestId, timeoutMs, expiresAtMs, control, controller));
}