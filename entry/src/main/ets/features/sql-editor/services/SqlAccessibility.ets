import { AppLogTag } from '../../../infrastructure/logging/AppLogTag';
import { accessibility } from '@kit.AccessibilityKit';
import { common } from '@kit.AbilityKit';
import { Logger } from '@arkdb/mysql';

export enum SqlAnnouncementKind {
  Started = 'started',
  Completed = 'completed',
  CompletedWithErrors = 'completedWithErrors',
  Failed = 'failed',
  UnknownOutcome = 'unknownOutcome',
  WorkerDisconnected = 'workerDisconnected',
  Cancelled = 'cancelled',
  TimedOut = 'timedOut',
  RowLimitTruncated = 'rowLimitTruncated',
  ByteLimitTruncated = 'byteLimitTruncated',
  TransactionOpened = 'transactionOpened',
  TransactionClosed = 'transactionClosed'
}

export interface SqlAccessibilityEventPayload {
  type: accessibility.EventType;
  bundleName: string;
  triggerAction: accessibility.Action;
  componentType: string;
  textAnnouncedForAccessibility: string;
  description: string;
  contents: string[];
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
  if (kind === SqlAnnouncementKind.WorkerDisconnected) {
    return 'Query stopped because the database engine disconnected';
  }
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

export function createSqlAccessibilityEventPayload(bundleName: string,
  message: string): SqlAccessibilityEventPayload {
  return {
    type: 'announceForAccessibility',
    bundleName: bundleName,
    triggerAction: 'common',
    componentType: 'text',
    textAnnouncedForAccessibility: message,
    description: message,
    contents: [message]
  };
}

export function createSqlAccessibilityEvent(bundleName: string,
  message: string): accessibility.EventInfo {
  return new accessibility.EventInfo(createSqlAccessibilityEventPayload(bundleName, message));
}

export function announceSqlAccessibility(context: common.Context,
  kind: SqlAnnouncementKind, count: number = 0): void {
  try {
    const message = sqlAccessibilityMessage(kind, count);
    const event = createSqlAccessibilityEvent(context.applicationInfo.name, message);
    accessibility.sendAccessibilityEvent(event).catch((error: Object): void => {
      Logger.w(AppLogTag.App, 'accessibility announcement failed error=' + Logger.errorToken(error));
    });
  } catch (error) {
    Logger.w(AppLogTag.App, 'accessibility announcement setup failed error=' +
      Logger.errorToken(error as Object));
  }
}