import { describe, it, expect } from '@ohos/hypium';
import { StatementInterruptKind } from '../../main/ets/workers/ActiveStatementRegistry';
import { terminalErrorKindAfterTruncation } from
  '../../main/ets/workers/StatementInterruptionPolicy';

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
  });
}
