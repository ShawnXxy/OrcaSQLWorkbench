import { describe, expect, it } from '@ohos/hypium';
import { InnoDbSnapshot, OrcaSqlError, OrcaSqlErrorKind, QueryActivitySnapshot, ReplicationChannelInfo,
  ReplicationIoRunning, ReplicationSnapshot, ReplicationSqlRunning, ServerMetricsAvailability,
  ServerMetricsCategory, ServerMetricsErrorKind, ServerOverviewSnapshot, ServerProcessInfo,
  ServerProcessSnapshot } from '@arkdb/mysql';
import type { ServerMetricsModel } from '@arkdb/mysql';
import { MetricCounterRateState, ServerMetricsCategoryAvailability,
  ServerMetricsFreshness, ServerMetricsLoadState } from
  '../../main/ets/features/server-metrics/model/ServerMetricsState';
import { EngineRpcClient, EngineRpcTimerPort } from
  '../../main/ets/infrastructure/rpc/EngineRpcClient';
import { RpcRequest, RpcResponse } from '../../main/ets/infrastructure/rpc/RpcMessages';
import { METRICS_POLL_INTERVAL_MS, ServerMetricsClock, ServerMetricsSource, ServerMetricsTimerPort,
  ServerMetricsViewModel } from
  '../../main/ets/features/server-metrics/services/ServerMetricsViewModel';
import { FakeEngineWorkerPort } from '../infrastructure/rpc/FakeEngineWorkerPort';

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: (value: T) => void = (value: T): void => {};
  private rejectPromise: (error: Object) => void = (error: Object): void => {};

  constructor() {
    this.promise = new Promise<T>((resolve: (value: T) => void, reject: (error: Object) => void): void => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    this.resolvePromise(value);
  }

  reject(error: Object): void {
    this.rejectPromise(error);
  }
}

class FakeMetricsClock implements ServerMetricsClock {
  nowMs: number = 0;

  now(): number {
    return this.nowMs;
  }
}

class FakeMetricsTimerPort implements ServerMetricsTimerPort, EngineRpcTimerPort {
  nowMs(): number {
    return 1000;
  }

  private nextId: number = 1;
  private once: Map<number, () => void> = new Map<number, () => void>();
  private recurring: Map<number, () => void> = new Map<number, () => void>();
  scheduledDelays: number[] = [];
  recurringDelays: number[] = [];

  schedule(handler: () => void, delayMs: number): number {
    const timerId = this.nextId;
    this.nextId++;
    this.scheduledDelays.push(delayMs);
    this.once.set(timerId, handler);
    return timerId;
  }

  repeat(handler: () => void, intervalMs: number): number {
    const timerId = this.nextId;
    this.nextId++;
    this.recurringDelays.push(intervalMs);
    this.recurring.set(timerId, handler);
    return timerId;
  }

  cancel(timerId: number): void {
    this.once.delete(timerId);
    this.recurring.delete(timerId);
  }

  fireNextScheduled(): void {
    let timerId = 0;
    let handler: () => void = (): void => {};
    this.once.forEach((value: () => void, key: number): void => {
      if (timerId === 0) {
        timerId = key;
        handler = value;
      }
    });
    if (timerId === 0) return;
    this.once.delete(timerId);
    handler();
  }

  fireRecurring(): void {
    const handlers: (() => void)[] = [];
    this.recurring.forEach((handler: () => void): void => {
      handlers.push(handler);
    });
    for (const handler of handlers) handler();
  }

  scheduledCount(): number {
    return this.once.size;
  }

  recurringCount(): number {
    return this.recurring.size;
  }
}

class FakeMetricsSource implements ServerMetricsSource {
  readonly operations: string[] = [];
  overviewResults: Promise<ServerMetricsCategory<ServerOverviewSnapshot>>[] = [];
  processResults: Promise<ServerMetricsCategory<ServerProcessSnapshot>>[] = [];
  innoDbResults: Promise<ServerMetricsCategory<InnoDbSnapshot>>[] = [];
  queryActivityResults: Promise<ServerMetricsCategory<QueryActivitySnapshot>>[] = [];
  replicationResults: Promise<ServerMetricsCategory<ReplicationSnapshot>>[] = [];
  closeResults: Promise<void>[] = [];

  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    return this.next('overview', this.overviewResults);
  }

  listServerProcesses(profileId: string, limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    return this.next('processes:' + String(limit), this.processResults);
  }

  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    return this.next('innodb', this.innoDbResults);
  }

  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    return this.next('query-activity', this.queryActivityResults);
  }

  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    return this.next('replication', this.replicationResults);
  }

  closeMetricsSession(profileId: string): Promise<void> {
    this.operations.push('close');
    if (this.closeResults.length === 0) return Promise.resolve();
    return this.closeResults.shift()!;
  }

  private next<T>(operation: string, values: Promise<T>[]): Promise<T> {
    this.operations.push(operation);
    if (values.length === 0) {
      return Promise.reject(OrcaSqlError.protocol('No planned metrics response.'));
    }
    return values.shift()!;
  }
}

class EngineRpcMetricsSource implements ServerMetricsSource {
  private client: EngineRpcClient;

