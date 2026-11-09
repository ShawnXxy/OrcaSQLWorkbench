import { describe, it, expect } from '@ohos/hypium';
import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { RpcEvent, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { ResultCodec } from '../../../main/ets/infrastructure/rpc/ResultCodec';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { QueryExecutionState, ResultStartPayload } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { beginStatementCancellation, finishExecutionFailure,
  recoverFailedStatementCancellation } from
  '../../../main/ets/features/sql-editor/services/CancellationPolicy';
import { finishWorkspaceResult, retainWorkspaceChunk } from
  '../../../main/ets/features/sql-editor/services/RetentionPressurePolicy';
import { WorkspaceExecutionContext } from
  '../../../main/ets/features/sql-editor/services/WorkspaceExecutionRegistry';
import { DEFAULT_WORKSPACE_RESULT_BYTES } from
  '../../../main/ets/features/sql-editor/services/WorkspaceResultStore';

export default function retentionTimeoutOrderingTest() {
  describe('RetentionTimeoutOrdering', () => {
    it('preparesTimedOutRetentionStopWhenPressureArrivesAfterTimeout', 0, () => {
      const context = executionContext();
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      context.results.beginRun(runId);
      context.results.beginStatement(runId, statementId, 0, 1, 1);
      context.results.startResult(runId, statementId, 'result', 0, startPayload());
      context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 4;
      expect(beginStatementCancellation(context, statementId, true)).assertTrue();

      expect(retainWorkspaceChunk(context, rowChunk(runId, statementId), null)).assertFalse();
      expect(context.retentionBlocked).assertFalse();
      expect(context.retentionStopRequested).assertTrue();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.TimedOut);

      finishWorkspaceResult(context, resultEnd(runId, statementId));
      const response = new RpcResponse();
      response.runId = runId;
      response.statementId = statementId;
      response.errorKind = 'timeout';
      response.errorMessage = 'Statement timed out.';
      finishExecutionFailure(context, response, true, 37, null, (): void => {});

      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.TimedOut);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.TimedOut);
    });

    it('preparesCancelledRetentionStopWhenPressureArrivesAfterUserStop', 0, () => {
      const context = executionContext();
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResult(context, runId, statementId);
      expect(beginStatementCancellation(context, statementId)).assertTrue();

      expect(retainWorkspaceChunk(context, rowChunk(runId, statementId), null)).assertFalse();
      expect(context.retentionBlocked).assertFalse();
      expect(context.retentionStopRequested).assertTrue();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.Cancelled);
      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.Cancelled);

      finishWorkspaceResult(context, resultEnd(runId, statementId));
      const response = new RpcResponse();
      response.runId = runId;
      response.statementId = statementId;
      response.errorKind = 'cancelled';
      response.errorMessage = 'Statement cancelled.';
      finishExecutionFailure(context, response, true, 37, null, (): void => {});

      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.Cancelled);
      expect(context.results.activeRun()!.state).assertEqual(QueryExecutionState.Cancelled);
    });

    it('restoresUserStopPressureWhenCancellationIsRefused', 0, () => {
      const context = executionContext();
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResult(context, runId, statementId);
      expect(beginStatementCancellation(context, statementId)).assertTrue();
      expect(retainWorkspaceChunk(context, rowChunk(runId, statementId), null)).assertFalse();

      expect(recoverFailedStatementCancellation(context, statementId)).assertTrue();

      expect(context.retentionBlocked).assertTrue();
      expect(context.retentionStopRequested).assertFalse();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.Pending);
      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.RetentionBlocked);
    });

    it('restoresUserStopPressureWhenWorkerTimeoutIsRefused', 0, () => {
      const context = executionContext();
      const runId = context.coordinator.runId;
      const statementId = context.coordinator.activeStatementId;
      beginResult(context, runId, statementId);
      expect(beginStatementCancellation(context, statementId)).assertTrue();
      expect(retainWorkspaceChunk(context, rowChunk(runId, statementId), null)).assertFalse();

      expect(recoverFailedStatementCancellation(context, statementId, true)).assertTrue();

      expect(context.retentionBlocked).assertTrue();
      expect(context.retentionStopRequested).assertFalse();
      expect(context.retentionStopState).assertEqual(QueryExecutionState.Pending);
      expect(context.results.resultById('result')!.state)
        .assertEqual(QueryExecutionState.RetentionBlocked);
    });
  });
}

function beginResult(context: WorkspaceExecutionContext,
  runId: string, statementId: string): void {
  context.results.beginRun(runId);
  context.results.beginStatement(runId, statementId, 0, 1, 1);
  context.results.startResult(runId, statementId, 'result', 0, startPayload());
  context.results.retainedBytes = DEFAULT_WORKSPACE_RESULT_BYTES - 4;
}

function executionContext(): WorkspaceExecutionContext {
  const ids: string[] = ['run', 'statement'];
  let index = 0;
  const context = new WorkspaceExecutionContext('tab', 'profile',
    (): string => {
      const id = ids[index];
      index++;
      return id;
    }, (): number => 10);
  const statement = new EditorExecutionStatement();
  statement.ordinal = 0;
  statement.from = 0;
  statement.to = 8;
  statement.startLine = 1;
  statement.endLine = 1;
  statement.sql = 'SELECT 1';
  context.coordinator.start([statement]);
  return context;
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

function rowChunk(runId: string, statementId: string): RpcEvent {
  const event = new RpcEvent();
  event.event = 'rowChunk';
  event.runId = runId;
  event.statementId = statementId;
  event.resultSetId = 'result';
  event.dataJson = ResultCodec.encodeRows([['ab', 1]]);
  return event;
}

function resultEnd(runId: string, statementId: string): RpcEvent {
  const event = new RpcEvent();
  event.event = 'resultEnd';
  event.runId = runId;
  event.statementId = statementId;
  event.resultSetId = 'result';
  event.dataJson = '{"version":1,"rowCount":1,"rowCountKnown":false,' +
    '"loadedRowCount":0,"loadedBytes":0,"affectedRows":0,"lastInsertId":"0",' +
    '"warningCount":0,"truncated":true,"truncationReason":"rowLimit",' +
    '"statusKnown":false,"autocommit":true,"inTransaction":false}';
  return event;
}
