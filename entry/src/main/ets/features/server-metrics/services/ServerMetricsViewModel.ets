import { InnoDbSnapshot, MetricCounter, MetricGauge, OrcaSqlError, OrcaSqlErrorKind,
  QueryActivitySnapshot, ReplicationChannelInfo, ReplicationSnapshot, ServerMetricsAvailability,
  ServerMetricsCategory, ServerMetricsErrorKind, ServerOverviewSnapshot, ServerProcessInfo,
  ServerProcessSnapshot } from '@arkdb/mysql';
import type { ServerMetricsModel } from '@arkdb/mysql';
import { InnoDbPresentation, MetricCounterPresentation, MetricCounterRateState,
  QueryActivityPresentation, ServerMetricsCategoryAvailability, ServerMetricsCategoryPresentation,
  ServerMetricsFreshness, ServerMetricsLoadState, ServerMetricsState, ServerOverviewPresentation } from
  '../model/ServerMetricsState';

export const METRICS_POLL_INTERVAL_MS: number = 5000;
export const MIN_METRICS_POLL_INTERVAL_MS: number = METRICS_POLL_INTERVAL_MS;
export const MAX_METRICS_POLL_INTERVAL_MS: number = METRICS_POLL_INTERVAL_MS;
export const STALE_SNAPSHOT_AGE_MS: number = 15000;
export const MAX_METRICS_PROCESS_ROWS: number = 100;

export interface ServerMetricsSource {
  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>>;
  listServerProcesses(profileId: string, limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>>;
  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>>;
  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>>;
  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>>;
  closeMetricsSession(profileId: string): Promise<void>;
}

export interface ServerMetricsClock {
  now(): number;
}

export interface ServerMetricsTimerPort {
  schedule(handler: () => void, delayMs: number): number;
  repeat(handler: () => void, intervalMs: number): number;
  cancel(timerId: number): void;
}

class SystemServerMetricsClock implements ServerMetricsClock {
  now(): number {
    return Date.now();
  }
}

class SystemServerMetricsTimerPort implements ServerMetricsTimerPort {
  schedule(handler: () => void, delayMs: number): number {
    return setTimeout(handler, delayMs);
  }

  repeat(handler: () => void, intervalMs: number): number {
    return setInterval(handler, intervalMs);
  }

  cancel(timerId: number): void {
    clearTimeout(timerId);
    clearInterval(timerId);
  }
}

class OverviewSample {
  data: ServerOverviewSnapshot;
  sampledAtUptimeMs: number;

  constructor(data: ServerOverviewSnapshot, sampledAtUptimeMs: number) {
    this.data = data;
    this.sampledAtUptimeMs = sampledAtUptimeMs;
  }
}

class InnoDbSample {
  data: InnoDbSnapshot;
  sampledAtUptimeMs: number;

  constructor(data: InnoDbSnapshot, sampledAtUptimeMs: number) {
    this.data = data;
    this.sampledAtUptimeMs = sampledAtUptimeMs;
  }
}

class QueryActivitySample {
  data: QueryActivitySnapshot;
  sampledAtUptimeMs: number;

  constructor(data: QueryActivitySnapshot, sampledAtUptimeMs: number) {
    this.data = data;
    this.sampledAtUptimeMs = sampledAtUptimeMs;
  }
}

class RefreshContext {
  profileId: string;
  sessionId: string;
  generation: number;
  lifecycleGeneration: number;

  constructor(profileId: string, sessionId: string, generation: number, lifecycleGeneration: number) {
    this.profileId = profileId;
    this.sessionId = sessionId;
    this.generation = generation;
    this.lifecycleGeneration = lifecycleGeneration;
  }
}

class CompletedCategoryResults {
  overview: ServerMetricsCategoryPresentation<ServerOverviewPresentation>;
  processes: ServerMetricsCategoryPresentation<ServerProcessSnapshot>;
  innoDb: ServerMetricsCategoryPresentation<InnoDbPresentation>;
  queryActivity: ServerMetricsCategoryPresentation<QueryActivityPresentation>;
  replication: ServerMetricsCategoryPresentation<ReplicationSnapshot>;

