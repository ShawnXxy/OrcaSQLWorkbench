import { ArkDbError } from '@arkdb/mysql';
import { StatementCancellationFlight } from './StatementCancellationFlight';

export enum StatementInterruptKind {
  None = 'none',
  User = 'user',
  Timeout = 'timeout',
  Truncation = 'truncation',
  Force = 'force'
}

export enum StatementInterruptSettlement {
  None = 'none',
  Pending = 'pending',
  Dispatched = 'dispatched',
  Accepted = 'accepted',
  Refused = 'refused',
  NotDispatched = 'notDispatched',
  CompletionWon = 'completionWon',
  Unknown = 'unknown'
}

export class ActiveStatementRecord {
  requestId: number;
  profileId: string;
  sessionId: string;
  runId: string;
  statementId: string;
  executionFinished: boolean = false;
  interruptKind: StatementInterruptKind = StatementInterruptKind.None;
  interruptSettlement: StatementInterruptSettlement = StatementInterruptSettlement.None;
  dispatchedInterruptKind: StatementInterruptKind = StatementInterruptKind.None;
  cancellation: StatementCancellationFlight = new StatementCancellationFlight();
  cancellationFailure: ArkDbError | null = null;

  constructor(requestId: number, profileId: string, sessionId: string, runId: string, statementId: string) {
    this.requestId = requestId;
    this.profileId = profileId;
    this.sessionId = sessionId;
    this.runId = runId;
    this.statementId = statementId;
  }
}

export class ActiveStatementRegistry {
  private records: Map<string, ActiveStatementRecord> = new Map();

  get size(): number {
    return this.records.size;
  }

  register(requestId: number, profileId: string, sessionId: string, runId: string,
    statementId: string): ActiveStatementRecord {
    if (!Number.isSafeInteger(requestId) || requestId < 1 || profileId.length === 0 ||
      sessionId.length === 0 || runId.length === 0 || statementId.length === 0 || this.records.has(statementId)) {
      throw new Error('A unique active statement identity is required.');
    }
    const record = new ActiveStatementRecord(requestId, profileId, sessionId, runId, statementId);
    this.records.set(statementId, record);
    return record;
  }

  get(statementId: string): ActiveStatementRecord | null {
    const record = this.records.get(statementId);
    return record !== undefined ? record : null;
  }

  requestUser(statementId: string, profileId: string,
    sessionId: string): ActiveStatementRecord | null {
    return this.request(statementId, profileId, sessionId, StatementInterruptKind.User);
  }

  requestTimeout(record: ActiveStatementRecord): ActiveStatementRecord | null {
    if (this.get(record.statementId) !== record || record.executionFinished ||
      (record.interruptKind !== StatementInterruptKind.None &&
      record.interruptKind !== StatementInterruptKind.Truncation)) return null;
    return this.beginInterrupt(record, StatementInterruptKind.Timeout);
  }

  requestTruncation(record: ActiveStatementRecord): ActiveStatementRecord | null {
    if (this.get(record.statementId) !== record || record.executionFinished ||
      record.interruptKind !== StatementInterruptKind.None) return null;
    record.interruptKind = StatementInterruptKind.Truncation;
    record.interruptSettlement = StatementInterruptSettlement.Pending;
    return record;
  }

  forceAndRemove(profileId: string, sessionId: string, statementId: string = ''): ActiveStatementRecord[] {
    const marked: ActiveStatementRecord[] = [];
    this.records.forEach((record: ActiveStatementRecord): void => {
      if (record.profileId === profileId && record.sessionId === sessionId &&
        (statementId.length === 0 || record.statementId === statementId)) {
        record.interruptKind = StatementInterruptKind.Force;
        record.interruptSettlement = StatementInterruptSettlement.Unknown;
        marked.push(record);
        this.records.delete(record.statementId);
      }
    });
    return marked;
  }

  clearInterrupt(record: ActiveStatementRecord, expected: StatementInterruptKind): boolean {
    if (this.get(record.statementId) !== record || record.interruptKind !== expected) return false;
    record.interruptKind = StatementInterruptKind.None;
    return true;
  }

  complete(record: ActiveStatementRecord): ActiveStatementRecord | null {
    record.executionFinished = true;
    if (this.get(record.statementId) !== record) return null;
    this.records.delete(record.statementId);
    return record;
  }

  private request(statementId: string, profileId: string, sessionId: string,
    kind: StatementInterruptKind): ActiveStatementRecord | null {
    const record = this.get(statementId);
    if (record === null || record.executionFinished ||
      record.profileId !== profileId || record.sessionId !== sessionId ||
      (record.interruptKind !== StatementInterruptKind.None &&
        record.interruptKind !== StatementInterruptKind.Truncation)) {
      return null;
    }
    return this.beginInterrupt(record, kind);
  }

  private beginInterrupt(record: ActiveStatementRecord,
    kind: StatementInterruptKind): ActiveStatementRecord {
    const sharedTruncation = record.interruptKind === StatementInterruptKind.Truncation &&
      (record.interruptSettlement === StatementInterruptSettlement.Dispatched ||
        record.interruptSettlement === StatementInterruptSettlement.Accepted);
    record.interruptKind = kind;
    if (!sharedTruncation) record.interruptSettlement = StatementInterruptSettlement.Pending;
    return record;
  }
}