import { DEFAULT_HISTORY_MAX_AGE_MS, DEFAULT_HISTORY_MAX_BYTES,
  DEFAULT_HISTORY_MAX_ENTRIES, QueryHistoryLimits } from './QueryHistory';

export const SQL_EDITOR_SETTINGS_VERSION: number = 8;
export const EDITOR_THEME_VALUES: string[] = ['system', 'light', 'dark'];

const DAY_MS: number = 24 * 60 * 60 * 1000;
const MIB: number = 1024 * 1024;
const MIN_LOWER_PANE_HEIGHT: number = 160;
const MAX_LOWER_PANE_HEIGHT: number = 600;
const MIN_EDITOR_HEIGHT: number = 160;
const DIVIDER_HEIGHT: number = 20;
const MIN_BESIDE_PANE_WIDTH: number = 280;
const MAX_BESIDE_PANE_WIDTH: number = 800;
const MIN_EDITOR_WIDTH: number = 320;
const BESIDE_DIVIDER_WIDTH: number = 20;

export enum SqlToolbarLayout {
  Full = 'full',
  Compact = 'compact',
  Narrow = 'narrow'
}

export class SqlEditorSettings {
  version: number = SQL_EDITOR_SETTINGS_VERSION;
  historyEnabled: boolean = true;
  historyMaxAgeDays: number = DEFAULT_HISTORY_MAX_AGE_MS / DAY_MS;
  historyMaxEntries: number = DEFAULT_HISTORY_MAX_ENTRIES;
  historyMaxBytesMiB: number = DEFAULT_HISTORY_MAX_BYTES / MIB;
  keywordCase: string = 'upper';
  lowerPaneMode: string = 'normal';
  lowerPaneHeight: number = 240;
  narrowPrimaryPane: string = 'editor';
  editorTheme: string = 'system';
  tabKeyBehavior: string = 'indent';
  /**
   * Retired: the read-only editor toggle was removed. The field is kept because the
   * decoder requires it, so dropping it would reject every stored payload and reset all
   * other editor settings. It is always persisted as false and never applied.
   */
  readOnly: boolean = false;
  paneOrientation: string = 'beside';
  besidePaneWidth: number = 420;
}

export function encodeSqlEditorSettings(settings: SqlEditorSettings): string {
  return JSON.stringify(validatedSettings(settings));
}

export function decodeSqlEditorSettings(json: string): SqlEditorSettings {
  let raw: SqlEditorSettings;
  try {
    raw = JSON.parse(json) as SqlEditorSettings;
  } catch (error) {
    throw new Error('Invalid SQL editor settings JSON.');
  }
  if (raw.version === 1) return migrateVersionOne(raw);
  if (raw.version === 2) return migrateVersionTwo(raw);
  if (raw.version === 3) return migrateVersionThree(raw);
  if (raw.version === 4) return migrateVersionFour(raw);
  if (raw.version === 5) return migrateVersionFive(raw);
  if (raw.version === 6) return migrateVersionSix(raw);
  if (raw.version === 7) return validatedSettings(raw, 7);
  return validatedSettings(raw);
}

export function historyLimitsFromSettings(settings: SqlEditorSettings): QueryHistoryLimits {
  const valid = validatedSettings(settings);
  const limits = new QueryHistoryLimits();
  limits.maxAgeMs = valid.historyMaxAgeDays * DAY_MS;
  limits.maxEntries = valid.historyMaxEntries;
  limits.maxBytes = valid.historyMaxBytesMiB * MIB;
  return limits;
}

export function historyAgeOptionIndex(value: number): number {
  if (value === 7) return 0;
  if (value === 90) return 2;
  if (value === 365) return 3;
  return 1;
}

export function historyEntryOptionIndex(value: number): number {
  if (value === 100) return 0;
  if (value === 1000) return 2;
  if (value === 5000) return 3;
  return 1;
}

export function historySizeOptionIndex(value: number): number {
  if (value === 1) return 0;
  if (value === 10) return 2;
  if (value === 16) return 3;
  return 1;
}

export function keywordCaseOptionIndex(value: string): number {
  return value === 'lower' ? 1 : 0;
}

export function editorThemeOptionIndex(value: string): number {
  const index = EDITOR_THEME_VALUES.indexOf(value);
  if (index < 0) throw new Error('Invalid editor theme.');
  return index;
}

export function nextLowerPaneMode(mode: string, action: string): string {
  if (!validLowerPaneMode(mode) || (action !== 'collapse' && action !== 'maximize')) {
    throw new Error('Invalid lower pane transition.');
  }
  if (action === 'collapse') return mode === 'collapsed' ? 'normal' : 'collapsed';
  return mode === 'maximized' ? 'normal' : 'maximized';
}

