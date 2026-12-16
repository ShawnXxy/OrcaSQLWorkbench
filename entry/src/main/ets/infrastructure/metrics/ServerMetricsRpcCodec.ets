import { InnoDbSnapshot, MetricCounter, MetricGauge, ArkDbError, QueryActivitySnapshot, ReplicationChannelInfo,
  ReplicationIoRunning, ReplicationSnapshot, ReplicationSqlRunning, ServerMetricsAvailability,
  ServerMetricsCategory, ServerMetricsErrorKind, ServerOverviewSnapshot, ServerProcessInfo,
  ServerProcessSnapshot, MAX_METRICS_PROCESS_ROWS, MAX_METRICS_REPLICATION_CHANNELS } from '@arkdb/mysql';
import type { ServerMetricsModel } from '@arkdb/mysql';
import { RpcRequest, RpcResponse } from '../rpc/RpcMessages';
import { InnoDbJson, MAX_METRICS_JSON_BYTES, MAX_METRICS_PROFILE_ID_UTF8_BYTES,
  MAX_METRICS_RPC_REQUEST_BYTES, MAX_METRICS_RPC_RESPONSE_BYTES,
  MAX_METRICS_SESSION_ID_UTF8_BYTES, MetricValueJson, QueryActivityJson, ReplicationChannelInfoJson,
  ReplicationJson, ServerMetricsPayload, ServerMetricsRpcCategory, ServerOverviewJson, ServerProcessInfoJson,
  ServerProcessJson } from './ServerMetricsModels';

const METRICS_PROTOCOL_VERSION: number = 1;
const MAX_METRICS_UNSIGNED_64: bigint = 18446744073709551615n;

export function metricsSessionId(profileId: string): string {
  return 'metrics:' + profileId;
}

export function isMetricsOperation(op: string): boolean {
  return op === 'openMetricsSession' || op === 'closeMetricsSession' ||
    op === 'readServerOverview' || op === 'listServerProcesses' ||
    op === 'readInnoDbMetrics' || op === 'readQueryActivity' ||
    op === 'readReplicationStatus';
}

export function isMetricsDataOperation(op: string): boolean {
  return op === 'readServerOverview' || op === 'listServerProcesses' ||
    op === 'readInnoDbMetrics' || op === 'readQueryActivity' ||
    op === 'readReplicationStatus';
}

export function validateMetricsRequestEnvelope(request: RpcRequest): void {
  if (!isMetricsOperation(request.op) || request.messageType !== 'request' ||
    request.version !== METRICS_PROTOCOL_VERSION || !Number.isSafeInteger(request.id) || request.id < 1 ||
    !validRequestFieldTypes(request) || !hasExpectedRequestFields(request)) {
    throw protocolError();
  }
  validateMetricsIdentity(request.profileId, request.sessionId, request.sessionKind, request.connId);
  if (!hasDefaultMetricsRequestFields(request)) {
    throw protocolError();
  }
  if (request.op === 'listServerProcesses') {
    if (!Number.isSafeInteger(request.metricsLimit) || request.metricsLimit < 1 ||
      request.metricsLimit > MAX_METRICS_PROCESS_ROWS) {
      throw validationError();
    }
  } else if (request.metricsLimit !== 0) {
    throw validationError();
  }
  if (serializedUtf8ByteLength(request) > MAX_METRICS_RPC_REQUEST_BYTES) {
    throw validationError();
  }
}

export function validateMetricsResponseEnvelope(response: RpcResponse): void {
  if (!isMetricsOperation(response.op) || response.messageType !== 'response' ||
    response.version !== METRICS_PROTOCOL_VERSION || !Number.isSafeInteger(response.id) || response.id < 1 ||
    !validResponseFieldTypes(response) || !hasExpectedResponseFields(response)) {
    throw protocolError();
  }
  validateMetricsIdentity(response.profileId, response.sessionId, response.sessionKind, response.sessionId);
  if (serializedUtf8ByteLength(response) > MAX_METRICS_RPC_RESPONSE_BYTES) {
    throw protocolError();
  }
  if (response.runId.length !== 0 || response.statementId.length !== 0) {
    throw protocolError();
  }
  if (!response.ok) {
    validateMetricsErrorResponse(response);
    return;
  }
  if (response.op === 'openMetricsSession') {
    validateMetricsOpenResponse(response);
    return;
  }
  if (response.op === 'closeMetricsSession') {
    if (response.dataJson.length !== 0 || !hasDefaultMetricsResponseFields(response)) {
      throw protocolError();
    }
    return;
  }
  if (utf8ByteLength(response.dataJson) === 0 || utf8ByteLength(response.dataJson) > MAX_METRICS_JSON_BYTES ||
    !hasDefaultMetricsResponseFields(response)) {
    throw protocolError();
  }
}

