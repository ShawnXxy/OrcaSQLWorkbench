import { describe, it, expect } from '@ohos/hypium';
import { QueryExecutionState, ResultSetState, RunResultState, StatementResultState } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { buildQueryMessageRows, buildQueryMessages, failureMessageForAttention,
  QueryMessageKind } from
  '../../../main/ets/features/sql-editor/services/QueryMessages';
import { WorkspaceResultStore } from
  '../../../main/ets/features/sql-editor/services/WorkspaceResultStore';

export default function queryMessagesTest() {
  describe('QueryMessages', () => {
    it('projectsStatementDetailsAndOneRunSummary', 0, () => {
      const run = new RunResultState();
      run.runId = 'run';
      run.startedAtMs = 100;
      run.state = QueryExecutionState.Failed;
      const succeeded = statement('first', 0, QueryExecutionState.Succeeded, 100, 5, 12);
      succeeded.executionTimeMs = 25;
      succeeded.timingPhase = 'complete';
      succeeded.queueTimeMs = 7;
      succeeded.firstResponseTimeMs = 11;
      succeeded.fetchTimeMs = 13;
      succeeded.totalTimeMs = 31;
      succeeded.results = [result('first-result', 7, 3, 2, false, '')];
      const failed = statement('second', 1, QueryExecutionState.Failed, 130, 20, 30);
      failed.errorKind = 'server';
      failed.errorCode = 1064;
      failed.errorSqlState = '42000';
      failed.errorMessage = 'Syntax error';
      run.statements = [succeeded, failed];

      const messages = buildQueryMessages([run]);

      expect(messages.length).assertEqual(3);
      expect(messages[0].kind).assertEqual(QueryMessageKind.Statement);
      expect(messages[0].documentVersion).assertEqual(5);
      expect(messages[0].sourceFrom).assertEqual(5);
      expect(messages[0].sourceTo).assertEqual(12);
      expect(messages[0].loadedRowCount).assertEqual(7);
      expect(messages[0].affectedRows).assertEqual(3);
      expect(messages[0].warningCount).assertEqual(2);
      expect(messages[0].queueTimeMs).assertEqual(7);
      expect(messages[0].timingPhase).assertEqual('complete');
      expect(messages[0].firstResponseTimeMs).assertEqual(11);
      expect(messages[0].fetchTimeMs).assertEqual(13);
      expect(messages[0].totalTimeMs).assertEqual(31);
      expect(messages[1].errorCode).assertEqual(1064);
      expect(messages[1].errorSqlState).assertEqual('42000');
      expect(messages[2].kind).assertEqual(QueryMessageKind.Run);
      expect(messages[2].statementCount).assertEqual(2);
      expect(messages[2].failureCount).assertEqual(1);
      expect(messages[2].loadedRowCount).assertEqual(7);
      expect(messages[2].queueTimeMs).assertEqual(7);
      expect(messages[2].firstResponseTimeMs).assertEqual(11);
      expect(messages[2].fetchTimeMs).assertEqual(13);
      expect(messages[2].totalTimeMs).assertEqual(31);
    });

    it('projectsTruncationAndUnknownOutcomeWarnings', 0, () => {
      const run = new RunResultState();
      run.runId = 'run';
      run.state = QueryExecutionState.UnknownOutcome;
      const unknown = statement('statement', 0, QueryExecutionState.UnknownOutcome, 10, 0, 8);
      unknown.errorMessage = 'Statement outcome unknown';
      unknown.results = [result('result', 4, 0, 0, true, 'rowLimit')];
      unknown.results[0].rowCountKnown = false;
      run.statements = [unknown];

      const messages = buildQueryMessages([run]);

      expect(messages[0].truncated).assertTrue();
      expect(messages[0].truncationReason).assertEqual('rowLimit');
      expect(messages[0].rowCountKnown).assertFalse();
      expect(messages[0].state).assertEqual(QueryExecutionState.UnknownOutcome);
      expect(messages[1].state).assertEqual(QueryExecutionState.UnknownOutcome);
      expect(messages[1].rowCountKnown).assertFalse();
    });

    it('requestsFailureAttentionAtMostOncePerRun', 0, () => {
      const firstRun = new RunResultState();
      firstRun.runId = 'run-1';
      firstRun.statements = [statement('first', 0, QueryExecutionState.Failed, 10, 0, 8),
        statement('second', 1, QueryExecutionState.TimedOut, 20, 9, 18)];
      const secondRun = new RunResultState();
      secondRun.runId = 'run-2';
      secondRun.statements = [statement('third', 0, QueryExecutionState.UnknownOutcome, 30, 0, 8)];
      const messages = buildQueryMessages([firstRun, secondRun]);

      expect(failureMessageForAttention(messages, '')!.statementId).assertEqual('third');
      expect(failureMessageForAttention(messages, 'run-2') === null).assertTrue();
      expect(failureMessageForAttention(messages, 'run-1')!.statementId).assertEqual('third');
      expect(failureMessageForAttention(buildQueryMessages([firstRun]), 'run-1') === null).assertTrue();
    });

    it('requestsAttentionForAnInterruptedRunWithSuccessfulStatements', 0, () => {
      const run = new RunResultState();
      run.runId = 'interrupted-run';
      run.state = QueryExecutionState.Interrupted;
      run.statements = [statement('completed', 0, QueryExecutionState.Succeeded, 10, 0, 8)];
      const messages = buildQueryMessages([run]);

      const attention = failureMessageForAttention(messages, '');

      expect(attention !== null).assertTrue();
      expect(attention!.kind).assertEqual(QueryMessageKind.Run);
      expect(attention!.runId).assertEqual('interrupted-run');
      expect(failureMessageForAttention(messages, 'interrupted-run') === null).assertTrue();
    });

    it('changesAnAlreadyVisibleMessageSnapshotKeyWhenCancellationBecomesTerminal', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run', 10);
      store.beginStatement('run', 'statement', 0, 1, 1, 1, 0, 8, 10);
      const running = buildQueryMessageRows(store.runs);

      store.failStatement('run', 'statement', 'cancelled', 0, '',
        'Statement cancelled.', 37);
      const terminal = buildQueryMessageRows(store.runs);

      expect(running[0].message.state).assertEqual(QueryExecutionState.Running);
      expect(terminal[0].message.state).assertEqual(QueryExecutionState.Cancelled);
      expect(terminal[1].message.state).assertEqual(QueryExecutionState.Cancelled);
      expect(running[0].key === terminal[0].key).assertFalse();
    });
  });
}

function statement(id: string, ordinal: number, state: QueryExecutionState,
  startedAtMs: number, sourceFrom: number, sourceTo: number): StatementResultState {
  const value = new StatementResultState();
  value.statementId = id;
  value.ordinal = ordinal;
  value.state = state;
  value.startedAtMs = startedAtMs;
  value.documentVersion = 5;
  value.sourceFrom = sourceFrom;
  value.sourceTo = sourceTo;
  value.startLine = ordinal + 1;
  value.endLine = ordinal + 1;
  return value;
}

function result(id: string, loadedRows: number, affectedRows: number,
  warnings: number, truncated: boolean, reason: string): ResultSetState {
  const value = new ResultSetState();
  value.resultSetId = id;
  value.loadedRowCount = loadedRows;
  value.affectedRows = affectedRows;
  value.warningCount = warnings;
  value.truncated = truncated;
  value.truncationReason = reason;
  return value;
}