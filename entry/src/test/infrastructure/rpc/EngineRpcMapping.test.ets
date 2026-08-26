import { describe, expect, it } from '@ohos/hypium';
import { ConnectionConfig, SslMode } from '@arkdb/mysql';
import { MetadataForeignKey, MetadataIndex } from '../../../main/ets/infrastructure/metadata/MetadataModels';
import { EngineRpcClient, tlsPermissionUris, toTestResult } from
  '../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { RpcRequest, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { FakeEngineWorkerPort } from './FakeEngineWorkerPort';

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