export function normalizeMetricsResponse(response: RpcResponse): RpcResponse {
  try {
    validateMetricsResponseEnvelope(response);
    return response;
  } catch (error) {
    const normalized = new RpcResponse();
    normalized.id = Number.isSafeInteger(response.id) && response.id > 0 ? response.id : 1;
    normalized.op = isMetricsOperation(response.op) ? response.op : 'readServerOverview';
    normalized.profileId = validMetricsProfileId(response.profileId) ? response.profileId : 'invalid';
    normalized.sessionId = metricsSessionId(normalized.profileId);
    normalized.sessionKind = 'metrics';
    normalized.ok = false;
    normalized.errorKind = 'protocol';
    validateMetricsResponseEnvelope(normalized);
    return normalized;
  }
}

export function encodeServerOverview(profileId: string, sessionId: string,
  category: ServerMetricsCategory<ServerOverviewSnapshot>): string {
  ensureValidCategory(category);
  ensureCategoryAvailability(ServerMetricsRpcCategory.Overview, category.availability);
  const payload = payloadFor(profileId, sessionId, ServerMetricsRpcCategory.Overview, category);
  if (mapped(category)) {
    const source = requireData(category);
    const data = new ServerOverviewJson();
    data.threadsConnected = encodeMetric(source.threadsConnected);
    data.threadsRunning = encodeMetric(source.threadsRunning);
    data.connectionAttempts = encodeMetric(source.connectionAttempts);
    data.abortedConnectionAttempts = encodeMetric(source.abortedConnectionAttempts);
    data.maxUsedConnections = encodeMetric(source.maxUsedConnections);
    payload.data = data;
  }
  return encodePayload(payload);
}

export function encodeServerProcesses(profileId: string, sessionId: string,
  category: ServerMetricsCategory<ServerProcessSnapshot>): string {
  ensureValidCategory(category);
  ensureCategoryAvailability(ServerMetricsRpcCategory.Processes, category.availability);
  const payload = payloadFor(profileId, sessionId, ServerMetricsRpcCategory.Processes, category);
  if (mapped(category)) {
    const source = requireData(category);
    ensureCollectionAvailability(category.availability, source.rows.length, source.truncated);
    const data = new ServerProcessJson();
    data.truncated = source.truncated;
    for (const sourceRow of source.rows) {
      const row = new ServerProcessInfoJson();
      row.command = sourceRow.command;
      row.state = sourceRow.state;
      row.durationSeconds = sourceRow.durationSeconds;
      data.rows.push(row);
    }
    payload.data = data;
  }
  return encodePayload(payload);
}

export function encodeInnoDbMetrics(profileId: string, sessionId: string,
  category: ServerMetricsCategory<InnoDbSnapshot>): string {
  ensureValidCategory(category);
  ensureCategoryAvailability(ServerMetricsRpcCategory.InnoDb, category.availability);
  const payload = payloadFor(profileId, sessionId, ServerMetricsRpcCategory.InnoDb, category);
  if (mapped(category)) {
    const source = requireData(category);
    const data = new InnoDbJson();
    data.bufferPoolPagesTotal = encodeMetric(source.bufferPoolPagesTotal);
    data.bufferPoolPagesFree = encodeMetric(source.bufferPoolPagesFree);
    data.bufferPoolPagesData = encodeMetric(source.bufferPoolPagesData);
    data.bufferPoolPagesDirty = encodeMetric(source.bufferPoolPagesDirty);
    data.bufferPoolReadRequests = encodeMetric(source.bufferPoolReadRequests);
    data.bufferPoolReads = encodeMetric(source.bufferPoolReads);
    data.bufferPoolWriteRequests = encodeMetric(source.bufferPoolWriteRequests);
    data.bufferPoolPagesFlushed = encodeMetric(source.bufferPoolPagesFlushed);
    data.rowsRead = encodeMetric(source.rowsRead);
    data.rowsInserted = encodeMetric(source.rowsInserted);
    data.rowsUpdated = encodeMetric(source.rowsUpdated);
    data.rowsDeleted = encodeMetric(source.rowsDeleted);
    payload.data = data;
  }
  return encodePayload(payload);
}

export function encodeQueryActivity(profileId: string, sessionId: string,
  category: ServerMetricsCategory<QueryActivitySnapshot>): string {
  ensureValidCategory(category);
  ensureCategoryAvailability(ServerMetricsRpcCategory.QueryActivity, category.availability);
  const payload = payloadFor(profileId, sessionId, ServerMetricsRpcCategory.QueryActivity, category);
  if (mapped(category)) {
    const source = requireData(category);
    const data = new QueryActivityJson();
    data.questions = encodeMetric(source.questions);
    data.queries = encodeMetric(source.queries);
    data.slowQueries = encodeMetric(source.slowQueries);
    payload.data = data;
  }
  return encodePayload(payload);
}

