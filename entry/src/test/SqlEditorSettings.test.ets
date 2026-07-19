import { describe, it, expect } from '@ohos/hypium';
import { DEFAULT_HISTORY_MAX_AGE_MS, DEFAULT_HISTORY_MAX_BYTES,
  DEFAULT_HISTORY_MAX_ENTRIES } from '../main/ets/features/sql-editor/model/QueryHistory';
import { decodeSqlEditorSettings, encodeSqlEditorSettings, historyAgeOptionIndex,
  historyEntryOptionIndex, historyLimitsFromSettings, historySizeOptionIndex, keywordCaseOptionIndex,
  SqlEditorSettings } from '../main/ets/features/sql-editor/model/SqlEditorSettings';

export default function sqlEditorSettingsTest() {
  describe('SqlEditorSettings', () => {
    it('usesDocumentedHistoryDefaults', 0, () => {
      const settings = new SqlEditorSettings();
      const limits = historyLimitsFromSettings(settings);
      expect(settings.historyEnabled).assertTrue();
      expect(settings.keywordCase).assertEqual('upper');
      expect(limits.maxAgeMs).assertEqual(DEFAULT_HISTORY_MAX_AGE_MS);
      expect(limits.maxEntries).assertEqual(DEFAULT_HISTORY_MAX_ENTRIES);
      expect(limits.maxBytes).assertEqual(DEFAULT_HISTORY_MAX_BYTES);
    });

    it('roundTripsValidatedHistorySettings', 0, () => {
      const settings = new SqlEditorSettings();
      settings.historyEnabled = false;
      settings.historyMaxAgeDays = 90;
      settings.historyMaxEntries = 1000;
      settings.historyMaxBytesMiB = 10;
      settings.keywordCase = 'lower';
      const recovered = decodeSqlEditorSettings(encodeSqlEditorSettings(settings));
      expect(recovered.historyEnabled).assertFalse();
      expect(recovered.historyMaxAgeDays).assertEqual(90);
      expect(recovered.historyMaxEntries).assertEqual(1000);
      expect(recovered.historyMaxBytesMiB).assertEqual(10);
      expect(recovered.keywordCase).assertEqual('lower');
      expect(historyLimitsFromSettings(recovered).maxAgeMs)
        .assertEqual(90 * 24 * 60 * 60 * 1000);
    });

    it('rejectsInvalidOrUnsupportedSettings', 0, () => {
      expectRejected('{');
      expectRejected('{"version":3,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":0,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":45,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":5001,"historyMaxBytesMiB":5}');
      expectRejected('{"version":2,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"title"}');
    });

    it('migratesVersionOneSettingsToUppercaseKeywords', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":1,"historyEnabled":false,' +
        '"historyMaxAgeDays":90,"historyMaxEntries":1000,"historyMaxBytesMiB":10}');
      expect(recovered.version).assertEqual(2);
      expect(recovered.historyEnabled).assertFalse();
      expect(recovered.keywordCase).assertEqual('upper');
    });

    it('fallsBackToDefaultSelectorIndicesForTransientInvalidState', 0, () => {
      expect(historyAgeOptionIndex(45)).assertEqual(1);
      expect(historyEntryOptionIndex(999)).assertEqual(1);
      expect(historySizeOptionIndex(32)).assertEqual(1);
      expect(keywordCaseOptionIndex('invalid')).assertEqual(0);
    });
  });
}

function expectRejected(json: string): void {
  let rejected = false;
  try {
    decodeSqlEditorSettings(json);
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}