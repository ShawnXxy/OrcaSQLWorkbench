import { DatabaseSessionStatus } from '@arkdb/mysql';
import { describe, it, expect } from '@ohos/hypium';
import { resolveProfileTransactions } from
  '../../../main/ets/features/sql-editor/services/ProfileTransactionResolver';

export default function profileTransactionResolverTest() {
  describe('ProfileTransactionResolver', () => {
    it('appliesPriorStatusesAndStopsAtTheFirstFailure', 0, async () => {
      const attempted: string[] = [];
      const applied: string[] = [];
      let rejected = false;

      try {
        await resolveProfileTransactions(['first', 'second', 'third'],
          (tabId: string): Promise<DatabaseSessionStatus> => {
            attempted.push(tabId);
            if (tabId === 'second') return Promise.reject(new Error('command failed'));
            const status = new DatabaseSessionStatus();
            status.autocommit = false;
            status.inTransaction = false;
            return Promise.resolve(status);
          },
          (tabId: string, status: DatabaseSessionStatus): void => {
            applied.push(tabId + ':' + String(status.inTransaction));
          });
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(attempted.join(',')).assertEqual('first,second');
      expect(applied.join(',')).assertEqual('first:false');
    });

    it('rejectsACommandThatStillReportsAnOpenTransaction', 0, async () => {
      let applied = false;
      let rejected = false;
      try {
        await resolveProfileTransactions(['query'],
          (tabId: string): Promise<DatabaseSessionStatus> => {
            const status = new DatabaseSessionStatus();
            status.inTransaction = true;
            return Promise.resolve(status);
          },
          (tabId: string, status: DatabaseSessionStatus): void => {
            applied = status.inTransaction;
          });
      } catch (error) {
        rejected = true;
      }
      expect(applied).assertTrue();
      expect(rejected).assertTrue();
    });
  });
}