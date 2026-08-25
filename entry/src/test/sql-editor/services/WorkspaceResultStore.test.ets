import { describe, it, expect } from '@ohos/hypium';
import { ColumnDef, DbValueKind } from '@arkdb/mysql';
import { ExecutionSummaryPayload, QueryExecutionState, ResultEndPayload, ResultStartPayload,
  StatementProgressPayload } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { WorkspaceResultStore } from '../../../main/ets/features/sql-editor/services/WorkspaceResultStore';
import { buildQueryMessages } from '../../../main/ets/features/sql-editor/services/QueryMessages';

export default function workspaceResultStoreTest() {
  describe('WorkspaceResultStore', () => {
    it('blocksBeforeMutationAndRetriesAfterExplicitRelease', 0, () => {
      const store = new WorkspaceResultStore(24);
      store.beginRun('old');
      store.beginStatement('old', 'old-statement', 0, 1, 1);
      store.startResult('old', 'old-statement', 'old-result', 0, startPayload());
      expect(store.appendChunk('old', 'old-statement', 'old-result', 0, [['1234', 1]]).accepted).assertTrue();
      store.setPinned('old', true);

      store.beginRun('new');
      store.beginStatement('new', 'new-statement', 0, 2, 2);
      store.startResult('new', 'new-statement', 'new-result', 0, startPayload());
      const blocked = store.appendChunk('new', 'new-statement', 'new-result', 0, [['ab', 2]]);
      expect(blocked.accepted).assertFalse();
      expect(blocked.reason).assertEqual('workspaceBytes');
      expect(store.activeResult()!.rows.length).assertEqual(0);
      expect(store.retainedBytes).assertEqual(16);

      expect(store.releaseOtherResults('new', 'new-statement', 'new-result')).assertEqual(16);
      const accepted = store.appendChunk('new', 'new-statement', 'new-result', 0, [['ab', 2]]);
      expect(accepted.accepted).assertTrue();
      expect(store.activeResult()!.rows.length).assertEqual(1);
      expect(store.retainedBytes).assertEqual(12);
    });

    it('discardsBlockedResultWithoutDroppingProtocolIdentity', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      expect(store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]).accepted).assertTrue();
      expect(store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]).accepted).assertFalse();

      expect(store.discardBlockedResult('run', 'statement', 'result')).assertEqual(12);
      const result = store.resultById('result')!;
      expect(result.state).assertEqual('discarded');
      expect(result.released).assertTrue();
      expect(result.rows.length).assertEqual(0);
      expect(result.retainedBytes).assertEqual(0);
      expect(store.retainedBytes).assertEqual(0);

      store.failStatement('run', 'statement', 'cancelled', 0, '', 'Statement cancelled');
      expect(store.resultById('result')!.state).assertEqual('discarded');
      expect(store.activeRun()!.statements[0].state).assertEqual('cancelled');
    });

    it('preservesDiscardedResultWhenCompletionWinsCancelRace', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]);
      store.discardBlockedResult('run', 'statement', 'result');

      const end = new ResultEndPayload();
      end.rowCount = 2;
      end.loadedRowCount = 2;
      end.loadedBytes = 24;
      store.finishResult('run', 'statement', 'result', end);
      const summary = new ExecutionSummaryPayload();
      summary.resultSetCount = 1;
      summary.rowCount = 2;
      summary.loadedRowCount = 2;
      summary.loadedBytes = 24;
      store.finishStatement('run', 'statement', summary);

      const result = store.resultById('result')!;
      expect(result.state).assertEqual('discarded');
      expect(result.loadedRowCount).assertEqual(0);
      expect(store.activeRun()!.statements[0].state).assertEqual('succeeded');
    });

    it('retainsLoadedRowsWhenCancellingBlockedResult', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]);

      store.cancelBlockedResult('run', 'statement', 'result');
      const end = new ResultEndPayload();
      end.rowCount = 2;
      end.loadedRowCount = 2;
      end.loadedBytes = 24;
      store.finishResult('run', 'statement', 'result', end);
      const summary = new ExecutionSummaryPayload();
      summary.resultSetCount = 1;
      store.finishStatement('run', 'statement', summary);

      const result = store.resultById('result')!;
      expect(result.state).assertEqual('cancelled');
      expect(result.rows.length).assertEqual(1);
      expect(result.loadedRowCount).assertEqual(1);
      expect(store.retainedBytes).assertEqual(12);
      expect(store.activeRun()!.statements[0].state).assertEqual('succeeded');
    });

    it('restoresBlockedResultWhenCancellationRequestFails', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]);
      store.cancelBlockedResult('run', 'statement', 'result');

      store.restoreBlockedResultAfterCancelFailure('run', 'statement', 'result');

      expect(store.resultById('result')!.state).assertEqual('retentionBlocked');
      expect(store.activeRun()!.statements[0].state).assertEqual('retentionBlocked');
      expect(store.activeRun()!.state).assertEqual('retentionBlocked');
    });

    it('restoresPreparedDiscardWithRowsAndAccountingWhenCancellationFails', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]);

      store.prepareDiscardBlockedResult('run', 'statement', 'result');
      expect(store.resultById('result')!.rows.length).assertEqual(1);
      expect(store.resultById('result')!.retainedBytes).assertEqual(12);
      expect(store.retainedBytes).assertEqual(12);
      expect(store.resultById('result')!.released).assertFalse();
      expect(store.activeRun()!.retainedBytes).assertEqual(12);
      expect(store.activeRun()!.statements[0].retainedBytes).assertEqual(12);

      store.restoreBlockedResultAfterCancelFailure('run', 'statement', 'result');
      expect(store.resultById('result')!.state).assertEqual('retentionBlocked');
      expect(store.resultById('result')!.rows.length).assertEqual(1);
      expect(store.resultById('result')!.retainedBytes).assertEqual(12);
      expect(store.retainedBytes).assertEqual(12);
      expect(store.activeRun()!.retainedBytes).assertEqual(12);
      expect(store.activeRun()!.statements[0].retainedBytes).assertEqual(12);
    });

    it('commitsPreparedDiscardAfterCancellationSucceeds', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'result', 1, [['cd', 2]]);
      store.prepareDiscardBlockedResult('run', 'statement', 'result');

      expect(store.commitPreparedDiscardResult('run', 'statement', 'result')).assertEqual(12);

      const result = store.resultById('result')!;
      expect(result.state).assertEqual('discarded');
      expect(result.discardPending).assertFalse();
      expect(result.released).assertTrue();
      expect(result.rows.length).assertEqual(0);
      expect(result.retainedBytes).assertEqual(0);
      expect(store.retainedBytes).assertEqual(0);
      expect(store.activeRun()!.retainedBytes).assertEqual(0);
      expect(store.activeRun()!.statements[0].retainedBytes).assertEqual(0);
    });

    it('marksLaterResultSetsWithTheActiveRetentionStopDecision', 0, () => {
      const store = new WorkspaceResultStore(16);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'first', 0, startPayload());
      store.appendChunk('run', 'statement', 'first', 0, [['ab', 1]]);
      store.appendChunk('run', 'statement', 'first', 1, [['cd', 2]]);
      store.cancelBlockedResult('run', 'statement', 'first');

      store.startResult('run', 'statement', 'second', 1, startPayload());
      store.markResultForRetentionStop('run', 'statement', 'second', QueryExecutionState.Cancelled);
      const end = new ResultEndPayload();
      end.rowCount = 1;
      end.loadedRowCount = 1;
      end.loadedBytes = 12;
      store.finishResult('run', 'statement', 'second', end);

      expect(store.resultById('second')!.state).assertEqual('cancelled');
      expect(store.resultById('second')!.rows.length).assertEqual(0);
      expect(store.resultById('second')!.loadedRowCount).assertEqual(0);
    });

    it('retainsExactRowsAndValidatesSummaries', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 3, 5);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      expect(store.appendChunk('run', 'statement', 'result', 0, [[null, 9n], ['NULL', 10n]]).accepted).assertTrue();
      const end = new ResultEndPayload();
      end.rowCount = 2;
      end.loadedRowCount = 2;
      end.loadedBytes = 1 + 2 + 8 + 4;
      end.warningCount = 1;
      store.finishResult('run', 'statement', 'result', end);
      const execution = new ExecutionSummaryPayload();
      execution.resultSetCount = 1;
      execution.rowCount = 2;
      execution.loadedRowCount = 2;
      execution.loadedBytes = end.loadedBytes;
      execution.executionTimeMs = 25;
      store.finishStatement('run', 'statement', execution);

      expect(store.activeResult()!.rows[0][0] === null).assertTrue();
      expect(store.activeResult()!.rows[1][0] as string).assertEqual('NULL');
      expect((store.activeResult()!.rows[1][1] as bigint).toString()).assertEqual('10');
      expect(store.activeResult()!.warningCount).assertEqual(1);
      expect(store.activeRun()!.statements[0].executionTimeMs).assertEqual(25);
    });

    it('rejectsOutOfOrderOrWrongWidthChunks', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      expectRejected((): void => {
        store.appendChunk('run', 'statement', 'result', 1, [['x', 1]]);
      });
      expectRejected((): void => {
        store.appendChunk('run', 'statement', 'result', 0, [['x']]);
      });
    });

    it('keepsReleasedResultIdentitiesForMultiResultSummary', 0, () => {
      const store = new WorkspaceResultStore(32);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 2);
      store.startResult('run', 'statement', 'result-0', 0, startPayload());
      store.appendChunk('run', 'statement', 'result-0', 0, [['one', 1]]);
      const firstEnd = new ResultEndPayload();
      firstEnd.rowCount = 1;
      firstEnd.loadedRowCount = 1;
      firstEnd.loadedBytes = 14;
      store.finishResult('run', 'statement', 'result-0', firstEnd);

      store.startResult('run', 'statement', 'result-1', 1, startPayload());
      store.releaseOtherResults('run', 'statement', 'result-1');
      store.appendChunk('run', 'statement', 'result-1', 0, [['two', 2]]);
      const secondEnd = new ResultEndPayload();
      secondEnd.rowCount = 1;
      secondEnd.loadedRowCount = 1;
      secondEnd.loadedBytes = 14;
      store.finishResult('run', 'statement', 'result-1', secondEnd);
      const summary = new ExecutionSummaryPayload();
      summary.resultSetCount = 2;
      summary.rowCount = 2;
      summary.loadedRowCount = 2;
      summary.loadedBytes = 28;
      store.finishStatement('run', 'statement', summary);

      expect(store.activeRun()!.statements[0].results.length).assertEqual(2);
      expect(store.activeRun()!.statements[0].results[0].released).assertTrue();
      expect(store.activeRun()!.statements[0].results[1].rows.length).assertEqual(1);
    });

    it('closesOneCompletedResultAndReleasesItsMemory', 0, () => {
      const store = new WorkspaceResultStore(64);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result-0', 0, startPayload());
      store.appendChunk('run', 'statement', 'result-0', 0, [['one', 1]]);
      finishResult(store, 'result-0', 14);
      store.startResult('run', 'statement', 'result-1', 1, startPayload());
      store.appendChunk('run', 'statement', 'result-1', 0, [['two', 2]]);
      finishResult(store, 'result-1', 14);
      const summary = new ExecutionSummaryPayload();
      summary.resultSetCount = 2;
      store.finishStatement('run', 'statement', summary);

      expect(store.closeResult('result-0')).assertEqual(14);

      expect(store.resultById('result-0') === null).assertTrue();
      expect(store.resultById('result-1')!.resultIndex).assertEqual(1);
      expect(store.retainedBytes).assertEqual(14);
      expect(store.activeRun()!.retainedBytes).assertEqual(14);
      expect(store.activeRun()!.statements[0].retainedBytes).assertEqual(14);
      const messages = buildQueryMessages(store.runs);
      expect(messages[0].resultSetCount).assertEqual(2);
      expect(messages[0].loadedRowCount).assertEqual(2);
    });

    it('rejectsCloseUntilTheOwningStatementIsTerminal', 0, () => {
      const store = new WorkspaceResultStore(64);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.appendChunk('run', 'statement', 'result', 0, [['one', 1]]);
      finishResult(store, 'result', 14);

      expectRejected((): void => { store.closeResult('result'); });
      expect(store.resultById('result') !== null).assertTrue();
      expect(store.retainedBytes).assertEqual(14);
    });

    it('propagatesStatementFailureToStreamingResults', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.failStatement('run', 'statement', 'server', 1064, '42000', 'Syntax error', 37);
      expect(store.activeResult()!.state).assertEqual('failed');
      expect(store.activeRun()!.statements[0].errorCode).assertEqual(1064);
      expect(store.activeRun()!.statements[0].executionTimeMs).assertEqual(37);
    });

    it('appliesPromotedTerminalStateOnlyToInterruptedProvisionalResults', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'completed', 0, startPayload());
      store.appendChunk('run', 'statement', 'completed', 0, [['one', 1]]);
      finishResult(store, 'completed', 14);
      store.startResult('run', 'statement', 'interrupted', 1, startPayload());
      store.appendChunk('run', 'statement', 'interrupted', 0, [['two', 2]]);
      const interruptedEnd = new ResultEndPayload();
      interruptedEnd.rowCount = 1;
      interruptedEnd.rowCountKnown = false;
      interruptedEnd.loadedRowCount = 1;
      interruptedEnd.loadedBytes = 14;
      interruptedEnd.truncated = true;
      interruptedEnd.truncationReason = 'rowLimit';
      interruptedEnd.statusKnown = false;
      store.finishResult('run', 'statement', 'interrupted', interruptedEnd);

      store.failStatement('run', 'statement', 'cancelled', 0, '', 'Statement cancelled');

      expect(store.resultById('completed')!.state).assertEqual('succeeded');
      expect(store.resultById('interrupted')!.state).assertEqual('cancelled');
    });

    it('appliesTimeoutToInterruptedProvisionalResult', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      const end = new ResultEndPayload();
      end.rowCountKnown = false;
      end.truncated = true;
      end.truncationReason = 'rowLimit';
      end.statusKnown = false;
      store.finishResult('run', 'statement', 'result', end);

      store.failStatement('run', 'statement', 'timeout', 0, '', 'Statement timed out');

      expect(store.resultById('result')!.state).assertEqual('timedOut');
    });

    it('recordsForceDisconnectAsUnknownOutcome', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.startResult('run', 'statement', 'result', 0, startPayload());
      store.failStatement('run', 'statement', 'unknownOutcome', 0, '', 'Force disconnected');
      expect(store.activeRun()!.state).assertEqual('unknownOutcome');
      expect(store.activeResult()!.state).assertEqual('unknownOutcome');
    });

    it('retainsMonotonicQueueResponseFetchAndTotalTiming', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);
      store.updateStatementTiming('run', 'statement', timing('queueComplete', 7, 0, 0, 7));
      store.updateStatementTiming('run', 'statement', timing('firstResponse', 7, 11, 0, 18));
      store.updateStatementTiming('run', 'statement', timing('complete', 7, 11, 13, 31));

      const statement = store.activeRun()!.statements[0];
      expect(statement.queueTimeMs).assertEqual(7);
      expect(statement.firstResponseTimeMs).assertEqual(11);
      expect(statement.fetchTimeMs).assertEqual(13);
      expect(statement.totalTimeMs).assertEqual(31);
      expectRejected((): void => {
        store.updateStatementTiming('run', 'statement', timing('firstResponse', 7, 11, 0, 18));
      });
    });

    it('acceptsACompleteTimingSnapshotWhenIntermediateEventsAreMissing', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'statement', 0, 1, 1);

      store.updateStatementTiming('run', 'statement', timing('complete', 4, 6, 8, 18));

      const statement = store.activeRun()!.statements[0];
      expect(statement.timingPhase).assertEqual('complete');
      expect(statement.queueTimeMs).assertEqual(4);
      expect(statement.firstResponseTimeMs).assertEqual(6);
      expect(statement.fetchTimeMs).assertEqual(8);
      expect(statement.totalTimeMs).assertEqual(18);
    });

    it('retainsEarlierFailureAfterALaterStatementSucceeds', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'failed', 0, 1, 1);
      store.failStatement('run', 'failed', 'server', 1064, '42000', 'Syntax error');
      store.beginStatement('run', 'succeeded', 1, 2, 2);
      const summary = new ExecutionSummaryPayload();
      store.finishStatement('run', 'succeeded', summary);
      expect(store.activeRun()!.state).assertEqual('failed');
      expect(store.activeRun()!.statements[1].state).assertEqual('succeeded');
    });

    it('retainsHigherPriorityTerminalOutcomeAfterALaterFailure', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'timed-out', 0, 1, 1);
      store.failStatement('run', 'timed-out', 'timeout', 0, '', 'Timed out');
      store.beginStatement('run', 'failed', 1, 2, 2);
      store.failStatement('run', 'failed', 'server', 1064, '42000', 'Syntax error');
      expect(store.activeRun()!.state).assertEqual('timedOut');
    });

    it('marksStoppedRunCancelledWithoutRewritingSuccessfulStatement', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'completed-before-stop', 0, 1, 1);
      const summary = new ExecutionSummaryPayload();
      store.finishStatement('run', 'completed-before-stop', summary);
      store.stopRun('run');
      expect(store.activeRun()!.state).assertEqual('cancelled');
      expect(store.activeRun()!.statements[0].state).assertEqual('succeeded');
    });

    it('marksStoppedRunCancelledWithoutRewritingFailedStatement', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'failed-before-stop', 0, 1, 1);
      store.failStatement('run', 'failed-before-stop', 'server', 1064, '42000', 'Syntax error');
      store.stopRun('run');
      expect(store.activeRun()!.state).assertEqual('cancelled');
      expect(store.activeRun()!.statements[0].state).assertEqual('failed');
    });

    it('marksWorkerInterruptedRunWithoutRewritingSuccessfulStatement', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'completed-before-disconnect', 0, 1, 1);
      const summary = new ExecutionSummaryPayload();
      store.finishStatement('run', 'completed-before-disconnect', summary);
      store.stopRun('run', QueryExecutionState.Interrupted);
      expect(store.activeRun()!.state).assertEqual('interrupted');
      expect(store.activeRun()!.statements[0].state).assertEqual('succeeded');
    });

    it('marksSuppressedContinuationInterruptedWithoutRewritingFailedStatement', 0, () => {
      const store = new WorkspaceResultStore(1024);
      store.beginRun('run');
      store.beginStatement('run', 'failed-before-disconnect', 0, 1, 1);
      store.failStatement('run', 'failed-before-disconnect', 'server', 1064, '42000', 'Syntax error');
      store.stopRun('run', QueryExecutionState.Interrupted);
      expect(store.activeRun()!.state).assertEqual('interrupted');
      expect(store.activeRun()!.statements[0].state).assertEqual('failed');
    });
  });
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

function finishResult(store: WorkspaceResultStore, resultSetId: string, loadedBytes: number): void {
  const end = new ResultEndPayload();
  end.rowCount = 1;
  end.loadedRowCount = 1;
  end.loadedBytes = loadedBytes;
  store.finishResult('run', 'statement', resultSetId, end);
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

function timing(phase: string, queueTimeMs: number, firstResponseTimeMs: number,
  fetchTimeMs: number, totalTimeMs: number): StatementProgressPayload {
  const value = new StatementProgressPayload();
  value.kind = 'timing';
  value.phase = phase;
  value.queueTimeMs = queueTimeMs;
  value.firstResponseTimeMs = firstResponseTimeMs;
  value.fetchTimeMs = fetchTimeMs;
  value.totalTimeMs = totalTimeMs;
  return value;
}