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

    it('returnsEmptyForUnreadableOrNonArrayPayloads', 0, () => {
      expect(decodeConnectionProfiles('not json').length).assertEqual(0);
      expect(decodeConnectionProfiles('{"id":"x"}').length).assertEqual(0);
      expect(decodeConnectionProfiles('').length).assertEqual(0);
      expect(decodeConnectionProfiles('[]').length).assertEqual(0);
    });

    it('skipsEntriesWithoutAUsableIdentity', 0, () => {
      const mixed = '[{"name":"no id"},{"id":"","name":"blank"},' +
        '{"id":"good","name":"Good","host":"h","port":1,"user":"u","kind":"MySQL","ssl":0,' +
        '"lastUsed":"","glyph":"D","driverId":"mysql"}]';
      const profiles = decodeConnectionProfiles(mixed);

      expect(profiles.length).assertEqual(1);
      expect(profiles[0].id).assertEqual('good');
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
