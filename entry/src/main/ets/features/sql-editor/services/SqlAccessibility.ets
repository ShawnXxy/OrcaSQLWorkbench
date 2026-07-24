import { accessibility } from '@kit.AccessibilityKit';
import { common } from '@kit.AbilityKit';

export enum SqlAnnouncementKind {
  Started = 'started',
  Completed = 'completed',
  CompletedWithErrors = 'completedWithErrors',
  Failed = 'failed',
  UnknownOutcome = 'unknownOutcome',
  Cancelled = 'cancelled',
  TimedOut = 'timedOut',
  RowLimitTruncated = 'rowLimitTruncated',
  ByteLimitTruncated = 'byteLimitTruncated',
  TransactionOpened = 'transactionOpened',
  TransactionClosed = 'transactionClosed'
}

export function sqlAccessibilityMessage(kind: SqlAnnouncementKind, count: number = 0): string {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid announcement count.');
  if (kind === SqlAnnouncementKind.Started) return 'Query started';
  if (kind === SqlAnnouncementKind.Completed) {
    return 'Query completed. ' + count + ' row' + (count === 1 ? '' : 's') + ' loaded';
  }
  if (kind === SqlAnnouncementKind.CompletedWithErrors) {
    return 'Script completed with ' + count + ' failed statement' + (count === 1 ? '' : 's');
  }
  if (kind === SqlAnnouncementKind.UnknownOutcome) return 'Query outcome unknown';
  if (kind === SqlAnnouncementKind.Cancelled) return 'Query cancelled';
  if (kind === SqlAnnouncementKind.TimedOut) return 'Query timed out';
  if (kind === SqlAnnouncementKind.RowLimitTruncated) {
    return 'Result truncated at the selected row limit';
  }
  if (kind === SqlAnnouncementKind.ByteLimitTruncated) {
    return 'Result truncated at the result size limit';
  }
  if (kind === SqlAnnouncementKind.TransactionOpened) return 'Transaction opened';
  if (kind === SqlAnnouncementKind.TransactionClosed) return 'Transaction closed';
  return 'Query failed';
}

export function announceSqlAccessibility(context: common.Context,
  kind: SqlAnnouncementKind, count: number = 0): void {
  try {
    const message = sqlAccessibilityMessage(kind, count);
    const event = new accessibility.EventInfo('announceForAccessibility',
      context.applicationInfo.name, 'common');
    event.description = message;
    event.contents = [message];
    accessibility.sendAccessibilityEvent(event).catch((error: Object): void => {});
  } catch (error) {
  }
}