import { describe, it, expect } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { driverById, driverCatalogIsDatabase, driverDefaultSslMode, driverSslModes,
  driverSupportsAutocommitToggle, driverSupportsEvents } from
  '../../main/ets/features/connections/data/DbDrivers';
import { ConnectionProfile, DbKind, decodeConnectionProfiles, endpointIdentityChanged } from
  '../../main/ets/features/connections/model/ConnectionProfile';
import { configFromProfile, profileFromConfig } from
  '../../main/ets/features/connections/model/ConnectionProfileMapper';
import { QueryHistoryEntry } from '../../main/ets/features/sql-editor/model/QueryHistory';
import { WorkspaceViewModel } from '../../main/ets/features/sql-editor/services/WorkspaceViewModel';

export default function connectionProfileMapperTest() {
  describe('ConnectionProfileMapper', () => {
    it('keepsProfileMetadataOutsideDriverOptionsAcrossEdits', 0, () => {
      const profile = profileWithSchema('saved_schema');
      const config = configFromProfile(profile);
      const edited = profileFromConfig(config, profile.id, 'Renamed', profile.driverId);
      expect(edited.id).assertEqual(profile.id);
      expect(edited.name).assertEqual('Renamed');
      expect(edited.driverId).assertEqual(profile.driverId);
      expect(edited.schema).assertEqual('saved_schema');
      expect(JSON.stringify(config).includes('"id":')).assertFalse();
      expect(JSON.stringify(config).includes('"name":')).assertFalse();
      expect(JSON.stringify(config).includes('"driverId":')).assertFalse();
      expect(JSON.stringify(config).includes('"password":')).assertFalse();
    });

    it('mapsAHistoryTabsSchemaIntoItsEditorSessionConfig', 0, () => {
      const profile = profileWithSchema('saved_schema');
      const history = new QueryHistoryEntry();
      history.profileId = profile.id;
      history.schema = 'history_schema';
      history.sql = 'SELECT 1;';
      const model = new WorkspaceViewModel();
      const tab = model.openHistoryTab('history-tab', 'Query 1', history);

      expect(configFromProfile(profile).defaultSchema).assertEqual('saved_schema');
      expect(configFromProfile(profile, tab.schema).defaultSchema).assertEqual('history_schema');
    });

    it('keepsTlsOptionsAcrossSavedProfileReconnects', 0, () => {
      const profile = profileWithSchema('app');
      profile.ssl = SslMode.VERIFY_IDENTITY;
      profile.caCertPath = '/data/ca.pem';
      profile.clientCertPath = '/data/client.pem';
      profile.clientKeyPath = '/data/client-key.pem';
      profile.tlsVersions = 'TLSv1.2,TLSv1.3';
      profile.cipherSuites = 'TLS_AES_256_GCM_SHA384';

      const config = configFromProfile(profile);
      expect(config.ssl.mode).assertEqual(SslMode.VERIFY_IDENTITY);
      expect(config.ssl.caCertPath).assertEqual('/data/ca.pem');
      expect(config.ssl.clientCertPath).assertEqual('/data/client.pem');
      expect(config.ssl.clientKeyPath).assertEqual('/data/client-key.pem');
      expect(config.ssl.tlsVersions!.length).assertEqual(2);
      expect(config.ssl.cipherSuites).assertEqual('TLS_AES_256_GCM_SHA384');
    });

    it('restoresSavedConnectTimeoutAcrossReconnects', 0, () => {
      const profiles = decodeConnectionProfiles(
        '[{"id":"profile","name":"Profile","host":"localhost","port":3306,"user":"user",' +
        '"kind":"MySQL","ssl":"disabled","lastUsed":"","glyph":"DB","driverId":"mysql",' +
        '"schema":"","autocommit":true,"connectTimeoutMs":25000}]');

      expect(configFromProfile(profiles[0]).connectTimeoutMs).assertEqual(25000);
    });

    it('detectsEndpointEditsThatMustInvalidateALiveVersion', 0, () => {
      const before = profileWithSchema('app');

      const host = profileWithSchema('app');
      host.host = 'other.example.com';
      expect(endpointIdentityChanged(before, host)).assertTrue();

      const port = profileWithSchema('app');
      port.port = 13307;
      expect(endpointIdentityChanged(before, port)).assertTrue();

      const driver = profileWithSchema('app');
      driver.driverId = 'postgresql';
      expect(endpointIdentityChanged(before, driver)).assertTrue();

      const user = profileWithSchema('app');
      user.user = 'someone_else';
      expect(endpointIdentityChanged(before, user)).assertTrue();

      const ssl = profileWithSchema('app');
      ssl.ssl = SslMode.REQUIRED;
      expect(endpointIdentityChanged(before, ssl)).assertTrue();
    });

    it('treatsDisplayOnlyEditsAsTheSameEndpoint', 0, () => {
      const before = profileWithSchema('app');

      const renamed = profileWithSchema('app');
      renamed.name = 'Renamed connection';
      renamed.lastUsed = 'Just now';
      renamed.glyph = 'X';
      expect(endpointIdentityChanged(before, renamed)).assertFalse();

      const reschemed = profileWithSchema('other_schema');
      expect(endpointIdentityChanged(before, reschemed)).assertFalse();

      const autocommit = profileWithSchema('app');
      autocommit.autocommit = false;
      expect(endpointIdentityChanged(before, autocommit)).assertFalse();
    });

    it('treatsPostgresDatabaseChangeAsEndpointChangeAndExposesPostgresCapabilities', 0, () => {
      const pgBefore = profileWithSchema('postgres');
      pgBefore.driverId = 'postgresql';
      pgBefore.kind = DbKind.PostgreSQL;
      pgBefore.port = 5432;
      pgBefore.ssl = SslMode.VERIFY_IDENTITY;

      const pgAfter = profileWithSchema('analytics');
      pgAfter.driverId = 'postgresql';
      pgAfter.kind = DbKind.PostgreSQL;
      pgAfter.port = 5432;
      pgAfter.ssl = SslMode.VERIFY_IDENTITY;

      expect(endpointIdentityChanged(pgBefore, pgAfter)).assertTrue();

      const driver = driverById('postgresql');
      expect(driver.available).assertTrue();
      expect(driver.defaultPort).assertEqual(5432);
      expect(driverCatalogIsDatabase('postgresql')).assertTrue();
      expect(driverSupportsAutocommitToggle('postgresql')).assertFalse();
      expect(driverSupportsEvents('postgresql')).assertFalse();
      expect(driverDefaultSslMode('postgresql')).assertEqual(SslMode.VERIFY_IDENTITY);
      expect(driverSslModes('postgresql').indexOf(SslMode.PREFERRED)).assertEqual(-1);
    });
  });
}

function profileWithSchema(schema: string): ConnectionProfile {
  const profile: ConnectionProfile = {
    id: 'profile',
    name: 'Profile',
    host: 'localhost',
    port: 3306,
    user: 'user',
    kind: DbKind.MySQL,
    ssl: SslMode.DISABLED,
    lastUsed: '',
    glyph: 'DB',
    driverId: 'mysql',
    schema: schema,
    autocommit: true
  };
  return profile;
}