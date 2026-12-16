import { describe, expect, it } from '@ohos/hypium';
import { ConnectionConfig, DriverCapabilities, ArkDbError, ArkDbErrorKind, SslMode } from '@arkdb/mysql';
import { MetadataForeignKey, MetadataIndex } from '../../../main/ets/infrastructure/metadata/MetadataModels';
import { EngineRpcClient, EngineRpcTimerPort, tlsPermissionUris, toTestResult } from
  '../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { copyCapabilitiesToRpcResponse, RpcRequest, RpcResponse } from
  '../../../main/ets/infrastructure/rpc/RpcMessages';
import { cancelConnectionLoad, isCurrentConnectionVersion, TreeNode } from
  '../../../main/ets/features/object-browser/model/ObjectTree';
import { FakeEngineWorkerPort } from './FakeEngineWorkerPort';

class FakeRpcTimerPort implements EngineRpcTimerPort {
  private nextId: number = 1;
  private callbacks: Map<number, () => void> = new Map();
  scheduledTimeouts: number[] = [];

  nowMs(): number {
    return 1000;
  }

  schedule(handler: () => void, timeoutMs: number): number {
    const id = this.nextId;
    this.nextId++;
    this.scheduledTimeouts.push(timeoutMs);
    this.callbacks.set(id, handler);
    return id;
  }

  cancel(timerId: number): void {
    this.callbacks.delete(timerId);
  }

  fireFirst(): void {
    let selected = 0;
    let selectedHandler: () => void = (): void => {};
    this.callbacks.forEach((handler: () => void, id: number): void => {
      if (selected === 0) {
        selected = id;
        selectedHandler = handler;
      }
    });
    if (selected !== 0) {
      this.callbacks.delete(selected);
      selectedHandler();
    }
  }
}

