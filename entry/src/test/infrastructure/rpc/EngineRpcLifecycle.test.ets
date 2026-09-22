import { describe, expect, it } from '@ohos/hypium';
import { ConnectionConfig, DatabaseSessionStatus, OrcaSqlError, OrcaSqlErrorKind, QueryOptions,
  SslMode } from '@arkdb/mysql';
import { RPC_PROTOCOL_VERSION, RpcEvent, RpcRequest, RpcResponse } from
  '../../../main/ets/infrastructure/rpc/RpcMessages';
import { EngineRpcClient, EngineRpcTimerPort, TestResult } from
  '../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { FakeEngineWorkerPort } from './FakeEngineWorkerPort';

class FakeRpcTimerPort implements EngineRpcTimerPort {
  now: number = 1000;
  scheduledTimeouts: number[] = [];
  private nextId: number = 1;
  private callbacks: Map<number, () => void> = new Map();

  nowMs(): number {
    return this.now;
  }

  schedule(handler: () => void, timeoutMs: number): number {
    const id = this.nextId;
    this.nextId++;
    this.scheduledTimeouts.push(timeoutMs);
    this.callbacks.set(id, handler);
    return id;
  }

  cancel(timerId: number): void {
    this.callbacks.delete(timerId);
  }

  activeCount(): number {
    return this.callbacks.size;
  }

  fireAll(): number {
    const callbacks: (() => void)[] = [];
    this.callbacks.forEach((callback: () => void): void => {
      callbacks.push(callback);
    });
    this.callbacks.clear();
    for (const callback of callbacks) callback();
    return callbacks.length;
  }
}

class MalformedRpcResponse {
  version: number = RPC_PROTOCOL_VERSION;
  messageType: string = 'response';
  id: number = 0;
  op: string = 'listDatabases';
  ok: boolean = true;
}

class MalformedRpcEvent {
  version: number = RPC_PROTOCOL_VERSION;
  messageType: string = 'event';
  requestId: number = 999;
}

