import { describe, it, expect } from '@ohos/hypium';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { ExecutionAdvanceKind, ScriptErrorPolicy, SqlExecutionCoordinator } from
  '../../../main/ets/features/sql-editor/services/SqlExecutionCoordinator';

export default function sqlExecutionCoordinatorTest() {
  describe('SqlExecutionCoordinator', () => {
    it('dispatchesSequentialStatementsAndCompletes', 0, () => {
      const ids = new TestIds(['run', 'statement-1', 'statement-2']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 42);
      const first = coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')]);
      expect(first.runId).assertEqual('run');
      expect(first.statementId).assertEqual('statement-1');
      expect(first.statementIndex).assertEqual(0);
      expect(first.statementCount).assertEqual(2);
      expect(first.startedAtMs).assertEqual(42);

      const next = coordinator.completeSuccess('statement-1');
      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statementId).assertEqual('statement-2');
      expect(next.dispatch!.statement.sql).assertEqual('SELECT 2');
      expect(coordinator.completeSuccess('statement-2').kind).assertEqual(ExecutionAdvanceKind.Completed);
      expect(coordinator.isActive).assertFalse();
    });

    it('stopsOnFirstErrorByDefault', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      coordinator.start([statement(0, 'bad'), statement(1, 'not reached')]);
      const advance = coordinator.completeFailure('statement-1', true);
      expect(advance.kind).assertEqual(ExecutionAdvanceKind.Failed);
      expect(advance.dispatch === null).assertTrue();
      expect(coordinator.failureCount).assertEqual(1);
      expect(coordinator.lastStatementIndex).assertEqual(0);
    });

    it('continuesOnlyContinuableErrorsWhenRequested', 0, () => {
      const ids = new TestIds(['run', 'statement-1', 'statement-2']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      coordinator.start([statement(0, 'bad'), statement(1, 'SELECT 2')],
        ScriptErrorPolicy.ContinueAfterError);
      const next = coordinator.completeFailure('statement-1', true);
      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statement.ordinal).assertEqual(1);
      expect(coordinator.completeSuccess('statement-2').kind)
        .assertEqual(ExecutionAdvanceKind.CompletedWithErrors);
    });

    it('stopIntentPreventsLaterStatementsAndRejectsStaleCompletion', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'SELECT SLEEP(10)'), statement(1, 'SELECT 2')]);
      expect(coordinator.requestStop(first.statementId)).assertTrue();
      expect(coordinator.completeSuccess(first.statementId).kind).assertEqual(ExecutionAdvanceKind.Stopped);
      expect(coordinator.requestStop(first.statementId)).assertFalse();
      expectRejected((): void => { coordinator.completeSuccess('stale'); });
    });

    it('keepsAnIndependentlyCompletedFinalStatementSuccessfulAfterStopIntent', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const dispatch = coordinator.start([statement(0, 'SELECT 1')]);
      expect(coordinator.requestStop(dispatch.statementId)).assertTrue();

      const advance = coordinator.completeSuccess(dispatch.statementId);

      expect(advance.kind).assertEqual(ExecutionAdvanceKind.Completed);
      expect(coordinator.isActive).assertFalse();
    });

    it('preservesStopIntentWhenTheStatementReturnsAServerError', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'SELECT SLEEP(10)')]);
      expect(coordinator.requestStop(first.statementId)).assertTrue();
      expect(coordinator.completeFailure(first.statementId, true).kind)
        .assertEqual(ExecutionAdvanceKind.Stopped);
    });

    it('continuesScriptAfterStopRequestFails', 0, () => {
      const ids = new TestIds(['run', 'statement-1', 'statement-2']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')]);
      expect(coordinator.requestStop(first.statementId)).assertTrue();

      expect(coordinator.restoreAfterStopFailure(first.statementId)).assertTrue();
      const next = coordinator.completeSuccess(first.statementId);

      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statementId).assertEqual('statement-2');
      expect(next.dispatch!.statement.sql).assertEqual('SELECT 2');
      expect(coordinator.restoreAfterStopFailure(first.statementId)).assertFalse();
    });

    it('stopsBeforeTheNextStatementWhenTheWorkerIsUnavailable', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')]);

      const advance = coordinator.completeSuccess(first.statementId, false);

      expect(advance.kind).assertEqual(ExecutionAdvanceKind.Stopped);
      expect(advance.dispatch === null).assertTrue();
      expect(coordinator.isActive).assertFalse();
    });

    it('doesNotContinueAfterAnErrorWhenTheWorkerIsUnavailable', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'bad'), statement(1, 'SELECT 2')],
        ScriptErrorPolicy.ContinueAfterError);

      const advance = coordinator.completeFailure(first.statementId, true, false);

      expect(advance.kind).assertEqual(ExecutionAdvanceKind.Failed);
      expect(advance.dispatch === null).assertTrue();
      expect(coordinator.isActive).assertFalse();
    });

    it('keepsTheFinalContinuableErrorCompletedWhenTheWorkerIsUnavailable', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const first = coordinator.start([statement(0, 'bad')], ScriptErrorPolicy.ContinueAfterError);

      const advance = coordinator.completeFailure(first.statementId, true, false);

      expect(advance.kind).assertEqual(ExecutionAdvanceKind.CompletedWithErrors);
      expect(advance.dispatch === null).assertTrue();
      expect(coordinator.isActive).assertFalse();
    });

    it('copiesStatementsAndRejectsConcurrentRuns', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const coordinator = new SqlExecutionCoordinator((): string => ids.next(), (): number => 10);
      const original = statement(0, 'SELECT 1');
      const dispatch = coordinator.start([original]);
      original.sql = 'mutated';
      expect(dispatch.statement.sql).assertEqual('SELECT 1');
      expectRejected((): void => { coordinator.start([statement(0, 'SELECT 2')]); });
    });
  });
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

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}