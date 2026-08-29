import { describe, expect, it } from '@ohos/hypium';
import { RootShutdownCoordinator, RootShutdownPort } from
  '../../main/ets/app/services/RootShutdownCoordinator';

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: (value: T) => void = (value: T): void => {};
  private rejectPromise: (error: Object) => void = (error: Object): void => {};

  constructor() {
    this.promise = new Promise<T>((resolve: (value: T) => void, reject: (error: Object) => void): void => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    this.resolvePromise(value);
  }

  reject(error: Object): void {
    this.rejectPromise(error);
  }
}

class FakeRootShutdownPort implements RootShutdownPort {
  readonly operations: string[] = [];
  disposeResult: Promise<void> = Promise.resolve();
  shutdownResult: Promise<void> = Promise.resolve();

  disposeMetrics(): Promise<void> {
    this.operations.push('dispose-metrics');
    return this.disposeResult;
  }

  shutdownWorker(): Promise<void> {
    this.operations.push('shutdown-worker');
    return this.shutdownResult;
  }

  reportDiagnostic(diagnostic: string): void {
    this.operations.push('diagnostic:' + diagnostic);
  }
}

export default function rootShutdownCoordinatorTest(): void {
  describe('RootShutdownCoordinator', () => {
    it('startsWorkerShutdownAfterMetricsDisposalFails', 0, async () => {
      const coordinator = new RootShutdownCoordinator();
      const port = new FakeRootShutdownPort();
      const disposal = new Deferred<void>();
      const shutdown = new Deferred<void>();
      port.disposeResult = disposal.promise;
      port.shutdownResult = shutdown.promise;

      const operation = coordinator.shutdown(port);
      disposal.reject(new Error('raw metrics close failure'));
      await flush();

      expect(port.operations.join(',')).assertEqual(
        'dispose-metrics,diagnostic:Server metrics close failed,shutdown-worker');
      shutdown.resolve();
      await operation;
    });

    it('doesNotHideWorkerShutdownFailureAfterMetricsDisposalSucceeds', 0, async () => {
      const coordinator = new RootShutdownCoordinator();
      const port = new FakeRootShutdownPort();
      port.shutdownResult = Promise.reject(new Error('raw worker shutdown failure'));
      let rejected = false;

      await coordinator.shutdown(port).then(
        (): void => {},
        (): void => { rejected = true; }
      );

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual('dispose-metrics,shutdown-worker');
    });
  });
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}