  constructor(client: EngineRpcClient) {
    this.client = client;
  }

  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    return this.client.readServerOverview(profileId);
  }

  listServerProcesses(profileId: string,
    limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    return this.client.listServerProcesses(profileId, limit);
  }

  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    return this.client.readInnoDbMetrics(profileId);
  }

  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    return this.client.readQueryActivity(profileId);
  }

  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    return this.client.readReplicationStatus(profileId);
  }

  closeMetricsSession(profileId: string): Promise<void> {
    return this.client.closeMetricsSession(profileId);
  }
}

export default function serverMetricsViewModelTest(): void {
  describe('ServerMetricsViewModel', () => {
    it('refreshesEachCategoryInOrderAndPublishesAnObservableReadySnapshot', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      clock.nowMs = 44;
      enqueueAvailableRefresh(source, 1000, 10n);
      let callbackCount = 0;
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers,
        (): void => { callbackCount++; });

      await model.refresh();

      expect(source.operations.join(',')).assertEqual('overview,processes:100,innodb,query-activity,replication');
      expect(model.state.status).assertEqual(ServerMetricsLoadState.Ready);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.completedAtMs!).assertEqual(44);
      expect(model.state.overview.availability).assertEqual(ServerMetricsCategoryAvailability.Available);
      expect(model.state.overview.hasResult).assertTrue();
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');
      expect(callbackCount > 0).assertTrue();
    });

    it('startsManualAndRejectsPollingIntervalsOtherThanFiveSeconds', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      let rejected = false;

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Idle);
      expect(model.state.isPolling).assertFalse();
      expect(model.state.overview.hasResult).assertFalse();
      try {
        await model.startPolling(METRICS_POLL_INTERVAL_MS - 1);
      } catch (error) {
        rejected = error instanceof OrcaSqlError && error.kind === OrcaSqlErrorKind.Validation;
      }

      expect(rejected).assertTrue();
      expect(source.operations.length).assertEqual(0);
      expect(timers.recurringCount()).assertEqual(0);
    });

    it('rejectsAConstructorSessionIdThatDoesNotMatchTheMetricsProfileIdentity', 0, () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      let rejected = false;

      try {
        new ServerMetricsViewModel('profile', 'metrics:other-profile', source, clock, timers);
      } catch (error) {
        rejected = error instanceof OrcaSqlError && error.kind === OrcaSqlErrorKind.Validation;
      }

      expect(rejected).assertTrue();
      expect(source.operations.length).assertEqual(0);
    });

    it('performsAnImmediatePollingRefreshAndSkipsTicksDuringActiveWork', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.startPolling(METRICS_POLL_INTERVAL_MS);

      expect(model.state.isPolling).assertTrue();
      expect(timers.recurringDelays[0]).assertEqual(5000);
      const activeOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      source.overviewResults.push(activeOverview.promise);
      enqueueAvailableRefresh(source, 3000, 30n);
      timers.fireRecurring();
      await flush();
      expect(source.operations.length).assertEqual(6);
      timers.fireRecurring();
      await flush();
      expect(source.operations.length).assertEqual(6);

      activeOverview.resolve(availableOverview(2000, 20n));
      await flush();

      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
    });

    it('coalescesRepeatedManualRefreshesIntoOneLatestReplacementGeneration', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const firstOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      source.overviewResults.push(firstOverview.promise);
      enqueueAvailableRefresh(source, 2000, 20n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      const first = model.refresh();
      const replacement = model.refresh();
      const repeatedReplacement = model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Loading);
      expect(model.state.isRefreshing).assertTrue();
      firstOverview.resolve(availableOverview(500, 5n));
      await first;
      await replacement;
      await repeatedReplacement;

      expect(source.operations.length).assertEqual(6);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
    });

    it('dropsSupersededResponsesWithoutReplacingTheCurrentSample', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const firstOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      source.overviewResults.push(firstOverview.promise);
      enqueueAvailableRefresh(source, 2000, 20n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      const first = model.refresh();
      const replacement = model.refresh();
      firstOverview.resolve(availableOverview(100, 1n));
      await first;
      await replacement;

      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
      expect(model.state.overview.data!.connectionAttempts.rateState).assertEqual(MetricCounterRateState.Initial);
    });

    it('doesNotApplyDisposedOrSupersededRefreshContexts', 0, async () => {
      const supersededSource = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const supersededOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      supersededSource.overviewResults.push(supersededOverview.promise);
      enqueueAvailableRefresh(supersededSource, 2000, 20n);
      const superseded = new ServerMetricsViewModel('profile', 'metrics:profile', supersededSource, clock, timers);

      const firstRefresh = superseded.refresh();
      const replacementRefresh = superseded.refresh();
      supersededOverview.resolve(availableOverview(1000, 10n));
      await firstRefresh;
      await replacementRefresh;

      expect(superseded.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');

      const disposedSource = new FakeMetricsSource();
      const lateOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      disposedSource.overviewResults.push(lateOverview.promise);
      const disposed = new ServerMetricsViewModel('profile', 'metrics:profile', disposedSource, clock, timers);
      const disposedRefresh = disposed.refresh();
      await flush();
      await disposed.dispose();
      lateOverview.resolve(availableOverview(3000, 30n));
      await disposedRefresh;

      expect(disposed.state.overview.data).assertNull();
      expect(disposed.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
    });

    it('retainsMappedUnavailableDataAsStaleWhileShowingCurrentAvailability', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      enqueueUnavailableRefresh(source);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Ready);
      expect(model.state.overview.availability).assertEqual(ServerMetricsCategoryAvailability.Unsupported);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');
      expect(model.state.overview.hasRetainedData).assertTrue();
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.processes.data!.rows.length).assertEqual(1);
      expect(model.state.processes.hasRetainedData).assertTrue();
      expect(model.state.replication.data!.channels.length).assertEqual(1);
      expect(model.state.replication.hasRetainedData).assertTrue();
    });

    it('retainsDataAfterUnexpectedFailuresAndMarksTheRefreshPartial', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      clock.nowMs = 50;
      enqueueAvailableRefresh(source, 1000, 10n);
      enqueueNonFatalFailures(source);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Partial);
      expect(model.state.completedAtMs!).assertEqual(50);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.overview.availability)
        .assertEqual(ServerMetricsCategoryAvailability.UnexpectedFailure);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');
      expect(model.state.overview.hasRetainedData).assertTrue();
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
    });

    it('replacesAvailableProcessAndReplicationDataWithFreshEmptyResults', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      source.overviewResults.push(Promise.resolve(availableOverview(2000, 20n)));
      source.processResults.push(Promise.resolve(emptyProcesses(2000)));
      source.innoDbResults.push(Promise.resolve(availableInnoDb(2000)));
      source.queryActivityResults.push(Promise.resolve(availableQueryActivity(2000)));
      source.replicationResults.push(Promise.resolve(emptyReplication(2000)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      await model.refresh();

      expect(model.state.processes.availability).assertEqual(ServerMetricsCategoryAvailability.Empty);
      expect(model.state.processes.data!.rows.length).assertEqual(0);
      expect(model.state.processes.hasRetainedData).assertFalse();
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.replication.availability).assertEqual(ServerMetricsCategoryAvailability.Empty);
      expect(model.state.replication.data!.channels.length).assertEqual(0);
      expect(model.state.replication.hasRetainedData).assertFalse();
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Fresh);
    });

    it('keepsUsableCategoriesAndMarksTheRefreshPartialAfterANonFatalFailure', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      source.overviewResults.push(Promise.resolve(availableOverview(1000, 10n)));
      source.processResults.push(Promise.resolve(emptyProcesses(1000)));
      source.innoDbResults.push(Promise.reject(OrcaSqlError.validation('invalid request detail')));
      source.queryActivityResults.push(Promise.reject(OrcaSqlError.server('raw server detail', 1234, '42000')));
      source.replicationResults.push(Promise.resolve(emptyReplication(1000)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Partial);
      expect(model.state.overview.availability).assertEqual(ServerMetricsCategoryAvailability.Available);
      expect(model.state.innoDb.availability)
        .assertEqual(ServerMetricsCategoryAvailability.UnexpectedFailure);
      expect(model.state.innoDb.errorKind).assertEqual(OrcaSqlErrorKind.Validation);
      expect(model.state.queryActivity.availability)
        .assertEqual(ServerMetricsCategoryAvailability.UnexpectedFailure);
      expect(model.state.queryActivity.errorKind).assertEqual(OrcaSqlErrorKind.Server);
      expect(model.state.queryActivity.errorCode!).assertEqual(1234);
      expect(model.state.queryActivity.errorSqlState!).assertEqual('42000');
      expect(model.state.queryActivity.data).assertNull();
      expect(JSON.stringify(model.state.queryActivity).indexOf('raw server detail')).assertEqual(-1);
    });

    it('keepsMappedUnavailableCategoriesReadyRatherThanTreatingThemAsFailures', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      source.overviewResults.push(Promise.resolve(unavailableOverview(ServerMetricsAvailability.Unsupported)));
      source.processResults.push(Promise.resolve(emptyProcesses(1000)));
      source.innoDbResults.push(Promise.resolve(unavailableInnoDb(ServerMetricsAvailability.Disabled)));
      source.queryActivityResults.push(Promise.resolve(unavailableQueryActivity(
        ServerMetricsAvailability.PermissionDenied)));
      source.replicationResults.push(Promise.resolve(emptyReplication(1000)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Ready);
      expect(model.state.overview.availability).assertEqual(ServerMetricsCategoryAvailability.Unsupported);
      expect(model.state.processes.availability).assertEqual(ServerMetricsCategoryAvailability.Empty);
      expect(model.state.innoDb.availability).assertEqual(ServerMetricsCategoryAvailability.Disabled);
      expect(model.state.queryActivity.availability)
        .assertEqual(ServerMetricsCategoryAvailability.PermissionDenied);
      expect(model.state.replication.availability).assertEqual(ServerMetricsCategoryAvailability.Empty);
    });

    it('marksTheRefreshPartialWhenProcessesOrReplicationAreTruncated', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n, true, true);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Partial);
      expect(model.state.truncated).assertTrue();
      expect(model.state.processes.data!.truncated).assertTrue();
      expect(model.state.replication.data!.truncated).assertTrue();
    });

    it('marksAnAllFailureRefreshAsError', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      clock.nowMs = 700;
      enqueueNonFatalFailures(source);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Error);
      expect(model.state.completedAtMs!).assertEqual(700);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(timers.scheduledDelays[0]).assertEqual(15000);
      expect(model.state.overview.availability)
        .assertEqual(ServerMetricsCategoryAvailability.UnexpectedFailure);
    });

    it('recordsCompletionForAnAllMappedUnavailableRefresh', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      clock.nowMs = 600;
      enqueueUnavailableRefresh(source);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Ready);
      expect(model.state.completedAtMs!).assertEqual(600);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(timers.scheduledDelays[0]).assertEqual(15000);
    });

    it('marksUnavailableAndEmptyCategoryResultsStaleAtTheirCompletionAge', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      source.overviewResults.push(Promise.resolve(unavailableOverview(ServerMetricsAvailability.Unsupported)));
      source.processResults.push(Promise.resolve(emptyProcesses(1000)));
      source.innoDbResults.push(Promise.resolve(unavailableInnoDb(ServerMetricsAvailability.Disabled)));
      source.queryActivityResults.push(Promise.resolve(unavailableQueryActivity(
        ServerMetricsAvailability.PermissionDenied)));
      source.replicationResults.push(Promise.resolve(emptyReplication(1000)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      timers.fireNextScheduled();

      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);
    });

    it('doesNotStaleAReplacementUnavailableCategoryWhenAnOlderTimerFires', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const deferredProcesses = new Deferred<ServerMetricsCategory<ServerProcessSnapshot>>();
      enqueueUnavailableRefresh(source);
      source.overviewResults.push(Promise.resolve(unavailableOverview(ServerMetricsAvailability.Unsupported)));
      source.processResults.push(deferredProcesses.promise);
      source.innoDbResults.push(Promise.resolve(unavailableInnoDb(ServerMetricsAvailability.Disabled)));
      source.queryActivityResults.push(Promise.resolve(unavailableQueryActivity(
        ServerMetricsAvailability.PermissionDenied)));
      source.replicationResults.push(Promise.resolve(emptyReplication(2000)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      const replacement = model.refresh();
      await flush();
      timers.fireNextScheduled();

      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);

      deferredProcesses.resolve(emptyProcesses(2000));
      await replacement;
    });

    it('closesOncePausesPollingAndStopsLaterReadsAfterAFatalFailure', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('socket detail')));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.startPolling(METRICS_POLL_INTERVAL_MS);

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.isPolling).assertFalse();
      expect(model.state.completedAtMs).assertNull();
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Network);
      expect(model.state.lifecycleErrorCode).assertNull();
      expect(model.state.lifecycleErrorSqlState).assertNull();
      expect(source.operations.join(',')).assertEqual('overview,close');
      expect(model.state.overview.availability)
        .assertEqual(ServerMetricsCategoryAvailability.UnexpectedFailure);
      expect(model.state.overview.errorKind).assertEqual(OrcaSqlErrorKind.Network);
    });

    it('leavesTimeoutCleanupToTheRpcClientAndKeepsTimeoutMetadataAuthoritative', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const source = new EngineRpcMetricsSource(client);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      const refresh = model.refresh();
      const timedOutRead = worker.postedRequest(1);
      expect(timedOutRead.op).assertEqual('readServerOverview');
      timers.fireNextScheduled();
      const cleanupClose = worker.postedRequest(2);
      expect(cleanupClose.op).assertEqual('closeMetricsSession');

      await refresh;

      expect(worker.postedCount()).assertEqual(3);
      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Timeout);
      expect(model.state.lifecycleErrorCode).assertNull();
      expect(model.state.lifecycleErrorSqlState).assertNull();
      worker.emitMessage(metricsFailureResponse(cleanupClose));
      await flush();

      expect(client.pendingRequestCount).assertEqual(0);
      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Timeout);
      expect(model.state.lifecycleErrorCode).assertNull();
      expect(model.state.lifecycleErrorSqlState).assertNull();

      await model.dispose();
      expect(worker.postedCount()).assertEqual(3);
    });

    it('marksEveryRetainedCategoryStaleAndCancelsTimersAfterAFatalPollingFailure', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('socket detail')));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.startPolling(METRICS_POLL_INTERVAL_MS);
      timers.fireRecurring();
      await flush();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.processes.data!.rows.length).assertEqual(1);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.data!.rowsRead.value.toString()).assertEqual('9');
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.data!.queries.value.toString()).assertEqual('2');
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.data!.channels.length).assertEqual(1);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(timers.scheduledCount()).assertEqual(0);
      expect(timers.recurringCount()).assertEqual(0);
      expect(source.operations.join(',')).assertEqual(
        'overview,processes:100,innodb,query-activity,replication,overview,close');
    });

    it('rejectsFatalRefreshWhenClosingTheMetricsSessionRejects', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const closeError = OrcaSqlError.server('close detail', 1234, 'HY000');
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('socket detail')));
      source.closeResults.push(Promise.reject(closeError));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      let rejected = false;

      try {
        await model.refresh();
      } catch (error) {
        rejected = error === closeError;
      }

      expect(rejected).assertTrue();
      expect(source.operations.join(',')).assertEqual('overview,close');
      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Server);
      expect(model.state.lifecycleErrorCode!).assertEqual(1234);
      expect(model.state.lifecycleErrorSqlState!).assertEqual('HY000');
      expect(JSON.stringify(model.state).indexOf('close detail')).assertEqual(-1);
    });

    it('observesFatalRefreshRejectionFromAPollingTimer', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const closeError = OrcaSqlError.server('timer close detail', 1237, 'HY003');
      enqueueAvailableRefresh(source, 1000, 10n);
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('timer socket detail')));
      source.closeResults.push(Promise.reject(closeError));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.startPolling(METRICS_POLL_INTERVAL_MS);
      timers.fireRecurring();
      await flush();

      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Server);
      expect(model.state.lifecycleErrorCode!).assertEqual(1237);
      expect(model.state.lifecycleErrorSqlState!).assertEqual('HY003');
    });

    it('publishesTheReplacementLifecycleErrorAfterMetricsCloseFails', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const closeError = OrcaSqlError.server('close detail', 1234, 'HY000');
      const publications: string[] = [];
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('socket detail')));
      source.closeResults.push(Promise.reject(closeError));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      model.setChangeListener((): void => {
        publications.push(String(model.state.lifecycleErrorKind) + ':' +
          String(model.state.lifecycleErrorCode) + ':' + String(model.state.lifecycleErrorSqlState));
      });

      try {
        await model.refresh();
      } catch (error) {}

      expect(publications[publications.length - 1]).assertEqual('server:1234:HY000');
      expect(JSON.stringify(model.state).indexOf('close detail')).assertEqual(-1);
    });

    it('rejectsRepeatedDisposeCallsWithTheSameCloseFailure', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const closeError = OrcaSqlError.server('dispose detail', 1235, 'HY001');
      source.closeResults.push(Promise.reject(closeError));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      const firstDispose = model.dispose();
      const repeatedDispose = model.dispose();
      let rejected = false;
      try {
        await firstDispose;
      } catch (error) {
        rejected = error === closeError;
      }
      let repeatedRejected = false;
      try {
        await repeatedDispose;
      } catch (error) {
        repeatedRejected = error === closeError;
      }

      expect(firstDispose === repeatedDispose).assertTrue();
      expect(rejected).assertTrue();
      expect(repeatedRejected).assertTrue();
      expect(source.operations.join(',')).assertEqual('close');
      expect(model.state.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Server);
      expect(model.state.lifecycleErrorCode!).assertEqual(1235);
      expect(model.state.lifecycleErrorSqlState!).assertEqual('HY001');
      expect(JSON.stringify(model.state).indexOf('dispose detail')).assertEqual(-1);
    });

    it('pausesAndResumesPollingWithoutDiscardingTheCurrentSnapshot', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      enqueueAvailableRefresh(source, 2000, 20n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.startPolling(METRICS_POLL_INTERVAL_MS);
      model.pausePolling();

      expect(model.state.isPolling).assertFalse();
      expect(timers.recurringCount()).assertEqual(0);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');

      await model.startPolling(METRICS_POLL_INTERVAL_MS);

      expect(model.state.isPolling).assertTrue();
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
    });

    it('disposesOnceCancelsTimersAndDropsLateResponses', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const lateOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      source.overviewResults.push(lateOverview.promise);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      let notifications = 0;
      model.setChangeListener((): void => { notifications++; });

      const refresh = model.refresh();
      await flush();
      const disposed = model.dispose();
      await disposed;
      const notificationsAtDispose = notifications;
      lateOverview.resolve(availableOverview(1000, 10n));
      await refresh;
      await flush();

      expect(source.operations.join(',')).assertEqual('overview,close');
      expect(model.state.status).assertEqual(ServerMetricsLoadState.Disconnected);
      expect(model.state.overview.data).assertNull();
      expect(model.state.completedAtMs).assertNull();
      expect(timers.scheduledCount()).assertEqual(0);
      expect(timers.recurringCount()).assertEqual(0);
      expect(notifications).assertEqual(notificationsAtDispose);
    });

    it('marksRetainedValuesStaleFifteenSecondsAfterCompletionEvenWhenPollingIsPaused', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      clock.nowMs = 500;
      enqueueAvailableRefresh(source, 1000, 10n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      model.pausePolling();
      timers.fireNextScheduled();

      expect(timers.scheduledDelays[0]).assertEqual(15000);
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.completedAtMs!).assertEqual(500);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('10');
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);
    });

    it('marksTheCompletedSnapshotStaleWhileTheNextRefreshIsWaitingForOverview', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const deferredOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      clock.nowMs = 500;
      enqueueAvailableRefresh(source, 1000, 10n);
      source.overviewResults.push(deferredOverview.promise);
      source.processResults.push(Promise.resolve(availableProcesses(2000, false)));
      source.innoDbResults.push(Promise.resolve(availableInnoDb(2000)));
      source.queryActivityResults.push(Promise.resolve(availableQueryActivity(2000)));
      source.replicationResults.push(Promise.resolve(availableReplication(2000, false)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      const replacement = model.refresh();
      await flush();
      timers.fireNextScheduled();

      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.completedAtMs!).assertEqual(500);
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);

      clock.nowMs = 600;
      deferredOverview.resolve(availableOverview(2000, 20n));
      await replacement;

      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
      expect(model.state.completedAtMs!).assertEqual(600);
      expect(timers.scheduledCount()).assertEqual(1);
    });

    it('doesNotMarkReplacementCategoryDataStaleWhenAnOlderCompletionTimerFires', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const deferredProcesses = new Deferred<ServerMetricsCategory<ServerProcessSnapshot>>();
      clock.nowMs = 500;
      enqueueAvailableRefresh(source, 1000, 10n);
      source.overviewResults.push(Promise.resolve(availableOverview(2000, 20n)));
      source.processResults.push(deferredProcesses.promise);
      source.innoDbResults.push(Promise.resolve(availableInnoDb(2000)));
      source.queryActivityResults.push(Promise.resolve(availableQueryActivity(2000)));
      source.replicationResults.push(Promise.resolve(availableReplication(2000, false)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
 
      await model.refresh();
      const replacement = model.refresh();
      await flush();
      timers.fireNextScheduled();
 
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('20');
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Stale);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Stale);
 
      clock.nowMs = 600;
      deferredProcesses.resolve(availableProcesses(2000, false));
      await replacement;
 
      expect(model.state.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.overview.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.processes.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.innoDb.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.queryActivity.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.replication.freshness).assertEqual(ServerMetricsFreshness.Fresh);
      expect(model.state.completedAtMs!).assertEqual(600);
      expect(timers.scheduledCount()).assertEqual(1);
    });

    it('derivesExactRatesFromTheImmediatelyPreviousMonotonicSample', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 10n);
      enqueueAvailableRefresh(source, 3000, 16n);
      enqueueAvailableRefresh(source, 5000, 21n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      await model.refresh();
      await model.refresh();

      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('21');
      expect(model.state.overview.data!.connectionAttempts.ratePerSecond!).assertEqual(2.5);
      expect(model.state.overview.data!.connectionAttempts.rateState)
        .assertEqual(MetricCounterRateState.Available);
      expect(model.state.overview.data!.threadsConnected.value.toString()).assertEqual('1');
    });

    it('labelsCounterDecreaseAndInvalidIntervalsWithoutInventingARate', 0, async () => {
      const decreasingSource = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(decreasingSource, 1000, 10n);
      enqueueAvailableRefresh(decreasingSource, 2000, 9n);
      const decreasing = new ServerMetricsViewModel('profile', 'metrics:profile', decreasingSource, clock, timers);

      await decreasing.refresh();
      await decreasing.refresh();

      expect(decreasing.state.overview.data!.connectionAttempts.ratePerSecond).assertNull();
      expect(decreasing.state.overview.data!.connectionAttempts.rateState)
        .assertEqual(MetricCounterRateState.CounterDecreased);

      const intervalSource = new FakeMetricsSource();
      enqueueAvailableRefresh(intervalSource, 1000, 10n);
      enqueueAvailableRefresh(intervalSource, 1000, 12n);
      const invalidInterval = new ServerMetricsViewModel('profile', 'metrics:profile', intervalSource, clock, timers);

      await invalidInterval.refresh();
      await invalidInterval.refresh();

      expect(invalidInterval.state.overview.data!.connectionAttempts.ratePerSecond).assertNull();
      expect(invalidInterval.state.overview.data!.connectionAttempts.rateState)
        .assertEqual(MetricCounterRateState.InvalidInterval);
    });

    it('derivesAFiniteRateFromTheLargestValidUnsignedCounterValue', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      enqueueAvailableRefresh(source, 1000, 0n);
      enqueueAvailableRefresh(source, 1001, 18446744073709551615n);
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);

      await model.refresh();
      await model.refresh();

      expect(model.state.overview.data!.connectionAttempts.value.toString())
        .assertEqual('18446744073709551615');
      expect(model.state.overview.data!.connectionAttempts.ratePerSecond!)
        .assertEqual(18446744073709552000000);
      expect(model.state.overview.data!.connectionAttempts.rateState)
        .assertEqual(MetricCounterRateState.Available);
    });

    it('waitsForTheFinalReplacementWhenAReplacementIsSuperseded', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const firstOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      const replacementOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      const finalOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      source.overviewResults.push(firstOverview.promise);
      source.overviewResults.push(replacementOverview.promise);
      source.overviewResults.push(finalOverview.promise);
      source.processResults.push(Promise.resolve(availableProcesses(3000, false)));
      source.innoDbResults.push(Promise.resolve(availableInnoDb(3000)));
      source.queryActivityResults.push(Promise.resolve(availableQueryActivity(3000)));
      source.replicationResults.push(Promise.resolve(availableReplication(3000, false)));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      const first = model.refresh();
      const replacement = model.refresh();
      firstOverview.resolve(availableOverview(1000, 10n));
      await flush();
      const finalReplacement = model.refresh();
      let settled = false;
      first.then((): void => { settled = true; }, (): void => { settled = true; });

      replacementOverview.resolve(availableOverview(2000, 20n));
      await flush();

      expect(first === replacement).assertTrue();
      expect(first === finalReplacement).assertTrue();
      expect(settled).assertFalse();
      expect(source.operations.join(',')).assertEqual('overview,overview,overview');
      finalOverview.resolve(availableOverview(3000, 30n));
      await first;
      await replacement;
      await finalReplacement;
      expect(source.operations.join(','))
        .assertEqual('overview,overview,overview,processes:100,innodb,query-activity,replication');
      expect(model.state.overview.data!.connectionAttempts.value.toString()).assertEqual('30');
    });

    it('rejectsAllCoalescedCallersWhenTheLatestReplacementCloseRejects', 0, async () => {
      const source = new FakeMetricsSource();
      const clock = new FakeMetricsClock();
      const timers = new FakeMetricsTimerPort();
      const firstOverview = new Deferred<ServerMetricsCategory<ServerOverviewSnapshot>>();
      const closeError = OrcaSqlError.server('replacement close detail', 1236, 'HY002');
      source.overviewResults.push(firstOverview.promise);
      source.overviewResults.push(Promise.reject(OrcaSqlError.network('socket detail')));
      source.closeResults.push(Promise.reject(closeError));
      const model = new ServerMetricsViewModel('profile', 'metrics:profile', source, clock, timers);
      const first = model.refresh();
      const replacement = model.refresh();
      firstOverview.resolve(availableOverview(1000, 10n));
      let firstRejected = false;
      try {
        await first;
      } catch (error) {
        firstRejected = error === closeError;
      }
      let replacementRejected = false;
      try {
        await replacement;
      } catch (error) {
        replacementRejected = error === closeError;
      }

      expect(first === replacement).assertTrue();
      expect(firstRejected).assertTrue();
      expect(replacementRejected).assertTrue();
      expect(source.operations.join(',')).assertEqual('overview,overview,close');
    });
  });
}