export default function engineRpcMappingTest() {
  describe('EngineRpcMapping', () => {
    it('roundTripsProductAndVersionIndependently', 0, () => {
      const response = new RpcResponse();
      response.ok = true;
      response.serverProduct = 'MariaDB';
      response.serverVersion = '11.4.2';
      response.serverFamily = 'mariadb';
      const result = toTestResult(response);
      expect(result.ok).assertTrue();
      expect(result.serverProduct).assertEqual('MariaDB');
      expect(result.serverVersion).assertEqual('11.4.2');
      expect(result.serverFamily).assertEqual('mariadb');
    });

    it('mapsTheServerMetricsCapabilityAlongsideExistingCapabilities', 0, () => {
      const response = new RpcResponse();
      response.ok = true;
      response.supportsTransactions = true;
      response.supportsStreamingResults = true;
      response.supportsMultipleResults = true;
      response.supportsGracefulCancel = true;
      response.supportsExplain = true;
      response.supportsServerMetrics = true;

      const result = toTestResult(response);

      expect(result.supportsTransactions).assertTrue();
      expect(result.supportsStreamingResults).assertTrue();
      expect(result.supportsMultipleResults).assertTrue();
      expect(result.supportsGracefulCancel).assertTrue();
      expect(result.supportsExplain).assertTrue();
      expect(result.supportsServerMetrics).assertTrue();
    });

    it('copiesEveryRpcCapabilityFromTheWorkerCapabilitySnapshot', 0, () => {
      const capabilities = new DriverCapabilities();
      capabilities.supportsTransactions = false;
      capabilities.supportsStreamingResults = true;
      capabilities.supportsMultipleResults = true;
      capabilities.supportsGracefulCancel = true;
      capabilities.supportsExplain = true;
      capabilities.supportsServerMetrics = true;
      const response = new RpcResponse();

      copyCapabilitiesToRpcResponse(response, capabilities);

      expect(response.supportsTransactions).assertFalse();
      expect(response.supportsStreamingResults).assertTrue();
      expect(response.supportsMultipleResults).assertTrue();
      expect(response.supportsGracefulCancel).assertTrue();
      expect(response.supportsExplain).assertTrue();
      expect(response.supportsServerMetrics).assertTrue();
    });

    it('doesNotMapMalformedMetricsOpenToATestResult', 0, () => {
      const response = new RpcResponse();
      response.id = 1;
      response.op = 'openMetricsSession';
      response.ok = true;
      response.profileId = 'profile';
      response.sessionId = 'metrics:profile';
      response.sessionKind = 'metrics';
      response.serverFamily = 'MySQL';

      expectProtocolRejection((): void => { toTestResult(response); });
    });

    it('carriesProductWhenVersionIsUnavailable', 0, () => {
      const response = new RpcResponse();
      response.ok = true;
      response.serverProduct = 'PostgreSQL';
      const result = toTestResult(response);
      expect(result.serverProduct).assertEqual('PostgreSQL');
      expect(result.serverVersion).assertEqual('');
    });

    it('carriesVersionWhenProductIsUnavailable', 0, () => {
      const response = new RpcResponse();
      response.ok = true;
      response.serverVersion = '8.0.44';
      const result = toTestResult(response);
      expect(result.serverProduct).assertEqual('');
      expect(result.serverVersion).assertEqual('8.0.44');
    });

    it('defaultsBothToEmptyOnFailedConnect', 0, () => {
      const response = new RpcResponse();
      response.ok = false;
      response.errorMessage = 'connection refused';
      const result = toTestResult(response);
      expect(result.ok).assertFalse();
      expect(result.serverProduct).assertEqual('');
      expect(result.serverVersion).assertEqual('');
      expect(result.errorMessage).assertEqual('connection refused');
    });

    it('activatesOnlyFilesUsedByTheSelectedSslMode', 0, () => {
      const config = new ConnectionConfig();
      config.ssl.caCertPath = 'file://docs/Download/ca.pem';
      config.ssl.clientCertPath = 'file://docs/Download/client.pem';
      config.ssl.clientKeyPath = 'file://docs/Download/client.pem';
      config.ssl.mode = SslMode.REQUIRED;
      const requiredUris = tlsPermissionUris(config);
      expect(requiredUris.length).assertEqual(1);
      expect(requiredUris[0]).assertEqual('file://docs/Download/client.pem');

      config.ssl.mode = SslMode.VERIFY_CA;
      const verifiedUris = tlsPermissionUris(config);
      expect(verifiedUris.length).assertEqual(2);
      expect(verifiedUris[0]).assertEqual('file://docs/Download/ca.pem');
      expect(verifiedUris[1]).assertEqual('file://docs/Download/client.pem');

      config.ssl.mode = SslMode.DISABLED;
      expect(tlsPermissionUris(config).length).assertEqual(0);
    });

    it('doesNotPostAnEditorOpenAfterTeardownInvalidatesItsCapturedConnectionVersion', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const node = new TreeNode();
      node.key = 'profile';
      node.connId = 'profile';
      const forest: TreeNode[] = [node];
      const connectionVersion = node.connectionVersion;
      const config = new ConnectionConfig();
      let superseded = false;
      const opening = client.openEditorSession('profile', 'editor:profile:tab', 'tab', config, 'password',
        (): boolean => isCurrentConnectionVersion(forest, node, connectionVersion)).then(
        (): void => {},
        (error: Object): void => { superseded = (error as Error).message === 'Connection request superseded.'; }
      );

      cancelConnectionLoad(node);
      await opening;

      expect(superseded).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('mapsTableDetailRequestsAndResponses', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);

      const indexPromise = client.listIndexes('profile', 'sales', 'orders');
      const indexRequest = worker.postedRequest(1);
      expect(indexRequest.op).assertEqual('listIndexes');
      expect(indexRequest.profileId).assertEqual('profile');
      expect(indexRequest.sessionId).assertEqual('profile');
      expect(indexRequest.sessionKind).assertEqual('browser');
      expect(indexRequest.schema).assertEqual('sales');
      expect(indexRequest.objectName).assertEqual('orders');
      worker.emitMessage(metadataResponse(indexRequest,
        '[{"name":"PRIMARY","unique":true,"primary":true,"columns":[{"name":"id","ordinal":1}]}]'));
      const indexes: MetadataIndex[] = await indexPromise;
      expect(indexes[0].name).assertEqual('PRIMARY');
      expect(indexes[0].columns[0].name).assertEqual('id');

      const foreignKeyPromise = client.listForeignKeys('profile', 'sales', 'orders');
      const foreignKeyRequest = worker.postedRequest(2);
      expect(foreignKeyRequest.op).assertEqual('listForeignKeys');
      expect(foreignKeyRequest.schema).assertEqual('sales');
      expect(foreignKeyRequest.objectName).assertEqual('orders');
      worker.emitMessage(metadataResponse(foreignKeyRequest,
        '[{"name":"fk_customer","referencedSchema":"crm","referencedTable":"customers","columns":' +
        '[{"localName":"customer_id","referencedName":"id","ordinal":1}]}]'));
      const foreignKeys: MetadataForeignKey[] = await foreignKeyPromise;
      expect(foreignKeys[0].name).assertEqual('fk_customer');
      expect(foreignKeys[0].referencedTable).assertEqual('customers');
    });

    it('rejectsATypedDisconnectErrorResponse', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const close = client.closeSession('profile').then(
        (): boolean => false,
        (error: Object): boolean => {
          return error instanceof ArkDbError &&
            error.kind === ArkDbErrorKind.Server &&
            error.code === 1234 &&
            error.sqlState === 'HY000';
        }
      );
      const response = responseFor(worker.postedRequest(1));
      response.ok = false;
      response.errorKind = 'server';
      response.errorCode = 1234;
      response.errorSqlState = 'HY000';
      response.errorMessage = 'raw close failure';

      worker.emitMessage(response);

      expect(await close).assertTrue();
    });

    it('mapsMetricsRequestsToTheDedicatedIdentityAndDeadline', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const config = new ConnectionConfig();

      const open = client.openMetricsSession('profile', config, 'secret', 'selected-driver');
      await Promise.resolve();
      const openRequest = worker.postedRequest(1);
      expect(openRequest.op).assertEqual('openMetricsSession');
      expect(openRequest.profileId).assertEqual('profile');
      expect(openRequest.sessionId).assertEqual('metrics:profile');
      expect(openRequest.connId).assertEqual('metrics:profile');
      expect(openRequest.sessionKind).assertEqual('metrics');
      expect(openRequest.password).assertEqual('secret');
      expect(openRequest.driverId).assertEqual('selected-driver');
      expect(JSON.stringify(config).includes('"driverId":')).assertFalse();
      expect(openRequest.metricsLimit).assertEqual(0);
      expect(timers.scheduledTimeouts[0]).assertEqual(10000);
      worker.emitMessage(metricsResponse(openRequest));
      expect((await open).supportsServerMetrics).assertTrue();

      const overview = client.readServerOverview('profile');
      const overviewRequest = worker.postedRequest(2);
      expectMetricsRead(overviewRequest, 'readServerOverview', 0);
      worker.emitMessage(metricsResponse(overviewRequest, overviewPayload()));
      expect((await overview).data!.threadsConnected.value.toString()).assertEqual('1');

      const processes = client.listServerProcesses('profile', 100);
      const processRequest = worker.postedRequest(3);
      expectMetricsRead(processRequest, 'listServerProcesses', 100);
      worker.emitMessage(metricsResponse(processRequest, processPayload()));
      expect((await processes).data!.rows.length).assertEqual(0);

      const innodb = client.readInnoDbMetrics('profile');
      const innodbRequest = worker.postedRequest(4);
      expectMetricsRead(innodbRequest, 'readInnoDbMetrics', 0);
      worker.emitMessage(metricsResponse(innodbRequest, innoDbPayload()));
      expect((await innodb).data!.rowsDeleted.value.toString()).assertEqual('12');

      const activity = client.readQueryActivity('profile');
      const activityRequest = worker.postedRequest(5);
      expectMetricsRead(activityRequest, 'readQueryActivity', 0);
      worker.emitMessage(metricsResponse(activityRequest, queryActivityPayload()));
      expect((await activity).data!.queries.value.toString()).assertEqual('2');

      const replication = client.readReplicationStatus('profile');
      const replicationRequest = worker.postedRequest(6);
      expectMetricsRead(replicationRequest, 'readReplicationStatus', 0);
      worker.emitMessage(metricsResponse(replicationRequest, replicationPayload()));
      expect((await replication).data!.channels[0].secondsBehindSource!.toString()).assertEqual('3');
      expect(timers.scheduledTimeouts.length).assertEqual(6);
      for (const timeoutMs of timers.scheduledTimeouts) {
        expect(timeoutMs).assertEqual(10000);
      }
    });

    it('rejectsAnInvalidProcessLimitBeforePosting', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      let rejected = false;

      try {
        await client.listServerProcesses('profile', 0);
      } catch (error) {
        rejected = error instanceof ArkDbError && error.kind === ArkDbErrorKind.Validation;
      }

      expect(rejected).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
    });

    it('rejectsAMetricsReadImmediatelyAtItsDeadlineWhileCleanupRunsSeparately', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      let timeoutKind = '';
      let settled = false;
      const read = client.readServerOverview('profile').then(
        (value): void => {},
        (error: Object): void => {
          if (error instanceof ArkDbError) timeoutKind = String(error.kind);
          settled = true;
        }
      );

      timers.fireFirst();
      const closeRequest = worker.postedRequest(2);
      expect(closeRequest.op).assertEqual('closeMetricsSession');
      expect(closeRequest.sessionId).assertEqual('metrics:profile');
      await flush();

      expect(settled).assertTrue();
      expect(timeoutKind).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(client.pendingRequestCount).assertEqual(1);
      worker.emitMessage(metricsResponse(closeRequest));
      await read;

      expect(timeoutKind).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.postedCount()).assertEqual(3);
    });

    it('closesAnOpenMetricsSessionAfterTimeoutWithoutDuplicatingTheClose', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const config = new ConnectionConfig();
      const opening = client.openMetricsSession('profile', config, 'secret').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      await Promise.resolve();

      timers.fireFirst();
      const closeRequest = worker.postedRequest(2);
      const explicitClose = client.closeMetricsSession('profile');

      expect(await opening).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(closeRequest.op).assertEqual('closeMetricsSession');
      expect(worker.postedCount()).assertEqual(3);

      worker.emitMessage(metricsResponse(closeRequest));
      await explicitClose;

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.postedCount()).assertEqual(3);
    });

    it('doesNotRecursivelyCloseWhenOpenTimeoutCleanupAlsoTimesOut', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const config = new ConnectionConfig();
      const opening = client.openMetricsSession('profile', config, 'secret').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      await Promise.resolve();

      timers.fireFirst();
      timers.fireFirst();

      expect(await opening).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.postedCount()).assertEqual(3);
    });

    it('rejectsASuccessfulMetricsOpenWithoutTheMetricsCapabilityAsProtocol', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const config = new ConnectionConfig();
      const open = client.openMetricsSession('profile', config, 'secret').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      await Promise.resolve();
      const response = metricsResponse(worker.postedRequest(1));
      response.supportsServerMetrics = false;

      worker.emitMessage(response);

      expect(await open).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('rejectsMalformedMetricsCloseAndErrorResponsesAsProtocol', 0, async () => {
      const closeWorker = new FakeEngineWorkerPort();
      const closeClient = new EngineRpcClient('', 0, (message: string): void => {}, closeWorker);
      const close = closeClient.closeMetricsSession('profile').then(
        (): string => '',
        (error: Object): string => protocolKind(error)
      );
      const malformedClose = metricsResponse(closeWorker.postedRequest(1));
      malformedClose.autocommit = false;
      closeWorker.emitMessage(malformedClose);
      expect(await close).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(closeWorker.terminationCount()).assertEqual(1);

      const errorWorker = new FakeEngineWorkerPort();
      const errorClient = new EngineRpcClient('', 0, (message: string): void => {}, errorWorker);
      const read = errorClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      const malformedError = metricsErrorResponse(errorWorker.postedRequest(1));
      malformedError.errorMessage = 'private server detail';
      errorWorker.emitMessage(malformedError);
      expect(await read).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(errorWorker.terminationCount()).assertEqual(1);

      const unrelatedWorker = new FakeEngineWorkerPort();
      const unrelatedClient = new EngineRpcClient('', 0, (message: string): void => {}, unrelatedWorker);
      const unrelatedRead = unrelatedClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      const unrelatedError = metricsErrorResponse(unrelatedWorker.postedRequest(1));
      unrelatedError.serverProduct = 'unrelated';
      unrelatedWorker.emitMessage(unrelatedError);
      expect(await unrelatedRead).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(unrelatedWorker.terminationCount()).assertEqual(1);
    });

    it('rejectsMalformedMetricsResponseIdentityAndEnvelopeAsProtocol', 0, async () => {
      const identityWorker = new FakeEngineWorkerPort();
      const identityClient = new EngineRpcClient('', 0, (message: string): void => {}, identityWorker);
      const identityRead = identityClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      const malformedIdentity = metricsResponse(identityWorker.postedRequest(1), overviewPayload());
      malformedIdentity.sessionId = 'metrics:other';
      identityWorker.emitMessage(malformedIdentity);
      expect(await identityRead).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(identityWorker.terminationCount()).assertEqual(1);

      const oversizedWorker = new FakeEngineWorkerPort();
      const oversizedClient = new EngineRpcClient('', 0, (message: string): void => {}, oversizedWorker);
      const oversizedRead = oversizedClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      const oversizedResponse = metricsErrorResponse(oversizedWorker.postedRequest(1));
      oversizedResponse.dataJson = 'x'.repeat(136 * 1024);
      oversizedWorker.emitMessage(oversizedResponse);
      expect(await oversizedRead).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(oversizedWorker.terminationCount()).assertEqual(1);
    });

    it('ignoresALateMetricsReadAfterTimeoutAndPreservesTheOriginalTimeout', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const read = client.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      const readRequest = worker.postedRequest(1);

      timers.fireFirst();
      const closeRequest = worker.postedRequest(2);
      worker.emitMessage(metricsResponse(readRequest, overviewPayload()));
      worker.emitMessage(metricsResponse(closeRequest));

      expect(await read).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(worker.terminationCount()).assertEqual(0);
    });

    it('preservesTheOriginalReadTimeoutWhenMetricsCloseFailsOrTimesOut', 0, async () => {
      const failedCloseWorker = new FakeEngineWorkerPort();
      const failedCloseTimers = new FakeRpcTimerPort();
      const failedCloseClient = new EngineRpcClient('', 0, (message: string): void => {}, failedCloseWorker,
        failedCloseTimers);
      const failedCloseRead = failedCloseClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      failedCloseTimers.fireFirst();
      await flush();
      expect(await failedCloseRead).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(failedCloseClient.pendingRequestCount).assertEqual(1);
      failedCloseWorker.emitMessage(metricsErrorResponse(failedCloseWorker.postedRequest(2)));
      await flush();
      expect(failedCloseClient.pendingRequestCount).assertEqual(0);

      const timeoutCloseWorker = new FakeEngineWorkerPort();
      const timeoutCloseTimers = new FakeRpcTimerPort();
      const timeoutCloseClient = new EngineRpcClient('', 0, (message: string): void => {}, timeoutCloseWorker,
        timeoutCloseTimers);
      const timeoutCloseRead = timeoutCloseClient.readServerOverview('profile').then(
        (value): string => '',
        (error: Object): string => protocolKind(error)
      );
      timeoutCloseTimers.fireFirst();
      await flush();
      expect(await timeoutCloseRead).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(timeoutCloseClient.pendingRequestCount).assertEqual(1);
      timeoutCloseTimers.fireFirst();
      await flush();
      expect(timeoutCloseClient.pendingRequestCount).assertEqual(0);
    });

    it('awaitsTheWorkerDrainBeforeTerminatingAndIsIdempotent', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);

      const first = client.shutdownWorker();
      const second = client.shutdownWorker();
      expect(first === second).assertTrue();
      expect(worker.postedRequest(1).op).assertEqual('shutdownWorker');
      expect(worker.terminationCount()).assertEqual(0);
      const response = responseFor(worker.postedRequest(1));
      response.ok = true;
      worker.emitMessage(response);
      await first;

      expect(worker.terminationCount()).assertEqual(1);
      expect(client.isTerminated).assertTrue();
    });

    it('terminatesOnlyAfterShutdownErrorOrTimeoutSettlesTheDrainAttempt', 0, async () => {
      const errorWorker = new FakeEngineWorkerPort();
      const errorClient = new EngineRpcClient('', 0, (message: string): void => {}, errorWorker);
      const failedShutdown = errorClient.shutdownWorker().then(
        (): string => '',
        (error: Object): string => protocolKind(error)
      );
      expect(errorWorker.terminationCount()).assertEqual(0);
      errorWorker.emitMessage(metricsErrorResponse(errorWorker.postedRequest(1)));
      expect(errorWorker.terminationCount()).assertEqual(0);
      expect(await failedShutdown).assertEqual(String(ArkDbErrorKind.Protocol));
      expect(errorWorker.terminationCount()).assertEqual(1);

      const timeoutWorker = new FakeEngineWorkerPort();
      const timeoutTimers = new FakeRpcTimerPort();
      const timeoutClient = new EngineRpcClient('', 0, (message: string): void => {}, timeoutWorker, timeoutTimers);
      const timeoutShutdown = timeoutClient.shutdownWorker().then(
        (): string => '',
        (error: Object): string => protocolKind(error)
      );
      expect(timeoutWorker.terminationCount()).assertEqual(0);
      timeoutTimers.fireFirst();
      expect(timeoutWorker.terminationCount()).assertEqual(0);
      expect(await timeoutShutdown).assertEqual(String(ArkDbErrorKind.Timeout));
      expect(timeoutWorker.terminationCount()).assertEqual(1);
    });
  });
}

