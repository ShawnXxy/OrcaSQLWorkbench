/**
 * Typed connector error surfaced to the UI for tailored messaging.
 * `Server` errors carry the MySQL error code + 5-char SQLSTATE from an ERR packet.
 */
export enum OrcaSqlErrorKind {
  Network = 'network',
  Tls = 'tls',
  Auth = 'auth',
  Protocol = 'protocol',
  Server = 'server',
  Timeout = 'timeout',
  Cancelled = 'cancelled',
  Validation = 'validation'
}

/** Canonical error type for the whole engine. Throwable (extends Error). */
export class OrcaSqlError extends Error {
  kind: OrcaSqlErrorKind;
  code?: number;
  sqlState?: string;

  constructor(kind: OrcaSqlErrorKind, message: string, code?: number, sqlState?: string) {
    super(message);
    this.name = 'OrcaSqlError';
    this.kind = kind;
    this.code = code;
    this.sqlState = sqlState;
  }

  static network(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Network, message);
  }

  static tls(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Tls, message);
  }

  static auth(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Auth, message);
  }

  static protocol(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Protocol, message);
  }

  static timeout(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Timeout, message);
  }

  static cancelled(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Cancelled, message);
  }

  static validation(message: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Validation, message);
  }

  /** From a server ERR packet. */
  static server(message: string, code: number, sqlState: string): OrcaSqlError {
    return new OrcaSqlError(OrcaSqlErrorKind.Server, message, code, sqlState);
  }
}
