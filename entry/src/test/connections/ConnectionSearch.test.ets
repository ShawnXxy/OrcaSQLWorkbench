import { describe, expect, it } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { connectionMatchesSearch } from '../../main/ets/features/connections/services/ConnectionSearch';
import { ConnectionProfile, DbKind } from '../../main/ets/features/connections/model/ConnectionProfile';

export default function connectionSearchTest(): void {
  describe('ConnectionSearch', () => {
    it('matchesOnlyTheAllowedConfiguredFields', 0, () => {
      const value = networkProfile();

      expect(connectionMatchesSearch(value, '')).assertTrue();
      expect(connectionMatchesSearch(value, '   ')).assertTrue();
      expect(connectionMatchesSearch(value, ' ANALYTICS ')).assertTrue();
      expect(connectionMatchesSearch(value, 'sql server')).assertTrue();
      expect(connectionMatchesSearch(value, 'db.example')).assertTrue();
      expect(connectionMatchesSearch(value, '1433')).assertTrue();
      expect(connectionMatchesSearch(value, 'REPORTER')).assertTrue();
      expect(connectionMatchesSearch(value, 'missing')).assertFalse();
    });

    it('doesNotInspectIdentifiersHistorySchemasOrTlsMaterial', 0, () => {
      const value = networkProfile();

      expect(connectionMatchesSearch(value, 'profile-private-id')).assertFalse();
      expect(connectionMatchesSearch(value, 'history-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'schema-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'ca-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'cert-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'key-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'tls-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'cipher-private-token')).assertFalse();
      expect(connectionMatchesSearch(value, 'sqlserver')).assertFalse();
    });

    it('matchesOnlyDisplayFieldsForFileBasedDrivers', 0, () => {
      const value = fileProfile();

      expect(connectionMatchesSearch(value, 'local archive')).assertTrue();
      expect(connectionMatchesSearch(value, 'sqlite')).assertTrue();
      expect(connectionMatchesSearch(value, 'file-path-token')).assertFalse();
      expect(connectionMatchesSearch(value, '9876')).assertFalse();
      expect(connectionMatchesSearch(value, 'file-user-token')).assertFalse();
    });
  });
}

function networkProfile(): ConnectionProfile {
  return {
    id: 'profile-private-id',
    name: 'Analytics Warehouse',
    host: 'db.example.test',
    port: 1433,
    user: 'reporter',
    kind: DbKind.SqlServer,
    ssl: SslMode.VERIFY_IDENTITY,
    lastUsed: 'history-private-token',
    glyph: 'DB',
    driverId: 'sqlserver',
    schema: 'schema-private-token',
    caCertPath: 'ca-private-token',
    clientCertPath: 'cert-private-token',
    clientKeyPath: 'key-private-token',
    tlsVersions: 'tls-private-token',
    cipherSuites: 'cipher-private-token'
  };
}

function fileProfile(): ConnectionProfile {
  return {
    id: 'file-profile',
    name: 'Local Archive',
    host: 'C:\\private\\file-path-token.db',
    port: 9876,
    user: 'file-user-token',
    kind: DbKind.SQLite,
    ssl: SslMode.DISABLED,
    lastUsed: '',
    glyph: 'DB',
    driverId: 'sqlite',
    schema: ''
  };
}