function enqueueAvailableRefresh(source: FakeMetricsSource, sampledAtUptimeMs: number, counter: bigint,
  processTruncated: boolean = false, replicationTruncated: boolean = false): void {
  source.overviewResults.push(Promise.resolve(availableOverview(sampledAtUptimeMs, counter)));
  source.processResults.push(Promise.resolve(availableProcesses(sampledAtUptimeMs, processTruncated)));
  source.innoDbResults.push(Promise.resolve(availableInnoDb(sampledAtUptimeMs)));
  source.queryActivityResults.push(Promise.resolve(availableQueryActivity(sampledAtUptimeMs)));
  source.replicationResults.push(Promise.resolve(availableReplication(sampledAtUptimeMs, replicationTruncated)));
}

function enqueueNonFatalFailures(source: FakeMetricsSource): void {
  source.overviewResults.push(Promise.reject(OrcaSqlError.server('overview failure', 1000, '42000')));
  source.processResults.push(Promise.reject(OrcaSqlError.server('process failure', 1001, '42000')));
  source.innoDbResults.push(Promise.reject(OrcaSqlError.server('innodb failure', 1002, '42000')));
  source.queryActivityResults.push(Promise.reject(OrcaSqlError.server('query failure', 1003, '42000')));
  source.replicationResults.push(Promise.reject(OrcaSqlError.server('replication failure', 1004, '42000')));
}

