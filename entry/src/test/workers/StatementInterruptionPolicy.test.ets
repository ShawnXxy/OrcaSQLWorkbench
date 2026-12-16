import { describe, it, expect } from '@ohos/hypium';
import { ArkDbError } from '@arkdb/mysql';
import { RpcResponse } from '../../main/ets/infrastructure/rpc/RpcMessages';
import { ActiveStatementRecord, StatementInterruptKind,
  StatementInterruptSettlement } from '../../main/ets/workers/ActiveStatementRegistry';
import { applyCompletedExecutionResponse, settleCancellationAcknowledgements,
  terminalErrorKindForCompletedExecution } from
  '../../main/ets/workers/StatementInterruptionPolicy';
import { StreamAckRegistry } from '../../main/ets/workers/StreamAckRegistry';

export default function statementInterruptionPolicyTest() {
  describe('StatementInterruptionPolicy', () => {
    it('reportsUserAndTimeoutCancellationWhenInterruptedExecutionReturnsSuccess', 0, () => {
      expect(terminalErrorKindForCompletedExecution(StatementInterruptKind.User))
        .assertEqual('cancelled');
      expect(terminalErrorKindForCompletedExecution(StatementInterruptKind.Timeout))
        .assertEqual('timeout');
    });

    it('keepsPlainTruncationAndNormalCompletionSuccessful', 0, () => {
      expect(terminalErrorKindForCompletedExecution(StatementInterruptKind.Truncation))
        .assertEqual('');
      expect(terminalErrorKindForCompletedExecution(StatementInterruptKind.None))
        .assertEqual('');
    });

    it('preservesDriverSuccessWhenInterruptChangesTheDisplayedOutcome', 0, () => {
      const active = new ActiveStatementRecord(1, 'profile', 'editor', 'run', 'statement');
      active.interruptKind = StatementInterruptKind.User;
      active.interruptSettlement = StatementInterruptSettlement.Accepted;
      const response = new RpcResponse();

      applyCompletedExecutionResponse(response, '{"executionTimeMs":37}', active);

      expect(response.ok).assertFalse();
      expect(response.errorKind).assertEqual('cancelled');
      expect(JSON.stringify(response).includes('"driverSucceeded":true')).assertTrue();
    });

    it('rejectsOnlyTheInvalidatedStatementsBlockedChunk', 0, async () => {
      const acknowledgements = new StreamAckRegistry();
      const active = new ActiveStatementRecord(1, 'profile', 'editor', 'run', 'statement');
      const invalidated = acknowledgements.wait(1, 'editor', 1).then(
        (): boolean => false, (error: Object): boolean => true);
      const independent = acknowledgements.wait(2, 'other-editor', 1);
      active.cancellationFailure = ArkDbError.network('Cancellation outcome is unknown.');

      settleCancellationAcknowledgements(active, acknowledgements, false);

      expect(await invalidated).assertTrue();
      expect(acknowledgements.size).assertEqual(1);
      expect(acknowledgements.acknowledge(2, 1)).assertTrue();
      await independent;
    });

    it('keepsBackpressureOnDefinitiveRefusalAndReleasesItOnSuccess', 0, async () => {
      const acknowledgements = new StreamAckRegistry();
      const active = new ActiveStatementRecord(3, 'profile', 'editor', 'run', 'statement');
      const waiting = acknowledgements.wait(3, 'editor', 1);
      active.cancellationFailure = ArkDbError.server('Cancellation denied.', 1227, '42000');

      settleCancellationAcknowledgements(active, acknowledgements, false);
      expect(acknowledgements.size).assertEqual(1);
      settleCancellationAcknowledgements(active, acknowledgements, true);
      await waiting;
      expect(acknowledgements.size).assertEqual(0);
    });

    it('doesNotRecreateAckReleaseAfterExecutionFinishes', 0, async () => {
      const acknowledgements = new StreamAckRegistry();
      const active = new ActiveStatementRecord(4, 'profile', 'editor', 'run', 'statement');
      active.executionFinished = true;
      settleCancellationAcknowledgements(active, acknowledgements, true);
      let resolved = false;
      const waiting = acknowledgements.wait(4, 'editor', 1).then(
        (): void => { resolved = true; },
        (error: Object): void => {}
      );
      await Promise.resolve();

      expect(resolved).assertFalse();
      expect(acknowledgements.rejectRequest(4, 'Statement completed.')).assertTrue();
      await waiting;
    });
  });
}
