export const QUERY_HISTORY_VERSION: number = 1;
export const DEFAULT_HISTORY_MAX_AGE_MS: number = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_HISTORY_MAX_ENTRIES: number = 500;
export const DEFAULT_HISTORY_MAX_BYTES: number = 5 * 1024 * 1024;

const MAX_HISTORY_FILE_BYTES: number = 16 * 1024 * 1024;
const MAX_HISTORY_ENTRIES: number = 5000;
const MAX_SQL_CHARS: number = 4 * 1024 * 1024;
const MAX_TIMESTAMP_MS: number = 8640000000000000;
const MAX_ID_CHARS: number = 256;
const MAX_NAME_CHARS: number = 512;
const MAX_SCHEMA_CHARS: number = 4096;

export enum QueryHistoryOutcome {
  Succeeded = 'succeeded',
  Failed = 'failed',
  Cancelled = 'cancelled',
  TimedOut = 'timedOut',
  UnknownOutcome = 'unknownOutcome'
}

export class QueryHistoryEntry {
  id: string = '';
  runId: string = '';
  statementOrdinal: number = 0;
  timestampMs: number = 0;
  profileId: string = '';
  profileName: string = '';
  schema: string = '';
  sql: string = '';
  outcome: QueryHistoryOutcome = QueryHistoryOutcome.Failed;
  errorCode: number = 0;
  errorSqlState: string = '';
  executionTimeMs: number = 0;
  affectedRows: number = 0;
  loadedRowCount: number = 0;
}

export class QueryHistorySnapshot {
  version: number = QUERY_HISTORY_VERSION;
  entries: QueryHistoryEntry[] = [];
}

export class QueryHistoryLimits {
  maxAgeMs: number = DEFAULT_HISTORY_MAX_AGE_MS;
  maxEntries: number = DEFAULT_HISTORY_MAX_ENTRIES;
  maxBytes: number = DEFAULT_HISTORY_MAX_BYTES;
}

interface RawQueryHistorySnapshot {
  version: number;
  entries: QueryHistoryEntry[];
}

export function encodeQueryHistory(snapshot: QueryHistorySnapshot): string {
  return JSON.stringify(snapshot);
}

export function serializedQueryHistoryBytes(snapshot: QueryHistorySnapshot): number {
  return utf8Length(encodeQueryHistory(snapshot));
}

export function decodeQueryHistory(json: string): QueryHistorySnapshot {
  const encodedBytes = utf8Length(json);
  if (encodedBytes === 0 || encodedBytes > MAX_HISTORY_FILE_BYTES) {
    throw new Error('Invalid query history size.');
  }
  let raw: RawQueryHistorySnapshot;
  try {
    raw = JSON.parse(json) as RawQueryHistorySnapshot;
  } catch (error) {
    throw new Error('Invalid query history JSON.');
  }
  if (raw === null || raw.version !== QUERY_HISTORY_VERSION || !Array.isArray(raw.entries) ||
    raw.entries.length > MAX_HISTORY_ENTRIES) {
    throw new Error('Invalid query history manifest.');
  }
  const snapshot = new QueryHistorySnapshot();
  const ids = new Set<string>();
  for (const rawEntry of raw.entries) {
    const entry = copyValidatedEntry(rawEntry);
    if (ids.has(entry.id)) throw new Error('Duplicate query history id.');
    ids.add(entry.id);
    snapshot.entries.push(entry);
  }
  snapshot.entries.sort((left: QueryHistoryEntry, right: QueryHistoryEntry): number =>
    right.timestampMs - left.timestampMs);
  return snapshot;
}

export function appendQueryHistory(snapshot: QueryHistorySnapshot, entry: QueryHistoryEntry,
  limits: QueryHistoryLimits, nowMs: number): QueryHistorySnapshot {
  const entries: QueryHistoryEntry[] = [];
  entries.push(copyValidatedEntry(entry));
  for (const existing of snapshot.entries) {
    if (existing.id === entry.id) throw new Error('Duplicate query history id.');
    entries.push(existing);
  }
  return compactQueryHistory(entries, limits, nowMs);
}

