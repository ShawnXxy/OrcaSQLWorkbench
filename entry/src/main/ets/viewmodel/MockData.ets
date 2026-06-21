import { ConnectionProfile, DbKind, SslMode } from '../model/ConnectionProfile';

/** Static sample connections so the shell is demoable without a backend. */
export const MOCK_CONNECTIONS: ConnectionProfile[] = [
  {
    id: 'prod',
    name: 'OrcaSQL Prod',
    host: '10.0.0.12',
    port: 3306,
    user: 'dba_admin',
    serverVersion: 'MySQL 8.0.36',
    kind: DbKind.MySQL,
    ssl: SslMode.Required,
    lastUsed: '2 hours ago',
    glyph: '🐬'
  },
  {
    id: 'staging',
    name: 'Staging Replica',
    host: 'staging.db.internal',
    port: 3306,
    user: 'readonly',
    serverVersion: 'MySQL 5.7.44',
    kind: DbKind.MySQL,
    ssl: SslMode.Preferred,
    lastUsed: 'yesterday',
    glyph: '🐬'
  },
  {
    id: 'maria',
    name: 'Analytics MariaDB',
    host: '192.168.7.40',
    port: 3307,
    user: 'analyst',
    serverVersion: 'MariaDB 10.11',
    kind: DbKind.MariaDB,
    ssl: SslMode.VerifyCa,
    lastUsed: '3 days ago',
    glyph: '🦭'
  }
];