  constructor(overview: ServerMetricsCategoryPresentation<ServerOverviewPresentation>,
    processes: ServerMetricsCategoryPresentation<ServerProcessSnapshot>,
    innoDb: ServerMetricsCategoryPresentation<InnoDbPresentation>,
    queryActivity: ServerMetricsCategoryPresentation<QueryActivityPresentation>,
    replication: ServerMetricsCategoryPresentation<ReplicationSnapshot>) {
    this.overview = overview;
    this.processes = processes;
    this.innoDb = innoDb;
    this.queryActivity = queryActivity;
    this.replication = replication;
  }
}

export class ServerMetricsViewModel {
  readonly state: ServerMetricsState = new ServerMetricsState();
  readonly profileId: string;
  readonly sessionId: string;
  private source: ServerMetricsSource;
  private clock: ServerMetricsClock;
  private timers: ServerMetricsTimerPort;
  private changeListener: (() => void) | null;
  private refreshRunner: Promise<void> | null = null;
  private requestedRefreshGeneration: number = 0;
  private lifecycleGeneration: number = 0;
  private pollTimerId: number = 0;
  private staleTimerId: number = 0;
  private closePromise: Promise<void> | null = null;
  private disposePromise: Promise<void> | null = null;
  private disposed: boolean = false;
  private currentOverview: OverviewSample | null = null;
  private previousOverview: OverviewSample | null = null;
  private currentInnoDb: InnoDbSample | null = null;
  private previousInnoDb: InnoDbSample | null = null;
  private currentQueryActivity: QueryActivitySample | null = null;
  private previousQueryActivity: QueryActivitySample | null = null;

  constructor(profileId: string, sessionId: string, source: ServerMetricsSource,
    clock: ServerMetricsClock = new SystemServerMetricsClock(),
    timers: ServerMetricsTimerPort = new SystemServerMetricsTimerPort(),
    changeListener: (() => void) | null = null) {
    if (sessionId !== 'metrics:' + profileId) {
      throw OrcaSqlError.validation('Server metrics session identity must match its profile.');
    }
    this.profileId = profileId;
    this.sessionId = sessionId;
    this.source = source;
    this.clock = clock;
    this.timers = timers;
    this.changeListener = changeListener;
  }

  setChangeListener(listener: (() => void) | null): void {
    if (this.disposed) return;
    this.changeListener = listener;
  }

  refresh(): Promise<void> {
    if (this.disposed || this.state.status === ServerMetricsLoadState.Disconnected) {
      if (this.refreshRunner !== null) return this.refreshRunner;
      if (this.disposePromise !== null) return this.disposePromise;
      return Promise.resolve();
    }
    this.requestedRefreshGeneration++;
    if (this.refreshRunner !== null) {
      return this.refreshRunner;
    }
    const runner = this.drainRefresh(this.createRefreshContext(this.requestedRefreshGeneration));
    this.refreshRunner = runner;
    runner.then(
      (): void => { this.clearRefreshRunner(runner); },
      (): void => { this.clearRefreshRunner(runner); }
    );
    return runner;
  }

  async startPolling(intervalMs: number = METRICS_POLL_INTERVAL_MS): Promise<void> {
    if (intervalMs !== METRICS_POLL_INTERVAL_MS) {
      throw OrcaSqlError.validation('Server metrics polling uses a fixed five-second interval.');
    }
    if (this.disposed || this.state.status === ServerMetricsLoadState.Disconnected) return;
    if (this.state.isPolling && this.pollTimerId !== 0) return;
    this.state.isPolling = true;
    this.publish();
    await this.refresh();
    if (this.disposed || !this.state.isPolling || this.pollTimerId !== 0) {
      return;
    }
    this.pollTimerId = this.timers.repeat((): void => {
      this.poll();
    }, METRICS_POLL_INTERVAL_MS);
  }

  pausePolling(): void {
    if (this.pollTimerId !== 0) {
      this.timers.cancel(this.pollTimerId);
      this.pollTimerId = 0;
    }
    if (!this.state.isPolling) return;
    this.state.isPolling = false;
    this.publish();
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== null) return this.disposePromise;
    const operation = this.disposeInternal();
    this.disposePromise = operation;
    return operation;
  }

  private async disposeInternal(): Promise<void> {
    this.disposed = true;
    this.lifecycleGeneration++;
    this.requestedRefreshGeneration++;
    this.cancelPollingTimer();
    this.cancelStaleTimer();
    this.currentOverview = null;
    this.previousOverview = null;
    this.currentInnoDb = null;
    this.previousInnoDb = null;
    this.currentQueryActivity = null;
    this.previousQueryActivity = null;
    this.state.clearData();
    this.state.isRefreshing = false;
    this.state.isPolling = false;
    this.state.status = ServerMetricsLoadState.Disconnected;
    this.publish();
    try {
      await this.closeOnce();
    } catch (error) {
      this.setLifecycleError(error as Object);
      throw error as Error;
    } finally {
      this.publish();
      this.changeListener = null;
    }
  }