export function compactQueryHistory(entries: QueryHistoryEntry[], limits: QueryHistoryLimits,
  nowMs: number): QueryHistorySnapshot {
  validateLimits(limits, nowMs);
  const cutoff = nowMs - limits.maxAgeMs;
  const retained: QueryHistoryEntry[] = [];
  const ids = new Set<string>();
  for (const rawEntry of entries) {
    const entry = copyValidatedEntry(rawEntry);
    if (ids.has(entry.id)) throw new Error('Duplicate query history id.');
    ids.add(entry.id);
    if (entry.timestampMs >= cutoff) retained.push(entry);
  }
  retained.sort((left: QueryHistoryEntry, right: QueryHistoryEntry): number =>
    right.timestampMs - left.timestampMs);
  while (retained.length > limits.maxEntries) retained.pop();

  const snapshot = new QueryHistorySnapshot();
  snapshot.entries = retained;
  while (snapshot.entries.length > 0 && serializedQueryHistoryBytes(snapshot) > limits.maxBytes) {
    snapshot.entries.pop();
  }
  return snapshot;
}

export function searchQueryHistory(entries: QueryHistoryEntry[], text: string): QueryHistoryEntry[] {
  const query = text.trim().toLowerCase();
  if (query.length === 0) return entries.slice();
  const matches: QueryHistoryEntry[] = [];
  for (const entry of entries) {
    if (entry.sql.toLowerCase().includes(query) || entry.profileName.toLowerCase().includes(query) ||
      entry.schema.toLowerCase().includes(query) || String(entry.outcome).toLowerCase().includes(query) ||
      entry.errorSqlState.toLowerCase().includes(query) ||
      (entry.errorCode !== 0 && String(entry.errorCode).includes(query))) {
      matches.push(entry);
    }
  }
  return matches;
}

function copyValidatedEntry(raw: QueryHistoryEntry): QueryHistoryEntry {
  if (raw === null || !validText(raw.id, MAX_ID_CHARS) || !validText(raw.runId, MAX_ID_CHARS) ||
    !nonNegativeInteger(raw.statementOrdinal) || !nonNegativeInteger(raw.timestampMs) ||
    raw.timestampMs > MAX_TIMESTAMP_MS ||
    !validText(raw.profileId, MAX_ID_CHARS) || !validText(raw.profileName, MAX_NAME_CHARS) ||
    !validText(raw.schema, MAX_SCHEMA_CHARS, true) || !validText(raw.sql, MAX_SQL_CHARS) ||
    !validOutcome(raw.outcome) || !nonNegativeInteger(raw.errorCode) ||
    !validText(raw.errorSqlState, 16, true) || !nonNegativeInteger(raw.executionTimeMs) ||
    !nonNegativeInteger(raw.affectedRows) || !nonNegativeInteger(raw.loadedRowCount)) {
    throw new Error('Invalid query history entry.');
  }
  const entry = new QueryHistoryEntry();
  entry.id = raw.id;
  entry.runId = raw.runId;
  entry.statementOrdinal = raw.statementOrdinal;
  entry.timestampMs = raw.timestampMs;
  entry.profileId = raw.profileId;
  entry.profileName = raw.profileName;
  entry.schema = raw.schema;
  entry.sql = raw.sql;
  entry.outcome = raw.outcome;
  entry.errorCode = raw.errorCode;
  entry.errorSqlState = raw.errorSqlState;
  entry.executionTimeMs = raw.executionTimeMs;
  entry.affectedRows = raw.affectedRows;
  entry.loadedRowCount = raw.loadedRowCount;
  return entry;
}

function validateLimits(limits: QueryHistoryLimits, nowMs: number): void {
  if (limits === null || !positiveInteger(limits.maxAgeMs) || !positiveInteger(limits.maxEntries) ||
    limits.maxEntries > MAX_HISTORY_ENTRIES || !positiveInteger(limits.maxBytes) ||
    limits.maxBytes > MAX_HISTORY_FILE_BYTES || !nonNegativeInteger(nowMs) ||
    nowMs > MAX_TIMESTAMP_MS) {
    throw new Error('Invalid query history limits.');
  }
}

function validOutcome(value: QueryHistoryOutcome): boolean {
  return value === QueryHistoryOutcome.Succeeded || value === QueryHistoryOutcome.Failed ||
    value === QueryHistoryOutcome.Cancelled || value === QueryHistoryOutcome.TimedOut ||
    value === QueryHistoryOutcome.UnknownOutcome;
}

function positiveInteger(value: number): boolean {
  return nonNegativeInteger(value) && value > 0;
}

function nonNegativeInteger(value: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validText(value: string, maxChars: number, emptyAllowed: boolean = false): boolean {
  return typeof value === 'string' && value.length <= maxChars && (emptyAllowed || value.length > 0);
}

function utf8Length(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x7f) {
      bytes++;
    } else if (codeUnit <= 0x7ff) {
      bytes += 2;
    } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}