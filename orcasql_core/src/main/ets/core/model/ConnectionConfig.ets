import { OrcaSqlError, OrcaSqlErrorKind } from './OrcaSqlError';

/** SSL/TLS posture for a connection. String values are the canonical wire-style ids. */
export enum SslMode {
  DISABLED = 'disabled',
  PREFERRED = 'preferred',         // default — use TLS if the server offers it
  REQUIRED = 'required',           // fail if TLS is unavailable
  VERIFY_CA = 'verify_ca',         // require + verify the server cert against a CA
  VERIFY_IDENTITY = 'verify_identity' // verify_ca + hostname match
}

export enum ConnectionConfigField {
  Name = 'name',
  Host = 'host',
  Port = 'port',
  User = 'user',
  ConnectTimeoutMs = 'connectTimeoutMs',
  ClientCredentials = 'clientCredentials',
  TlsVersions = 'tlsVersions'
}

export class ConnectionValidationIssue {
  field: ConnectionConfigField;
  error: OrcaSqlError;
  invalidValue?: string;

  constructor(field: ConnectionConfigField, error: OrcaSqlError, invalidValue?: string) {
    this.field = field;
    this.error = error;
    this.invalidValue = invalidValue;
  }
}

/** TLS material + policy. Used only when the selected mode negotiates TLS. */
export class SslConfig {
  mode: SslMode = SslMode.PREFERRED;
  caCertPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  tlsVersions?: string[];          // e.g. ['TLSv1.2', 'TLSv1.3']
  cipherSuites?: string;

  clone(): SslConfig {
    const c = new SslConfig();
    c.mode = this.mode;
    c.caCertPath = this.caCertPath;
    c.clientCertPath = this.clientCertPath;
    c.clientKeyPath = this.clientKeyPath;
    c.tlsVersions = this.tlsVersions !== undefined ? this.tlsVersions.slice() : undefined;
    c.cipherSuites = this.cipherSuites;
    return c;
  }
}

/**
 * The single universal connection definition for ALL engines.
 *
 * Common core (every engine) + optional engine-specific fields used only where the
 * driver's capability flags enable them. Adding an engine needs no new config type —
 * at most one extra optional field. The password is NEVER stored here (the secret lives
 * in the Asset Store Kit, referenced by `id`).
 */
export class ConnectionConfig {
  id: string = '';
  name: string = '';
  group?: string;
  driverId: string = 'mysql';      // engine tag → selects driver, protocol, auth, glyph

  // network core (server engines)
  host: string = '';
  port: number = 3306;
  user: string = '';
  defaultSchema?: string;
  ssl: SslConfig = new SslConfig();

  // common knobs (sensible defaults)
  connectTimeoutMs: number = 10000;
  charset: string = 'utf8mb4';
  autocommit: boolean = true;
  compression: boolean = false;    // future

  // engine-specific (optional; only where the driver supports them)
  sqlMode?: string;                            // MySQL / MariaDB
  connectionAttributes?: Map<string, string>;  // MySQL / MariaDB
  filePath?: string;                           // file engines (e.g. SQLite)
  driverOptionsJson: string = '{}';            // driver-owned versioned settings

  /**
   * Universal invariants (name / host / port / user / timeout). Capability-gated checks
   * (e.g. a file path for file engines) are layered by the caller using the driver flags.
   */
  validate(): OrcaSqlError[] {
    const errors: OrcaSqlError[] = [];
    for (const issue of this.validateIssues()) {
      errors.push(issue.error);
    }
    return errors;
  }

  validateIssues(): ConnectionValidationIssue[] {
    const issues: ConnectionValidationIssue[] = [];
    if (this.name.trim().length === 0) {
      issues.push(new ConnectionValidationIssue(ConnectionConfigField.Name,
        new OrcaSqlError(OrcaSqlErrorKind.Validation, 'Connection name is required')));
    }
    if (this.host.trim().length === 0) {
      issues.push(new ConnectionValidationIssue(ConnectionConfigField.Host,
        new OrcaSqlError(OrcaSqlErrorKind.Validation, 'Host is required')));
    }
    if (!Number.isSafeInteger(this.port) || this.port < 1 || this.port > 65535) {
      issues.push(new ConnectionValidationIssue(ConnectionConfigField.Port,
        new OrcaSqlError(OrcaSqlErrorKind.Validation, 'Port must be between 1 and 65535')));
    }
    if (this.user.trim().length === 0) {
      issues.push(new ConnectionValidationIssue(ConnectionConfigField.User,
        new OrcaSqlError(OrcaSqlErrorKind.Validation, 'Username is required')));
    }
    if (!Number.isSafeInteger(this.connectTimeoutMs) || this.connectTimeoutMs <= 0) {
      issues.push(new ConnectionValidationIssue(ConnectionConfigField.ConnectTimeoutMs,
        new OrcaSqlError(OrcaSqlErrorKind.Validation,
          'Connect timeout must be a positive integer')));
    }
    if (this.ssl.mode !== SslMode.DISABLED) {
      const hasClientCert = this.ssl.clientCertPath !== undefined &&
        this.ssl.clientCertPath.trim().length > 0;
      const hasClientKey = this.ssl.clientKeyPath !== undefined &&
        this.ssl.clientKeyPath.trim().length > 0;
      if (hasClientCert !== hasClientKey) {
        issues.push(new ConnectionValidationIssue(ConnectionConfigField.ClientCredentials,
          new OrcaSqlError(OrcaSqlErrorKind.Validation,
            'Client certificate and private key must be configured together')));
      }
      if (this.ssl.tlsVersions !== undefined) {
        for (const version of this.ssl.tlsVersions) {
          const normalized = version.trim();
          if (normalized.length === 0) continue;
          if (normalized !== 'TLSv1.2' && normalized !== 'TLSv1.3') {
            issues.push(new ConnectionValidationIssue(ConnectionConfigField.TlsVersions,
              new OrcaSqlError(OrcaSqlErrorKind.Validation,
                'Unsupported TLS version: ' + normalized), normalized));
          }
        }
      }
    }
    return issues;
  }

  clone(): ConnectionConfig {
    const c = new ConnectionConfig();
    c.id = this.id;
    c.name = this.name;
    c.group = this.group;
    c.driverId = this.driverId;
    c.host = this.host;
    c.port = this.port;
    c.user = this.user;
    c.defaultSchema = this.defaultSchema;
    c.ssl = this.ssl.clone();
    c.connectTimeoutMs = this.connectTimeoutMs;
    c.charset = this.charset;
    c.autocommit = this.autocommit;
    c.compression = this.compression;
    c.sqlMode = this.sqlMode;
    c.connectionAttributes = this.connectionAttributes;
    c.filePath = this.filePath;
    c.driverOptionsJson = this.driverOptionsJson;
    return c;
  }
}
