import { SslMode } from '@arkdb/mysql';
import { DbKind } from './ConnectionProfile';

/** Grouping for the engine picker gallery (DBeaver-style categories). */
export enum DbCategory {
  Popular = 'Popular',
  SQL = 'SQL',
  NoSQL = 'NoSQL',
  Embedded = 'Embedded'
}

/**
 * Descriptor for a database engine the app can talk to. This registry pattern
 * (à la DBeaver / Navicat drivers) decouples the connection UI from any single
 * engine: adding support for a new database means adding a DbDriver entry, not
 * rewriting the dialog.
 *
 * Capability flags drive what the settings form renders:
 *  - supportsSsl             → show the SSL / TLS tab
 *  - supportsSchema          → offer a default-schema / default-database field
 *  - usesFile                → file-based engine (e.g. SQLite): path instead of host/port
 *  - supportsAutocommitToggle → engine supports session-level SET autocommit toggling
 *  - supportsEvents          → metadata browser includes scheduled events
 *  - catalogIsDatabase       → connection profile targets a database; reconnect to switch it
 * `available: false` engines are reserved — shown in the picker but disabled.
 */
export interface DbDriver {
  id: string;
  name: string;
  kind: DbKind;
  glyph: string;
  defaultPort: number;
  category: DbCategory;
  available: boolean;
  supportsSsl: boolean;
  supportsSchema: boolean;
  usesFile: boolean;
  supportsAutocommitToggle: boolean;
  supportsEvents: boolean;
  catalogIsDatabase: boolean;
  sslModes: SslMode[];
  defaultSslMode: SslMode;
  tagline: ResourceStr;
}
