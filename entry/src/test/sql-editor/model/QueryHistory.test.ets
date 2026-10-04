import { describe, it, expect } from '@ohos/hypium';
import { appendQueryHistory, compactQueryHistory, decodeQueryHistory, encodeQueryHistory,
  QueryHistoryEntry, QueryHistoryLimits, QueryHistoryOutcome, QueryHistorySnapshot,
  searchQueryHistory, serializedQueryHistoryBytes } from
  '../../../main/ets/features/sql-editor/model/QueryHistory';

const DAY_MS: number = 24 * 60 * 60 * 1000;

export default function queryHistoryTest() {
  describe('QueryHistory', () => {
    it('roundTripsAndCompactsByAge', 0, () => {
      const now = 40 * DAY_MS;
      const limits = limitsFor(30 * DAY_MS, 10, 1024 * 1024);
      const compacted = compactQueryHistory([
        entry('expired', now - 31 * DAY_MS, 'SELECT old'),
        entry('kept', now - 30 * DAY_MS, 'SELECT current')
      ], limits, now);
      const recovered = decodeQueryHistory(encodeQueryHistory(compacted));
      expect(recovered.entries.length).assertEqual(1);
      expect(recovered.entries[0].id).assertEqual('kept');
    });

    it('compactsOldestEntriesByCount', 0, () => {
      const limits = limitsFor(1000, 2, 1024 * 1024);
      const compacted = compactQueryHistory([
        entry('oldest', 1, 'SELECT 1'), entry('newest', 3, 'SELECT 3'),
        entry('middle', 2, 'SELECT 2')
      ], limits, 3);
      expect(compacted.entries.length).assertEqual(2);
      expect(compacted.entries[0].id).assertEqual('newest');
      expect(compacted.entries[1].id).assertEqual('middle');
    });

    it('compactsOldestEntriesBySerializedBytes', 0, () => {
      const newest = entry('newest', 3, 'SELECT newest');
      const middle = entry('middle', 2, 'SELECT middle');
      const expected = new QueryHistorySnapshot();
      expected.entries = [newest, middle];
      const limits = limitsFor(1000, 10, serializedQueryHistoryBytes(expected));
      const compacted = compactQueryHistory([
        entry('oldest', 1, 'SELECT oldest'), middle, newest
      ], limits, 3);
      expect(compacted.entries.length).assertEqual(2);
      expect(compacted.entries[0].id).assertEqual('newest');
      expect(serializedQueryHistoryBytes(compacted) <= limits.maxBytes).assertTrue();
    });

    it('countsUtf8BytesRatherThanUtf16Characters', 0, () => {
      const snapshot = new QueryHistorySnapshot();
      snapshot.entries.push(entry('unicode', 1, "SELECT '鲸鱼'"));
      expect(serializedQueryHistoryBytes(snapshot) > encodeQueryHistory(snapshot).length).assertTrue();
    });

    it('appendsNewestAndSearchesWithoutResultValues', 0, () => {
      const snapshot = new QueryHistorySnapshot();
      snapshot.entries.push(entry('first', 1, 'SELECT customer_id FROM orders'));
      const next = entry('second', 2, 'SHOW INDEX FROM orders');
      next.profileName = 'Production';
      next.schema = 'sales';
      next.errorCode = 1146;
      next.errorSqlState = '42S02';
      const appended = appendQueryHistory(snapshot, next, limitsFor(1000, 10, 1024 * 1024), 2);
      expect(appended.entries[0].id).assertEqual('second');
      expect(searchQueryHistory(appended.entries, 'production').length).assertEqual(1);
      expect(searchQueryHistory(appended.entries, 'customer_id').length).assertEqual(1);
      expect(searchQueryHistory(appended.entries, '42s02').length).assertEqual(1);
      expect(encodeQueryHistory(appended).includes('resultRows')).assertFalse();
      expect(encodeQueryHistory(appended).includes('parameterValues')).assertFalse();
    });

    it('searchesLocalizedOutcomesWithoutChangingStoredEntries', 0, () => {
      const outcomes: QueryHistoryOutcome[] = [
        QueryHistoryOutcome.Succeeded, QueryHistoryOutcome.Failed, QueryHistoryOutcome.Cancelled,
        QueryHistoryOutcome.TimedOut, QueryHistoryOutcome.UnknownOutcome
      ];
      const chinese: string[] = ['成功', '失败', '已取消', '已超时', '结果未知'];
      const english: string[] = ['Succeeded', 'Failed', 'Cancelled', 'Timed out', 'Outcome unknown'];
      const chineseLabels = new Map<QueryHistoryOutcome, string>();
      const englishLabels = new Map<QueryHistoryOutcome, string>();
      const snapshot = new QueryHistorySnapshot();
      for (let index = 0; index < outcomes.length; index++) {
        const value = entry('entry-' + index, index + 1, 'SELECT 1');
        value.outcome = outcomes[index];
        snapshot.entries.push(value);
        chineseLabels.set(outcomes[index], chinese[index]);
        englishLabels.set(outcomes[index], english[index]);
      }
      const before = encodeQueryHistory(snapshot);
      for (let index = 0; index < outcomes.length; index++) {
        const localized = searchQueryHistory(snapshot.entries, ' ' + chinese[index] + ' ', chineseLabels);
        expect(localized.length).assertEqual(1);
        expect(localized[0].outcome).assertEqual(outcomes[index]);
        expect(searchQueryHistory(snapshot.entries, english[index].toUpperCase(), englishLabels).length)
          .assertEqual(1);
        expect(searchQueryHistory(snapshot.entries, String(outcomes[index]), chineseLabels).length)
          .assertEqual(1);
      }
      expect(searchQueryHistory(snapshot.entries, 'select 1', chineseLabels).length).assertEqual(5);
      expect(searchQueryHistory(snapshot.entries, 'profile', chineseLabels).length).assertEqual(5);
      expect(searchQueryHistory(snapshot.entries, '', chineseLabels).length).assertEqual(5);
      expect(searchQueryHistory(snapshot.entries, 'unmatched', chineseLabels).length).assertEqual(0);
      expect(encodeQueryHistory(snapshot)).assertEqual(before);
      expect(decodeQueryHistory(before).entries.length).assertEqual(5);
    });

    it('rejectsUnknownOutcomesAndDuplicateIds', 0, () => {
      expectRejected('{"version":1,"entries":[{"id":"entry","runId":"run",' +
        '"statementOrdinal":0,"timestampMs":1,"profileId":"profile","profileName":"Profile",' +
        '"schema":"","sql":"SELECT 1","outcome":"running","errorCode":0,' +
        '"errorSqlState":"","executionTimeMs":0,"affectedRows":0,"loadedRowCount":0}]}');
      const duplicate = new QueryHistorySnapshot();
      duplicate.entries = [entry('same', 2, 'SELECT 2'), entry('same', 1, 'SELECT 1')];
      expectRejected(encodeQueryHistory(duplicate));
    });
  });
}

function entry(id: string, timestampMs: number, sql: string): QueryHistoryEntry {
  const value = new QueryHistoryEntry();
  value.id = id;
  value.runId = 'run-' + id;
  value.timestampMs = timestampMs;
  value.profileId = 'profile';
  value.profileName = 'Profile';
  value.sql = sql;
  value.outcome = QueryHistoryOutcome.Succeeded;
  return value;
}

function limitsFor(maxAgeMs: number, maxEntries: number, maxBytes: number): QueryHistoryLimits {
  const limits = new QueryHistoryLimits();
  limits.maxAgeMs = maxAgeMs;
  limits.maxEntries = maxEntries;
  limits.maxBytes = maxBytes;
  return limits;
}

function expectRejected(json: string): void {
  let rejected = false;
  try {
    decodeQueryHistory(json);
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}