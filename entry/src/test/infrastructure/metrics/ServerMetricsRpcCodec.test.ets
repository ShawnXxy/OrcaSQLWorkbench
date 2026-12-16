import { describe, expect, it } from '@ohos/hypium';
import { InnoDbSnapshot, MetricCounter, MetricGauge, QueryActivitySnapshot, ReplicationChannelInfo,
  ReplicationIoRunning, ReplicationSnapshot, ReplicationSqlRunning, ServerMetricsAvailability,
  ServerMetricsCategory, ServerMetricsErrorKind, ServerOverviewSnapshot, ServerProcessInfo,
  ServerProcessSnapshot } from '@arkdb/mysql';
import type { ServerMetricsModel } from '@arkdb/mysql';
import { decodeInnoDbMetrics, decodeQueryActivity, decodeReplicationStatus, decodeServerOverview,
  decodeServerProcesses, encodeInnoDbMetrics, encodeQueryActivity, encodeReplicationStatus,
  encodeServerOverview, encodeServerProcesses, normalizeMetricsResponse,
  validateMetricsRequestEnvelope, validateMetricsResponseEnvelope } from
  '../../../main/ets/infrastructure/metrics/ServerMetricsRpcCodec';
import { RpcRequest, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';

const PROFILE_ID: string = 'profile';
const SESSION_ID: string = 'metrics:profile';

export default function serverMetricsRpcCodecTest(): void {
  describe('ServerMetricsRpcCodec', () => {
    it('acceptsTheCurrentRpcShapeWithoutIgnoredDriverOptions', 0, () => {
      const read = metricsRequest('readServerOverview');
      expect(Object.keys(read).indexOf('charset')).assertEqual(-1);
      validateMetricsRequestEnvelope(read);
    });

    it('preservesTheMetricsContractWhenOpeningDeadlineFieldsArePresent', 0, () => {
      const read = metricsRequest('readServerOverview');
      validateMetricsRequestEnvelope(read);
      read.openDeadlineMs = 1;
      expectRejected((): void => { validateMetricsRequestEnvelope(read); });
      const opening = metricsRequest('openMetricsSession');
      opening.host = 'synthetic.invalid';
      opening.user = 'synthetic';
      validateMetricsRequestEnvelope(opening);
      opening.openDeadlineMs = 1;
      expectRejected((): void => { validateMetricsRequestEnvelope(opening); });
    });

    it('roundTripsEveryCategoryWithExactUnsignedCounters', 0, () => {
      const overview = availableOverview();
      overview.data!.connectionAttempts.value = 18446744073709551615n;
      const overviewJson = encodeServerOverview(PROFILE_ID, SESSION_ID, overview);
      expect(overviewJson.indexOf('rate')).assertEqual(-1);
      const decodedOverview = decodeServerOverview(metricsResponse('readServerOverview', overviewJson));
      expect(decodedOverview.data!.connectionAttempts.value.toString()).assertEqual('18446744073709551615');

      const processes = availableProcesses();
      const processJson = encodeServerProcesses(PROFILE_ID, SESSION_ID, processes);
      const decodedProcesses = decodeServerProcesses(metricsResponse('listServerProcesses', processJson));
      expect(decodedProcesses.data!.rows[0].command).assertEqual('Query');
      expect(decodedProcesses.data!.rows[0].durationSeconds).assertEqual(9);

      const innodb = availableInnoDb();
      innodb.data!.rowsDeleted.value = 9007199254740993n;
      const innodbJson = encodeInnoDbMetrics(PROFILE_ID, SESSION_ID, innodb);
      const decodedInnoDb = decodeInnoDbMetrics(metricsResponse('readInnoDbMetrics', innodbJson));
      expect(decodedInnoDb.data!.rowsDeleted.value.toString()).assertEqual('9007199254740993');

      const activity = availableQueryActivity();
      const activityJson = encodeQueryActivity(PROFILE_ID, SESSION_ID, activity);
      const decodedActivity = decodeQueryActivity(metricsResponse('readQueryActivity', activityJson));
      expect(decodedActivity.data!.slowQueries.value.toString()).assertEqual('3');

      const replication = availableReplication();
      replication.data!.channels[0].secondsBehindSource = 18446744073709551615n;
      const replicationJson = encodeReplicationStatus(PROFILE_ID, SESSION_ID, replication);
      const decodedReplication = decodeReplicationStatus(metricsResponse('readReplicationStatus', replicationJson));
      expect(decodedReplication.data!.channels[0].secondsBehindSource!.toString())
        .assertEqual('18446744073709551615');
    });

    it('roundTripsTypedUnavailableCategoryErrorsWithoutRawMessages', 0, () => {
      const unsupported = new ServerMetricsCategory<ServerOverviewSnapshot>();
      unsupported.availability = ServerMetricsAvailability.Unsupported;
      unsupported.errorKind = ServerMetricsErrorKind.UnsupportedSource;
      const unsupportedJson = encodeServerOverview(PROFILE_ID, SESSION_ID, unsupported);
      const decodedUnsupported = decodeServerOverview(metricsResponse('readServerOverview', unsupportedJson));
      expect(decodedUnsupported.availability).assertEqual(ServerMetricsAvailability.Unsupported);
      expect(decodedUnsupported.errorKind).assertEqual(ServerMetricsErrorKind.UnsupportedSource);

      const denied = new ServerMetricsCategory<ServerProcessSnapshot>();
      denied.availability = ServerMetricsAvailability.PermissionDenied;
      denied.errorKind = ServerMetricsErrorKind.Server;
      denied.errorCode = 1142;
      denied.errorSqlState = '42000';
      const deniedJson = encodeServerProcesses(PROFILE_ID, SESSION_ID, denied);
      const decodedDenied = decodeServerProcesses(metricsResponse('listServerProcesses', deniedJson));
      expect(decodedDenied.errorCode!).assertEqual(1142);
      expect(decodedDenied.errorSqlState!).assertEqual('42000');
      expect(deniedJson.indexOf('errorMessage')).assertEqual(-1);
    });

    it('rejectsUnsupportedVersionsMissingIdentityAndMismatchedEnvelopeIdentity', 0, () => {
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          '{"version":2,"profileId":"profile","sessionId":"metrics:profile","category":"overview",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"threadsConnected":{"value":"1"},"threadsRunning":{"value":"1"},' +
          '"connectionAttempts":{"value":"1"},"abortedConnectionAttempts":{"value":"1"},' +
          '"maxUsedConnections":{"value":"1"}}}'));
      });
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          '{"version":1,"profileId":"","sessionId":"metrics:profile","category":"overview",' +
          '"availability":"unsupported","sampledAtUptimeMs":null,"errorKind":"unsupported-source",' +
          '"errorCode":null,"errorSqlState":null,"data":null}'));
      });
      const mismatch = metricsResponse('readServerOverview',
        encodeServerOverview(PROFILE_ID, SESSION_ID, availableOverview()));
      mismatch.sessionId = 'metrics:other';
      expectRejected((): void => { decodeServerOverview(mismatch); });
    });

    it('rejectsMalformedDecimalAndInvalidTimeValues', 0, () => {
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          overviewPayload('01', 1)));
      });
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          overviewPayload('18446744073709551616', 1)));
      });
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          overviewPayload('1', -1)));
      });
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          overviewPayload('1', 9007199254740992)));
      });
      expectRejected((): void => {
        decodeServerProcesses(metricsResponse('listServerProcesses',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"processes",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"rows":[{"command":"Query","state":null,"durationSeconds":-1}],' +
          '"truncated":false}}'));
      });
    });

    it('rejectsUnknownStatesOversizedStringsCollectionsAndPayloads', 0, () => {
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"overview",' +
          '"availability":"future","sampledAtUptimeMs":null,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":null}'));
      });
      expectRejected((): void => {
        decodeServerProcesses(metricsResponse('listServerProcesses',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"processes",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"rows":[{"command":"' + 'x'.repeat(65) +
          '","state":null,"durationSeconds":1}],"truncated":false}}'));
      });
      const row = '{"command":"Query","state":null,"durationSeconds":1}';
      expectRejected((): void => {
        decodeServerProcesses(metricsResponse('listServerProcesses',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"processes",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"rows":[' + repeated(row, 101) + '],"truncated":false}}'));
      });
      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview', 'x'.repeat(128 * 1024 + 1)));
      });
    });

    it('rejectsOversizedResponseAndInvalidMetricsRequestFields', 0, () => {
      const oversized = metricsResponse('readServerOverview', encodeServerOverview(PROFILE_ID, SESSION_ID,
        availableOverview()));
      oversized.dataJson = oversized.dataJson + 'x'.repeat(136 * 1024);
      expectRejected((): void => { decodeServerOverview(oversized); });

      const request = metricsRequest('listServerProcesses');
      request.metricsLimit = 101;
      expectRejected((): void => { validateMetricsRequestEnvelope(request); });
      request.metricsLimit = 100;
      request.schema = 'forbidden';
      expectRejected((): void => { validateMetricsRequestEnvelope(request); });
      request.schema = '';
      request.sessionId = 'metrics:other';
      expectRejected((): void => { validateMetricsRequestEnvelope(request); });

      const openRequest = metricsRequest('openMetricsSession');
      openRequest.password = 'x'.repeat(32 * 1024);
      expectRejected((): void => { validateMetricsRequestEnvelope(openRequest); });
    });

    it('rejectsCategorySpecificAvailabilityAndDataMismatchesDuringEncodeAndDecode', 0, () => {
      const emptyOverview = availableOverview();
      emptyOverview.availability = ServerMetricsAvailability.Empty;
      expectRejected((): void => { encodeServerOverview(PROFILE_ID, SESSION_ID, emptyOverview); });

      const zeroProcessRows = availableProcesses();
      zeroProcessRows.data!.rows = [];
      expectRejected((): void => { encodeServerProcesses(PROFILE_ID, SESSION_ID, zeroProcessRows); });

      const zeroReplicationChannels = availableReplication();
      zeroReplicationChannels.data!.channels = [];
      expectRejected((): void => {
        encodeReplicationStatus(PROFILE_ID, SESSION_ID, zeroReplicationChannels);
      });

      const truncatedEmptyReplication = availableReplication();
      truncatedEmptyReplication.availability = ServerMetricsAvailability.Empty;
      truncatedEmptyReplication.data!.channels = [];
      truncatedEmptyReplication.data!.truncated = true;
      expectRejected((): void => {
        encodeReplicationStatus(PROFILE_ID, SESSION_ID, truncatedEmptyReplication);
      });

      const disabledReplication = new ServerMetricsCategory<ReplicationSnapshot>();
      disabledReplication.availability = ServerMetricsAvailability.Disabled;
      disabledReplication.errorKind = ServerMetricsErrorKind.PerformanceSchemaDisabled;
      expectRejected((): void => {
        encodeReplicationStatus(PROFILE_ID, SESSION_ID, disabledReplication);
      });

      expectRejected((): void => {
        decodeServerOverview(metricsResponse('readServerOverview',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"overview",' +
          '"availability":"empty","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"threadsConnected":{"value":"1"},"threadsRunning":{"value":"1"},' +
          '"connectionAttempts":{"value":"1"},"abortedConnectionAttempts":{"value":"1"},' +
          '"maxUsedConnections":{"value":"1"}}}'));
      });
      expectRejected((): void => {
        decodeServerProcesses(metricsResponse('listServerProcesses',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"processes",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"rows":[],"truncated":false}}'));
      });
      expectRejected((): void => {
        decodeReplicationStatus(metricsResponse('readReplicationStatus',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"replication",' +
          '"availability":"available","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
          '"errorSqlState":null,"data":{"channels":[],"truncated":false}}'));
      });
      expectRejected((): void => {
        decodeReplicationStatus(metricsResponse('readReplicationStatus',
          '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"replication",' +
          '"availability":"disabled","sampledAtUptimeMs":null,' +
          '"errorKind":"performance-schema-disabled","errorCode":null,"errorSqlState":null,"data":null}'));
      });
    });

    it('roundTripsOnlyValidCategorySpecificEmptyAndDisabledResults', 0, () => {
      const emptyProcesses = availableProcesses();
      emptyProcesses.availability = ServerMetricsAvailability.Empty;
      emptyProcesses.data!.rows = [];
      const emptyProcessJson = encodeServerProcesses(PROFILE_ID, SESSION_ID, emptyProcesses);
      expect(decodeServerProcesses(metricsResponse('listServerProcesses', emptyProcessJson)).availability)
        .assertEqual(ServerMetricsAvailability.Empty);

      const emptyReplication = availableReplication();
      emptyReplication.availability = ServerMetricsAvailability.Empty;
      emptyReplication.data!.channels = [];
      const emptyReplicationJson = encodeReplicationStatus(PROFILE_ID, SESSION_ID, emptyReplication);
      expect(decodeReplicationStatus(metricsResponse('readReplicationStatus', emptyReplicationJson)).availability)
        .assertEqual(ServerMetricsAvailability.Empty);

      const disabledOverview = new ServerMetricsCategory<ServerOverviewSnapshot>();
      disabledOverview.availability = ServerMetricsAvailability.Disabled;
      disabledOverview.errorKind = ServerMetricsErrorKind.PerformanceSchemaDisabled;
      const disabledOverviewJson = encodeServerOverview(PROFILE_ID, SESSION_ID, disabledOverview);
      expect(decodeServerOverview(metricsResponse('readServerOverview', disabledOverviewJson)).availability)
        .assertEqual(ServerMetricsAvailability.Disabled);
    });

    it('normalizesAnInvalidMetricsResponseToOneBoundedProtocolErrorEnvelope', 0, () => {
      const invalid = metricsResponse('readServerOverview', 'x'.repeat(136 * 1024));
      invalid.profileId = 'x'.repeat(121);
      invalid.sessionId = 'metrics:' + invalid.profileId;
      invalid.errorMessage = 'private server detail';

      const normalized = normalizeMetricsResponse(invalid);

      expect(normalized === invalid).assertFalse();
      expect(normalized.ok).assertFalse();
      expect(normalized.errorKind).assertEqual('protocol');
      expect(normalized.errorMessage).assertEqual('');
      expect(normalized.profileId).assertEqual('invalid');
      expect(normalized.sessionId).assertEqual('metrics:invalid');
      expect(normalized.dataJson).assertEqual('');
      validateMetricsResponseEnvelope(normalized);
    });
  });
}