  private async drainRefresh(initialContext: RefreshContext): Promise<void> {
    let context = initialContext;
    while (!this.disposed && this.state.status !== ServerMetricsLoadState.Disconnected) {
      await this.runRefresh(context);
      if (this.isCurrent(context)) return;
      context = new RefreshContext(initialContext.profileId, initialContext.sessionId,
        this.requestedRefreshGeneration, initialContext.lifecycleGeneration);
    }
  }

  private async runRefresh(context: RefreshContext): Promise<void> {
    if (!this.isCurrent(context)) return;
    this.state.isRefreshing = true;
    this.updateLoadingState();
    this.publish();

    let hasUsableCategory = false;
    let hasUnexpectedFailure = false;
    let hasTruncation = false;

    const overviewOutcome = await this.loadOverview(context);
    if (overviewOutcome === 2 || !this.isCurrent(context)) return;
    if (overviewOutcome === 1) hasUsableCategory = true;
    if (overviewOutcome === -1) hasUnexpectedFailure = true;

    const processOutcome = await this.loadProcesses(context);
    if (processOutcome === 2 || !this.isCurrent(context)) return;
    if (processOutcome === 1) hasUsableCategory = true;
    if (processOutcome === -1) hasUnexpectedFailure = true;
    if (processOutcome === 3) {
      hasUsableCategory = true;
      hasTruncation = true;
    }

    const innoDbOutcome = await this.loadInnoDb(context);
    if (innoDbOutcome === 2 || !this.isCurrent(context)) return;
    if (innoDbOutcome === 1) hasUsableCategory = true;
    if (innoDbOutcome === -1) hasUnexpectedFailure = true;

    const queryActivityOutcome = await this.loadQueryActivity(context);
    if (queryActivityOutcome === 2 || !this.isCurrent(context)) return;
    if (queryActivityOutcome === 1) hasUsableCategory = true;
    if (queryActivityOutcome === -1) hasUnexpectedFailure = true;

    const replicationOutcome = await this.loadReplication(context);
    if (replicationOutcome === 2 || !this.isCurrent(context)) return;
    if (replicationOutcome === 1) hasUsableCategory = true;
    if (replicationOutcome === -1) hasUnexpectedFailure = true;
    if (replicationOutcome === 3) {
      hasUsableCategory = true;
      hasTruncation = true;
    }

    if (!this.isCurrent(context)) return;
    this.state.isRefreshing = false;
    this.state.truncated = hasTruncation;
    hasUsableCategory = this.hasCompatibleSnapshot();
    if (hasUnexpectedFailure && !hasUsableCategory) {
      this.state.status = ServerMetricsLoadState.Error;
    } else if (hasUnexpectedFailure || hasTruncation) {
      this.state.status = ServerMetricsLoadState.Partial;
    } else {
      this.state.status = ServerMetricsLoadState.Ready;
    }
    this.markCompletedFresh(context);
    this.publish();
  }

  private async loadOverview(context: RefreshContext): Promise<number> {
    try {
      const category = await this.source.readServerOverview(this.profileId);
      if (!this.isCurrent(context)) return 0;
      this.applyOverview(context, category);
      this.updateLoadingState();
      this.publish();
      return category.availability === ServerMetricsAvailability.Available ? 1 : 0;
    } catch (error) {
      return this.handleOverviewFailure(context, error as Object);
    }
  }

  private async loadProcesses(context: RefreshContext): Promise<number> {
    try {
      const category = await this.source.listServerProcesses(this.profileId, MAX_METRICS_PROCESS_ROWS);
      if (!this.isCurrent(context)) return 0;
      this.applyProcesses(context, category);
      this.updateLoadingState();
      this.publish();
      if (category.availability !== ServerMetricsAvailability.Available &&
        category.availability !== ServerMetricsAvailability.Empty) {
        return 0;
      }
      return category.data !== null && category.data.truncated ? 3 : 1;
    } catch (error) {
      return this.handleProcessesFailure(context, error as Object);
    }
  }

  private async loadInnoDb(context: RefreshContext): Promise<number> {
    try {
      const category = await this.source.readInnoDbMetrics(this.profileId);
      if (!this.isCurrent(context)) return 0;
      this.applyInnoDb(context, category);
      this.updateLoadingState();
      this.publish();
      return category.availability === ServerMetricsAvailability.Available ? 1 : 0;
    } catch (error) {
      return this.handleInnoDbFailure(context, error as Object);
    }
  }

  private async loadQueryActivity(context: RefreshContext): Promise<number> {
    try {
      const category = await this.source.readQueryActivity(this.profileId);
      if (!this.isCurrent(context)) return 0;
      this.applyQueryActivity(context, category);
      this.updateLoadingState();
      this.publish();
      return category.availability === ServerMetricsAvailability.Available ? 1 : 0;
    } catch (error) {
      return this.handleQueryActivityFailure(context, error as Object);
    }
  }

