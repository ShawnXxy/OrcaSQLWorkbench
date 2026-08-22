import { describe, it, expect } from '@ohos/hypium';
import { requireSqlDialectProfile, sqlDialectProfileById } from
  '../../../main/ets/features/sql-editor/services/SqlDialectRegistry';

export default function sqlDialectRegistryTest() {
  describe('SqlDialectRegistry', () => {
    it('providesMySqlSyntaxWithoutRuntimeCapabilities', 0, () => {
      const profile = requireSqlDialectProfile('mysql');
      expect(profile.driverId).assertEqual('mysql');
      expect(profile.codeMirrorDialect).assertEqual('mysql');
      expect(profile.formatterLanguage).assertEqual('mysql');
      expect(profile.identifierOpen).assertEqual('`');
      expect(profile.identifierClose).assertEqual('`');
      expect(profile.defaultDelimiter).assertEqual(';');
      expect(profile.supportsDelimiterCommand).assertTrue();
      expect(profile.keywordCase).assertEqual('upper');
    });

    it('doesNotSilentlyFallBackForUnknownDrivers', 0, () => {
      expect(sqlDialectProfileById('postgres') === null).assertTrue();
      let rejected = false;
      try {
        requireSqlDialectProfile('postgres');
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });
  });
}