function metadataResponse(request: RpcRequest, dataJson: string): RpcResponse {
  const response = new RpcResponse();
  response.id = request.id;
  response.op = request.op;
  response.ok = true;
  response.profileId = request.profileId;
  response.sessionId = request.sessionId;
  response.sessionKind = request.sessionKind;
  response.dataJson = dataJson;
  return response;
}

function expectMetricsRead(request: RpcRequest, op: string, limit: number): void {
  expect(request.op).assertEqual(op);
  expect(request.profileId).assertEqual('profile');
  expect(request.sessionId).assertEqual('metrics:profile');
  expect(request.connId).assertEqual('metrics:profile');
  expect(request.sessionKind).assertEqual('metrics');
  expect(request.password).assertEqual('');
  expect(request.metricsLimit).assertEqual(limit);
}

function metricsResponse(request: RpcRequest, dataJson: string = ''): RpcResponse {
  const response = responseFor(request);
  response.ok = true;
  response.dataJson = dataJson;
  if (request.op === 'openMetricsSession') {
    response.serverFamily = 'MySQL';
    response.supportsServerMetrics = true;
  }
  return response;
}

function metricsErrorResponse(request: RpcRequest): RpcResponse {
  const response = responseFor(request);
  response.ok = false;
  response.errorKind = 'protocol';
  return response;
}

