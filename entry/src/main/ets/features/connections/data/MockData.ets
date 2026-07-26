import { ConnectionProfile, DbKind } from '../model/ConnectionProfile';
import { SslMode } from '@arkdb/mysql';

/** Static sample connections so the shell is demoable without a backend. */
export const MOCK_CONNECTIONS: ConnectionProfile[] = [
  {
    id: 'prod',
    name: 'OrcaSQL Prod',
    host: '10.0.0.12',
    port: 3306,
    user: 'dba_admin',
    kind: DbKind.MySQL,
    ssl: SslMode.REQUIRED,
    lastUsed: '2 hours ago',
    glyph: '🐬',
    driverId: 'mysql',
    schema: '',
    autocommit: true
  },
  {
    id: 'staging',
    name: 'Staging Replica',
    host: 'staging.db.internal',
    port: 3306,
    user: 'readonly',
    kind: DbKind.MySQL,
    ssl: SslMode.PREFERRED,
    lastUsed: 'yesterday',
    glyph: '🐬',
    driverId: 'mysql',
    schema: '',
    autocommit: true
  }
];
