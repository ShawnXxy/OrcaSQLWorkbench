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
 * glyph/kind come from the driver registry. It also carries the persistable settings
 * needed to rebuild a ConnectionConfig when reconnecting; the password is never
 * stored here (it lives in the keystore).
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
  connectTimeoutMs?: number;
  caCertPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  tlsVersions?: string;
  cipherSuites?: string;
}

/**
 * True when an edit repoints a profile at a different server or login, so any live
 * session and its observed version must be discarded rather than shown against the
 * new endpoint. Display-only, schema, and autocommit edits keep the session.
 */
export function endpointIdentityChanged(before: ConnectionProfile,
  after: ConnectionProfile): boolean {
  return before.driverId !== after.driverId || before.host !== after.host ||
    before.port !== after.port || before.user !== after.user || before.ssl !== after.ssl ||
    before.caCertPath !== after.caCertPath ||
    before.clientCertPath !== after.clientCertPath ||
    before.clientKeyPath !== after.clientKeyPath ||
    before.tlsVersions !== after.tlsVersions ||
    before.cipherSuites !== after.cipherSuites;
}

/** Replaces or appends one profile without modifying the current list. */
export function upsertConnectionProfile(current: ConnectionProfile[],
  profile: ConnectionProfile): ConnectionProfile[] {
  const next: ConnectionProfile[] = [];
  let replaced = false;
  for (const existing of current) {
    if (existing.id === profile.id) {
      next.push(profile);
      replaced = true;
    } else {
      next.push(existing);
    }
  }
  if (!replaced) next.push(profile);
  return next;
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
      ssl: decodeSslMode(entry.ssl),
      lastUsed: entry.lastUsed !== undefined ? entry.lastUsed : '',
      glyph: entry.glyph !== undefined ? entry.glyph : '?',
      driverId: entry.driverId !== undefined ? entry.driverId : 'mysql',
      schema: entry.schema !== undefined ? entry.schema : '',
      autocommit: entry.autocommit !== undefined ? entry.autocommit : true,
      connectTimeoutMs: entry.connectTimeoutMs !== undefined &&
        Number.isSafeInteger(entry.connectTimeoutMs) && entry.connectTimeoutMs > 0 ?
        entry.connectTimeoutMs : undefined,
      caCertPath: entry.caCertPath !== undefined ? String(entry.caCertPath) : undefined,
      clientCertPath: entry.clientCertPath !== undefined ? String(entry.clientCertPath) : undefined,
      clientKeyPath: entry.clientKeyPath !== undefined ? String(entry.clientKeyPath) : undefined,
      tlsVersions: entry.tlsVersions !== undefined ? String(entry.tlsVersions) : undefined,
      cipherSuites: entry.cipherSuites !== undefined ? String(entry.cipherSuites) : undefined
    };
    profiles.push(profile);
  }
  return profiles;
}

function decodeSslMode(value: SslMode | number | null | undefined): SslMode {
  if (value === undefined || value === null) return SslMode.DISABLED;
  const encoded = String(value);
  switch (encoded) {
    case '0':
    case 'disabled':
      return SslMode.DISABLED;
    case '1':
    case 'preferred':
      return SslMode.PREFERRED;
    case '2':
    case 'required':
      return SslMode.REQUIRED;
    case '3':
    case 'verify_ca':
      return SslMode.VERIFY_CA;
    case '4':
    case 'verify_identity':
      return SslMode.VERIFY_IDENTITY;
    default:
      return SslMode.PREFERRED;
  }
}
