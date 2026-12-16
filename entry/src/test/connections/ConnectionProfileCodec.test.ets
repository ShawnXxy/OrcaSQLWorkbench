import { describe, expect, it } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { ConnectionProfile, decodeConnectionProfiles, DbKind, upsertConnectionProfile } from
  '../../main/ets/features/connections/model/ConnectionProfile';

export default function connectionProfileCodecTest() {
  describe('ConnectionProfileCodec', () => {
    it('readsLegacyProfilesButDropsThePersistedServerVersion', 0, () => {
      const legacy = '[{"id":"prod","name":"OrcaSQL Prod","host":"10.0.0.12","port":3306,' +
        '"user":"dba_admin","serverVersion":"MySQL 8.0.36","kind":"MySQL","ssl":2,' +
        '"lastUsed":"2 hours ago","glyph":"D","driverId":"mysql","schema":"app",' +
        '"autocommit":false}]';
      const profiles = decodeConnectionProfiles(legacy);

      expect(profiles.length).assertEqual(1);
      const profile = profiles[0];
      expect(profile.id).assertEqual('prod');
      expect(profile.name).assertEqual('OrcaSQL Prod');
      expect(profile.host).assertEqual('10.0.0.12');
      expect(profile.port).assertEqual(3306);
      expect(profile.user).assertEqual('dba_admin');
      expect(profile.lastUsed).assertEqual('2 hours ago');
      expect(profile.glyph).assertEqual('D');
      expect(profile.driverId).assertEqual('mysql');
      expect(profile.schema).assertEqual('app');
      expect(profile.autocommit).assertFalse();
      expect(profile.ssl).assertEqual(SslMode.REQUIRED);
      // The obsolete live-version field must not survive into the next save.
      expect(JSON.stringify(profiles).includes('serverVersion')).assertFalse();
      expect(JSON.stringify(profiles).includes('8.0.36')).assertFalse();
    });

    it('appliesExistingDefaultsForAbsentOptionalFields', 0, () => {
      const minimal = '[{"id":"only","name":"Only","host":"h","port":3306,"user":"u",' +
        '"kind":"MySQL","lastUsed":"","glyph":"D","driverId":"mysql"}]';
      const profiles = decodeConnectionProfiles(minimal);

      expect(profiles.length).assertEqual(1);
      expect(profiles[0].schema).assertEqual('');
      expect(profiles[0].autocommit).assertTrue();
      expect(profiles[0].kind).assertEqual(DbKind.MySQL);
      expect(profiles[0].ssl).assertEqual(SslMode.DISABLED);
    });

    it('onlyReturnsEmptyForAValidEmptyList', 0, () => {
      expect(decodeRejected('not json')).assertTrue();
      expect(decodeRejected('{"id":"x"}')).assertTrue();
      expect(decodeRejected('')).assertTrue();
      expect(decodeConnectionProfiles('[]').length).assertEqual(0);
      expect(decodeConnectionProfiles(' \n [] \n ').length).assertEqual(0);
    });

    it('rejectsTheWholeListRatherThanDroppingAnUnreadableEntry', 0, () => {
      const mixed = '[{"name":"no id"},{"id":"","name":"blank"},' +
        '{"id":"good","name":"Good","host":"h","port":1,"user":"u","kind":"MySQL","ssl":0,' +
        '"lastUsed":"","glyph":"D","driverId":"mysql"}]';
      expect(decodeRejected(mixed)).assertTrue();
    });

    it('rejectsMalformedFieldTypesAndAmbiguousIdentities', 0, () => {
      const invalid = ['null', '[null]', '[[]]', '[42]', '["profile"]',
        '[{"id":{}}]', '[{"id":true}]', '[{"id":"same"},{"id":"same"}]',
        '[{"id":"p","name":null}]', '[{"id":"p","host":{}}]',
        '[{"id":"p","port":"3306"}]', '[{"id":"p","port":65536}]',
        '[{"id":"p","autocommit":"false"}]', '[{"id":"p","ssl":"unknown"}]',
        '[{"id":"p","ssl":["required"]}]',
        '[{"id":"p","connectTimeoutMs":0}]', '[{"id":"p","caCertPath":[]}]'];
      for (const json of invalid) expect(decodeRejected(json)).assertTrue();
    });

    it('rejectsUnknownDatabaseKindsButPreservesKnownKindsAndLegacyDefault', 0, () => {
      expect(decodeRejected('[{"id":"p","kind":"unknown"}]')).assertTrue();
      expect(decodeRejected('[{"id":"p","kind":""}]')).assertTrue();
      expect(decodeRejected('[{"id":"p","kind":"mysql"}]')).assertTrue();
      expect(decodeConnectionProfiles('[{"id":"p"}]')[0].kind).assertEqual(DbKind.MySQL);
      const kinds: DbKind[] = [DbKind.MySQL, DbKind.PostgreSQL, DbKind.SQLite,
        DbKind.SqlServer, DbKind.Oracle, DbKind.MongoDB, DbKind.Redis];
      for (const kind of kinds) {
        const profiles = decodeConnectionProfiles('[{"id":"p","kind":"' + kind + '"}]');
        expect(profiles[0].kind).assertEqual(kind);
      }
    });

    it('preservesLegacyNumericIdentitiesAndEverySupportedSslMode', 0, () => {
      for (let index = 0; index < 5; index++) {
        const modes = [SslMode.DISABLED, SslMode.PREFERRED, SslMode.REQUIRED,
          SslMode.VERIFY_CA, SslMode.VERIFY_IDENTITY];
        const legacy = decodeConnectionProfiles('[{"id":7,"ssl":' + index + '}]');
        const current = decodeConnectionProfiles('[{"id":"7","ssl":"' + modes[index] + '"}]');
        expect(legacy[0].id).assertEqual('7');
        expect(legacy[0].ssl).assertEqual(modes[index]);
        expect(current[0].ssl).assertEqual(modes[index]);
      }
      const verifyFull = decodeConnectionProfiles('[{"id":"pg","ssl":"verify_full"}]');
      expect(verifyFull[0].ssl).assertEqual(SslMode.VERIFY_IDENTITY);
    });

    it('upsertsAgainstTheCurrentListWithoutDroppingAnEarlierSavedProfile', 0, () => {
      const current: ConnectionProfile[] = [
        profile('first', 'saved-first-host'),
        profile('second', 'old-second-host')
      ];
      const updated = upsertConnectionProfile(current, profile('second', 'new-second-host'));

      expect(updated.length).assertEqual(2);
      expect(updated[0].id).assertEqual('first');
      expect(updated[0].host).assertEqual('saved-first-host');
      expect(updated[1].id).assertEqual('second');
      expect(updated[1].host).assertEqual('new-second-host');
    });
  });
}

function decodeRejected(json: string): boolean {
  try {
    decodeConnectionProfiles(json);
    return false;
  } catch (error) {
    return true;
  }
}

function profile(id: string, host: string): ConnectionProfile {
  return {
    id: id,
    name: id,
    host: host,
    port: 3306,
    user: 'user',
    kind: DbKind.MySQL,
    ssl: SslMode.PREFERRED,
    lastUsed: '',
    glyph: '',
    driverId: 'mysql',
    schema: ''
  };
}
