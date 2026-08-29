import { InnoDbSnapshot, MetricGauge, OrcaSqlErrorKind, QueryActivitySnapshot, ReplicationSnapshot,
  ServerMetricsErrorKind, ServerProcessSnapshot } from '@arkdb/mysql';

export enum ServerMetricsLoadState {
  Idle = 'idle',
  Loading = 'loading',
  Ready = 'ready',
  Partial = 'partial',
  Error = 'error',
  Disconnected = 'disconnected'
}

export enum ServerMetricsFreshness {
  Fresh = 'fresh',
  Stale = 'stale'
}

export enum ServerMetricsCategoryAvailability {
  Available = 'available',
  Unsupported = 'unsupported',
  Disabled = 'disabled',
  PermissionDenied = 'permission-denied',
  Empty = 'empty',
  UnexpectedFailure = 'unexpected-failure'
}

export enum MetricCounterRateState {
  Initial = 'initial',
  Available = 'available',
  CounterDecreased = 'counter-decreased',
  InvalidInterval = 'invalid-interval',
  NonFinite = 'non-finite'
}

export class MetricCounterPresentation {
  value: bigint = 0n;
  ratePerSecond: number | null = null;
  rateState: MetricCounterRateState = MetricCounterRateState.Initial;
}

export class ServerMetricsCategoryPresentation<T> {
  availability: ServerMetricsCategoryAvailability = ServerMetricsCategoryAvailability.Unsupported;
  hasResult: boolean = false;
  sampledAtUptimeMs: number | null = null;
  data: T | null = null;
  freshness: ServerMetricsFreshness = ServerMetricsFreshness.Fresh;
  hasRetainedData: boolean = false;
  errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null = null;
  errorCode: number | null = null;
  errorSqlState: string | null = null;
}

export class ServerOverviewPresentation {
  threadsConnected: MetricGauge = new MetricGauge();
  threadsRunning: MetricGauge = new MetricGauge();
  connectionAttempts: MetricCounterPresentation = new MetricCounterPresentation();
  abortedConnectionAttempts: MetricCounterPresentation = new MetricCounterPresentation();
  maxUsedConnections: MetricGauge = new MetricGauge();
}

export class InnoDbPresentation {
  bufferPoolPagesTotal: MetricGauge = new MetricGauge();
  bufferPoolPagesFree: MetricGauge = new MetricGauge();
  bufferPoolPagesData: MetricGauge = new MetricGauge();
  bufferPoolPagesDirty: MetricGauge = new MetricGauge();
  bufferPoolReadRequests: MetricCounterPresentation = new MetricCounterPresentation();
  bufferPoolReads: MetricCounterPresentation = new MetricCounterPresentation();
  bufferPoolWriteRequests: MetricCounterPresentation = new MetricCounterPresentation();
  bufferPoolPagesFlushed: MetricCounterPresentation = new MetricCounterPresentation();
  rowsRead: MetricCounterPresentation = new MetricCounterPresentation();
  rowsInserted: MetricCounterPresentation = new MetricCounterPresentation();
  rowsUpdated: MetricCounterPresentation = new MetricCounterPresentation();
  rowsDeleted: MetricCounterPresentation = new MetricCounterPresentation();
}

export class QueryActivityPresentation {
  questions: MetricCounterPresentation = new MetricCounterPresentation();
  queries: MetricCounterPresentation = new MetricCounterPresentation();
  slowQueries: MetricCounterPresentation = new MetricCounterPresentation();
}

export class ServerMetricsState {
  status: ServerMetricsLoadState = ServerMetricsLoadState.Idle;
  freshness: ServerMetricsFreshness = ServerMetricsFreshness.Fresh;
  isRefreshing: boolean = false;
  isPolling: boolean = false;
  completedAtMs: number | null = null;
  lifecycleErrorKind: OrcaSqlErrorKind | null = null;
  lifecycleErrorCode: number | null = null;
  lifecycleErrorSqlState: string | null = null;
  truncated: boolean = false;
  overview: ServerMetricsCategoryPresentation<ServerOverviewPresentation> =
    new ServerMetricsCategoryPresentation<ServerOverviewPresentation>();
  processes: ServerMetricsCategoryPresentation<ServerProcessSnapshot> =
    new ServerMetricsCategoryPresentation<ServerProcessSnapshot>();
  innoDb: ServerMetricsCategoryPresentation<InnoDbPresentation> =
    new ServerMetricsCategoryPresentation<InnoDbPresentation>();
  queryActivity: ServerMetricsCategoryPresentation<QueryActivityPresentation> =
    new ServerMetricsCategoryPresentation<QueryActivityPresentation>();
  replication: ServerMetricsCategoryPresentation<ReplicationSnapshot> =
    new ServerMetricsCategoryPresentation<ReplicationSnapshot>();

  clearData(): void {
    this.completedAtMs = null;
    this.freshness = ServerMetricsFreshness.Fresh;
    this.lifecycleErrorKind = null;
    this.lifecycleErrorCode = null;
    this.lifecycleErrorSqlState = null;
    this.truncated = false;
    this.overview = new ServerMetricsCategoryPresentation<ServerOverviewPresentation>();
    this.processes = new ServerMetricsCategoryPresentation<ServerProcessSnapshot>();
    this.innoDb = new ServerMetricsCategoryPresentation<InnoDbPresentation>();
    this.queryActivity = new ServerMetricsCategoryPresentation<QueryActivityPresentation>();
    this.replication = new ServerMetricsCategoryPresentation<ReplicationSnapshot>();
  }
}