export function encodeReplicationStatus(profileId: string, sessionId: string,
  category: ServerMetricsCategory<ReplicationSnapshot>): string {
  ensureValidCategory(category);
  ensureCategoryAvailability(ServerMetricsRpcCategory.Replication, category.availability);
  const payload = payloadFor(profileId, sessionId, ServerMetricsRpcCategory.Replication, category);
  if (mapped(category)) {
    const source = requireData(category);
    ensureCollectionAvailability(category.availability, source.channels.length, source.truncated);
    const data = new ReplicationJson();
    data.truncated = source.truncated;
    for (const sourceChannel of source.channels) {
      const channel = new ReplicationChannelInfoJson();
      channel.channelName = sourceChannel.channelName;
      channel.ioRunning = String(sourceChannel.ioRunning);
      channel.sqlRunning = String(sourceChannel.sqlRunning);
      channel.secondsBehindSource = sourceChannel.secondsBehindSource === null ? null :
        encodeUnsigned64(sourceChannel.secondsBehindSource);
      data.channels.push(channel);
    }
    payload.data = data;
  }
  return encodePayload(payload);
}

export function decodeServerOverview(response: RpcResponse): ServerMetricsCategory<ServerOverviewSnapshot> {
  const payload = decodePayload(response, ServerMetricsRpcCategory.Overview);
  const result = categoryFromPayload<ServerOverviewSnapshot>(payload);
  if (mapped(result)) {
    const data = asObject(payload.data);
    ensureExactlyFields(data, ['threadsConnected', 'threadsRunning', 'connectionAttempts',
      'abortedConnectionAttempts', 'maxUsedConnections']);
    const encoded = data as ServerOverviewJson;
    const snapshot = new ServerOverviewSnapshot();
    snapshot.threadsConnected.value = decodeUnsignedMetric(encoded.threadsConnected);
    snapshot.threadsRunning.value = decodeUnsignedMetric(encoded.threadsRunning);
    snapshot.connectionAttempts.value = decodeUnsignedMetric(encoded.connectionAttempts);
    snapshot.abortedConnectionAttempts.value = decodeUnsignedMetric(encoded.abortedConnectionAttempts);
    snapshot.maxUsedConnections.value = decodeUnsignedMetric(encoded.maxUsedConnections);
    result.data = snapshot;
  }
  ensureCategoryAvailability(ServerMetricsRpcCategory.Overview, result.availability);
  ensureValidCategory(result);
  return result;
}

export function decodeServerProcesses(response: RpcResponse): ServerMetricsCategory<ServerProcessSnapshot> {
  const payload = decodePayload(response, ServerMetricsRpcCategory.Processes);
  const result = categoryFromPayload<ServerProcessSnapshot>(payload);
  if (mapped(result)) {
    const data = asObject(payload.data);
    ensureExactlyFields(data, ['rows', 'truncated']);
    const encoded = data as ServerProcessJson;
    if (!Array.isArray(encoded.rows) || encoded.rows.length > MAX_METRICS_PROCESS_ROWS ||
      typeof encoded.truncated !== 'boolean') {
      throw protocolError();
    }
    const snapshot = new ServerProcessSnapshot();
    snapshot.truncated = encoded.truncated;
    for (const encodedRow of encoded.rows) {
      const rowObject = asObject(encodedRow);
      ensureExactlyFields(rowObject, ['command', 'state', 'durationSeconds']);
      const value = rowObject as ServerProcessInfoJson;
      if (typeof value.command !== 'string' || (value.state !== null && typeof value.state !== 'string') ||
        !nonNegativeSafeInteger(value.durationSeconds)) {
        throw protocolError();
      }
      const row = new ServerProcessInfo();
      row.command = value.command;
      row.state = value.state;
      row.durationSeconds = value.durationSeconds;
      snapshot.rows.push(row);
    }
    result.data = snapshot;
    ensureCollectionAvailability(result.availability, snapshot.rows.length, snapshot.truncated);
  }
  ensureCategoryAvailability(ServerMetricsRpcCategory.Processes, result.availability);
  ensureValidCategory(result);
  return result;
}

