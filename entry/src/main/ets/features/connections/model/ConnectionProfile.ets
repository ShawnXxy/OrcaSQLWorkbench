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
 * + DbDriver (see docs/connector/plan.md P4). It also carries the persistable
 * settings (driverId, schema) needed to rebuild a ConnectionConfig when reconnecting;
 * the password is never stored here (it lives in the keystore).
 *
 * Deliberately carries NO server version: a live product/version belongs to a live
 * session (see ServerIdentity) and would otherwise be shown as current after it went stale.
 */
export interface ConnectionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  kind: DbKind;
  ssl: SslMode;
  lastUsed: string;
  glyph: string;
  driverId: string;
  schema: string;
  autocommit?: boolean;
}

/**
 * True when an edit repoints a profile at a different server or login, so any live
 * session and its observed version must be discarded rather than shown against the
 * new endpoint. Display-only, schema, and autocommit edits keep the session.
 */
export function endpointIdentityChanged(before: ConnectionProfile,
  after: ConnectionProfile): boolean {
  return before.driverId !== after.driverId || before.host !== after.host ||
    before.port !== after.port || before.user !== after.user || before.ssl !== after.ssl;
}

/**
 * Decodes the persisted profile list. Legacy payloads carrying the retired
 * `serverVersion` field stay readable; the field is dropped here and therefore
 * disappears from storage on the next save. Unreadable payloads yield an empty list.
 */
export function decodeConnectionProfiles(json: string): ConnectionProfile[] {
  const profiles: ConnectionProfile[] = [];
  if (json.length === 0) return profiles;
  let raw: ConnectionProfile[];
  try {
    raw = JSON.parse(json) as ConnectionProfile[];
  } catch (e) {
    return profiles;
  }
  if (!Array.isArray(raw)) return profiles;
  for (const entry of raw) {
    if (entry === null || entry === undefined) continue;
    const id: string = entry.id !== undefined && entry.id !== null ? String(entry.id) : '';
    if (id.length === 0) continue;
    const profile: ConnectionProfile = {
      id: id,
      name: entry.name !== undefined ? entry.name : '',
      host: entry.host !== undefined ? entry.host : '',
      port: entry.port !== undefined ? entry.port : 0,
      user: entry.user !== undefined ? entry.user : '',
      kind: entry.kind !== undefined ? entry.kind : DbKind.MySQL,
      ssl: entry.ssl !== undefined ? entry.ssl : SslMode.DISABLED,
      lastUsed: entry.lastUsed !== undefined ? entry.lastUsed : '',
      glyph: entry.glyph !== undefined ? entry.glyph : '?',
      driverId: entry.driverId !== undefined ? entry.driverId : 'mysql',
      schema: entry.schema !== undefined ? entry.schema : '',
      autocommit: entry.autocommit !== undefined ? entry.autocommit : true
    };
    profiles.push(profile);
  }
  return profiles;
}
