import { DatabaseSessionStatus } from '@arkdb/mysql';

export async function resolveProfileTransactions(tabIds: string[],
  command: (tabId: string) => Promise<DatabaseSessionStatus>,
  applyStatus: (tabId: string, status: DatabaseSessionStatus) => void): Promise<void> {
  for (const tabId of tabIds) {
    const status = await command(tabId);
    applyStatus(tabId, status);
    if (status.inTransaction) throw new Error('The transaction is still open.');
  }
}