export function decodeInnoDbMetrics(response: RpcResponse): ServerMetricsCategory<InnoDbSnapshot> {
  const payload = decodePayload(response, ServerMetricsRpcCategory.InnoDb);
  const result = categoryFromPayload<InnoDbSnapshot>(payload);
  if (mapped(result)) {
    const data = asObject(payload.data);
    ensureExactlyFields(data, ['bufferPoolPagesTotal', 'bufferPoolPagesFree', 'bufferPoolPagesData',
      'bufferPoolPagesDirty', 'bufferPoolReadRequests', 'bufferPoolReads', 'bufferPoolWriteRequests',
      'bufferPoolPagesFlushed', 'rowsRead', 'rowsInserted', 'rowsUpdated', 'rowsDeleted']);
    const encoded = data as InnoDbJson;
    const snapshot = new InnoDbSnapshot();
    snapshot.bufferPoolPagesTotal.value = decodeUnsignedMetric(encoded.bufferPoolPagesTotal);
    snapshot.bufferPoolPagesFree.value = decodeUnsignedMetric(encoded.bufferPoolPagesFree);
    snapshot.bufferPoolPagesData.value = decodeUnsignedMetric(encoded.bufferPoolPagesData);
    snapshot.bufferPoolPagesDirty.value = decodeUnsignedMetric(encoded.bufferPoolPagesDirty);
    snapshot.bufferPoolReadRequests.value = decodeUnsignedMetric(encoded.bufferPoolReadRequests);
    snapshot.bufferPoolReads.value = decodeUnsignedMetric(encoded.bufferPoolReads);
    snapshot.bufferPoolWriteRequests.value = decodeUnsignedMetric(encoded.bufferPoolWriteRequests);
    snapshot.bufferPoolPagesFlushed.value = decodeUnsignedMetric(encoded.bufferPoolPagesFlushed);
    snapshot.rowsRead.value = decodeUnsignedMetric(encoded.rowsRead);
    snapshot.rowsInserted.value = decodeUnsignedMetric(encoded.rowsInserted);
    snapshot.rowsUpdated.value = decodeUnsignedMetric(encoded.rowsUpdated);
    snapshot.rowsDeleted.value = decodeUnsignedMetric(encoded.rowsDeleted);
    result.data = snapshot;
  }
  ensureCategoryAvailability(ServerMetricsRpcCategory.InnoDb, result.availability);
  ensureValidCategory(result);
  return result;
}

export function decodeQueryActivity(response: RpcResponse): ServerMetricsCategory<QueryActivitySnapshot> {
  const payload = decodePayload(response, ServerMetricsRpcCategory.QueryActivity);
  const result = categoryFromPayload<QueryActivitySnapshot>(payload);
  if (mapped(result)) {
    const data = asObject(payload.data);
    ensureExactlyFields(data, ['questions', 'queries', 'slowQueries']);
    const encoded = data as QueryActivityJson;
    const snapshot = new QueryActivitySnapshot();
    snapshot.questions.value = decodeUnsignedMetric(encoded.questions);
    snapshot.queries.value = decodeUnsignedMetric(encoded.queries);
    snapshot.slowQueries.value = decodeUnsignedMetric(encoded.slowQueries);
    result.data = snapshot;
  }
  ensureCategoryAvailability(ServerMetricsRpcCategory.QueryActivity, result.availability);
  ensureValidCategory(result);
  return result;
}

export function decodeReplicationStatus(response: RpcResponse): ServerMetricsCategory<ReplicationSnapshot> {
  const payload = decodePayload(response, ServerMetricsRpcCategory.Replication);
  const result = categoryFromPayload<ReplicationSnapshot>(payload);
  if (mapped(result)) {
    const data = asObject(payload.data);
    ensureExactlyFields(data, ['channels', 'truncated']);
    const encoded = data as ReplicationJson;
    if (!Array.isArray(encoded.channels) || encoded.channels.length > MAX_METRICS_REPLICATION_CHANNELS ||
      typeof encoded.truncated !== 'boolean') {
      throw protocolError();
    }
    const snapshot = new ReplicationSnapshot();
    snapshot.truncated = encoded.truncated;
    for (const encodedChannel of encoded.channels) {
      const channelObject = asObject(encodedChannel);
      ensureExactlyFields(channelObject, ['channelName', 'ioRunning', 'sqlRunning', 'secondsBehindSource']);
      const value = channelObject as ReplicationChannelInfoJson;
      if (typeof value.channelName !== 'string' || typeof value.ioRunning !== 'string' ||
        typeof value.sqlRunning !== 'string' ||
        (value.secondsBehindSource !== null && typeof value.secondsBehindSource !== 'string')) {
        throw protocolError();
      }
      const channel = new ReplicationChannelInfo();
      channel.channelName = value.channelName;
      channel.ioRunning = replicationIoRunning(value.ioRunning);
      channel.sqlRunning = replicationSqlRunning(value.sqlRunning);
      channel.secondsBehindSource = value.secondsBehindSource === null ? null :
        decodeUnsigned64(value.secondsBehindSource);
      snapshot.channels.push(channel);
    }
    result.data = snapshot;
    ensureCollectionAvailability(result.availability, snapshot.channels.length, snapshot.truncated);
  }
  ensureCategoryAvailability(ServerMetricsRpcCategory.Replication, result.availability);
  ensureValidCategory(result);
  return result;
}

