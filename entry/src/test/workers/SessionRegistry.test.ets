import { describe, it, expect } from '@ohos/hypium';
import { CatalogInfo, ColumnInfo, ConnectionState, DatabaseContext, DatabaseSessionStatus, DbObjectInfo,
  DbObjectKind, ForeignKeyInfo, IndexInfo, QueryExecutionSummary, QueryOptions, QueryResult, SchemaInfo,
  ServerInfo, ServerMetricsCategory, ServerOverviewSnapshot, ServerProcessSnapshot, InnoDbSnapshot,
  OrcaSqlError, OrcaSqlErrorKind,
  QueryActivitySnapshot, ReplicationSnapshot } from '@arkdb/mysql';
import type { ConnectionTimerPort, DbConnection, DbExecutionController, MetadataProvider, QueryResultSink,
  ServerMetricsProvider } from '@arkdb/mysql';
import { SessionOpeningOptions, SessionRegistry } from '../../main/ets/workers/SessionRegistry';
import { ActiveStatementRecord, ActiveStatementRegistry, StatementInterruptKind } from
  '../../main/ets/workers/ActiveStatementRegistry';
import { settleCancellationAcknowledgements, terminalErrorKindAfterTruncation } from
  '../../main/ets/workers/StatementInterruptionPolicy';
import { StreamAckRegistry } from '../../main/ets/workers/StreamAckRegistry';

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

class FakeConnection implements DbConnection {
  readonly serverInfo: ServerInfo = new ServerInfo();
  readonly sessionStatus: DatabaseSessionStatus = new DatabaseSessionStatus();
  state: ConnectionState = ConnectionState.Idle;
  failClose: boolean = false;
  connectCount: number = 0;
  closeCount: number = 0;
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
    return new QueryExecutionSummary();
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
  error: OrcaSqlError | null = null;

  observe(operation: Promise<void>): Promise<void> {
    return operation.then((): void => { this.settled = true; }, (error: Object): void => {
      this.settled = true;
      this.error = error as OrcaSqlError;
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

  async cancel(connectionHandle: string): Promise<void> {
    this.cancelledHandles.push(connectionHandle);
  }

  isInterruptionError(error: OrcaSqlError): boolean {
    return false;
  }
}

class GatedExecutionController extends FakeExecutionController {
  readonly started: Deferred = new Deferred();
  readonly gate: Deferred = new Deferred();
  failure: OrcaSqlError | null = null;

  async cancel(connectionHandle: string): Promise<void> {
    await super.cancel(connectionHandle);
    this.started.resolve();
    await this.gate.promise;
    if (this.failure !== null) throw this.failure;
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Validation);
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

      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
      expect(candidate.closeCount).assertEqual(1);
      expect(unrelated.closeCount).assertEqual(0);
      expect(registry.size).assertEqual(1);
      candidate.connectGate.resolve();
      await flush();
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
      expect(candidate.closeCount).assertEqual(1);
      candidate.pingGate.resolve();
      await flush();
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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

      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Cancelled);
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

      expect(openingOutcome.error!.kind).assertEqual(OrcaSqlErrorKind.Cancelled);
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
      expect(failed.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Timeout);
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
        expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Network);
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
      controller.failure = OrcaSqlError.network('Control response was lost.');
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
      expect(firstOutcome.error!.kind).assertEqual(OrcaSqlErrorKind.Network);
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
          OrcaSqlErrorKind.Cancelled : OrcaSqlErrorKind.Timeout);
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
        expect(terminalErrorKindAfterTruncation(true, active.interruptKind))
          .assertEqual(mode === 0 ? 'cancelled' : 'timeout');
      }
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
      controller.failure = OrcaSqlError.server('Cancellation denied.', 1227, '42000');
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
      expect(cancelOutcome.error!.kind).assertEqual(OrcaSqlErrorKind.Server);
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
        controller.failure = mode === 0 ? OrcaSqlError.server('Cancellation denied.', 1227, '42000') :
          OrcaSqlError.validation('Control handle rejected.');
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
          OrcaSqlErrorKind.Server : OrcaSqlErrorKind.Validation);
        expect(editorCloses).assertEqual(0);
        expect(controller.cancelledHandles.length).assertEqual(1);
      }
    });

    it('clearsADefinitiveFailureOnlyAfterAnActuallyDispatchedRetrySucceeds', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = OrcaSqlError.server('Cancellation refused.', 1227, '42000');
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
      expect(active.cancellationFailure!.kind).assertEqual(OrcaSqlErrorKind.Server);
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
      controller.failure = OrcaSqlError.timeout('Control response timed out.');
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
      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Network);
      expect(acknowledgements.size).assertEqual(0);
      expect(editor.closeCount).assertEqual(1);
      expect(controller.cancelledHandles.length).assertEqual(1);
      expect(registry.size).assertEqual(0);
    });

    it('reportsCleanupFailureAfterUncertainCancellationWithoutReusingTheEditor', 0, async () => {
      const registry = new SessionRegistry();
      const controller = new GatedExecutionController();
      controller.failure = OrcaSqlError.protocol('Control response was incomplete.');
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

      expect(outcome.error!.kind).assertEqual(OrcaSqlErrorKind.Network);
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
        if (error instanceof OrcaSqlError) errorKind = String(error.kind);
      }

      expect(errorKind).assertEqual(String(OrcaSqlErrorKind.Protocol));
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
        openingCancelled = openingError instanceof OrcaSqlError &&
          openingError.kind === OrcaSqlErrorKind.Cancelled;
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
          openingCancelled = openingError instanceof OrcaSqlError &&
            openingError.kind === OrcaSqlErrorKind.Cancelled;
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