function availableOverview(sampledAtUptimeMs: number, counterValue: bigint):
  ServerMetricsCategory<ServerOverviewSnapshot> {
  const data = new ServerOverviewSnapshot();
  data.threadsConnected.value = 1n;
  data.threadsRunning.value = 2n;
  data.connectionAttempts.value = counterValue;
  data.abortedConnectionAttempts.value = counterValue;
  data.maxUsedConnections.value = 3n;
  return available(sampledAtUptimeMs, data);
}

function availableProcesses(sampledAtUptimeMs: number, truncated: boolean):
  ServerMetricsCategory<ServerProcessSnapshot> {
  const data = new ServerProcessSnapshot();
  data.truncated = truncated;
  const row = new ServerProcessInfo();
  row.command = 'Sleep';
  row.state = null;
  row.durationSeconds = 1;
  data.rows.push(row);
  return available(sampledAtUptimeMs, data);
}

function emptyProcesses(sampledAtUptimeMs: number): ServerMetricsCategory<ServerProcessSnapshot> {
  const data = new ServerProcessSnapshot();
  const result = available(sampledAtUptimeMs, data);
  result.availability = ServerMetricsAvailability.Empty;
  return result;
}

function availableInnoDb(sampledAtUptimeMs: number): ServerMetricsCategory<InnoDbSnapshot> {
  const data = new InnoDbSnapshot();
  data.bufferPoolPagesTotal.value = 1n;
  data.bufferPoolPagesFree.value = 2n;
  data.bufferPoolPagesData.value = 3n;
  data.bufferPoolPagesDirty.value = 4n;
  data.bufferPoolReadRequests.value = 5n;
  data.bufferPoolReads.value = 6n;
  data.bufferPoolWriteRequests.value = 7n;
  data.bufferPoolPagesFlushed.value = 8n;
  data.rowsRead.value = 9n;
  data.rowsInserted.value = 10n;
  data.rowsUpdated.value = 11n;
  data.rowsDeleted.value = 12n;
  return available(sampledAtUptimeMs, data);
}

