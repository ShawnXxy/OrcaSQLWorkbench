import { describe, it, expect } from '@ohos/hypium';
import { RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { QueryHistoryEntry, QueryHistoryOutcome } from
  '../../../main/ets/features/sql-editor/model/QueryHistory';
import { beginStatementCancellation, ExecutionHistoryTarget, finishExecutionFailure,
  recoverFailedStatementCancellation,
  requestStatementCancellation, StatementCancellationOutcome } from
  '../../../main/ets/features/sql-editor/services/CancellationPolicy';
import { ExecutionAdvanceKind, ScriptErrorPolicy } from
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

    it('recordsCancelledHistoryBeforeAdvancingTheCompletedDispatch', 0, () => {
      const context = executionContext();
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResults(context);
      expect(beginStatementCancellation(context, statementId)).assertTrue();
      const response = failureResponse(runId, statementId, 'cancelled');
      const entries: QueryHistoryEntry[] = [];
      let activeAtWrite = '';
      const history = new ExecutionHistoryTarget('Profile', 'schema', (): number => 100,
        (entry: QueryHistoryEntry, now: number): void => {
          activeAtWrite = context.coordinator.activeStatementId;
          entries.push(entry);
        });

      const settlement = finishExecutionFailure(context, response, true, 37, history,
        (): void => { context.resultRevision++; });

      expect(entries.length).assertEqual(1);
      expect(entries[0].id).assertEqual(statementId);
      expect(entries[0].sql).assertEqual('SELECT 1');
      expect(entries[0].outcome).assertEqual(QueryHistoryOutcome.Cancelled);
      expect(activeAtWrite).assertEqual(statementId);
      expect(settlement.advance.kind).assertEqual(ExecutionAdvanceKind.Stopped);
      expect(context.coordinator.activeStatementId).assertEqual('');
    });

    it('recordsFailedHistoryBeforeContinueAfterErrorAdvances', 0, () => {
      const context = executionContext(ScriptErrorPolicy.ContinueAfterError);
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResults(context);
      const response = failureResponse(runId, statementId, 'server');
      const entries: QueryHistoryEntry[] = [];
      let activeAtWrite = '';
      const history = new ExecutionHistoryTarget('Profile', 'schema', (): number => 100,
        (entry: QueryHistoryEntry, now: number): void => {
          activeAtWrite = context.coordinator.activeStatementId;
          entries.push(entry);
        });

      const settlement = finishExecutionFailure(context, response, true, 37, history,
        (): void => { context.resultRevision++; });

      expect(entries.length).assertEqual(1);
      expect(entries[0].id).assertEqual(statementId);
      expect(entries[0].sql).assertEqual('SELECT 1');
      expect(entries[0].outcome).assertEqual(QueryHistoryOutcome.Failed);
      expect(activeAtWrite).assertEqual(statementId);
      expect(settlement.advance.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(settlement.advance.dispatch!.statementId).assertEqual('statement-2');
      expect(context.coordinator.activeStatementId).assertEqual('statement-2');
    });

    it('continuesAfterServerFailureWhenHistoryIsDisabled', 0, () => {
      const context = executionContext(ScriptErrorPolicy.ContinueAfterError);
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResults(context);
      const response = failureResponse(runId, statementId, 'server');

      const settlement = finishExecutionFailure(context, response, true, 37, null,
        (): void => { context.resultRevision++; });

      expect(context.resultRevision).assertEqual(1);
      expect(settlement.advance.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(settlement.advance.dispatch!.statementId).assertEqual('statement-2');
      expect(context.results.runById(runId)!.statements[0].errorKind).assertEqual('server');
    });
  });
}

function executionContext(
  policy: ScriptErrorPolicy = ScriptErrorPolicy.StopOnError): WorkspaceExecutionContext {
  const ids = new TestIds(['run', 'statement-1', 'statement-2', 'next-run', 'statement-3']);
  const context = new WorkspaceExecutionContext('tab', 'profile',
    (): string => ids.next(), (): number => 10);
  context.scriptErrorPolicy = policy;
  context.coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')], policy);
  return context;
}

function beginResults(context: WorkspaceExecutionContext): void {
  const active = context.coordinator.activeStatement!;
  context.results.beginRun(context.coordinator.runId, context.coordinator.activeStartedAtMs);
  context.results.beginStatement(context.coordinator.runId,
    context.coordinator.activeStatementId, active.ordinal, active.startLine, active.endLine);
}

function failureResponse(runId: string, statementId: string, errorKind: string): RpcResponse {
  const response = new RpcResponse();
  response.runId = runId;
  response.statementId = statementId;
  response.errorKind = errorKind;
  response.errorMessage = errorKind === 'cancelled' ?
    'Statement cancelled.' : 'Statement failed.';
  return response;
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
