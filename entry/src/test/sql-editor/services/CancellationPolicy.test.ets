import { describe, it, expect } from '@ohos/hypium';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { beginStatementCancellation, recoverFailedStatementCancellation,
  requestStatementCancellation, StatementCancellationOutcome } from
  '../../../main/ets/features/sql-editor/services/CancellationPolicy';
import { ExecutionAdvanceKind } from
  '../../../main/ets/features/sql-editor/services/SqlExecutionCoordinator';
import { WorkspaceExecutionContext } from
  '../../../main/ets/features/sql-editor/services/WorkspaceExecutionRegistry';

export default function cancellationPolicyTest() {
  describe('CancellationPolicy', () => {
    it('restoresCoordinatorAfterUserCancellationPromiseRejects', 0, async () => {
      const context = executionContext();
      const statementId = context.coordinator.activeStatementId;
      let rejected = false;

      try {
        await requestStatementCancellation(context, statementId,
          (): Promise<void> => Promise.reject(new Error('cancel failed')));
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(context.cancelling).assertFalse();
      expect(context.timeoutStopRequested).assertFalse();
      const next = context.coordinator.completeSuccess(statementId);
      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statement.sql).assertEqual('SELECT 2');
    });

    it('restoresCoordinatorAndTimeoutIntentAfterTimeoutCancellationFails', 0, () => {
      const context = executionContext();
      const statementId = context.coordinator.activeStatementId;
      expect(beginStatementCancellation(context, statementId, true)).assertTrue();
      expect(context.cancelling).assertTrue();
      expect(context.timeoutStopRequested).assertTrue();

      expect(recoverFailedStatementCancellation(context, statementId, true)).assertTrue();

      expect(context.cancelling).assertFalse();
      expect(context.timeoutStopRequested).assertFalse();
      const next = context.coordinator.completeSuccess(statementId);
      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statement.sql).assertEqual('SELECT 2');
    });

    it('ignoresLateCancellationRejectionAfterCompletionWins', 0, async () => {
      const context = executionContext();
      const statementId = context.coordinator.activeStatementId;
      let rejectCancellation: (error: Object) => void = (error: Object): void => {};
      const deferred = new Promise<void>((resolve: () => void,
        reject: (error: Object) => void): void => {
        rejectCancellation = reject;
      });
      const request = requestStatementCancellation(context, statementId,
        (): Promise<void> => deferred);
      expect(context.coordinator.completeSuccess(statementId).kind)
        .assertEqual(ExecutionAdvanceKind.Stopped);

      rejectCancellation(new Error('late cancel failure'));
      const outcome = await request;

      expect(outcome).assertEqual(StatementCancellationOutcome.CompletionWon);
      expect(context.cancelling).assertFalse();
      expect(context.coordinator.isActive).assertFalse();
    });

    it('keepsANewerStatementsCancellationStateWhenAnOldRequestRejects', 0, async () => {
      const context = executionContext();
      const previous = context.coordinator.activeStatementId;
      let rejectCancellation: (error: Object) => void = (error: Object): void => {};
      const deferred = new Promise<void>((resolve: () => void,
        reject: (error: Object) => void): void => { rejectCancellation = reject; });
      const request = requestStatementCancellation(context, previous, (): Promise<void> => deferred);
      context.coordinator.completeSuccess(previous);
      const next = context.coordinator.start([statement(0, 'SELECT 3')]);
      expect(beginStatementCancellation(context, next.statementId, true)).assertTrue();

      rejectCancellation(new Error('old cancellation failed'));
      const outcome = await request;

      expect(outcome).assertEqual(StatementCancellationOutcome.CompletionWon);
      expect(context.cancelling).assertTrue();
      expect(context.timeoutStopRequested).assertTrue();
      expect(context.coordinator.activeStatementId).assertEqual(next.statementId);
    });
  });
}

function executionContext(): WorkspaceExecutionContext {
  const ids = new TestIds(['run', 'statement-1', 'statement-2', 'next-run', 'statement-3']);
  const context = new WorkspaceExecutionContext('tab', 'profile',
    (): string => ids.next(), (): number => 10);
  context.coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')]);
  return context;
}

class TestIds {
  private values: string[];
  private index: number = 0;

  constructor(values: string[]) {
    this.values = values;
  }

  next(): string {
    const value = this.values[this.index];
    this.index++;
    return value;
  }
}

function statement(ordinal: number, sql: string): EditorExecutionStatement {
  const value = new EditorExecutionStatement();
  value.ordinal = ordinal;
  value.from = ordinal * 10;
  value.to = value.from + sql.length;
  value.startLine = ordinal + 1;
  value.endLine = ordinal + 1;
  value.sql = sql;
  return value;
}
