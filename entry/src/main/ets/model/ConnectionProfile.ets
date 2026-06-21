/**
 * Database engine family shown in the UI. MySQL and MariaDB are implemented;
 * the rest are reserved at the interface level (see DbDriver.available) so the
 * connection UI can list them as "coming soon" without engine support yet.
 */
export enum DbKind {
  MySQL = 'MySQL',
  MariaDB = 'MariaDB',
  PostgreSQL = 'PostgreSQL',
  SQLite = 'SQLite',
  SqlServer = 'SQL Server',
  Oracle = 'Oracle',
  MongoDB = 'MongoDB',
  Redis = 'Redis'
}

/** SSL/TLS mode for a connection (mirrors the connector's planned SslMode). */
export enum SslMode {
  Disabled = 'Disabled',
  Preferred = 'Preferred',
  Required = 'Required',
  VerifyCa = 'Verify CA',
  VerifyIdentity = 'Verify Identity'
}

/**
 * UI-only view model for a saved connection. This is intentionally decoupled
 * from the backend engine types — the connector module binds real data into
 * this shape later (see docs/connector/plan.md P4).
 */
export interface ConnectionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  serverVersion: string;
  kind: DbKind;
  ssl: SslMode;
  lastUsed: string;
  glyph: string;
}
