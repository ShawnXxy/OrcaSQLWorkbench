import { describe, it, expect } from '@ohos/hypium';
import { TreeKind, TreeRow } from '../../../main/ets/features/object-browser/model/ObjectTree';
import { qualifiedObjectName, selectFirstRowsSql } from
  '../../../main/ets/features/sql-editor/services/ObjectBrowserSql';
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

    it('providesPostgreSqlDialectWithDoubleQuotedIdentifiers', 0, () => {
      const profile = requireSqlDialectProfile('postgresql');
      expect(profile.driverId).assertEqual('postgresql');
      expect(profile.codeMirrorDialect).assertEqual('postgresql');
      expect(profile.formatterLanguage).assertEqual('postgresql');
      expect(profile.identifierOpen).assertEqual('"');
      expect(profile.identifierClose).assertEqual('"');
      expect(profile.defaultDelimiter).assertEqual(';');
      expect(profile.supportsDelimiterCommand).assertFalse();
      expect(profile.keywordCase).assertEqual('upper');

      const tableRow = new TreeRow();
      tableRow.kind = TreeKind.Table;
      tableRow.schema = 'public';
      tableRow.label = 'my"orders';
      expect(qualifiedObjectName(tableRow, profile)).assertEqual('"public"."my""orders"');
      expect(selectFirstRowsSql(tableRow, profile, 100))
        .assertEqual('SELECT *\nFROM "public"."my""orders"\nLIMIT 100;');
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