function availableQueryActivity(sampledAtUptimeMs: number):
  ServerMetricsCategory<QueryActivitySnapshot> {
  const data = new QueryActivitySnapshot();
  data.questions.value = 1n;
  data.queries.value = 2n;
  data.slowQueries.value = 3n;
  return available(sampledAtUptimeMs, data);
}

function availableReplication(sampledAtUptimeMs: number, truncated: boolean):
  ServerMetricsCategory<ReplicationSnapshot> {
  const data = new ReplicationSnapshot();
  data.truncated = truncated;
  const channel = new ReplicationChannelInfo();
  channel.channelName = '';
  channel.ioRunning = ReplicationIoRunning.Yes;
  channel.sqlRunning = ReplicationSqlRunning.Yes;
  channel.secondsBehindSource = 0n;
  data.channels.push(channel);
  return available(sampledAtUptimeMs, data);
}

function emptyReplication(sampledAtUptimeMs: number): ServerMetricsCategory<ReplicationSnapshot> {
  const data = new ReplicationSnapshot();
  const result = available(sampledAtUptimeMs, data);
  result.availability = ServerMetricsAvailability.Empty;
  return result;
}

function unavailableOverview(availability: ServerMetricsAvailability):
  ServerMetricsCategory<ServerOverviewSnapshot> {
  const result = new ServerMetricsCategory<ServerOverviewSnapshot>();
  result.availability = availability;
  setUnavailableError(result);
  return result;
}

