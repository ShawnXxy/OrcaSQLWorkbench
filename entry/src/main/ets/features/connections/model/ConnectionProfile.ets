import { SslMode } from '@arkdb/mysql';

/**
 * Database engine family shown in the UI. Only MySQL is offered today; the rest
 * are reserved at the driver level (see DbDriver.available) and hidden from the picker.
 */
export enum DbKind {
  MySQL = 'MySQL',
  PostgreSQL = 'PostgreSQL',
  SQLite = 'SQLite',
  SqlServer = 'SQL Server',
  Oracle = 'Oracle',
  MongoDB = 'MongoDB',
  Redis = 'Redis'
}

/** Picker/display order for SSL modes (drives the connection dialog's Select). */
export const SSL_MODE_ORDER: SslMode[] = [
  SslMode.DISABLED,
  SslMode.PREFERRED,
  SslMode.REQUIRED,
  SslMode.VERIFY_CA,
  SslMode.VERIFY_IDENTITY
];

/** Human-friendly label for a canonical SslMode value (e.g. verify_ca → "Verify CA"). */
export function sslModeLabel(mode: SslMode): string {
  switch (mode) {
    case SslMode.DISABLED: return 'Disabled';
    case SslMode.PREFERRED: return 'Preferred';
    case SslMode.REQUIRED: return 'Required';
    case SslMode.VERIFY_CA: return 'Verify CA';
    case SslMode.VERIFY_IDENTITY: return 'Verify Identity';
    default: return String(mode);
  }
}

/**
 * UI display view-model for a saved connection. One shape for every engine —
 * glyph/kind come from the driver registry. P4 derives this from a ConnectionConfig
 * + DbDriver + ServerInfo (see docs/connector/plan.md P4). It also carries the
 * persistable settings (driverId, schema) needed to rebuild a ConnectionConfig
 * when reconnecting; the password is never stored here (it lives in the keystore).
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
  driverId: string;
  schema: string;
  autocommit?: boolean;
}
