/**
 * Flat, primitive-only messages exchanged with the engine Worker. Declared `@Sendable`
 * so they cross the UI <-> Worker boundary intact (no structured-clone surprises).
 * One generalized envelope serves every op; the Worker dispatches on `op` and the
 * variable-length results (database / object name lists) travel as a JSON string in
 * `dataJson` (a built-in `string[]` is not a valid @Sendable field).
 */

@Sendable
export class RpcRequest {
  id: number = 0;
  op: string = 'test';               // 'init' | 'test' | 'connect' | 'listDatabases' | 'listObjects' | 'disconnect'
  connId: string = '';               // session key ('' for a transient test)

  // connect / test config
  host: string = '';
  port: number = 3306;
  user: string = '';
  password: string = '';
  database: string = '';
  sslMode: string = 'preferred';
  connectTimeoutMs: number = 10000;
  charset: string = 'utf8mb4';
  autocommit: boolean = true;
  driverId: string = 'mysql';

  // listObjects
  schema: string = '';               // target database
  objectType: string = '';           // tables | views | routines | triggers | events

  // init (logging bootstrap pushed to the worker thread)
  logDir: string = '';               // app sandbox logs dir ('' = hilog only)
  logLevel: number = 0;              // LogLevel numeric (DEBUG=0 … OFF=5)
}

@Sendable
export class RpcResponse {
  id: number = 0;
  op: string = '';
  ok: boolean = false;

  // connect / test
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