function unavailableInnoDb(availability: ServerMetricsAvailability): ServerMetricsCategory<InnoDbSnapshot> {
  const result = new ServerMetricsCategory<InnoDbSnapshot>();
  result.availability = availability;
  setUnavailableError(result);
  return result;
}

function unavailableQueryActivity(availability: ServerMetricsAvailability):
  ServerMetricsCategory<QueryActivitySnapshot> {
  const result = new ServerMetricsCategory<QueryActivitySnapshot>();
  result.availability = availability;
  setUnavailableError(result);
  return result;
}

function unavailableProcesses(availability: ServerMetricsAvailability):
  ServerMetricsCategory<ServerProcessSnapshot> {
  const result = new ServerMetricsCategory<ServerProcessSnapshot>();
  result.availability = availability;
  setUnavailableError(result);
  return result;
}

function unavailableReplication(availability: ServerMetricsAvailability):
  ServerMetricsCategory<ReplicationSnapshot> {
  const result = new ServerMetricsCategory<ReplicationSnapshot>();
  result.availability = availability;
  setUnavailableError(result);
  return result;
}

function enqueueUnavailableRefresh(source: FakeMetricsSource): void {
  source.overviewResults.push(Promise.resolve(unavailableOverview(ServerMetricsAvailability.Unsupported)));
  source.processResults.push(Promise.resolve(unavailableProcesses(ServerMetricsAvailability.Unsupported)));
  source.innoDbResults.push(Promise.resolve(unavailableInnoDb(ServerMetricsAvailability.Disabled)));
  source.queryActivityResults.push(Promise.resolve(unavailableQueryActivity(
    ServerMetricsAvailability.PermissionDenied)));
  source.replicationResults.push(Promise.resolve(unavailableReplication(
    ServerMetricsAvailability.PermissionDenied)));
}

