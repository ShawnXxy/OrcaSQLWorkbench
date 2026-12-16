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
export function sslModeLabel(mode: SslMode): ResourceStr {
  switch (mode) {
    case SslMode.DISABLED: return $r('app.string.disabled');
    case SslMode.PREFERRED: return $r('app.string.preferred');
    case SslMode.REQUIRED: return $r('app.string.required');
    case SslMode.VERIFY_CA: return $r('app.string.verify_ca');
    case SslMode.VERIFY_IDENTITY: return $r('app.string.verify_identity');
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

export function isCurrentConnectionEditTarget(requested: ConnectionProfile,
  current: ConnectionProfile | null, dialogTarget: ConnectionProfile | null): boolean {
  // The dialog target can be a @State proxy; identity belongs to the captured list entry.
  return dialogTarget !== null && dialogTarget.id === requested.id && current === requested;
}

/**
 * True when an edit repoints a profile at a different server or login, so any live
 * session and its observed version must be discarded rather than shown against the
 * new endpoint. Display-only, schema, and autocommit edits keep the session.
 */
export function endpointIdentityChanged(before: ConnectionProfile,
  after: ConnectionProfile): boolean {
  const databaseChanged = (before.driverId === 'postgresql' || after.driverId === 'postgresql') &&
    before.schema !== after.schema;
  return before.driverId !== after.driverId || before.host !== after.host ||
    before.port !== after.port || before.user !== after.user || before.ssl !== after.ssl ||
    databaseChanged ||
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
 * disappears from storage on the next save. Unreadable payloads throw instead of
 * returning a partial/empty list that could later overwrite the original data.
 */
export function decodeConnectionProfiles(json: string): ConnectionProfile[] {
  const profiles: ConnectionProfile[] = [];
  let raw: ConnectionProfile[];
  try {
    raw = JSON.parse(json) as ConnectionProfile[];
  } catch (e) {
    throw new Error('Saved connections contain invalid JSON.');
  }
  if (!Array.isArray(raw)) throw new Error('Saved connections must be a list.');
  const ids: Set<string> = new Set();
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Saved connections contain an invalid profile.');
    }
    const id = typeof entry.id === 'string' ? entry.id :
      typeof entry.id === 'number' && Number.isSafeInteger(entry.id) ? String(entry.id) : '';
    if (id.trim().length === 0 || ids.has(id)) {
      throw new Error('Saved connections contain a missing or duplicate identity.');
    }
    ids.add(id);
    validateStoredProfileFields(entry);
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
      connectTimeoutMs: entry.connectTimeoutMs,
      caCertPath: entry.caCertPath,
      clientCertPath: entry.clientCertPath,
      clientKeyPath: entry.clientKeyPath,
      tlsVersions: entry.tlsVersions,
      cipherSuites: entry.cipherSuites
    };
    profiles.push(profile);
  }
  return profiles;
}

function validateStoredProfileFields(entry: ConnectionProfile): void {
  const strings: (string | undefined)[] = [
    entry.name, entry.host, entry.user, entry.kind, entry.lastUsed, entry.glyph,
    entry.driverId, entry.schema, entry.caCertPath, entry.clientCertPath,
    entry.clientKeyPath, entry.tlsVersions, entry.cipherSuites
  ];
  for (const value of strings) {
    if (value !== undefined && typeof value !== 'string') {
      throw new Error('Saved connections contain an invalid text field.');
    }
  }
  const kinds: DbKind[] = [DbKind.MySQL, DbKind.PostgreSQL, DbKind.SQLite,
    DbKind.SqlServer, DbKind.Oracle, DbKind.MongoDB, DbKind.Redis];
  if (entry.kind !== undefined && !kinds.includes(entry.kind)) {
    throw new Error('Saved connections contain an invalid database kind.');
  }
  if (entry.port !== undefined &&
    (!Number.isSafeInteger(entry.port) || entry.port < 0 || entry.port > 65535)) {
    throw new Error('Saved connections contain an invalid port.');
  }
  if (entry.autocommit !== undefined && typeof entry.autocommit !== 'boolean') {
    throw new Error('Saved connections contain an invalid autocommit setting.');
  }
  if (entry.connectTimeoutMs !== undefined &&
    (!Number.isSafeInteger(entry.connectTimeoutMs) || entry.connectTimeoutMs <= 0)) {
    throw new Error('Saved connections contain an invalid timeout.');
  }
}

function decodeSslMode(value: SslMode | number | null | undefined): SslMode {
  if (value === undefined || value === null) return SslMode.DISABLED;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('Saved connections contain an invalid SSL mode type.');
  }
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
    case 'verify_full':
      return SslMode.VERIFY_IDENTITY;
    default:
      throw new Error('Saved connections contain an invalid SSL mode.');
  }
}