function protocolKind(error: Object): string {
  if (error instanceof ArkDbError) return String(error.kind);
  return '';
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}

function expectProtocolRejection(operation: () => void): void {
  let kind = '';
  try {
    operation();
  } catch (error) {
    kind = protocolKind(error as Object);
  }
  expect(kind).assertEqual(String(ArkDbErrorKind.Protocol));
}

function responseFor(request: RpcRequest): RpcResponse {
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

function overviewPayload(): string {
  return metricsPayload('overview',
    '{"threadsConnected":{"value":"1"},"threadsRunning":{"value":"2"},' +
    '"connectionAttempts":{"value":"3"},"abortedConnectionAttempts":{"value":"4"},' +
    '"maxUsedConnections":{"value":"5"}}');
}

function processPayload(): string {
  return metricsPayload('processes', '{"rows":[],"truncated":false}', 'empty');
}

function innoDbPayload(): string {
  return metricsPayload('innodb',
    '{"bufferPoolPagesTotal":{"value":"1"},"bufferPoolPagesFree":{"value":"2"},' +
    '"bufferPoolPagesData":{"value":"3"},"bufferPoolPagesDirty":{"value":"4"},' +
    '"bufferPoolReadRequests":{"value":"5"},"bufferPoolReads":{"value":"6"},' +
    '"bufferPoolWriteRequests":{"value":"7"},"bufferPoolPagesFlushed":{"value":"8"},' +
    '"rowsRead":{"value":"9"},"rowsInserted":{"value":"10"},"rowsUpdated":{"value":"11"},' +
    '"rowsDeleted":{"value":"12"}}');
}

function queryActivityPayload(): string {
  return metricsPayload('query-activity',
    '{"questions":{"value":"1"},"queries":{"value":"2"},"slowQueries":{"value":"3"}}');
}

function replicationPayload(): string {
  return metricsPayload('replication',
    '{"channels":[{"channelName":"","ioRunning":"yes","sqlRunning":"no",' +
    '"secondsBehindSource":"3"}],"truncated":false}');
}

function metricsPayload(category: string, data: string, availability: string = 'available'): string {
  return '{"version":1,"profileId":"profile","sessionId":"metrics:profile","category":"' + category +
    '","availability":"' + availability + '","sampledAtUptimeMs":1,"errorKind":null,"errorCode":null,' +
    '"errorSqlState":null,"data":' + data + '}';
}
