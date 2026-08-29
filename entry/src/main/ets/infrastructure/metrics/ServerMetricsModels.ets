export const METRICS_RPC_DEADLINE_MS: number = 10000;
export const MAX_METRICS_JSON_BYTES: number = 128 * 1024;
export const MAX_METRICS_RPC_REQUEST_BYTES: number = 32 * 1024;
export const MAX_METRICS_RPC_RESPONSE_BYTES: number = 136 * 1024;
export const MAX_METRICS_PROFILE_ID_UTF8_BYTES: number = 120;
export const MAX_METRICS_SESSION_ID_UTF8_BYTES: number = 128;

export enum ServerMetricsRpcCategory {
  Overview = 'overview',
  Processes = 'processes',
  InnoDb = 'innodb',
  QueryActivity = 'query-activity',
  Replication = 'replication'
}

export class MetricValueJson {
  value: string = '0';
}

export class ServerMetricsPayload {
  version: number = 1;
  profileId: string = '';
  sessionId: string = '';
  category: string = '';
  availability: string = '';
  sampledAtUptimeMs: number | null = null;
  errorKind: string | null = null;
  errorCode: number | null = null;
  errorSqlState: string | null = null;
  data: Object | null = null;
}

export class ServerOverviewJson {
  threadsConnected: MetricValueJson = new MetricValueJson();
  threadsRunning: MetricValueJson = new MetricValueJson();
  connectionAttempts: MetricValueJson = new MetricValueJson();
  abortedConnectionAttempts: MetricValueJson = new MetricValueJson();
  maxUsedConnections: MetricValueJson = new MetricValueJson();
}

export class ServerProcessInfoJson {
  command: string = '';
  state: string | null = null;
  durationSeconds: number = 0;
}

export class ServerProcessJson {
  rows: ServerProcessInfoJson[] = [];
  truncated: boolean = false;
}

export class InnoDbJson {
  bufferPoolPagesTotal: MetricValueJson = new MetricValueJson();
  bufferPoolPagesFree: MetricValueJson = new MetricValueJson();
  bufferPoolPagesData: MetricValueJson = new MetricValueJson();
  bufferPoolPagesDirty: MetricValueJson = new MetricValueJson();
  bufferPoolReadRequests: MetricValueJson = new MetricValueJson();
  bufferPoolReads: MetricValueJson = new MetricValueJson();
  bufferPoolWriteRequests: MetricValueJson = new MetricValueJson();
  bufferPoolPagesFlushed: MetricValueJson = new MetricValueJson();
  rowsRead: MetricValueJson = new MetricValueJson();
  rowsInserted: MetricValueJson = new MetricValueJson();
  rowsUpdated: MetricValueJson = new MetricValueJson();
  rowsDeleted: MetricValueJson = new MetricValueJson();
}

export class QueryActivityJson {
  questions: MetricValueJson = new MetricValueJson();
  queries: MetricValueJson = new MetricValueJson();
  slowQueries: MetricValueJson = new MetricValueJson();
}

export class ReplicationChannelInfoJson {
  channelName: string = '';
  ioRunning: string = '';
  sqlRunning: string = '';
  secondsBehindSource: string | null = null;
}

export class ReplicationJson {
  channels: ReplicationChannelInfoJson[] = [];
  truncated: boolean = false;
}