function availableOverview(): ServerMetricsCategory<ServerOverviewSnapshot> {
  const data = new ServerOverviewSnapshot();
  data.threadsConnected = gauge(1n);
  data.threadsRunning = gauge(2n);
  data.connectionAttempts = counter(3n);
  data.abortedConnectionAttempts = counter(4n);
  data.maxUsedConnections = gauge(5n);
  return available(data);
}

function availableProcesses(): ServerMetricsCategory<ServerProcessSnapshot> {
  const row = new ServerProcessInfo();
  row.command = 'Query';
  row.state = 'Sending data';
  row.durationSeconds = 9;
  const data = new ServerProcessSnapshot();
  data.rows.push(row);
  return available(data);
}

function availableInnoDb(): ServerMetricsCategory<InnoDbSnapshot> {
  const data = new InnoDbSnapshot();
  data.bufferPoolPagesTotal = gauge(1n);
  data.bufferPoolPagesFree = gauge(2n);
  data.bufferPoolPagesData = gauge(3n);
  data.bufferPoolPagesDirty = gauge(4n);
  data.bufferPoolReadRequests = counter(5n);
  data.bufferPoolReads = counter(6n);
  data.bufferPoolWriteRequests = counter(7n);
  data.bufferPoolPagesFlushed = counter(8n);
  data.rowsRead = counter(9n);
  data.rowsInserted = counter(10n);
  data.rowsUpdated = counter(11n);
  data.rowsDeleted = counter(12n);
  return available(data);
}