  private async loadReplication(context: RefreshContext): Promise<number> {
    try {
      const category = await this.source.readReplicationStatus(this.profileId);
      if (!this.isCurrent(context)) return 0;
      this.applyReplication(context, category);
      this.updateLoadingState();
      this.publish();
      if (category.availability !== ServerMetricsAvailability.Available &&
        category.availability !== ServerMetricsAvailability.Empty) {
        return 0;
      }
      return category.data !== null && category.data.truncated ? 3 : 1;
    } catch (error) {
      return this.handleReplicationFailure(context, error as Object);
    }
  }

  private async handleOverviewFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    const presentation = failedCategory<ServerOverviewPresentation>(error);
    this.retainOverviewData(presentation);
    this.state.overview = presentation;
    return this.handleFailure(context, error);
  }

  private async handleProcessesFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    const presentation = failedCategory<ServerProcessSnapshot>(error);
    retainCategoryData(presentation, this.state.processes.data === null ? null :
      copyProcesses(this.state.processes.data));
    this.state.processes = presentation;
    return this.handleFailure(context, error);
  }

  private async handleInnoDbFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    const presentation = failedCategory<InnoDbPresentation>(error);
    this.retainInnoDbData(presentation);
    this.state.innoDb = presentation;
    return this.handleFailure(context, error);
  }

  private async handleQueryActivityFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    const presentation = failedCategory<QueryActivityPresentation>(error);
    this.retainQueryActivityData(presentation);
    this.state.queryActivity = presentation;
    return this.handleFailure(context, error);
  }

  private async handleReplicationFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    const presentation = failedCategory<ReplicationSnapshot>(error);
    retainCategoryData(presentation, this.state.replication.data === null ? null :
      copyReplication(this.state.replication.data));
    this.state.replication = presentation;
    return this.handleFailure(context, error);
  }

  private async handleFailure(context: RefreshContext, error: Object): Promise<number> {
    if (!this.isCurrent(context)) return 0;
    if (fatalError(error)) {
      await this.disconnect(context, error);
      return 2;
    }
    this.updateLoadingState();
    this.publish();
    return -1;
  }

  private applyOverview(context: RefreshContext, category: ServerMetricsCategory<ServerOverviewSnapshot>): void {
    if (!this.isCurrent(context)) return;
    if (category.availability === ServerMetricsAvailability.Available && category.data !== null &&
      category.sampledAtUptimeMs !== null) {
      this.previousOverview = this.currentOverview;
      this.currentOverview = new OverviewSample(copyOverview(category.data), category.sampledAtUptimeMs);
      const presentation = copyCategoryMetadata<ServerOverviewSnapshot, ServerOverviewPresentation>(category);
      presentation.data = presentOverview(this.currentOverview, this.previousOverview);
      this.state.overview = presentation;
      return;
    }
    const presentation = copyCategoryMetadata<ServerOverviewSnapshot, ServerOverviewPresentation>(category);
    this.retainOverviewData(presentation);
    this.state.overview = presentation;
  }

  private applyProcesses(context: RefreshContext, category: ServerMetricsCategory<ServerProcessSnapshot>): void {
    if (!this.isCurrent(context)) return;
    const presentation = copyCategoryMetadata<ServerProcessSnapshot, ServerProcessSnapshot>(category);
    if (category.data !== null) {
      presentation.data = copyProcesses(category.data);
    } else {
      retainCategoryData(presentation, this.state.processes.data === null ? null :
        copyProcesses(this.state.processes.data));
    }
    this.state.processes = presentation;
  }

  private applyInnoDb(context: RefreshContext, category: ServerMetricsCategory<InnoDbSnapshot>): void {
    if (!this.isCurrent(context)) return;
    if (category.availability === ServerMetricsAvailability.Available && category.data !== null &&
      category.sampledAtUptimeMs !== null) {
      this.previousInnoDb = this.currentInnoDb;
      this.currentInnoDb = new InnoDbSample(copyInnoDb(category.data), category.sampledAtUptimeMs);
      const presentation = copyCategoryMetadata<InnoDbSnapshot, InnoDbPresentation>(category);
      presentation.data = presentInnoDb(this.currentInnoDb, this.previousInnoDb);
      this.state.innoDb = presentation;
      return;
    }
    const presentation = copyCategoryMetadata<InnoDbSnapshot, InnoDbPresentation>(category);
    this.retainInnoDbData(presentation);
    this.state.innoDb = presentation;
  }

  private applyQueryActivity(context: RefreshContext,
    category: ServerMetricsCategory<QueryActivitySnapshot>): void {
    if (!this.isCurrent(context)) return;
    if (category.availability === ServerMetricsAvailability.Available && category.data !== null &&
      category.sampledAtUptimeMs !== null) {
      this.previousQueryActivity = this.currentQueryActivity;
      this.currentQueryActivity = new QueryActivitySample(copyQueryActivity(category.data),
        category.sampledAtUptimeMs);
      const presentation = copyCategoryMetadata<QueryActivitySnapshot, QueryActivityPresentation>(category);
      presentation.data = presentQueryActivity(this.currentQueryActivity, this.previousQueryActivity);
      this.state.queryActivity = presentation;
      return;
    }
    const presentation =
      copyCategoryMetadata<QueryActivitySnapshot, QueryActivityPresentation>(category);
    this.retainQueryActivityData(presentation);
    this.state.queryActivity = presentation;
  }

  private applyReplication(context: RefreshContext, category: ServerMetricsCategory<ReplicationSnapshot>): void {
    if (!this.isCurrent(context)) return;
    const presentation = copyCategoryMetadata<ReplicationSnapshot, ReplicationSnapshot>(category);
    if (category.data !== null) {
      presentation.data = copyReplication(category.data);
    } else {
      retainCategoryData(presentation, this.state.replication.data === null ? null :
        copyReplication(this.state.replication.data));
    }
    this.state.replication = presentation;
  }

  private retainOverviewData(presentation: ServerMetricsCategoryPresentation<ServerOverviewPresentation>): void {
    if (this.currentOverview === null) return;
    retainCategoryData(presentation, presentOverview(this.currentOverview, this.previousOverview));
  }

  private retainInnoDbData(presentation: ServerMetricsCategoryPresentation<InnoDbPresentation>): void {
    if (this.currentInnoDb === null) return;
    retainCategoryData(presentation, presentInnoDb(this.currentInnoDb, this.previousInnoDb));
  }

  private retainQueryActivityData(
    presentation: ServerMetricsCategoryPresentation<QueryActivityPresentation>): void {
    if (this.currentQueryActivity === null) return;
    retainCategoryData(presentation, presentQueryActivity(this.currentQueryActivity,
      this.previousQueryActivity));
  }

  private updateLoadingState(): void {
    if (this.state.status === ServerMetricsLoadState.Disconnected) return;
    if (this.state.isRefreshing && !this.hasCompatibleSnapshot()) {
      this.state.status = ServerMetricsLoadState.Loading;
    }
  }

  private hasCompatibleSnapshot(): boolean {
    return this.state.overview.data !== null || this.state.processes.data !== null ||
      this.state.innoDb.data !== null || this.state.queryActivity.data !== null ||
      this.state.replication.data !== null;
  }

  private markCompletedFresh(context: RefreshContext): void {
    if (!this.isCurrent(context)) return;
    this.state.completedAtMs = this.clock.now();
    this.state.freshness = ServerMetricsFreshness.Fresh;
    this.cancelStaleTimer();
    const completion = this.state.completedAtMs;
    const completedResults = this.captureCompletedCategoryResults();
    this.staleTimerId = this.timers.schedule((): void => {
      if (!this.isCurrentStaleTimer(context, completion)) return;
      this.staleTimerId = 0;
      this.state.freshness = ServerMetricsFreshness.Stale;
      this.markCompletedCategoryResultsStale(completedResults);
      this.publish();
    }, STALE_SNAPSHOT_AGE_MS);
  }

  private poll(): void {
    if (this.disposed || !this.state.isPolling || this.refreshRunner !== null ||
      this.state.status === ServerMetricsLoadState.Disconnected) {
      return;
    }
    this.refresh().then(
      (): void => {},
      (error: Object): void => { this.observeTimerRefreshFailure(error); }
    );
  }

  private markCategoryDataStale(): void {
    markCategoryDataStale(this.state.overview);
    markCategoryDataStale(this.state.processes);
    markCategoryDataStale(this.state.innoDb);
    markCategoryDataStale(this.state.queryActivity);
    markCategoryDataStale(this.state.replication);
  }

  private captureCompletedCategoryResults(): CompletedCategoryResults {
    return new CompletedCategoryResults(this.state.overview, this.state.processes,
      this.state.innoDb, this.state.queryActivity, this.state.replication);
  }

  private markCompletedCategoryResultsStale(completedResults: CompletedCategoryResults): void {
    markCapturedCategoryResultStale(this.state.overview, completedResults.overview);
    markCapturedCategoryResultStale(this.state.processes, completedResults.processes);
    markCapturedCategoryResultStale(this.state.innoDb, completedResults.innoDb);
    markCapturedCategoryResultStale(this.state.queryActivity, completedResults.queryActivity);
    markCapturedCategoryResultStale(this.state.replication, completedResults.replication);
  }

  private observeTimerRefreshFailure(error: Object): void {
    if (this.state.lifecycleErrorKind !== null) return;
    this.setLifecycleError(error);
    this.publish();
  }

  private async disconnect(context: RefreshContext, error: Object): Promise<void> {
    if (!this.isCurrent(context)) return;
    if (this.state.status !== ServerMetricsLoadState.Disconnected) {
      this.requestedRefreshGeneration++;
      this.cancelPollingTimer();
      this.cancelStaleTimer();
      this.markCategoryDataStale();
      this.state.freshness = ServerMetricsFreshness.Stale;
      this.state.isPolling = false;
      this.state.isRefreshing = false;
      this.state.status = ServerMetricsLoadState.Disconnected;
    }
    this.setLifecycleError(error);
    this.publish();
    if (timeoutOwnsMetricsClose(error)) {
      // EngineRpcClient owns the non-queued close triggered by a metrics read timeout.
      this.closePromise = Promise.resolve();
      return;
    }
    try {
      await this.closeOnce();
    } catch (closeError) {
      this.setLifecycleError(closeError as Object);
      this.publish();
      throw closeError as Error;
    }
  }

  private closeOnce(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise;
    this.closePromise = this.source.closeMetricsSession(this.profileId);
    return this.closePromise;
  }

  private setLifecycleError(error: Object): void {
    this.state.lifecycleErrorKind = errorKind(error);
    this.state.lifecycleErrorCode = errorCode(error);
    this.state.lifecycleErrorSqlState = errorSqlState(error);
  }

  private clearRefreshRunner(runner: Promise<void>): void {
    if (this.refreshRunner === runner) this.refreshRunner = null;
  }

  private cancelPollingTimer(): void {
    if (this.pollTimerId === 0) return;
    this.timers.cancel(this.pollTimerId);
    this.pollTimerId = 0;
  }

  private cancelStaleTimer(): void {
    if (this.staleTimerId === 0) return;
    this.timers.cancel(this.staleTimerId);
    this.staleTimerId = 0;
  }

  private createRefreshContext(generation: number): RefreshContext {
    // The source adapter validates RPC identity at its codec seam; this guard also rejects stale UI contexts.
    return new RefreshContext(this.profileId, this.sessionId, generation, this.lifecycleGeneration);
  }

  private isCurrent(context: RefreshContext): boolean {
    return !this.disposed && context.profileId === this.profileId && context.sessionId === this.sessionId &&
      context.generation === this.requestedRefreshGeneration &&
      context.lifecycleGeneration === this.lifecycleGeneration;
  }

  private isCurrentStaleTimer(context: RefreshContext, completedAtMs: number | null): boolean {
    return !this.disposed && context.profileId === this.profileId && context.sessionId === this.sessionId &&
      context.lifecycleGeneration === this.lifecycleGeneration &&
      this.state.completedAtMs === completedAtMs;
  }

  private publish(): void {
    if (this.changeListener !== null) this.changeListener();
  }
}

