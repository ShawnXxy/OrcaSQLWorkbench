import { describe, it, expect } from '@ohos/hypium';
import { QueryHistoryOutcome } from '../../../main/ets/features/sql-editor/model/QueryHistory';
import { QueryExecutionState } from '../../../main/ets/features/sql-editor/model/QueryExecution';
import { autocommitChangeAction, AutocommitChangeAction,
  closeBlockedByPendingExecutionCleanup, connectionChangeAction,
  ConnectionChangeAction, connectionOptionIndex, executionOutcomeErrorKind,
  executionTerminalFailureKind, executionTransportFailureKind, schemaChangeAction,
  queryHistoryOutcomeForExecutionError,
  schemaOptionIndex, SchemaChangeAction, sessionInvalidatedByExecutionError, stopAction, StopAction,
  stoppedRunStateForExecution,
  stoppedResponsePreservesStopIntent, transactionCommandEnabled,
  workerDisconnectSuppressedContinuation } from
  '../../../main/ets/features/sql-editor/services/SessionControlPolicy';

export default function sessionControlPolicyTest() {
  describe('SessionControlPolicy', () => {
    it('requiresAnOpenTransactionForCommitAndRollback', 0, () => {
      expect(transactionCommandEnabled(true, true, false, false, false)).assertFalse();
      expect(transactionCommandEnabled(true, true, false, false, true)).assertTrue();
      expect(transactionCommandEnabled(true, true, true, false, true)).assertFalse();
      expect(transactionCommandEnabled(false, true, false, false, true)).assertFalse();
    });

    it('requiresResolutionBeforeEnablingAutocommitInTransaction', 0, () => {
      expect(autocommitChangeAction(true, true, false, false, false, true, true))
        .assertEqual(AutocommitChangeAction.ResolveTransaction);
      expect(autocommitChangeAction(true, true, false, false, false, false, true))
        .assertEqual(AutocommitChangeAction.Apply);
      expect(autocommitChangeAction(true, true, true, false, false, false, true))
        .assertEqual(AutocommitChangeAction.Ignore);
    });

    it('neverChoosesForceDisconnectWithoutConfirmation', 0, () => {
      expect(stopAction(true, false, 'statement', true)).assertEqual(StopAction.GracefulCancel);
      expect(stopAction(true, false, 'statement', false)).assertEqual(StopAction.ConfirmForceDisconnect);
      expect(stopAction(false, false, 'statement', false)).assertEqual(StopAction.Ignore);
      expect(stopAction(true, true, 'statement', false)).assertEqual(StopAction.Ignore);
    });

    it('blocksCloseOnlyForIdleRuntimeWithPendingExecutionCleanup', 0, () => {
      expect(closeBlockedByPendingExecutionCleanup(true, true)).assertTrue();
      expect(closeBlockedByPendingExecutionCleanup(false, true)).assertFalse();
      expect(closeBlockedByPendingExecutionCleanup(true, false)).assertFalse();
    });

    it('invalidatesOnlyFatalExecutionSessions', 0, () => {
      expect(sessionInvalidatedByExecutionError('network')).assertTrue();
      expect(sessionInvalidatedByExecutionError('tls')).assertTrue();
      expect(sessionInvalidatedByExecutionError('auth')).assertTrue();
      expect(sessionInvalidatedByExecutionError('protocol')).assertTrue();
      expect(sessionInvalidatedByExecutionError('server')).assertFalse();
      expect(sessionInvalidatedByExecutionError('validation')).assertFalse();
      expect(sessionInvalidatedByExecutionError('cancelled')).assertFalse();
      expect(sessionInvalidatedByExecutionError('timeout')).assertFalse();
      expect(sessionInvalidatedByExecutionError('unknownOutcome')).assertFalse();
    });

    it('marksFatalPostDispatchFailuresAsUnknownOutcomes', 0, () => {
      expect(executionOutcomeErrorKind('network')).assertEqual('unknownOutcome');
      expect(executionOutcomeErrorKind('tls')).assertEqual('unknownOutcome');
      expect(executionOutcomeErrorKind('auth')).assertEqual('unknownOutcome');
      expect(executionOutcomeErrorKind('protocol')).assertEqual('unknownOutcome');
      expect(executionOutcomeErrorKind('server')).assertEqual('server');
      expect(executionOutcomeErrorKind('validation')).assertEqual('validation');
      expect(executionOutcomeErrorKind('cancelled')).assertEqual('cancelled');
      expect(executionOutcomeErrorKind('timeout')).assertEqual('timeout');
    });

    it('marksOnlyPostedWorkerLossAsAnUnknownOutcome', 0, () => {
      expect(executionTransportFailureKind(false, true)).assertEqual('unknownOutcome');
      expect(executionTransportFailureKind(false, false)).assertEqual('protocol');
      expect(executionTransportFailureKind(true, true)).assertEqual('protocol');
    });

    it('preservesStopAndTimeoutIntentAcrossWorkerFailure', 0, () => {
      expect(executionTerminalFailureKind(true, true, false, false, true))
        .assertEqual('timeout');
      expect(executionTerminalFailureKind(true, false, false, false, true))
        .assertEqual('cancelled');
      expect(executionTerminalFailureKind(true, false, true, false, true))
        .assertEqual('unknownOutcome');
      expect(executionTerminalFailureKind(false, false, false, false, true))
        .assertEqual('unknownOutcome');
      expect(executionTerminalFailureKind(false, false, false, false, false))
        .assertEqual('protocol');
    });

    it('preservesStopIntentOnlyWhenTheResponseOutcomeIsKnown', 0, () => {
      expect(stoppedResponsePreservesStopIntent('server')).assertTrue();
      expect(stoppedResponsePreservesStopIntent('cancelled')).assertTrue();
      expect(stoppedResponsePreservesStopIntent('timeout')).assertTrue();
      expect(stoppedResponsePreservesStopIntent('unknownOutcome')).assertFalse();
    });

    it('usesTheFinalWorkerOutcomeForRunAndHistoryTerminalState', 0, () => {
      expect(stoppedRunStateForExecution('timeout', false))
        .assertEqual(QueryExecutionState.TimedOut);
      expect(stoppedRunStateForExecution('cancelled', true))
        .assertEqual(QueryExecutionState.Cancelled);
      expect(queryHistoryOutcomeForExecutionError('timeout'))
        .assertEqual(QueryHistoryOutcome.TimedOut);
      expect(queryHistoryOutcomeForExecutionError('cancelled'))
        .assertEqual(QueryHistoryOutcome.Cancelled);
    });

    it('attributesSuppressedContinuationOnlyToWorkerLossWithoutPriorStopIntent', 0, () => {
      expect(workerDisconnectSuppressedContinuation(false, false, true)).assertTrue();
      expect(workerDisconnectSuppressedContinuation(false, true, true)).assertFalse();
      expect(workerDisconnectSuppressedContinuation(true, false, true)).assertFalse();
      expect(workerDisconnectSuppressedContinuation(false, false, false)).assertFalse();
    });

    it('choosesSafeSchemaChangeContinuation', 0, () => {
      expect(schemaChangeAction(false, false, false, false, 'sales', 'archive'))
        .assertEqual(SchemaChangeAction.RebindOffline);
      expect(schemaChangeAction(true, false, false, false, 'sales', 'archive'))
        .assertEqual(SchemaChangeAction.ApplySession);
      expect(schemaChangeAction(true, false, false, true, 'sales', 'archive'))
        .assertEqual(SchemaChangeAction.ResolveTransaction);
      expect(schemaChangeAction(true, true, false, false, 'sales', 'archive'))
        .assertEqual(SchemaChangeAction.Ignore);
      expect(schemaChangeAction(true, false, true, false, 'sales', 'archive'))
        .assertEqual(SchemaChangeAction.Ignore);
      expect(schemaChangeAction(true, false, false, false, 'sales', 'sales'))
        .assertEqual(SchemaChangeAction.Ignore);
      expect(schemaOptionIndex(['', 'sales', 'archive'], 'archive')).assertEqual(2);
      expect(schemaOptionIndex(['', 'sales'], 'missing')).assertEqual(0);
      expect(schemaOptionIndex([], 'sales')).assertEqual(0);
    });

    it('choosesSafeConnectionChangeContinuation', 0, () => {
      expect(connectionChangeAction(false, false, false, false, 'profile-a', 'profile-b'))
        .assertEqual(ConnectionChangeAction.RebindOffline);
      expect(connectionChangeAction(true, false, false, false, 'profile-a', 'profile-b'))
        .assertEqual(ConnectionChangeAction.ReplaceSession);
      expect(connectionChangeAction(true, false, false, true, 'profile-a', 'profile-b'))
        .assertEqual(ConnectionChangeAction.ResolveTransaction);
      expect(connectionChangeAction(true, true, false, false, 'profile-a', 'profile-b'))
        .assertEqual(ConnectionChangeAction.Ignore);
      expect(connectionChangeAction(true, false, true, false, 'profile-a', 'profile-b'))
        .assertEqual(ConnectionChangeAction.Ignore);
      expect(connectionChangeAction(true, false, false, false, 'profile-a', 'profile-a'))
        .assertEqual(ConnectionChangeAction.Ignore);
      expect(connectionOptionIndex(['profile-a', 'profile-b'], 'profile-b')).assertEqual(1);
      expect(connectionOptionIndex(['profile-a'], 'missing')).assertEqual(0);
      expect(connectionOptionIndex([], 'missing')).assertEqual(0);
    });
  });
}