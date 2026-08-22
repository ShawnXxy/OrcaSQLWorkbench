import { describe, it, expect } from '@ohos/hypium';
import { ActiveStatementRegistry, StatementInterruptKind } from
  '../../main/ets/workers/ActiveStatementRegistry';

export default function activeStatementRegistryTest() {
  describe('ActiveStatementRegistry', () => {
    it('keepsTheFirstUserOrTimeoutIntent', 0, () => {
      const registry = new ActiveStatementRegistry();
      registry.register(1, 'profile', 'session', 'run', 'user-first');
      expect(registry.get('user-first')!.runId).assertEqual('run');
      expect(registry.requestUser('user-first', 'profile', 'session')!.interruptKind)
        .assertEqual(StatementInterruptKind.User);
      expect(registry.requestTimeout('user-first') === null).assertTrue();

      registry.register(2, 'profile', 'session', 'run', 'timeout-first');
      expect(registry.requestTimeout('timeout-first')!.interruptKind)
        .assertEqual(StatementInterruptKind.Timeout);
      expect(registry.requestUser('timeout-first', 'profile', 'session') === null).assertTrue();
    });

    it('letsForceFinalizeAndMakeLateInterruptsNoOps', 0, () => {
      const registry = new ActiveStatementRegistry();
      registry.register(3, 'profile', 'session', 'run', 'statement');
      registry.requestUser('statement', 'profile', 'session');
      const marked = registry.forceAndRemove('profile', 'session', 'statement');
      expect(marked.length).assertEqual(1);
      expect(marked[0].interruptKind).assertEqual(StatementInterruptKind.Force);
      expect(registry.size).assertEqual(0);
      expect(registry.requestTimeout('statement') === null).assertTrue();
      expect(registry.complete('statement') === null).assertTrue();
    });

    it('rejectsWrongSessionAndClearsOnlyMatchingFailures', 0, () => {
      const registry = new ActiveStatementRegistry();
      registry.register(4, 'profile', 'session', 'run', 'statement');
      expect(registry.requestUser('statement', 'profile', 'other') === null).assertTrue();
      registry.requestTimeout('statement');
      expect(registry.clearInterrupt('statement', StatementInterruptKind.User)).assertFalse();
      expect(registry.clearInterrupt('statement', StatementInterruptKind.Timeout)).assertTrue();
      expect(registry.get('statement')!.interruptKind).assertEqual(StatementInterruptKind.None);
    });

    it('promotesTruncationToUserAndRestoresAfterControlFailure', 0, () => {
      const registry = new ActiveStatementRegistry();
      registry.register(5, 'profile', 'session', 'run', 'statement');

      expect(registry.requestTruncation('statement')!.interruptKind)
        .assertEqual(StatementInterruptKind.Truncation);
      const promoted = registry.requestUser('statement', 'profile', 'session')!;
      expect(promoted.interruptKind).assertEqual(StatementInterruptKind.User);
      expect(registry.clearInterrupt('statement', StatementInterruptKind.Truncation)).assertFalse();

      registry.register(6, 'profile', 'session', 'run', 'failed-truncation');
      registry.requestTruncation('failed-truncation');
      expect(registry.clearInterrupt('failed-truncation', StatementInterruptKind.Truncation)).assertTrue();
      expect(registry.requestUser('failed-truncation', 'profile', 'session')!.interruptKind)
        .assertEqual(StatementInterruptKind.User);
    });

    it('promotesTruncationToTimeoutWithoutOverridingAUserIntent', 0, () => {
      const registry = new ActiveStatementRegistry();
      registry.register(7, 'profile', 'session', 'run', 'timeout');
      registry.requestTruncation('timeout');
      expect(registry.requestTimeout('timeout')!.interruptKind)
        .assertEqual(StatementInterruptKind.Timeout);

      registry.register(8, 'profile', 'session', 'run', 'user');
      registry.requestUser('user', 'profile', 'session');
      expect(registry.requestTruncation('user') === null).assertTrue();
      expect(registry.requestTimeout('user') === null).assertTrue();
    });
  });
}