function fatalError(error: Object): boolean {
  const kind = errorKind(error);
  return kind === OrcaSqlErrorKind.Network || kind === OrcaSqlErrorKind.Tls ||
    kind === OrcaSqlErrorKind.Auth || kind === OrcaSqlErrorKind.Protocol ||
    kind === OrcaSqlErrorKind.Timeout || kind === OrcaSqlErrorKind.Cancelled;
}

function timeoutOwnsMetricsClose(error: Object): boolean {
  return error instanceof OrcaSqlError && error.kind === OrcaSqlErrorKind.Timeout;
}

function failedCategory<T>(error: Object): ServerMetricsCategoryPresentation<T> {
  const category = new ServerMetricsCategoryPresentation<T>();
  category.availability = ServerMetricsCategoryAvailability.UnexpectedFailure;
  category.hasResult = true;
  category.errorKind = errorKind(error);
  category.errorCode = errorCode(error);
  category.errorSqlState = errorSqlState(error);
  return category;
}

function retainCategoryData<T>(presentation: ServerMetricsCategoryPresentation<T>, data: T | null): void {
  if (data === null) return;
  presentation.data = data;
  presentation.freshness = ServerMetricsFreshness.Stale;
  presentation.hasRetainedData = true;
}

function markCategoryDataStale<T>(category: ServerMetricsCategoryPresentation<T>): void {
  if (category.data !== null) category.freshness = ServerMetricsFreshness.Stale;
}

