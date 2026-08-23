import { describe, expect, it } from '@ohos/hypium';
import { createSqlAccessibilityEventPayload, SqlAnnouncementKind, sqlAccessibilityMessage } from
  '../../../main/ets/features/sql-editor/services/SqlAccessibility';

export default function sqlAccessibilityTest() {
  describe('SQL accessibility announcements', () => {
    it('describesExecutionOutcomesWithoutSqlOrErrorText', 0, () => {
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.Started)).assertEqual('Query started');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.Completed, 1))
        .assertEqual('Query completed. 1 row loaded');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.Completed, 12))
        .assertEqual('Query completed. 12 rows loaded');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.CompletedWithErrors, 2))
        .assertEqual('Script completed with 2 failed statements');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.Failed)).assertEqual('Query failed');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.UnknownOutcome))
        .assertEqual('Query outcome unknown');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.WorkerDisconnected))
        .assertEqual('Query stopped because the database engine disconnected');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.Cancelled)).assertEqual('Query cancelled');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.TimedOut)).assertEqual('Query timed out');
    });

    it('describesTruncationAndTransactionTransitions', 0, () => {
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.RowLimitTruncated))
        .assertEqual('Result truncated at the selected row limit');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.ByteLimitTruncated))
        .assertEqual('Result truncated at the result size limit');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.TransactionOpened))
        .assertEqual('Transaction opened');
      expect(sqlAccessibilityMessage(SqlAnnouncementKind.TransactionClosed))
        .assertEqual('Transaction closed');
    });

    it('createsCompleteAnnouncementPayload', 0, () => {
      const payload = createSqlAccessibilityEventPayload('dev.orcas.orcasql', 'Query started');
      expect(payload.type).assertEqual('announceForAccessibility');
      expect(payload.bundleName).assertEqual('dev.orcas.orcasql');
      expect(payload.triggerAction).assertEqual('common');
      expect(payload.componentType).assertEqual('text');
      expect(payload.textAnnouncedForAccessibility).assertEqual('Query started');
      expect(payload.description).assertEqual('Query started');
      expect(payload.contents[0]).assertEqual('Query started');
    });
  });
}