function payloadFor<T extends ServerMetricsModel>(profileId: string, sessionId: string,
  categoryName: ServerMetricsRpcCategory, category: ServerMetricsCategory<T>): ServerMetricsPayload {
  validateMetricsIdentity(profileId, sessionId, 'metrics', sessionId);
  const payload = new ServerMetricsPayload();
  payload.version = METRICS_PROTOCOL_VERSION;
  payload.profileId = profileId;
  payload.sessionId = sessionId;
  payload.category = String(categoryName);
  payload.availability = String(category.availability);
  payload.sampledAtUptimeMs = category.sampledAtUptimeMs;
  payload.errorKind = category.errorKind === null ? null : String(category.errorKind);
  payload.errorCode = category.errorCode;
  payload.errorSqlState = category.errorSqlState;
  return payload;
}

function encodePayload(payload: ServerMetricsPayload): string {
  const encoded = JSON.stringify(payload);
  if (utf8ByteLength(encoded) > MAX_METRICS_JSON_BYTES) {
    throw validationError();
  }
  return encoded;
}

function encodeMetric(metric: MetricGauge | MetricCounter): MetricValueJson {
  const encoded = new MetricValueJson();
  encoded.value = encodeUnsigned64(metric.value);
  return encoded;
}

function encodeUnsigned64(value: bigint): string {
  if (value < 0n || value > MAX_METRICS_UNSIGNED_64) {
    throw protocolError();
  }
  return value.toString(10);
}

function decodePayload(response: RpcResponse, category: ServerMetricsRpcCategory): ServerMetricsPayload {
  validateMetricsResponseEnvelope(response);
  if (!response.ok || response.op !== operationFor(category)) {
    throw protocolError();
  }
  let parsed: Object;
  try {
    parsed = JSON.parse(response.dataJson) as Object;
  } catch (error) {
    throw protocolError();
  }
  const payloadObject = asObject(parsed);
  ensureExactlyFields(payloadObject, ['version', 'profileId', 'sessionId', 'category', 'availability',
    'sampledAtUptimeMs', 'errorKind', 'errorCode', 'errorSqlState', 'data']);
  const payload = payloadObject as ServerMetricsPayload;
  if (payload.version !== METRICS_PROTOCOL_VERSION || payload.profileId !== response.profileId ||
    payload.sessionId !== response.sessionId || payload.category !== String(category) ||
    typeof payload.availability !== 'string' ||
    (payload.sampledAtUptimeMs !== null && !nonNegativeSafeInteger(payload.sampledAtUptimeMs)) ||
    (payload.errorKind !== null && typeof payload.errorKind !== 'string') ||
    (payload.errorCode !== null && !Number.isSafeInteger(payload.errorCode)) ||
    (payload.errorSqlState !== null && typeof payload.errorSqlState !== 'string')) {
    throw protocolError();
  }
  return payload;
}

function categoryFromPayload<T extends ServerMetricsModel>(payload: ServerMetricsPayload):
  ServerMetricsCategory<T> {
  const result = new ServerMetricsCategory<T>();
  result.availability = availabilityFromString(payload.availability);
  result.sampledAtUptimeMs = payload.sampledAtUptimeMs;
  result.errorKind = payload.errorKind === null ? null : errorKindFromString(payload.errorKind);
  result.errorCode = payload.errorCode;
  result.errorSqlState = payload.errorSqlState;
  if (mapped(result)) {
    if (payload.data === null || payload.errorKind !== null || payload.errorCode !== null ||
      payload.errorSqlState !== null) {
      throw protocolError();
    }
  } else if (payload.data !== null || payload.sampledAtUptimeMs !== null || result.errorKind === null) {
    throw protocolError();
  }
  return result;
}

function requireData<T extends ServerMetricsModel>(category: ServerMetricsCategory<T>): T {
  if (category.data === null) throw protocolError();
  return category.data;
}

function mapped<T extends ServerMetricsModel>(category: ServerMetricsCategory<T>): boolean {
  return category.availability === ServerMetricsAvailability.Available ||
    category.availability === ServerMetricsAvailability.Empty;
}