export default function engineRpcLifecycleTest(): void {
  describe('EngineRpcLifecycle', () => {
    it('boundsEveryOpeningPathAndCancelsOnlyItsOriginatingWorkerRequest', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const config = new ConnectionConfig();
      config.connectTimeoutMs = 25;
      config.ssl.mode = SslMode.DISABLED;
      let timeouts = 0;
      const test = client.testConnection(config, '').catch((error: Object): void => {
        if ((error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout) timeouts++;
      });
      const browser = client.openSession('browser-profile', config, '').catch((error: Object): void => {
        if ((error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout) timeouts++;
      });
      const editor = client.openEditorSession('editor-profile', 'editor-session', 'tab', config, '')
        .catch((error: Object): void => {
          if ((error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout) timeouts++;
        });
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
      const scheduled = timers.fireAll();
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
      const timedOut = timeouts;
      const pending = client.pendingRequestCount;
      const terminations = worker.terminationCount();
      expect(worker.postedCount()).assertEqual(7);
      for (let index = 0; index < 3; index++) {
        const request = worker.postedRequest(index + 1);
        const cancel = worker.postedRequest(index + 4);
        expect(cancel.op).assertEqual('cancelOpening');
        expect(cancel.targetRequestId).assertEqual(request.id);
        expect(request.openDeadlineMs).assertEqual(1025);
        const late = responseFor(request);
        late.ok = true;
        worker.emitMessage(late);
      }
      const unrelated = client.listDatabases('unrelated');
      const response = responseFor(worker.postedRequest(7));
      response.ok = true;
      response.dataJson = '[]';
      worker.emitMessage(response);
      expect((await unrelated).length).assertEqual(0);
      client.terminate();
      await Promise.all([test, browser, editor]);

      expect(scheduled).assertEqual(3);
      expect(timedOut).assertEqual(3);
      expect(pending).assertEqual(0);
      expect(terminations).assertEqual(0);
    });

    it('timesOutPermissionActivationWithoutPostingItsLateContinuation', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let finishPermission: () => void = (): void => {};
      const permission = new Promise<void>((resolve: () => void): void => { finishPermission = resolve; });
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers,
        (config: ConnectionConfig): Promise<void> => permission);
      const config = new ConnectionConfig();
      config.connectTimeoutMs = 25;
      const outcome = client.openSession('profile', config, '').then(
        (): boolean => false,
        (error: Object): boolean => (error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout);
      timers.fireAll();
      expect(await outcome).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
      finishPermission();
      for (let turn = 0; turn < 16; turn++) await Promise.resolve();
      expect(worker.postedCount()).assertEqual(1);
      expect(timers.activeCount()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
    });

    it('preservesTheOriginalMonotonicBudgetAcrossPermissionActivationAndPosting', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers,
        (config: ConnectionConfig): Promise<void> => {
          timers.now += 10;
          return Promise.resolve();
        });
      const config = new ConnectionConfig();
      config.connectTimeoutMs = 25;
      const opening = client.openSession('profile', config, '');
      for (let turn = 0; turn < 16; turn++) await Promise.resolve();
      const request = worker.postedRequest(1);
      expect(request.openDeadlineMs).assertEqual(1025);
      expect(request.connectTimeoutMs).assertEqual(25);
      expect(timers.scheduledTimeouts[0]).assertEqual(25);
      expect(timers.scheduledTimeouts[1]).assertEqual(5015);
      const response = responseFor(request);
      response.ok = true;
      worker.emitMessage(response);
      expect((await opening).ok).assertTrue();
      expect(timers.fireAll()).assertEqual(0);
      expect(worker.postedCount()).assertEqual(2);
    });

    it('rejectsLatePermissionSuccessEvenBeforeItsTimerRuns', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers,
        (config: ConnectionConfig): Promise<void> => {
          timers.now += 25;
          return Promise.resolve();
        });
      const config = new ConnectionConfig();
      config.connectTimeoutMs = 25;
      const timedOut = await client.testConnection(config, '').then(
        (): boolean => false,
        (error: Object): boolean => (error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout);
      expect(timedOut).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
      expect(timers.activeCount()).assertEqual(0);
    });

    it('cancelsAnOpeningWhenASuccessResponseArrivesAfterItsWatchdogBudget', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker, timers);
      const config = new ConnectionConfig();
      config.connectTimeoutMs = 25;
      const opening = client.openSession('profile', config, '').then(
        (): boolean => false,
        (error: Object): boolean => (error as OrcaSqlError).kind === OrcaSqlErrorKind.Timeout);
      for (let turn = 0; turn < 16; turn++) await Promise.resolve();
      const request = worker.postedRequest(1);
      const response = responseFor(request);
      response.ok = true;
      timers.now += 5025;
      worker.emitMessage(response);
      expect(await opening).assertTrue();
      expect(worker.postedRequest(2).op).assertEqual('cancelOpening');
      expect(worker.postedRequest(2).targetRequestId).assertEqual(request.id);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
    });

    it('rejectsPendingRequestsAndCancelsTheirTimersWhenWorkerExits', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);

      const first = client.listDatabases('profile-a').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const second = client.listDatabases('profile-b').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      expect(client.pendingRequestCount).assertEqual(2);
      expect(timers.activeCount()).assertEqual(2);
      expect(worker.postedCount()).assertEqual(3);

      worker.emitExit(1);

      const rejected = await Promise.all([first, second]);
      expect(rejected[0]).assertTrue();
      expect(rejected[1]).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(timers.fireAll()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('handlesExitFollowedByErrorOnlyOnce', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let rejections = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => {
          rejections++;
          return true;
        }
      );

      worker.emitExit(1);
      worker.emitError('late error');

      expect(await operation).assertTrue();
      expect(rejections).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('handlesErrorFollowedByExitOnlyOnce', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let failureMessage = '';
      let rejections = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
        failureMessage = message;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => {
          rejections++;
          return true;
        }
      );

      worker.emitError('private runtime detail');
      worker.emitExit(1);

      expect(await operation).assertTrue();
      expect(rejections).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
      expect(failureMessage).assertEqual('Engine Worker failed.');
      expect(worker.terminationCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('handlesExplicitTerminationFollowedByExitOnlyOnce', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let rejections = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => {
          rejections++;
          return true;
        }
      );

      client.terminate();
      worker.emitExit(0);

      expect(await operation).assertTrue();
      expect(rejections).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('rejectsRequestsAfterTerminalFailureWithoutPosting', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      worker.emitExit(1);
      const postedBeforeRequest = worker.postedCount();
      let rejected = false;

      try {
        await client.listDatabases('profile');
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(worker.postedCount()).assertEqual(postedBeforeRequest);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('keepsACompletedResponseSettledWhenExitFollowsImmediately', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let resolutions = 0;
      let rejections = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): number => {
          resolutions++;
          return value.length;
        },
        (error: Object): number => {
          rejections++;
          return -1;
        }
      );
      const response = responseFor(worker.postedRequest(1));
      response.ok = true;
      response.dataJson = '[]';

      worker.emitMessage(response);
      worker.emitExit(1);

      expect(await operation).assertEqual(0);
      expect(resolutions).assertEqual(1);
      expect(rejections).assertEqual(0);
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
    });

    it('marksACompletedExecutionHandleUnavailableAfterExit', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const response = responseFor(worker.postedRequest(1));
      response.ok = true;

      worker.emitMessage(response);
      worker.emitExit(1);

      expect((await execution.finalResponse).ok).assertTrue();
      expect(execution.workerAvailable).assertFalse();
    });

    it('doesNotPostAnImmediateChunkAcknowledgementAfterExit', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      expect(worker.postedCount()).assertEqual(2);

      worker.emitExit(1);
      execution.acknowledge(1);

      expect(await rejected).assertTrue();
      expect(worker.postedCount()).assertEqual(2);
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('routesChunkAcknowledgementPostingFailureThroughTerminalCleanup', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      expect(execution.requestWasPosted).assertTrue();
      worker.failNextPost();

      execution.acknowledge(1);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.postedCount()).assertEqual(2);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsAGuardedUiResultWhenExitFollowsItsResponse', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const operation = client.guardLifecycle(client.listDatabases('profile')).then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const response = responseFor(worker.postedRequest(1));
      response.ok = true;
      response.dataJson = '[]';

      worker.emitMessage(response);
      worker.emitExit(1);

      expect(await operation).assertTrue();
    });

    it('rejectsAGuardedPreflightImmediatelyWhenTheWorkerExits', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      let resolvePreflight: (value: string) => void = (value: string): void => {};
      const preflight = new Promise<string>((resolve: (value: string) => void): void => {
        resolvePreflight = resolve;
      });
      let rejected = false;
      const guarded = client.guardLifecycle(preflight).then(
        (value: string): void => {},
        (error: Object): void => {
          rejected = true;
        }
      );

      worker.emitExit(1);
      await Promise.resolve();

      expect(rejected).assertTrue();
      resolvePreflight('late');
      await guarded;
    });

    it('doesNotPostAfterAGuardedPreflightOutlivesItsOriginatingWorker', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      let resolvePreflight: (value: string) => void = (value: string): void => {};
      const preflight = new Promise<string>((resolve: (value: string) => void): void => {
        resolvePreflight = resolve;
      });
      const operation = client.guardLifecycle(preflight.then(
        (value: string): Promise<string[]> => client.listDatabases('profile')
      )).then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );

      worker.emitExit(1);
      resolvePreflight('late');

      expect(await operation).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
    });

    it('returnsTheTerminalErrorWhenTheClientTerminatedDuringPost', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      worker.failNextPost();
      const operation = client.listDatabases('profile');
      let message = '';

      try {
        await client.guardLifecycle(operation);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).assertEqual('Engine Worker disconnected; reconnect to continue.');
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('rejectsEveryPendingRequestForAnUnsupportedResponseVersion', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let rejections = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const first = client.listDatabases('profile-a').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => {
          rejections++;
          return true;
        }
      );
      const second = client.listDatabases('profile-b').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => {
          rejections++;
          return true;
        }
      );
      const response = responseFor(worker.postedRequest(1));
      response.version = RPC_PROTOCOL_VERSION + 1;

      worker.emitMessage(response);
      worker.emitExit(1);

      const rejected = await Promise.all([first, second]);
      expect(rejected[0]).assertTrue();
      expect(rejected[1]).assertTrue();
      expect(rejections).assertEqual(2);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(timers.fireAll()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsPendingWorkWhenTheResponseOperationDoesNotMatch', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const response = responseFor(worker.postedRequest(1));
      response.op = 'commit';

      worker.emitMessage(response);

      expect(await operation).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsPendingWorkWhenTheResponseContextDoesNotMatch', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const response = responseFor(worker.postedRequest(1));
      response.profileId = 'other-profile';
      response.ok = true;
      response.dataJson = '[]';

      worker.emitMessage(response);

      expect(await operation).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('ignoresAValidLateResponseWithAnUnknownIdentity', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const response = new RpcResponse();
      response.id = 999;
      response.op = 'listDatabases';
      response.ok = true;
      response.dataJson = '[]';

      worker.emitMessage(response);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
      expect(failureNotifications).assertEqual(0);
    });

    it('terminatesForAnUnsupportedResponseVersionWithoutAPendingRequest', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const response = new RpcResponse();
      response.id = 999;
      response.version = RPC_PROTOCOL_VERSION + 1;
      response.op = 'late';

      worker.emitMessage(response);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAResponseWithTheReservedZeroIdentity', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const response = new RpcResponse();
      response.id = 0;
      response.op = 'listDatabases';

      worker.emitMessage(response);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsActiveWorkForAnUnsupportedEventVersionAndIgnoresLateEvents', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      let streamEvents = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {
          streamEvents++;
        });
      const finiteRequest = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const executionRejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const event = new RpcEvent();
      event.version = RPC_PROTOCOL_VERSION + 1;
      event.requestId = execution.requestId;
      event.op = 'executeStatement';
      event.event = 'rowChunk';
      event.resultSetId = 'result';
      event.sequence = 1;

      worker.emitMessage(event);
      worker.emitMessage(event);

      expect(await executionRejected).assertTrue();
      expect(await finiteRequest).assertTrue();
      expect(streamEvents).assertEqual(0);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(timers.fireAll()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAnUnsupportedEventVersionWithoutAPendingRequest', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const event = new RpcEvent();
      event.version = RPC_PROTOCOL_VERSION + 1;
      event.requestId = 999;
      event.op = 'executeStatement';
      event.event = 'progress';

      worker.emitMessage(event);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsPendingWorkForAMalformedCurrentVersionResponse', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );
      const response = new MalformedRpcResponse();
      response.id = worker.postedRequest(1).id;

      worker.emitMessage(response);

      expect(await operation).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAMalformedCurrentVersionEvent', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);

      worker.emitMessage(new MalformedRpcEvent());

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAnEventWithoutAnOperation', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const event = new RpcEvent();
      event.requestId = 999;
      event.event = 'progress';

      worker.emitMessage(event);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAnEventFromANonStreamingOperation', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const event = new RpcEvent();
      event.requestId = 999;
      event.op = 'listDatabases';
      event.event = 'progress';

      worker.emitMessage(event);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAnUnknownEventName', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const event = new RpcEvent();
      event.requestId = 999;
      event.op = 'executeStatement';
      event.event = 'future';

      worker.emitMessage(event);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAResultEventWithoutAResultIdentity', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const event = eventFor(worker.postedRequest(1), 'resultStart');

      worker.emitMessage(event);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForARowChunkWithTheReservedZeroSequence', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const event = eventFor(worker.postedRequest(1), 'rowChunk');
      event.resultSetId = 'result';
      event.sequence = 0;

      worker.emitMessage(event);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesWhenTheFirstRowChunkDoesNotStartAtSequenceOne', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const start = eventFor(worker.postedRequest(1), 'resultStart');
      start.resultSetId = 'result';
      worker.emitMessage(start);
      const event = eventFor(worker.postedRequest(1), 'rowChunk');
      event.resultSetId = 'result';
      event.sequence = 2;

      worker.emitMessage(event);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesForAResultStartWithAnOutOfOrderResultIndex', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const event = eventFor(worker.postedRequest(1), 'resultStart');
      event.resultSetId = 'statement:1';
      event.resultIndex = 1;

      worker.emitMessage(event);

      expect(await rejected).assertTrue();
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('terminatesForARowChunkFromAnUnknownResultSet', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let streamEvents = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {
          streamEvents++;
        });
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const start = eventFor(worker.postedRequest(1), 'resultStart');
      start.resultSetId = 'statement:0';
      worker.emitMessage(start);
      const chunk = eventFor(worker.postedRequest(1), 'rowChunk');
      chunk.resultSetId = 'other:0';
      chunk.sequence = 1;

      worker.emitMessage(chunk);

      expect(await rejected).assertTrue();
      expect(streamEvents).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('terminatesWhenTheStreamConsumerRejectsARowChunkPayload', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {
          if (event.event === 'rowChunk') throw new Error('Invalid row-chunk payload.');
        });
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const start = eventFor(worker.postedRequest(1), 'resultStart');
      start.resultSetId = 'statement:0';
      worker.emitMessage(start);
      const chunk = eventFor(worker.postedRequest(1), 'rowChunk');
      chunk.resultSetId = 'statement:0';
      chunk.sequence = 1;
      chunk.dataJson = '{malformed';

      worker.emitMessage(chunk);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.postedCount()).assertEqual(2);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('terminatesWhenTheFinalResponseArrivesBeforeResultEnd', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const start = eventFor(worker.postedRequest(1), 'resultStart');
      start.resultSetId = 'statement:0';
      worker.emitMessage(start);
      const response = responseFor(worker.postedRequest(1));
      response.ok = true;

      worker.emitMessage(response);

      expect(await rejected).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('acceptsAnErrorResponseBeforeResultEnd', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
      const start = eventFor(worker.postedRequest(1), 'resultStart');
      start.resultSetId = 'statement:0';
      worker.emitMessage(start);
      const response = responseFor(worker.postedRequest(1));
      response.ok = false;
      response.errorKind = 'server';
      response.errorMessage = 'Streaming failed';

      worker.emitMessage(response);

      expect((await execution.finalResponse).errorKind).assertEqual('server');
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
    });

    it('rejectsANonStreamingRequestTargetedByAStreamEvent', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const operation = client.commit('profile', 'session').then(
        (status: DatabaseSessionStatus): boolean => false,
        (error: Object): boolean => true
      );
      const event = new RpcEvent();
      event.requestId = worker.postedRequest(1).id;
      event.op = 'executeStatement';
      event.event = 'progress';

      worker.emitMessage(event);

      expect(await operation).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
      expect(failureNotifications).assertEqual(1);
    });

    it('rejectsAStreamEventWithMismatchedExecutionContext', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      let streamEvents = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const execution = client.executeStatement('profile', 'session', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {
          streamEvents++;
        });
      const rejected = execution.finalResponse.then(
        (response: RpcResponse): boolean => false,
        (error: Object): boolean => true
      );
      const event = new RpcEvent();
      event.requestId = execution.requestId;
      event.op = 'executeStatement';
      event.event = 'progress';
      event.profileId = 'other-profile';
      event.sessionId = 'session';
      event.sessionKind = 'editor';
      event.runId = 'run';
      event.statementId = 'statement';

      worker.emitMessage(event);
      const terminationsAfterEvent = worker.terminationCount();
      worker.emitExit(1);

      expect(await rejected).assertTrue();
      expect(terminationsAfterEvent).assertEqual(1);
      expect(streamEvents).assertEqual(0);
      expect(failureNotifications).assertEqual(1);
    });

    it('ignoresAValidLateEventWithAnUnknownIdentity', 0, () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const event = new RpcEvent();
      event.requestId = 999;
      event.op = 'executeStatement';
      event.event = 'progress';

      worker.emitMessage(event);

      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
      expect(failureNotifications).assertEqual(0);
    });

    it('isolatesFailureListenerErrorsFromPendingCleanup', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {
        throw new Error('listener failed');
      }, worker, timers);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );

      worker.emitExit(1);

      expect(await operation).assertTrue();
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(1);
    });

    it('routesMessageErrorsThroughTheSameTerminalCleanup', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );

      worker.emitMessageError();
      worker.emitExit(1);

      expect(await operation).assertTrue();
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
    });

    it('routesRequestPostingFailureThroughTerminalCleanup', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const timers = new FakeRpcTimerPort();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker, timers);
      worker.failNextPost();

      const operation = client.listDatabases('profile').then(
        (value: string[]): boolean => false,
        (error: Object): boolean => true
      );

      expect(await operation).assertTrue();
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(worker.postedCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(timers.activeCount()).assertEqual(0);
    });

    it('surfacesInitializationPostingFailureAsARejectedOperation', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      worker.failNextPost();
      let failureNotifications = 0;
      const client = new EngineRpcClient('', 0, (message: string): void => {
        failureNotifications++;
      }, worker);
      expect(failureNotifications).assertEqual(0);
      let rejected = false;
      try {
        await client.listDatabases('profile');
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(failureNotifications).assertEqual(1);
      expect(worker.terminationCount()).assertEqual(1);
      expect(worker.postedCount()).assertEqual(0);
    });

    it('doesNotPostASupersededBrowserOpenAfterPreflight', 0, async () => {
      const worker = new FakeEngineWorkerPort();
      const client = new EngineRpcClient('', 0, (message: string): void => {}, worker);
      const rejected = client.openSession('profile', new ConnectionConfig(), '',
        (): boolean => false).then(
        (result: TestResult): boolean => false,
        (error: Object): boolean => true
      );

      expect(await rejected).assertTrue();
      expect(worker.postedCount()).assertEqual(1);
      expect(client.pendingRequestCount).assertEqual(0);
      expect(worker.terminationCount()).assertEqual(0);
    });
  });
}

function responseFor(request: RpcRequest): RpcResponse {
  const response = new RpcResponse();
  response.id = request.id;
  response.op = request.op;
  response.profileId = request.profileId;
  response.sessionId = request.sessionId;
  response.sessionKind = request.sessionKind;
  response.runId = request.runId;
  response.statementId = request.statementId;
  return response;
}

function eventFor(request: RpcRequest, eventName: string): RpcEvent {
  const event = new RpcEvent();
  event.requestId = request.id;
  event.op = request.op;
  event.event = eventName;
  event.profileId = request.profileId;
  event.sessionId = request.sessionId;
  event.sessionKind = request.sessionKind;
  event.runId = request.runId;
  event.statementId = request.statementId;
  return event;
}
