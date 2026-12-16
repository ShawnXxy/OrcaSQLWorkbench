import { describe, it, expect } from '@ohos/hypium';
import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { RpcEvent, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { QueryExecutionState, ResultStartPayload } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { beginStatementCancellation, finishExecutionFailure, recoverFailedStatementCancellation } from
  '../../../main/ets/features/sql-editor/services/CancellationPolicy';
import { requestRetentionStop } from
  '../../../main/ets/features/sql-editor/services/RetentionPressurePolicy';
import { ExecutionAdvanceKind } from
  '../../../main/ets/features/sql-editor/services/SqlExecutionCoordinator';
import { WorkspaceExecutionContext } from
  '../../../main/ets/features/sql-editor/services/WorkspaceExecutionRegistry';
import { DEFAULT_WORKSPACE_RESULT_BYTES } from
  '../../../main/ets/features/sql-editor/services/WorkspaceResultStore';

export default function retentionPressurePolicyTest() {
  describe('RetentionPressurePolicy', () => {
    it('restoresBlockedRowsWhenTimeoutCancellationIsRefused', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const retainedBefore = context.results.retainedBytes;
      const event = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.pendingChunkEvent = event;
      context.retentionBlocked = true;

      expect(beginStatementCancellation(context, dispatch.statementId, true)).assertTrue();
      const stateDuringCancellation = context.results.resultById('result')!.state;
      const stopDuringCancellation = context.retentionStopRequested;
      expect(recoverFailedStatementCancellation(context, dispatch.statementId, true)).assertTrue();

      expect(stateDuringCancellation).assertEqual(QueryExecutionState.TimedOut);
      expect(stopDuringCancellation).assertTrue();
      expect(context.retentionBlocked).assertTrue();
      expect(context.retentionStopRequested).assertFalse();
      expect(context.pendingChunkEvent === event).assertTrue();
      expect(context.results.resultById('result')!.state).assertEqual(QueryExecutionState.RetentionBlocked);
      expect(context.results.resultById('result')!.rows.length).assertEqual(1);
      expect(context.results.retainedBytes).assertEqual(retainedBefore);
      expect(context.cancelling).assertFalse();
      expect(context.timeoutStopRequested).assertFalse();
      expect(context.coordinator.completeSuccess(dispatch.statementId).kind)
        .assertEqual(ExecutionAdvanceKind.Completed);
    });

    it('doesNotRestoreBlockedRowsAfterTimeoutHasAlreadySettled', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      context.pendingChunkEvent = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.retentionBlocked = true;
      expect(beginStatementCancellation(context, dispatch.statementId, true)).assertTrue();
      const response = new RpcResponse();
      response.runId = dispatch.runId;
      response.statementId = dispatch.statementId;
      response.errorKind = 'timeout';
      finishExecutionFailure(context, response, true, 37, null, (): void => {});

      expect(recoverFailedStatementCancellation(context, dispatch.statementId, true)).assertFalse();
      expect(context.results.resultById('result')!.state).assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.resultById('result')!.rows.length).assertEqual(1);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.TimedOut);
    });

    it('promotesProvisionalStopCancellationWhenWorkerTimeoutWins', 0, async () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const event = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.pendingChunkEvent = event;
      context.retentionBlocked = true;
      const stop = requestRetentionStop(context, event, QueryExecutionState.Cancelled,
        (): Promise<void> => Promise.resolve());
      const response = new RpcResponse();
      response.runId = dispatch.runId;
      response.statementId = dispatch.statementId;
      response.errorKind = 'timeout';
      response.errorMessage = 'Statement timed out.';

      finishExecutionFailure(context, response, true, 37, null, (): void => {});
      await stop;

      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.activeRun()!.statements[0].state)
        .assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.TimedOut);
    });

    it('preservesUnknownOutcomeIfTimeoutCancellationCannotBeConfirmed', 0, () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const retainedBefore = context.results.retainedBytes;
      context.pendingChunkEvent = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.retentionBlocked = true;
      expect(beginStatementCancellation(context, dispatch.statementId, true)).assertTrue();
      const response = new RpcResponse();
      response.runId = dispatch.runId;
      response.statementId = dispatch.statementId;
      response.errorKind = 'network';
      response.errorMessage = 'Cancellation outcome is unknown.';

      const settlement = finishExecutionFailure(context, response, true, 37, null, (): void => {});

      expect(settlement.outcomeErrorKind).assertEqual('unknownOutcome');
      expect(context.results.resultById('result')!.state).assertEqual(QueryExecutionState.UnknownOutcome);
      expect(context.results.resultById('result')!.rows.length).assertEqual(1);
      expect(context.results.retainedBytes).assertEqual(retainedBefore);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.UnknownOutcome);
    });

    it('rollsBackDiscardAndCoordinatorWhenCancellationFails', 0, async () => {
      const ids = new TestIds(['run', 'statement-1', 'statement-2']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1'), statement(1, 'SELECT 2')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const retainedBefore = context.results.retainedBytes;
      const event = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.pendingChunkEvent = event;
      context.retentionBlocked = true;

      let rejected = false;
      try {
        await requestRetentionStop(context, event, QueryExecutionState.Discarded,
          (): Promise<void> => Promise.reject(new Error('cancel failed')));
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(context.retentionBlocked).assertTrue();
      expect(context.retentionStopRequested).assertFalse();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.Pending);
      expect(context.results.resultById('result')!.state).assertEqual('retentionBlocked');
      expect(context.results.resultById('result')!.rows.length).assertEqual(1);
      expect(context.results.retainedBytes).assertEqual(retainedBefore);
      const next = context.coordinator.completeSuccess(dispatch.statementId);
      expect(next.kind).assertEqual(ExecutionAdvanceKind.Statement);
      expect(next.dispatch!.statement.sql).assertEqual('SELECT 2');
    });

    it('commitsDiscardWhenCancellationSucceeds', 0, async () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const event = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.pendingChunkEvent = event;
      context.retentionBlocked = true;

      const released = await requestRetentionStop(context, event, QueryExecutionState.Discarded,
        (): Promise<void> => Promise.resolve());

      expect(released).assertEqual(12);
      expect(context.retentionBlocked).assertFalse();
      expect(context.retentionStopRequested).assertTrue();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.Discarded);
      expect(context.results.resultById('result')!.state).assertEqual('discarded');
      expect(context.results.resultById('result')!.released).assertTrue();
      expect(context.results.resultById('result')!.rows.length).assertEqual(0);
      expect(context.coordinator.completeFailure(dispatch.statementId, false).kind)
        .assertEqual(ExecutionAdvanceKind.Stopped);
    });

    it('keepsDiscardWhenAnotherTerminalPathWinsBeforeCancellationRejects', 0, async () => {
      const ids = new TestIds(['run', 'statement-1']);
      const context = new WorkspaceExecutionContext('tab', 'profile',
        (): string => ids.next(), (): number => 10);
      const dispatch = context.coordinator.start([statement(0, 'SELECT 1')]);
      context.results.beginRun(dispatch.runId);
      context.results.beginStatement(dispatch.runId, dispatch.statementId, 0, 1, 1);
      context.results.startResult(dispatch.runId, dispatch.statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 16;
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 0, [['ab', 1]]);
      context.results.appendChunk(dispatch.runId, dispatch.statementId, 'result', 1, [['cd', 2]]);
      const event = rowChunkEvent(dispatch.runId, dispatch.statementId, 'result');
      context.pendingChunkEvent = event;
      context.retentionBlocked = true;
      let rejectCancellation: (error: Object) => void = (error: Object): void => {};
      const deferred = new Promise<void>((resolve: () => void,
        reject: (error: Object) => void): void => {
        rejectCancellation = reject;
      });
      const request = requestRetentionStop(context, event, QueryExecutionState.Discarded,
        (): Promise<void> => deferred);
      expect(context.coordinator.completeFailure(dispatch.statementId, false).kind)
        .assertEqual(ExecutionAdvanceKind.Stopped);

      rejectCancellation(new Error('late cancel failure'));
      const released = await request;

      expect(released).assertEqual(12);
      expect(context.results.resultById('result')!.state).assertEqual('discarded');
      expect(context.results.resultById('result')!.released).assertTrue();
      expect(context.results.resultById('result')!.rows.length).assertEqual(0);
      expect(context.coordinator.isActive).assertFalse();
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

function startPayload(): ResultStartPayload {
  const name = new ColumnDef();
  name.name = 'name';
  name.valueKind = DbValueKind.Text;
  const id = new ColumnDef();
  id.name = 'id';
  id.valueKind = DbValueKind.BigInteger;
  const payload = new ResultStartPayload();
  payload.hasRows = true;
  payload.columns = [name, id];
  return payload;
}

function rowChunkEvent(runId: string, statementId: string, resultSetId: string): RpcEvent {
  const event = new RpcEvent();
  event.event = 'rowChunk';
  event.runId = runId;
  event.statementId = statementId;
  event.resultSetId = resultSetId;
  event.sequence = 1;
  return event;
}
