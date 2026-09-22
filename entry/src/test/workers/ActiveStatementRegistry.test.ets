import { describe, it, expect } from '@ohos/hypium';
import { ActiveStatementRegistry, StatementInterruptKind } from
  '../../main/ets/workers/ActiveStatementRegistry';

export default function activeStatementRegistryTest() {
  describe('ActiveStatementRegistry', () => {
    it('keepsTheFirstUserOrTimeoutIntent', 0, () => {
      const registry = new ActiveStatementRegistry();
      const user = registry.register(1, 'profile', 'session', 'run', 'user-first');
      expect(registry.get('user-first')!.runId).assertEqual('run');
      expect(registry.requestUser('user-first', 'profile', 'session')!.interruptKind)
        .assertEqual(StatementInterruptKind.User);
      expect(registry.requestTimeout(user) === null).assertTrue();

      const timeout = registry.register(2, 'profile', 'session', 'run', 'timeout-first');
      expect(registry.requestTimeout(timeout)!.interruptKind)
        .assertEqual(StatementInterruptKind.Timeout);
      expect(registry.requestUser('timeout-first', 'profile', 'session') === null).assertTrue();
    });

    it('letsForceFinalizeAndMakeLateInterruptsNoOps', 0, () => {
      const registry = new ActiveStatementRegistry();
      const active = registry.register(3, 'profile', 'session', 'run', 'statement');
      registry.requestUser('statement', 'profile', 'session');
      const marked = registry.forceAndRemove('profile', 'session', 'statement');
      expect(marked.length).assertEqual(1);
      expect(marked[0].interruptKind).assertEqual(StatementInterruptKind.Force);
      expect(registry.size).assertEqual(0);
      expect(registry.requestTimeout(active) === null).assertTrue();
      expect(registry.complete(active) === null).assertTrue();
    });

    it('keepsAReplacementWhenAnOldStatementCompletesLate', 0, () => {
      const registry = new ActiveStatementRegistry();
      const previous = registry.register(10, 'profile', 'session', 'old-run', 'statement');
      registry.forceAndRemove('profile', 'session');
      const replacement = registry.register(11, 'profile', 'session', 'new-run', 'statement');

      registry.complete(previous);

      expect(registry.get('statement') === replacement).assertTrue();
    });

    it('ignoresOldTimerTruncationAndFailureCallbacksAfterIdentityReplacement', 0, () => {
      const registry = new ActiveStatementRegistry();
      const previous = registry.register(12, 'profile', 'session', 'old-run', 'statement');
      registry.requestTruncation(previous);
      registry.forceAndRemove('profile', 'session');
      const replacement = registry.register(13, 'profile', 'session', 'new-run', 'statement');
      registry.requestUser('statement', 'profile', 'session');

      expect(registry.requestTimeout(previous) === null).assertTrue();
      expect(registry.requestTruncation(previous) === null).assertTrue();
      expect(registry.clearInterrupt(previous, StatementInterruptKind.User)).assertFalse();
      expect(replacement.interruptKind).assertEqual(StatementInterruptKind.User);
    });

    it('ignoresTimersAndStopAfterExecutionFinishesWhileCleanupIsPending', 0, () => {
      const registry = new ActiveStatementRegistry();
      const active = registry.register(14, 'profile', 'session', 'run', 'statement');
      active.executionFinished = true;

      expect(registry.requestTimeout(active) === null).assertTrue();
      expect(registry.requestTruncation(active) === null).assertTrue();
      expect(registry.requestUser('statement', 'profile', 'session') === null).assertTrue();
      expect(active.interruptKind).assertEqual(StatementInterruptKind.None);
      expect(registry.complete(active) === active).assertTrue();
    });

    it('rejectsWrongSessionAndClearsOnlyMatchingFailures', 0, () => {
      const registry = new ActiveStatementRegistry();
      const active = registry.register(4, 'profile', 'session', 'run', 'statement');
      expect(registry.requestUser('statement', 'profile', 'other') === null).assertTrue();
      registry.requestTimeout(active);
      expect(registry.clearInterrupt(active, StatementInterruptKind.User)).assertFalse();
      expect(registry.clearInterrupt(active, StatementInterruptKind.Timeout)).assertTrue();
      expect(registry.get('statement')!.interruptKind).assertEqual(StatementInterruptKind.None);
    });

    it('promotesTruncationToUserAndRestoresAfterControlFailure', 0, () => {
      const registry = new ActiveStatementRegistry();
      const active = registry.register(5, 'profile', 'session', 'run', 'statement');

      expect(registry.requestTruncation(active)!.interruptKind)
        .assertEqual(StatementInterruptKind.Truncation);
      const promoted = registry.requestUser('statement', 'profile', 'session')!;
      expect(promoted.interruptKind).assertEqual(StatementInterruptKind.User);
      expect(registry.clearInterrupt(active, StatementInterruptKind.Truncation)).assertFalse();

      const failed = registry.register(6, 'profile', 'session', 'run', 'failed-truncation');
      registry.requestTruncation(failed);
      expect(registry.clearInterrupt(failed, StatementInterruptKind.Truncation)).assertTrue();
      expect(registry.requestUser('failed-truncation', 'profile', 'session')!.interruptKind)
        .assertEqual(StatementInterruptKind.User);
    });

    it('promotesTruncationToTimeoutWithoutOverridingAUserIntent', 0, () => {
      const registry = new ActiveStatementRegistry();
      const timeout = registry.register(7, 'profile', 'session', 'run', 'timeout');
      registry.requestTruncation(timeout);
      expect(registry.requestTimeout(timeout)!.interruptKind)
        .assertEqual(StatementInterruptKind.Timeout);

      const user = registry.register(8, 'profile', 'session', 'run', 'user');
      registry.requestUser('user', 'profile', 'session');
      expect(registry.requestTruncation(user) === null).assertTrue();
      expect(registry.requestTimeout(user) === null).assertTrue();
    });
  });
}