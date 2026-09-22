import { describe, it, expect } from '@ohos/hypium';
import { OrcaSqlError } from '@arkdb/mysql';
import { ActiveStatementRecord, StatementInterruptKind } from '../../main/ets/workers/ActiveStatementRegistry';
import { settleCancellationAcknowledgements, terminalErrorKindAfterTruncation } from
  '../../main/ets/workers/StatementInterruptionPolicy';
import { StreamAckRegistry } from '../../main/ets/workers/StreamAckRegistry';

export default function statementInterruptionPolicyTest() {
  describe('StatementInterruptionPolicy', () => {
    it('letsPromotedUserAndTimeoutIntentOverrideTruncationSuccess', 0, () => {
      expect(terminalErrorKindAfterTruncation(true, StatementInterruptKind.User))
        .assertEqual('cancelled');
      expect(terminalErrorKindAfterTruncation(true, StatementInterruptKind.Timeout))
        .assertEqual('timeout');
    });

    it('keepsPlainTruncationAndNormalCompletionSuccessful', 0, () => {
      expect(terminalErrorKindAfterTruncation(true, StatementInterruptKind.Truncation))
        .assertEqual('');
      expect(terminalErrorKindAfterTruncation(false, StatementInterruptKind.User))
        .assertEqual('');
    });

    it('rejectsOnlyTheInvalidatedStatementsBlockedChunk', 0, async () => {
      const acknowledgements = new StreamAckRegistry();
      const active = new ActiveStatementRecord(1, 'profile', 'editor', 'run', 'statement');
      const invalidated = acknowledgements.wait(1, 'editor', 1).then(
        (): boolean => false, (error: Object): boolean => true);
      const independent = acknowledgements.wait(2, 'other-editor', 1);
      active.cancellationFailure = OrcaSqlError.network('Cancellation outcome is unknown.');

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
      active.cancellationFailure = OrcaSqlError.server('Cancellation denied.', 1227, '42000');

      settleCancellationAcknowledgements(active, acknowledgements, false);
      expect(acknowledgements.size).assertEqual(1);
      settleCancellationAcknowledgements(active, acknowledgements, true);
      await waiting;
      expect(acknowledgements.size).assertEqual(0);
    });
  });
}
