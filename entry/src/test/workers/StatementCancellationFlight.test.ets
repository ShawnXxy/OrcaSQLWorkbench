import { describe, it, expect } from '@ohos/hypium';
import { StatementCancellationFlight } from
  '../../main/ets/workers/StatementCancellationFlight';

export default function statementCancellationFlightTest() {
  describe('StatementCancellationFlight', () => {
    it('joinsAnInFlightSuccessfulCancellationWithoutASecondCall', 0, async () => {
      const flight = new StatementCancellationFlight();
      const deferred = new DeferredVoid();
      let calls = 0;
      const cancel = (): Promise<void> => {
        calls++;
        return deferred.promise;
      };

      const truncation = flight.request(cancel, false);
      const promoted = flight.request(cancel, true);
      expect(calls).assertEqual(1);
      deferred.resolve();
      await truncation;
      await promoted;

      expect(calls).assertEqual(1);
      expect(flight.succeeded).assertTrue();
    });

    it('retriesExactlyOnceAfterTheJoinedTruncationCancellationFails', 0, async () => {
      const flight = new StatementCancellationFlight();
      const first = new DeferredVoid();
      const second = new DeferredVoid();
      let calls = 0;
      const cancel = (): Promise<void> => {
        calls++;
        return calls === 1 ? first.promise : second.promise;
      };

      const truncation = flight.request(cancel, false);
      const promoted = flight.request(cancel, true);
      expect(calls).assertEqual(1);
      first.reject(new Error('first failed'));
      let truncationFailed = false;
      try {
        await truncation;
      } catch (error) {
        truncationFailed = true;
      }
      expect(truncationFailed).assertTrue();
      expect(calls).assertEqual(2);
      second.resolve();
      await promoted;

      expect(calls).assertEqual(2);
      expect(flight.succeeded).assertTrue();
    });
  });
}

class DeferredVoid {
  promise: Promise<void>;
  resolve: () => void = (): void => {};
  reject: (error: Object) => void = (error: Object): void => {};

  constructor() {
    this.promise = new Promise<void>((resolve: () => void,
      reject: (error: Object) => void): void => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}