function ensureValidCategory<T extends ServerMetricsModel>(category: ServerMetricsCategory<T>): void {
  const errors = category.validate();
  if (errors.length > 0) throw protocolError();
}

function decodeUnsignedMetric(value: MetricValueJson): bigint {
  const object = asObject(value);
  ensureExactlyFields(object, ['value']);
  const encoded = object as MetricValueJson;
  if (typeof encoded.value !== 'string') throw protocolError();
  return decodeUnsigned64(encoded.value);
}

function decodeUnsigned64(value: string): bigint {
  if (!/^(?:0|[1-9][0-9]{0,19})$/.test(value)) throw protocolError();
  const result = BigInt(value);
  if (result > MAX_METRICS_UNSIGNED_64) throw protocolError();
  return result;
}

function availabilityFromString(value: string): ServerMetricsAvailability {
  if (value === 'available') return ServerMetricsAvailability.Available;
  if (value === 'unsupported') return ServerMetricsAvailability.Unsupported;
  if (value === 'disabled') return ServerMetricsAvailability.Disabled;
  if (value === 'permission-denied') return ServerMetricsAvailability.PermissionDenied;
  if (value === 'empty') return ServerMetricsAvailability.Empty;
  throw protocolError();
}

function errorKindFromString(value: string): ServerMetricsErrorKind {
  if (value === 'unsupported-product') return ServerMetricsErrorKind.UnsupportedProduct;
  if (value === 'unsupported-source') return ServerMetricsErrorKind.UnsupportedSource;
  if (value === 'performance-schema-disabled') return ServerMetricsErrorKind.PerformanceSchemaDisabled;
  if (value === 'server') return ServerMetricsErrorKind.Server;
  throw protocolError();
}

function replicationIoRunning(value: string): ReplicationIoRunning {
  if (value === 'yes') return ReplicationIoRunning.Yes;
  if (value === 'no') return ReplicationIoRunning.No;
  if (value === 'connecting') return ReplicationIoRunning.Connecting;
  if (value === 'unknown') return ReplicationIoRunning.Unknown;
  throw protocolError();
}

function replicationSqlRunning(value: string): ReplicationSqlRunning {
  if (value === 'yes') return ReplicationSqlRunning.Yes;
  if (value === 'no') return ReplicationSqlRunning.No;
  if (value === 'unknown') return ReplicationSqlRunning.Unknown;
  throw protocolError();
}

function operationFor(category: ServerMetricsRpcCategory): string {
  if (category === ServerMetricsRpcCategory.Overview) return 'readServerOverview';
  if (category === ServerMetricsRpcCategory.Processes) return 'listServerProcesses';
  if (category === ServerMetricsRpcCategory.InnoDb) return 'readInnoDbMetrics';
  if (category === ServerMetricsRpcCategory.QueryActivity) return 'readQueryActivity';
  return 'readReplicationStatus';
}

function validateMetricsIdentity(profileId: string, sessionId: string, sessionKind: string, connId: string): void {
  if (typeof profileId !== 'string' || utf8ByteLength(profileId) < 1 ||
    utf8ByteLength(profileId) > MAX_METRICS_PROFILE_ID_UTF8_BYTES ||
    typeof sessionId !== 'string' || utf8ByteLength(sessionId) > MAX_METRICS_SESSION_ID_UTF8_BYTES ||
    sessionId !== metricsSessionId(profileId) || sessionKind !== 'metrics' || connId !== sessionId) {
    throw protocolError();
  }
}

function validMetricsProfileId(value: string): boolean {
  return typeof value === 'string' && utf8ByteLength(value) >= 1 &&
    utf8ByteLength(value) <= MAX_METRICS_PROFILE_ID_UTF8_BYTES;
}

function ensureCategoryAvailability(category: ServerMetricsRpcCategory,
  availability: ServerMetricsAvailability): void {
  if (availability === ServerMetricsAvailability.Empty &&
    category !== ServerMetricsRpcCategory.Processes && category !== ServerMetricsRpcCategory.Replication) {
    throw protocolError();
  }
  if (availability === ServerMetricsAvailability.Disabled &&
    category !== ServerMetricsRpcCategory.Overview && category !== ServerMetricsRpcCategory.InnoDb &&
    category !== ServerMetricsRpcCategory.QueryActivity) {
    throw protocolError();
  }
}

function ensureCollectionAvailability(availability: ServerMetricsAvailability, count: number,
  truncated: boolean): void {
  if (availability === ServerMetricsAvailability.Empty && (count !== 0 || truncated)) {
    throw protocolError();
  }
  if (availability === ServerMetricsAvailability.Available && count === 0) {
    throw protocolError();
  }
}