function markCapturedCategoryResultStale<T>(category: ServerMetricsCategoryPresentation<T>,
  capturedResult: ServerMetricsCategoryPresentation<T>): void {
  if (category === capturedResult) {
    category.freshness = ServerMetricsFreshness.Stale;
  }
}

function errorKind(error: Object): OrcaSqlErrorKind {
  return error instanceof OrcaSqlError ? error.kind : OrcaSqlErrorKind.Protocol;
}

function errorCode(error: Object): number | null {
  if (!(error instanceof OrcaSqlError) || error.code === undefined ||
    !Number.isSafeInteger(error.code) || error.code < 0) {
    return null;
  }
  return error.code;
}

function errorSqlState(error: Object): string | null {
  if (!(error instanceof OrcaSqlError) || error.sqlState === undefined || error.sqlState.length !== 5) {
    return null;
  }
  return error.sqlState;
}

function copyCategoryMetadata<T extends ServerMetricsModel, U>(source: ServerMetricsCategory<T>):
  ServerMetricsCategoryPresentation<U> {
  const result = new ServerMetricsCategoryPresentation<U>();
  result.availability = presentationAvailability(source.availability);
  result.hasResult = true;
  result.sampledAtUptimeMs = source.sampledAtUptimeMs;
  result.errorKind = source.errorKind;
  result.errorCode = source.errorCode;
  result.errorSqlState = source.errorSqlState;
  return result;
}

