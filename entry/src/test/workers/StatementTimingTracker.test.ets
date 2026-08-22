import { describe, it, expect } from '@ohos/hypium';
import { StatementTimingPhase, StatementTimingTracker } from
  '../../main/ets/workers/StatementTimingTracker';

export default function statementTimingTrackerTest() {
  describe('StatementTimingTracker', () => {
    it('tracksQueueFirstResponseFetchAndTotalDurations', 0, () => {
      const tracker = new StatementTimingTracker(100);
      const queued = tracker.markExecutionStarted(130);
      expect(queued.phase).assertEqual(StatementTimingPhase.QueueComplete);
      expect(queued.queueTimeMs).assertEqual(30);
      expect(queued.totalTimeMs).assertEqual(30);

      const first = tracker.markFirstResponse(180)!;
      expect(first.phase).assertEqual(StatementTimingPhase.FirstResponse);
      expect(first.firstResponseTimeMs).assertEqual(50);
      expect(first.totalTimeMs).assertEqual(80);
      expect(tracker.markFirstResponse(200) === null).assertTrue();

      const complete = tracker.complete(260);
      expect(complete.phase).assertEqual(StatementTimingPhase.Complete);
      expect(complete.queueTimeMs).assertEqual(30);
      expect(complete.firstResponseTimeMs).assertEqual(50);
      expect(complete.fetchTimeMs).assertEqual(80);
      expect(complete.totalTimeMs).assertEqual(160);
    });

    it('rejectsNonMonotonicOrDuplicateLifecycleCalls', 0, () => {
      const tracker = new StatementTimingTracker(100);
      expectRejected((): void => { tracker.markFirstResponse(110); });
      tracker.markExecutionStarted(120);
      expectRejected((): void => { tracker.markExecutionStarted(130); });
      expectRejected((): void => { tracker.complete(119); });
      const complete = tracker.complete(140);
      expect(complete.firstResponseTimeMs).assertEqual(20);
      expect(complete.fetchTimeMs).assertEqual(0);
      expect(complete.totalTimeMs).assertEqual(40);
      expectRejected((): void => { tracker.complete(150); });
    });
  });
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