function validateMetricsErrorResponse(response: RpcResponse): void {
  if (response.dataJson.length !== 0 || response.errorMessage.length !== 0 ||
    !validRpcErrorKind(response.errorKind) || !Number.isSafeInteger(response.errorCode) ||
    (response.errorSqlState.length !== 0 && response.errorSqlState.length !== 5) ||
    !hasDefaultMetricsResponseFields(response)) {
    throw protocolError();
  }
}

function validateMetricsOpenResponse(response: RpcResponse): void {
  if (response.dataJson.length !== 0 || response.errorKind.length !== 0 || response.errorCode !== 0 ||
    response.errorSqlState.length !== 0 || response.errorMessage.length !== 0 ||
    response.supportsServerMetrics !== true ||
    !validOpenServerValue(response.serverProduct) || !validOpenServerValue(response.serverVersion) ||
    !validServerFamily(response.serverFamily)) {
    throw protocolError();
  }
}

function validOpenServerValue(value: string): boolean {
  return value.length === 0 || (utf8ByteLength(value) >= 1 && utf8ByteLength(value) <= 128);
}

function validServerFamily(value: string): boolean {
  return value === 'MySQL' || value === 'MariaDB' || value === 'PostgreSQL' || value === 'Unknown';
}

function hasDefaultMetricsResponseFields(response: RpcResponse): boolean {
  return !response.driverSucceeded && response.autocommit && !response.inTransaction &&
    !response.supportsTransactions && !response.supportsStreamingResults &&
    !response.supportsMultipleResults && !response.supportsGracefulCancel &&
    !response.supportsExplain && !response.supportsServerMetrics &&
    response.serverProduct.length === 0 && response.serverVersion.length === 0 &&
    response.serverFamily.length === 0 && !response.tlsActive;
}

function validRpcErrorKind(value: string): boolean {
  return value === 'network' || value === 'tls' || value === 'auth' || value === 'protocol' ||
    value === 'server' || value === 'timeout' || value === 'cancelled' || value === 'validation';
}

function hasDefaultMetricsRequestFields(request: RpcRequest): boolean {
  const connectionDefaults = request.host.length === 0 && request.port === 3306 &&
    request.user.length === 0 && request.password.length === 0 && request.database.length === 0 &&
    request.sslMode === 'preferred' && request.sslCaCertPath.length === 0 &&
    request.sslClientCertPath.length === 0 && request.sslClientKeyPath.length === 0 &&
    request.sslTlsVersions.length === 0 && request.sslCipherSuites.length === 0 &&
    request.connectTimeoutMs === 10000 &&
    request.autocommit && request.driverId === 'mysql';
  const unrelatedDefaults = request.openDeadlineMs === 0 &&
    request.tabId.length === 0 && request.runId.length === 0 &&
    request.statementId.length === 0 && request.resultSetId.length === 0 && request.sequence === 0 &&
    request.targetRequestId === 0 && request.sql.length === 0 && request.statementTimeoutMs === 0 &&
    request.maxRows === 1000 && request.maxChunkRows === 200 && request.maxChunkBytes === 256 * 1024 &&
    request.maxResultBytes === 32 * 1024 * 1024 && request.maxResultSets === 64 &&
    request.maxDrainBytes === 32 * 1024 * 1024 && request.maxDrainTimeMs === 5000 &&
    request.schema.length === 0 && request.objectType.length === 0 && request.objectName.length === 0 &&
    request.logDir.length === 0 && request.logLevel === 0;
  return unrelatedDefaults && (request.op === 'openMetricsSession' || connectionDefaults);
}

function validRequestFieldTypes(request: RpcRequest): boolean {
  return typeof request.connId === 'string' && typeof request.profileId === 'string' &&
    typeof request.sessionId === 'string' && typeof request.sessionKind === 'string' &&
    typeof request.tabId === 'string' && typeof request.runId === 'string' &&
    typeof request.statementId === 'string' && typeof request.resultSetId === 'string' &&
    Number.isSafeInteger(request.sequence) && Number.isSafeInteger(request.targetRequestId) &&
    typeof request.sql === 'string' && Number.isSafeInteger(request.statementTimeoutMs) &&
    Number.isSafeInteger(request.maxRows) && Number.isSafeInteger(request.maxChunkRows) &&
    Number.isSafeInteger(request.maxChunkBytes) && Number.isSafeInteger(request.maxResultBytes) &&
    Number.isSafeInteger(request.maxResultSets) && Number.isSafeInteger(request.maxDrainBytes) &&
    Number.isSafeInteger(request.maxDrainTimeMs) && typeof request.host === 'string' &&
    Number.isSafeInteger(request.port) && typeof request.user === 'string' &&
    typeof request.password === 'string' && typeof request.database === 'string' &&
    typeof request.sslMode === 'string' && typeof request.sslCaCertPath === 'string' &&
    typeof request.sslClientCertPath === 'string' && typeof request.sslClientKeyPath === 'string' &&
    typeof request.sslTlsVersions === 'string' && typeof request.sslCipherSuites === 'string' &&
    Number.isSafeInteger(request.connectTimeoutMs) && Number.isSafeInteger(request.openDeadlineMs) &&
    typeof request.autocommit === 'boolean' && typeof request.driverId === 'string' &&
    typeof request.schema === 'string' && typeof request.objectType === 'string' &&
    typeof request.objectName === 'string' && typeof request.logDir === 'string' &&
    Number.isSafeInteger(request.logLevel) && Number.isSafeInteger(request.metricsLimit);
}