export function lowerPaneIsMaximized(mode: string, hasContent: boolean): boolean {
  return hasContent && mode === 'maximized';
}

export function resizedLowerPaneHeight(startHeight: number, offsetY: number,
  availableHeight: number): number {
  if (!Number.isFinite(startHeight) || !Number.isFinite(offsetY) ||
    !Number.isFinite(availableHeight) || availableHeight < 0) {
    throw new Error('Invalid lower pane resize.');
  }
  let maximum = MAX_LOWER_PANE_HEIGHT;
  if (availableHeight > 0) {
    maximum = Math.max(MIN_LOWER_PANE_HEIGHT,
      Math.min(MAX_LOWER_PANE_HEIGHT, Math.floor(availableHeight) - MIN_EDITOR_HEIGHT - DIVIDER_HEIGHT));
  }
  return Math.round(Math.max(MIN_LOWER_PANE_HEIGHT,
    Math.min(maximum, startHeight - offsetY)));
}

export function narrowPrimaryLayout(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    throw new Error('Invalid workspace body geometry.');
  }
  return (width > 0 && width <= 720) || (height > 0 && height < 340);
}

export function sqlToolbarLayout(width: number): SqlToolbarLayout {
  if (!Number.isFinite(width) || width < 0) throw new Error('Invalid toolbar width.');
  if (width > 1100) return SqlToolbarLayout.Full;
  if (width > 0 && width <= 720) return SqlToolbarLayout.Narrow;
  return SqlToolbarLayout.Compact;
}

export function narrowResultsVisible(primaryPane: string, hasContent: boolean): boolean {
  if (!validNarrowPrimaryPane(primaryPane)) throw new Error('Invalid narrow primary pane.');
  return hasContent && primaryPane === 'results';
}

function validatedSettings(raw: SqlEditorSettings,
  expectedVersion: number = SQL_EDITOR_SETTINGS_VERSION): SqlEditorSettings {
  if (raw === null || raw.version !== expectedVersion ||
    !validHistorySettings(raw) || !validKeywordCase(raw.keywordCase) ||
    !validLowerPaneMode(raw.lowerPaneMode) || !validLowerPaneHeight(raw.lowerPaneHeight) ||
    !validNarrowPrimaryPane(raw.narrowPrimaryPane) || !validEditorTheme(raw.editorTheme) ||
    (expectedVersion === 7 && !validLegacyEditorTheme(raw.editorTheme)) ||
    !validTabKeyBehavior(raw.tabKeyBehavior) || typeof raw.readOnly !== 'boolean' ||
    !validPaneOrientation(raw.paneOrientation) || !validBesidePaneWidth(raw.besidePaneWidth)) {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, raw.lowerPaneMode, raw.lowerPaneHeight,
    raw.narrowPrimaryPane, raw.editorTheme, raw.tabKeyBehavior, false,
    raw.paneOrientation, raw.besidePaneWidth);
}

function migrateVersionOne(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw)) throw new Error('Invalid SQL editor settings.');
  return copySettings(raw, 'upper', 'normal', 240, 'editor', 'system', 'indent', false,
    'below', 420);
}

function migrateVersionTwo(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw) || !validKeywordCase(raw.keywordCase)) {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, 'normal', 240, 'editor', 'system', 'indent', false,
    'below', 420);
}

function migrateVersionThree(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw) || !validKeywordCase(raw.keywordCase) ||
    !validLowerPaneMode(raw.lowerPaneMode)) {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, raw.lowerPaneMode, 240, 'editor',
    'system', 'indent', false, 'below', 420);
}

function migrateVersionFour(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw) || !validKeywordCase(raw.keywordCase) ||
    !validLowerPaneMode(raw.lowerPaneMode) || !validLowerPaneHeight(raw.lowerPaneHeight)) {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, raw.lowerPaneMode, raw.lowerPaneHeight, 'editor',
    'system', 'indent', false, 'below', 420);
}

function migrateVersionFive(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw) || !validKeywordCase(raw.keywordCase) ||
    !validLowerPaneMode(raw.lowerPaneMode) || !validLowerPaneHeight(raw.lowerPaneHeight) ||
    !validNarrowPrimaryPane(raw.narrowPrimaryPane)) {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, raw.lowerPaneMode, raw.lowerPaneHeight,
    raw.narrowPrimaryPane, 'system', 'indent', false, 'below', 420);
}

