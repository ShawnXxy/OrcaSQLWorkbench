/**
 * Flat, primitive-only messages exchanged with the engine Worker. Declared `@Sendable`
 * so they cross the UI <-> Worker boundary intact (no structured-clone surprises).
 */

@Sendable
export class TestRequest {
  id: number = 0;
  op: string = 'test';
  host: string = '';
  port: number = 3306;
  user: string = '';
  password: string = '';
  database: string = '';
  sslMode: string = 'preferred';
  connectTimeoutMs: number = 10000;
  charset: string = 'utf8mb4';
  driverId: string = 'mysql';
}

@Sendable
export class RpcResponse {
  id: number = 0;
  ok: boolean = false;
  serverVersion: string = '';
  serverFamily: string = '';
  tlsActive: boolean = false;
  errorKind: string = '';
  errorCode: number = 0;
  errorSqlState: string = '';
  errorMessage: string = '';
}