function presentationAvailability(value: ServerMetricsAvailability): ServerMetricsCategoryAvailability {
  switch (value) {
    case ServerMetricsAvailability.Available:
      return ServerMetricsCategoryAvailability.Available;
    case ServerMetricsAvailability.Unsupported:
      return ServerMetricsCategoryAvailability.Unsupported;
    case ServerMetricsAvailability.Disabled:
      return ServerMetricsCategoryAvailability.Disabled;
    case ServerMetricsAvailability.PermissionDenied:
      return ServerMetricsCategoryAvailability.PermissionDenied;
    case ServerMetricsAvailability.Empty:
      return ServerMetricsCategoryAvailability.Empty;
  }
  return ServerMetricsCategoryAvailability.UnexpectedFailure;
}

function presentOverview(current: OverviewSample, previous: OverviewSample | null): ServerOverviewPresentation {
  const result = new ServerOverviewPresentation();
  result.threadsConnected = copyGauge(current.data.threadsConnected);
  result.threadsRunning = copyGauge(current.data.threadsRunning);
  result.connectionAttempts = presentCounter(current.data.connectionAttempts,
    previous === null ? null : previous.data.connectionAttempts, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.abortedConnectionAttempts = presentCounter(current.data.abortedConnectionAttempts,
    previous === null ? null : previous.data.abortedConnectionAttempts, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.maxUsedConnections = copyGauge(current.data.maxUsedConnections);
  return result;
}

function presentInnoDb(current: InnoDbSample, previous: InnoDbSample | null): InnoDbPresentation {
  const result = new InnoDbPresentation();
  result.bufferPoolPagesTotal = copyGauge(current.data.bufferPoolPagesTotal);
  result.bufferPoolPagesFree = copyGauge(current.data.bufferPoolPagesFree);
  result.bufferPoolPagesData = copyGauge(current.data.bufferPoolPagesData);
  result.bufferPoolPagesDirty = copyGauge(current.data.bufferPoolPagesDirty);
  result.bufferPoolReadRequests = presentCounter(current.data.bufferPoolReadRequests,
    previous === null ? null : previous.data.bufferPoolReadRequests, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.bufferPoolReads = presentCounter(current.data.bufferPoolReads,
    previous === null ? null : previous.data.bufferPoolReads, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.bufferPoolWriteRequests = presentCounter(current.data.bufferPoolWriteRequests,
    previous === null ? null : previous.data.bufferPoolWriteRequests, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.bufferPoolPagesFlushed = presentCounter(current.data.bufferPoolPagesFlushed,
    previous === null ? null : previous.data.bufferPoolPagesFlushed, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.rowsRead = presentCounter(current.data.rowsRead, previous === null ? null : previous.data.rowsRead,
    current.sampledAtUptimeMs, previous === null ? null : previous.sampledAtUptimeMs);
  result.rowsInserted = presentCounter(current.data.rowsInserted,
    previous === null ? null : previous.data.rowsInserted, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.rowsUpdated = presentCounter(current.data.rowsUpdated,
    previous === null ? null : previous.data.rowsUpdated, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  result.rowsDeleted = presentCounter(current.data.rowsDeleted,
    previous === null ? null : previous.data.rowsDeleted, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  return result;
}

function presentQueryActivity(current: QueryActivitySample, previous: QueryActivitySample | null):
  QueryActivityPresentation {
  const result = new QueryActivityPresentation();
  result.questions = presentCounter(current.data.questions, previous === null ? null : previous.data.questions,
    current.sampledAtUptimeMs, previous === null ? null : previous.sampledAtUptimeMs);
  result.queries = presentCounter(current.data.queries, previous === null ? null : previous.data.queries,
    current.sampledAtUptimeMs, previous === null ? null : previous.sampledAtUptimeMs);
  result.slowQueries = presentCounter(current.data.slowQueries,
    previous === null ? null : previous.data.slowQueries, current.sampledAtUptimeMs,
    previous === null ? null : previous.sampledAtUptimeMs);
  return result;
}

function presentCounter(current: MetricCounter, previous: MetricCounter | null, currentTime: number,
  previousTime: number | null): MetricCounterPresentation {
  const result = new MetricCounterPresentation();
  result.value = current.value;
  if (previous === null || previousTime === null) return result;
  if (currentTime <= previousTime) {
    result.rateState = MetricCounterRateState.InvalidInterval;
    return result;
  }
  if (current.value < previous.value) {
    result.rateState = MetricCounterRateState.CounterDecreased;
    return result;
  }
  const rate = Number(current.value - previous.value) / ((currentTime - previousTime) / 1000);
  if (!Number.isFinite(rate) || rate < 0) {
    result.rateState = MetricCounterRateState.NonFinite;
    return result;
  }
  result.ratePerSecond = rate;
  result.rateState = MetricCounterRateState.Available;
  return result;
}

function copyGauge(source: MetricGauge): MetricGauge {
  const result = new MetricGauge();
  result.value = source.value;
  return result;
}

function copyOverview(source: ServerOverviewSnapshot): ServerOverviewSnapshot {
  const result = new ServerOverviewSnapshot();
  result.threadsConnected = copyGauge(source.threadsConnected);
  result.threadsRunning = copyGauge(source.threadsRunning);
  result.connectionAttempts = copyCounter(source.connectionAttempts);
  result.abortedConnectionAttempts = copyCounter(source.abortedConnectionAttempts);
  result.maxUsedConnections = copyGauge(source.maxUsedConnections);
  return result;
}

function copyInnoDb(source: InnoDbSnapshot): InnoDbSnapshot {
  const result = new InnoDbSnapshot();
  result.bufferPoolPagesTotal = copyGauge(source.bufferPoolPagesTotal);
  result.bufferPoolPagesFree = copyGauge(source.bufferPoolPagesFree);
  result.bufferPoolPagesData = copyGauge(source.bufferPoolPagesData);
  result.bufferPoolPagesDirty = copyGauge(source.bufferPoolPagesDirty);
  result.bufferPoolReadRequests = copyCounter(source.bufferPoolReadRequests);
  result.bufferPoolReads = copyCounter(source.bufferPoolReads);
  result.bufferPoolWriteRequests = copyCounter(source.bufferPoolWriteRequests);
  result.bufferPoolPagesFlushed = copyCounter(source.bufferPoolPagesFlushed);
  result.rowsRead = copyCounter(source.rowsRead);
  result.rowsInserted = copyCounter(source.rowsInserted);
  result.rowsUpdated = copyCounter(source.rowsUpdated);
  result.rowsDeleted = copyCounter(source.rowsDeleted);
  return result;
}

function copyQueryActivity(source: QueryActivitySnapshot): QueryActivitySnapshot {
  const result = new QueryActivitySnapshot();
  result.questions = copyCounter(source.questions);
  result.queries = copyCounter(source.queries);
  result.slowQueries = copyCounter(source.slowQueries);
  return result;
}

function copyProcesses(source: ServerProcessSnapshot): ServerProcessSnapshot {
  const result = new ServerProcessSnapshot();
  result.truncated = source.truncated;
  for (const sourceRow of source.rows) {
    const row = new ServerProcessInfo();
    row.command = sourceRow.command;
    row.state = sourceRow.state;
    row.durationSeconds = sourceRow.durationSeconds;
    result.rows.push(row);
  }
  return result;
}

function copyReplication(source: ReplicationSnapshot): ReplicationSnapshot {
  const result = new ReplicationSnapshot();
  result.truncated = source.truncated;
  for (const sourceChannel of source.channels) {
    const channel = new ReplicationChannelInfo();
    channel.channelName = sourceChannel.channelName;
    channel.ioRunning = sourceChannel.ioRunning;
    channel.sqlRunning = sourceChannel.sqlRunning;
    channel.secondsBehindSource = sourceChannel.secondsBehindSource;
    result.channels.push(channel);
  }
  return result;
}

function copyCounter(source: MetricCounter): MetricCounter {
  const result = new MetricCounter();
  result.value = source.value;
  return result;
}
