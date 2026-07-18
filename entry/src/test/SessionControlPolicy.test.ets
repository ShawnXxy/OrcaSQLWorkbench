import { describe, it, expect } from '@ohos/hypium';
import { autocommitChangeAction, AutocommitChangeAction, stopAction, StopAction,
  transactionCommandEnabled } from '../main/ets/features/sql-editor/services/SessionControlPolicy';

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
  });
}