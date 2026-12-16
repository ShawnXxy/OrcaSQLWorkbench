import type { DriverCapabilities } from '@arkdb/mysql';

/**
 * Flat, primitive-only messages exchanged with the engine Worker. Declared `@Sendable`
 * so they cross the UI <-> Worker boundary intact (no structured-clone surprises).
 * One generalized envelope serves every op; the Worker dispatches on `op` and the
 * variable-length results (database / object name lists) travel as a JSON string in
 * `dataJson` (a built-in `string[]` is not a valid @Sendable field).
 */

export const RPC_PROTOCOL_VERSION: number = 1;

@Sendable
export class RpcRequest {
  version: number = RPC_PROTOCOL_VERSION;
  messageType: string = 'request';
  id: number = 0;
  op: string = 'test';
  connId: string = '';               // session key ('' for a transient test)
  profileId: string = '';
  sessionId: string = '';
  sessionKind: string = '';          // browser | editor | control
  tabId: string = '';
  runId: string = '';
  statementId: string = '';
  resultSetId: string = '';
  sequence: number = 0;
  targetRequestId: number = 0;

  // execute
  sql: string = '';
  statementTimeoutMs: number = 0;
  maxRows: number = 1000;
  maxChunkRows: number = 200;
  maxChunkBytes: number = 256 * 1024;
  maxResultBytes: number = 32 * 1024 * 1024;
  maxResultSets: number = 64;
  maxDrainBytes: number = 32 * 1024 * 1024;
  maxDrainTimeMs: number = 5000;
  metricsLimit: number = 0;

  // connect / test config
  host: string = '';
  port: number = 3306;
  user: string = '';
  password: string = '';
  database: string = '';
  sslMode: string = 'preferred';
  sslCaCertPath: string = '';
  sslClientCertPath: string = '';
  sslClientKeyPath: string = '';
  sslTlsVersions: string = '';
  sslCipherSuites: string = '';
  connectTimeoutMs: number = 10000;
  openDeadlineMs: number = 0;
  autocommit: boolean = true;
  driverId: string = 'mysql';

  // listObjects
  schema: string = '';               // target database
  objectType: string = '';           // tables | views | routines | triggers | events
  objectName: string = '';           // table-detail target

  // init (logging bootstrap pushed to the worker thread)
  logDir: string = '';               // app sandbox logs dir ('' = hilog only)
  logLevel: number = 0;              // LogLevel numeric (DEBUG=0 … OFF=5)
}

@Sendable
export class RpcResponse {
  version: number = RPC_PROTOCOL_VERSION;
  messageType: string = 'response';
  id: number = 0;
  op: string = '';
  ok: boolean = false;
  profileId: string = '';
  sessionId: string = '';
  sessionKind: string = '';
  runId: string = '';
  statementId: string = '';
  driverSucceeded: boolean = false;

  // normalized session status
  autocommit: boolean = true;
  inTransaction: boolean = false;

  // non-sensitive runtime capability snapshot
  supportsTransactions: boolean = false;
  supportsStreamingResults: boolean = false;
  supportsMultipleResults: boolean = false;
  supportsGracefulCancel: boolean = false;
  supportsExplain: boolean = false;
  supportsServerMetrics: boolean = false;

  // connect / test
  serverProduct: string = '';        // product reported by the server, e.g. 'MariaDB'
  serverVersion: string = '';
  serverFamily: string = '';
  tlsActive: boolean = false;

  // list ops — JSON of string[] (databases) or { name, sub }[] (objects)
  dataJson: string = '';

  // error
  errorKind: string = '';
  errorCode: number = 0;
  errorSqlState: string = '';
  errorMessage: string = '';
}

export function copyCapabilitiesToRpcResponse(response: RpcResponse, capabilities: DriverCapabilities): void {
  response.supportsTransactions = capabilities.supportsTransactions;
  response.supportsStreamingResults = capabilities.supportsStreamingResults;
  response.supportsMultipleResults = capabilities.supportsMultipleResults;
  response.supportsGracefulCancel = capabilities.supportsGracefulCancel;
  response.supportsExplain = capabilities.supportsExplain;
  response.supportsServerMetrics = capabilities.supportsServerMetrics;
}

@Sendable
export class RpcEvent {
  version: number = RPC_PROTOCOL_VERSION;
  messageType: string = 'event';
  requestId: number = 0;
  op: string = '';
  event: string = '';                // resultStart | rowChunk | resultEnd | progress
  profileId: string = '';
  sessionId: string = '';
  sessionKind: string = '';
  runId: string = '';
  statementId: string = '';
  resultSetId: string = '';
  sequence: number = 0;
  resultIndex: number = 0;
  rowOffset: number = 0;
  encodedBytes: number = 0;
  dataJson: string = '';
}