function setUnavailableError<T extends ServerMetricsModel>(category: ServerMetricsCategory<T>): void {
  if (category.availability === ServerMetricsAvailability.Disabled) {
    category.errorKind = ServerMetricsErrorKind.PerformanceSchemaDisabled;
    return;
  }
  if (category.availability === ServerMetricsAvailability.PermissionDenied) {
    category.errorKind = ServerMetricsErrorKind.Server;
    category.errorCode = 1142;
    category.errorSqlState = '42000';
    return;
  }
  category.errorKind = ServerMetricsErrorKind.UnsupportedSource;
}

function available<T extends ServerMetricsModel>(sampledAtUptimeMs: number,
  data: T): ServerMetricsCategory<T> {
  const result = new ServerMetricsCategory<T>();
  result.availability = ServerMetricsAvailability.Available;
  result.sampledAtUptimeMs = sampledAtUptimeMs;
  result.data = data;
  return result;
}

function metricsFailureResponse(request: RpcRequest): RpcResponse {
  const response = new RpcResponse();
  response.id = request.id;
  response.op = request.op;
  response.profileId = request.profileId;
  response.sessionId = request.sessionId;
  response.sessionKind = request.sessionKind;
  response.ok = false;
  response.errorKind = 'server';
  response.errorCode = 1234;
  response.errorSqlState = 'HY000';
  return response;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}