function validResponseFieldTypes(response: RpcResponse): boolean {
  return typeof response.op === 'string' && typeof response.ok === 'boolean' &&
    typeof response.profileId === 'string' && typeof response.sessionId === 'string' &&
    typeof response.sessionKind === 'string' && typeof response.runId === 'string' &&
    typeof response.statementId === 'string' && typeof response.driverSucceeded === 'boolean' &&
    typeof response.autocommit === 'boolean' &&
    typeof response.inTransaction === 'boolean' && typeof response.supportsTransactions === 'boolean' &&
    typeof response.supportsStreamingResults === 'boolean' &&
    typeof response.supportsMultipleResults === 'boolean' &&
    typeof response.supportsGracefulCancel === 'boolean' && typeof response.supportsExplain === 'boolean' &&
    typeof response.supportsServerMetrics === 'boolean' && typeof response.serverProduct === 'string' &&
    typeof response.serverVersion === 'string' && typeof response.serverFamily === 'string' &&
    typeof response.tlsActive === 'boolean' && typeof response.dataJson === 'string' &&
    typeof response.errorKind === 'string' && Number.isSafeInteger(response.errorCode) &&
    typeof response.errorSqlState === 'string' && typeof response.errorMessage === 'string';
}

function hasExpectedRequestFields(request: RpcRequest): boolean {
  const expected = ['version', 'messageType', 'id', 'op', 'connId', 'profileId', 'sessionId',
    'sessionKind', 'tabId', 'runId', 'statementId', 'resultSetId', 'sequence', 'targetRequestId',
    'sql', 'statementTimeoutMs', 'maxRows', 'maxChunkRows', 'maxChunkBytes', 'maxResultBytes',
    'maxResultSets', 'maxDrainBytes', 'maxDrainTimeMs', 'metricsLimit', 'host', 'port', 'user',
    'password', 'database', 'sslMode', 'sslCaCertPath', 'sslClientCertPath', 'sslClientKeyPath',
    'sslTlsVersions', 'sslCipherSuites', 'connectTimeoutMs', 'openDeadlineMs', 'autocommit', 'driverId',
    'schema', 'objectType', 'objectName', 'logDir', 'logLevel'];
  return hasExactlyFields(request, expected);
}

function hasExpectedResponseFields(response: RpcResponse): boolean {
  const expected = ['version', 'messageType', 'id', 'op', 'ok', 'profileId', 'sessionId',
    'sessionKind', 'runId', 'statementId', 'driverSucceeded', 'autocommit', 'inTransaction',
    'supportsTransactions',
    'supportsStreamingResults', 'supportsMultipleResults', 'supportsGracefulCancel', 'supportsExplain',
    'supportsServerMetrics', 'serverProduct', 'serverVersion', 'serverFamily', 'tlsActive', 'dataJson',
    'errorKind', 'errorCode', 'errorSqlState', 'errorMessage'];
  return hasExactlyFields(response, expected);
}

function asObject(value: Object | null): Object {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError();
  }
  return value;
}

function ensureExactlyFields(value: Object, expected: string[]): void {
  if (!hasExactlyFields(value, expected)) throw protocolError();
}

function hasExactlyFields(value: Object, expected: string[]): boolean {
  const keys = Object.keys(value);
  if (keys.length !== expected.length) return false;
  for (const key of expected) {
    if (keys.indexOf(key) < 0) return false;
  }
  return true;
}

function nonNegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function serializedUtf8ByteLength(value: Object): number {
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch (error) {
    throw protocolError();
  }
  return utf8ByteLength(encoded);
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7F) {
      bytes += 1;
    } else if (code <= 0x7FF) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function protocolError(): Error {
  return ArkDbError.protocol('Invalid server metrics RPC payload.');
}

function validationError(): Error {
  return ArkDbError.validation('Invalid server metrics RPC request.');
}
