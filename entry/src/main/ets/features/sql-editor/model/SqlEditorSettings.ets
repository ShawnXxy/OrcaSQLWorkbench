import { DEFAULT_HISTORY_MAX_AGE_MS, DEFAULT_HISTORY_MAX_BYTES,
  DEFAULT_HISTORY_MAX_ENTRIES, QueryHistoryLimits } from './QueryHistory';

export const SQL_EDITOR_SETTINGS_VERSION: number = 1;

const DAY_MS: number = 24 * 60 * 60 * 1000;
const MIB: number = 1024 * 1024;
export class SqlEditorSettings {
  version: number = SQL_EDITOR_SETTINGS_VERSION;
  historyEnabled: boolean = true;
  historyMaxAgeDays: number = DEFAULT_HISTORY_MAX_AGE_MS / DAY_MS;
  historyMaxEntries: number = DEFAULT_HISTORY_MAX_ENTRIES;
  historyMaxBytesMiB: number = DEFAULT_HISTORY_MAX_BYTES / MIB;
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

function validatedSettings(raw: SqlEditorSettings): SqlEditorSettings {
  if (raw === null || raw.version !== SQL_EDITOR_SETTINGS_VERSION ||
    typeof raw.historyEnabled !== 'boolean' ||
    !supportedAgeDays(raw.historyMaxAgeDays) ||
    !supportedEntryCount(raw.historyMaxEntries) ||
    !supportedSizeMiB(raw.historyMaxBytesMiB)) {
    throw new Error('Invalid SQL editor settings.');
  }
  const settings = new SqlEditorSettings();
  settings.historyEnabled = raw.historyEnabled;
  settings.historyMaxAgeDays = raw.historyMaxAgeDays;
  settings.historyMaxEntries = raw.historyMaxEntries;
  settings.historyMaxBytesMiB = raw.historyMaxBytesMiB;
  return settings;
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