function availableQueryActivity(): ServerMetricsCategory<QueryActivitySnapshot> {
  const data = new QueryActivitySnapshot();
  data.questions = counter(1n);
  data.queries = counter(2n);
  data.slowQueries = counter(3n);
  return available(data);
}

function availableReplication(): ServerMetricsCategory<ReplicationSnapshot> {
  const channel = new ReplicationChannelInfo();
  channel.channelName = '';
  channel.ioRunning = ReplicationIoRunning.Yes;
  channel.sqlRunning = ReplicationSqlRunning.No;
  channel.secondsBehindSource = 2n;
  const data = new ReplicationSnapshot();
  data.channels.push(channel);
  return available(data);
}

function available<T extends ServerMetricsModel>(data: T): ServerMetricsCategory<T> {
  const result = new ServerMetricsCategory<T>();
  result.availability = ServerMetricsAvailability.Available;
  result.sampledAtUptimeMs = 1;
  result.data = data;
  return result;
}

function gauge(value: bigint): MetricGauge {
  const gauge = new MetricGauge();
  gauge.value = value;
  return gauge;
}

function counter(value: bigint): MetricCounter {
  const counter = new MetricCounter();
  counter.value = value;
  return counter;
}

function metricsResponse(op: string, dataJson: string): RpcResponse {
  const response = new RpcResponse();
  response.id = 1;
  response.op = op;
  response.ok = true;
  response.profileId = PROFILE_ID;
  response.sessionId = SESSION_ID;
  response.sessionKind = 'metrics';
  response.dataJson = dataJson;
  return response;
}

function metricsRequest(op: string): RpcRequest {
  const request = new RpcRequest();
  request.id = 1;
  request.op = op;
  request.connId = SESSION_ID;
  request.profileId = PROFILE_ID;
  request.sessionId = SESSION_ID;
  request.sessionKind = 'metrics';
  request.metricsLimit = op === 'listServerProcesses' ? 100 : 0;
  return request;
}

function overviewPayload(value: string, sampledAtUptimeMs: number): string {
  return '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"overview",' +
    '"availability":"available","sampledAtUptimeMs":' + sampledAtUptimeMs +
    ',"errorKind":null,"errorCode":null,"errorSqlState":null,"data":{"threadsConnected":{"value":"' +
    value + '"},"threadsRunning":{"value":"1"},"connectionAttempts":{"value":"1"},' +
    '"abortedConnectionAttempts":{"value":"1"},"maxUsedConnections":{"value":"1"}}}';
}

function repeated(value: string, count: number): string {
  let result = '';
  for (let index = 0; index < count; index++) {
    if (index > 0) result += ',';
    result += value;
  }
  return result;
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}