function migrateVersionSix(raw: SqlEditorSettings): SqlEditorSettings {
  if (!validHistorySettings(raw) || !validKeywordCase(raw.keywordCase) ||
    !validLowerPaneMode(raw.lowerPaneMode) || !validLowerPaneHeight(raw.lowerPaneHeight) ||
    !validNarrowPrimaryPane(raw.narrowPrimaryPane) || !validLegacyEditorTheme(raw.editorTheme) ||
    !validTabKeyBehavior(raw.tabKeyBehavior) || typeof raw.readOnly !== 'boolean') {
    throw new Error('Invalid SQL editor settings.');
  }
  return copySettings(raw, raw.keywordCase, raw.lowerPaneMode, raw.lowerPaneHeight,
    raw.narrowPrimaryPane, raw.editorTheme, raw.tabKeyBehavior, false, 'below', 420);
}

function copySettings(raw: SqlEditorSettings, keywordCase: string,
  lowerPaneMode: string, lowerPaneHeight: number, narrowPrimaryPane: string,
  editorTheme: string, tabKeyBehavior: string, readOnly: boolean,
  paneOrientation: string, besidePaneWidth: number): SqlEditorSettings {
  const settings = new SqlEditorSettings();
  settings.historyEnabled = raw.historyEnabled;
  settings.historyMaxAgeDays = raw.historyMaxAgeDays;
  settings.historyMaxEntries = raw.historyMaxEntries;
  settings.historyMaxBytesMiB = raw.historyMaxBytesMiB;
  settings.keywordCase = keywordCase;
  settings.lowerPaneMode = lowerPaneMode;
  settings.lowerPaneHeight = lowerPaneHeight;
  settings.narrowPrimaryPane = narrowPrimaryPane;
  settings.editorTheme = editorTheme;
  settings.tabKeyBehavior = tabKeyBehavior;
  settings.readOnly = readOnly;
  settings.paneOrientation = paneOrientation;
  settings.besidePaneWidth = besidePaneWidth;
  return settings;
}

function validHistorySettings(raw: SqlEditorSettings): boolean {
  return raw !== null && typeof raw.historyEnabled === 'boolean' &&
    supportedAgeDays(raw.historyMaxAgeDays) && supportedEntryCount(raw.historyMaxEntries) &&
    supportedSizeMiB(raw.historyMaxBytesMiB);
}

function supportedAgeDays(value: number): boolean {
  return value === 7 || value === 30 || value === 90 || value === 365;
}

function supportedEntryCount(value: number): boolean {
  return value === 100 || value === 500 || value === 1000 || value === 5000;
}

function supportedSizeMiB(value: number): boolean {
  return value === 1 || value === 5 || value === 10 || value === 16;
}

function validKeywordCase(value: string): boolean {
  return value === 'upper' || value === 'lower';
}

function validLowerPaneMode(value: string): boolean {
  return value === 'normal' || value === 'collapsed' || value === 'maximized';
}

function validLowerPaneHeight(value: number): boolean {
  return Number.isSafeInteger(value) && value >= MIN_LOWER_PANE_HEIGHT &&
    value <= MAX_LOWER_PANE_HEIGHT;
}

function validNarrowPrimaryPane(value: string): boolean {
  return value === 'editor' || value === 'results';
}

function validEditorTheme(value: string): boolean {
  return EDITOR_THEME_VALUES.indexOf(value) >= 0;
}

function validLegacyEditorTheme(value: string): boolean {
  return value === 'light' || value === 'dark';
}

function validTabKeyBehavior(value: string): boolean {
  return value === 'indent' || value === 'focus';
}

export function besidePaneLayout(orientation: string, width: number, height: number): boolean {
  if (!validPaneOrientation(orientation) || !Number.isFinite(width) || !Number.isFinite(height) ||
    width < 0 || height < 0) {
    throw new Error('Invalid beside pane geometry.');
  }
  return orientation === 'beside' && width >= 900 && height >= 340;
}

export function resizedBesidePaneWidth(startWidth: number, offsetX: number,
  availableWidth: number): number {
  if (!Number.isFinite(startWidth) || !Number.isFinite(offsetX) ||
    !Number.isFinite(availableWidth) || availableWidth < 0) {
    throw new Error('Invalid beside pane resize.');
  }
  let maximum = MAX_BESIDE_PANE_WIDTH;
  if (availableWidth > 0) {
    maximum = Math.max(MIN_BESIDE_PANE_WIDTH,
      Math.min(MAX_BESIDE_PANE_WIDTH,
        Math.floor(availableWidth) - MIN_EDITOR_WIDTH - BESIDE_DIVIDER_WIDTH));
  }
  return Math.round(Math.max(MIN_BESIDE_PANE_WIDTH,
    Math.min(maximum, startWidth - offsetX)));
}

function validPaneOrientation(value: string): boolean {
  return value === 'below' || value === 'beside';
}

function validBesidePaneWidth(value: number): boolean {
  return Number.isSafeInteger(value) && value >= MIN_BESIDE_PANE_WIDTH &&
    value <= MAX_BESIDE_PANE_WIDTH;
}