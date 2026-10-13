import { describe, it, expect } from '@ohos/hypium';
import { DEFAULT_HISTORY_MAX_AGE_MS, DEFAULT_HISTORY_MAX_BYTES,
  DEFAULT_HISTORY_MAX_ENTRIES } from '../../../main/ets/features/sql-editor/model/QueryHistory';
import { decodeSqlEditorSettings, encodeSqlEditorSettings, historyAgeOptionIndex,
  EDITOR_THEME_VALUES, editorThemeOptionIndex, SQL_EDITOR_SETTINGS_VERSION,
  historyEntryOptionIndex, historyLimitsFromSettings, historySizeOptionIndex, keywordCaseOptionIndex,
  besidePaneLayout, lowerPaneIsMaximized, narrowPrimaryLayout, narrowResultsVisible,
  nextLowerPaneMode, resizedBesidePaneWidth, resizedLowerPaneHeight, SqlEditorSettings,
  sqlToolbarLayout, SqlToolbarLayout } from
  '../../../main/ets/features/sql-editor/model/SqlEditorSettings';

export default function sqlEditorSettingsTest() {
  describe('SqlEditorSettings', () => {
    it('usesDocumentedHistoryDefaults', 0, () => {
      const settings = new SqlEditorSettings();
      const limits = historyLimitsFromSettings(settings);
      expect(settings.historyEnabled).assertTrue();
      expect(settings.keywordCase).assertEqual('upper');
      expect(settings.lowerPaneMode).assertEqual('normal');
      expect(settings.lowerPaneHeight).assertEqual(240);
      expect(settings.narrowPrimaryPane).assertEqual('editor');
      expect(settings.editorTheme).assertEqual('system');
      expect(settings.tabKeyBehavior).assertEqual('indent');
      expect(settings.readOnly).assertFalse();
      expect(settings.paneOrientation).assertEqual('beside');
      expect(settings.besidePaneWidth).assertEqual(420);
      expect(limits.maxAgeMs).assertEqual(DEFAULT_HISTORY_MAX_AGE_MS);
      expect(limits.maxEntries).assertEqual(DEFAULT_HISTORY_MAX_ENTRIES);
      expect(limits.maxBytes).assertEqual(DEFAULT_HISTORY_MAX_BYTES);
    });

    it('normalizesRetiredReadOnlyWithoutChangingOtherSettings', 0, () => {
      const settings = new SqlEditorSettings();
      settings.historyEnabled = false;
      settings.historyMaxAgeDays = 90;
      settings.historyMaxEntries = 1000;
      settings.historyMaxBytesMiB = 10;
      settings.keywordCase = 'lower';
      settings.lowerPaneMode = 'maximized';
      settings.lowerPaneHeight = 360;
      settings.narrowPrimaryPane = 'results';
      settings.editorTheme = 'dark';
      settings.tabKeyBehavior = 'focus';
      settings.readOnly = true;
      settings.paneOrientation = 'beside';
      settings.besidePaneWidth = 520;
      const recovered = decodeSqlEditorSettings(JSON.stringify(settings));
      expect(recovered.historyEnabled).assertFalse();
      expect(recovered.historyMaxAgeDays).assertEqual(90);
      expect(recovered.historyMaxEntries).assertEqual(1000);
      expect(recovered.historyMaxBytesMiB).assertEqual(10);
      expect(recovered.keywordCase).assertEqual('lower');
      expect(recovered.lowerPaneMode).assertEqual('maximized');
      expect(recovered.lowerPaneHeight).assertEqual(360);
      expect(recovered.narrowPrimaryPane).assertEqual('results');
      expect(recovered.editorTheme).assertEqual('dark');
      expect(recovered.tabKeyBehavior).assertEqual('focus');
      expect(recovered.readOnly).assertFalse();
      expect(recovered.paneOrientation).assertEqual('beside');
      expect(recovered.besidePaneWidth).assertEqual(520);
      const encoded = JSON.parse(encodeSqlEditorSettings(recovered)) as SqlEditorSettings;
      expect(encoded.readOnly).assertFalse();
      expect(historyLimitsFromSettings(recovered).maxAgeMs)
        .assertEqual(90 * 24 * 60 * 60 * 1000);
    });

    it('rejectsInvalidOrUnsupportedSettings', 0, () => {
      expectRejected('{');
      expectRejected('{"version":6,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":0,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":45,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5}');
      expectRejected('{"version":1,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":5001,"historyMaxBytesMiB":5}');
      expectRejected('{"version":2,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"title"}');
      expectRejected('{"version":3,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"upper",' +
        '"lowerPaneMode":"floating"}');
      expectRejected('{"version":4,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"upper",' +
        '"lowerPaneMode":"normal","lowerPaneHeight":159}');
      expectRejected('{"version":5,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"upper",' +
        '"lowerPaneMode":"normal","lowerPaneHeight":240,"narrowPrimaryPane":"both"}');
      expectRejected('{"version":6,"historyEnabled":true,"historyMaxAgeDays":30,' +
        '"historyMaxEntries":500,"historyMaxBytesMiB":5,"keywordCase":"upper",' +
        '"lowerPaneMode":"normal","lowerPaneHeight":240,"narrowPrimaryPane":"editor",' +
        '"editorTheme":"neon","tabKeyBehavior":"indent","readOnly":false}');
    });

    it('migratesVersionOneSettingsToUppercaseKeywords', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":1,"historyEnabled":false,' +
        '"historyMaxAgeDays":90,"historyMaxEntries":1000,"historyMaxBytesMiB":10}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.editorTheme).assertEqual('system');
      expect(recovered.historyEnabled).assertFalse();
      expect(recovered.keywordCase).assertEqual('upper');
      expect(recovered.lowerPaneMode).assertEqual('normal');
      expect(recovered.lowerPaneHeight).assertEqual(240);
      expect(recovered.narrowPrimaryPane).assertEqual('editor');
    });

    it('migratesVersionTwoKeywordSettingsToNormalPaneMode', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":2,"historyEnabled":true,' +
        '"historyMaxAgeDays":30,"historyMaxEntries":500,"historyMaxBytesMiB":5,' +
        '"keywordCase":"lower"}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.editorTheme).assertEqual('system');
      expect(recovered.keywordCase).assertEqual('lower');
      expect(recovered.lowerPaneMode).assertEqual('normal');
      expect(recovered.lowerPaneHeight).assertEqual(240);
      expect(recovered.narrowPrimaryPane).assertEqual('editor');
    });

    it('migratesVersionThreePaneModeToDefaultPaneHeight', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":3,"historyEnabled":true,' +
        '"historyMaxAgeDays":30,"historyMaxEntries":500,"historyMaxBytesMiB":5,' +
        '"keywordCase":"lower","lowerPaneMode":"collapsed"}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.editorTheme).assertEqual('system');
      expect(recovered.keywordCase).assertEqual('lower');
      expect(recovered.lowerPaneMode).assertEqual('collapsed');
      expect(recovered.lowerPaneHeight).assertEqual(240);
      expect(recovered.narrowPrimaryPane).assertEqual('editor');
    });

    it('migratesVersionFourDividerSettingsToEditorPrimaryPane', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":4,"historyEnabled":true,' +
        '"historyMaxAgeDays":30,"historyMaxEntries":500,"historyMaxBytesMiB":5,' +
        '"keywordCase":"lower","lowerPaneMode":"normal","lowerPaneHeight":360}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.editorTheme).assertEqual('system');
      expect(recovered.lowerPaneHeight).assertEqual(360);
      expect(recovered.narrowPrimaryPane).assertEqual('editor');
    });

    it('migratesVersionFiveLayoutSettingsToSystemThemeIndentMode', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":5,"historyEnabled":true,' +
        '"historyMaxAgeDays":30,"historyMaxEntries":500,"historyMaxBytesMiB":5,' +
        '"keywordCase":"lower","lowerPaneMode":"normal","lowerPaneHeight":360,' +
        '"narrowPrimaryPane":"results"}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.lowerPaneHeight).assertEqual(360);
      expect(recovered.narrowPrimaryPane).assertEqual('results');
      expect(recovered.editorTheme).assertEqual('system');
      expect(recovered.tabKeyBehavior).assertEqual('indent');
      expect(recovered.readOnly).assertFalse();
    });

    it('migratesVersionSixPreferencesToBelowWithDefaultBesideWidth', 0, () => {
      const recovered = decodeSqlEditorSettings('{"version":6,"historyEnabled":true,' +
        '"historyMaxAgeDays":30,"historyMaxEntries":500,"historyMaxBytesMiB":5,' +
        '"keywordCase":"lower","lowerPaneMode":"normal","lowerPaneHeight":360,' +
        '"narrowPrimaryPane":"results","editorTheme":"dark",' +
        '"tabKeyBehavior":"focus","readOnly":true}');
      expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
      expect(recovered.editorTheme).assertEqual('dark');
      expect(recovered.readOnly).assertFalse();
      expect(recovered.paneOrientation).assertEqual('below');
      expect(recovered.besidePaneWidth).assertEqual(420);
    });

    it('preservesVersionSevenExplicitThemesAndLayout', 0, () => {
      for (const theme of ['light', 'dark']) {
        const legacy = new SqlEditorSettings();
        legacy.version = 7;
        legacy.editorTheme = theme;
        legacy.keywordCase = 'lower';
        legacy.lowerPaneHeight = 360;
        legacy.paneOrientation = 'beside';
        legacy.besidePaneWidth = 520;
        const recovered = decodeSqlEditorSettings(JSON.stringify(legacy));
        expect(recovered.version).assertEqual(SQL_EDITOR_SETTINGS_VERSION);
        expect(recovered.editorTheme).assertEqual(theme);
        expect(recovered.keywordCase).assertEqual('lower');
        expect(recovered.lowerPaneHeight).assertEqual(360);
        expect(recovered.paneOrientation).assertEqual('beside');
        expect(recovered.besidePaneWidth).assertEqual(520);
      }
    });

    it('roundTripsAllThreeThemeChoicesWithMatchingSelectorIndices', 0, () => {
      for (let index = 0; index < EDITOR_THEME_VALUES.length; index++) {
        const settings = new SqlEditorSettings();
        settings.editorTheme = EDITOR_THEME_VALUES[index];
        const recovered = decodeSqlEditorSettings(encodeSqlEditorSettings(settings));
        expect(recovered.editorTheme).assertEqual(settings.editorTheme);
        expect(editorThemeOptionIndex(recovered.editorTheme)).assertEqual(index);
      }
    });

    it('appliesDirectionalPaneModeTransitionsAndContentGuard', 0, () => {
      expect(nextLowerPaneMode('normal', 'collapse')).assertEqual('collapsed');
      expect(nextLowerPaneMode('maximized', 'collapse')).assertEqual('collapsed');
      expect(nextLowerPaneMode('collapsed', 'collapse')).assertEqual('normal');
      expect(nextLowerPaneMode('normal', 'maximize')).assertEqual('maximized');
      expect(nextLowerPaneMode('collapsed', 'maximize')).assertEqual('maximized');
      expect(nextLowerPaneMode('maximized', 'maximize')).assertEqual('normal');
      expect(lowerPaneIsMaximized('maximized', true)).assertTrue();
      expect(lowerPaneIsMaximized('maximized', false)).assertFalse();
    });

    it('clampsVerticalDividerResizeToPaneAndEditorBounds', 0, () => {
      expect(resizedLowerPaneHeight(240, -50, 700)).assertEqual(290);
      expect(resizedLowerPaneHeight(240, -50, 700))
        .assertEqual(resizedLowerPaneHeight(240, -50, 700));
      expect(resizedLowerPaneHeight(240, 200, 700)).assertEqual(160);
      expect(resizedLowerPaneHeight(240, -500, 700)).assertEqual(520);
      expect(resizedLowerPaneHeight(240, -500, 300)).assertEqual(160);
      expect(resizedLowerPaneHeight(240, -500, 0)).assertEqual(600);
    });

    it('clampsHorizontalDividerResizeAndUsesBesideOnlyWhenWide', 0, () => {
      expect(resizedBesidePaneWidth(420, -80, 1200)).assertEqual(500);
      expect(resizedBesidePaneWidth(420, 500, 1200)).assertEqual(280);
      expect(resizedBesidePaneWidth(420, -800, 1000)).assertEqual(660);
      expect(resizedBesidePaneWidth(420, -800, 0)).assertEqual(800);
      expect(besidePaneLayout('beside', 1200, 700)).assertTrue();
      expect(besidePaneLayout('beside', 899, 700)).assertFalse();
      expect(besidePaneLayout('beside', 1200, 339)).assertFalse();
      expect(besidePaneLayout('below', 1200, 700)).assertFalse();
    });

    it('selectsOnePrimaryPaneForNarrowWidthOrCompactHeight', 0, () => {
      expect(narrowPrimaryLayout(720, 700)).assertTrue();
      expect(narrowPrimaryLayout(721, 339)).assertTrue();
      expect(narrowPrimaryLayout(721, 340)).assertFalse();
      expect(narrowPrimaryLayout(0, 0)).assertFalse();
      expect(narrowResultsVisible('results', true)).assertTrue();
      expect(narrowResultsVisible('results', false)).assertFalse();
      expect(narrowResultsVisible('editor', true)).assertFalse();
    });

    it('selectsStableToolbarLayoutsAtMeasuredBreakpoints', 0, () => {
      expect(sqlToolbarLayout(0)).assertEqual(SqlToolbarLayout.Compact);
      expect(sqlToolbarLayout(1101)).assertEqual(SqlToolbarLayout.Full);
      expect(sqlToolbarLayout(1100)).assertEqual(SqlToolbarLayout.Compact);
      expect(sqlToolbarLayout(721)).assertEqual(SqlToolbarLayout.Compact);
      expect(sqlToolbarLayout(720)).assertEqual(SqlToolbarLayout.Narrow);
      expect(sqlToolbarLayout(480)).assertEqual(SqlToolbarLayout.Narrow);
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