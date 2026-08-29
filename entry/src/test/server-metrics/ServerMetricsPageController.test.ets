import { describe, expect, it } from '@ohos/hypium';
import { DbKind, ConnectionProfile } from '../../main/ets/features/connections/model/ConnectionProfile';
import { TestResult } from '../../main/ets/infrastructure/rpc/EngineRpcClient';
import { OrcaSqlError, OrcaSqlErrorKind, SslMode, InnoDbSnapshot, QueryActivitySnapshot,
  ReplicationSnapshot, ServerMetricsCategory, ServerOverviewSnapshot, ServerProcessSnapshot } from
  '@arkdb/mysql';
import { ServerMetricsLoadState } from
  '../../main/ets/features/server-metrics/model/ServerMetricsState';
import { ServerMetricsPageController, ServerMetricsPagePort, ServerMetricsPaneRenderModel } from
  '../../main/ets/features/server-metrics/services/ServerMetricsPageController';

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

class FakePagePort implements ServerMetricsPagePort {
  operations: string[] = [];
  passwordResults: Promise<string>[] = [];
  openResults: Promise<TestResult>[] = [];
  closeMetricsResults: Promise<void>[] = [];
  closeProfileResults: Promise<void>[] = [];
  overviewResults: Promise<ServerMetricsCategory<ServerOverviewSnapshot>>[] = [];
  processResults: Promise<ServerMetricsCategory<ServerProcessSnapshot>>[] = [];
  innoDbResults: Promise<ServerMetricsCategory<InnoDbSnapshot>>[] = [];
  queryActivityResults: Promise<ServerMetricsCategory<QueryActivitySnapshot>>[] = [];
  replicationResults: Promise<ServerMetricsCategory<ReplicationSnapshot>>[] = [];

  getPassword(profileId: string): Promise<string> {
    this.operations.push('password');
    return this.next(this.passwordResults, (): Promise<string> => Promise.resolve('password'));
  }

  openMetrics(profile: ConnectionProfile, password: string): Promise<TestResult> {
    this.operations.push('open-metrics');
    return this.next(this.openResults, (): Promise<TestResult> => Promise.resolve(openResult()));
  }

  closeMetricsSession(profileId: string): Promise<void> {
    this.operations.push('close-metrics');
    return this.next(this.closeMetricsResults, (): Promise<void> => Promise.resolve());
  }

  closeProfile(profileId: string): Promise<void> {
    this.operations.push('close-profile');
    return this.next(this.closeProfileResults, (): Promise<void> => Promise.resolve());
  }

  readServerOverview(profileId: string): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> {
    this.operations.push('overview');
    return this.next(this.overviewResults,
      (): Promise<ServerMetricsCategory<ServerOverviewSnapshot>> =>
        Promise.reject(OrcaSqlError.protocol('unplanned overview')));
  }

  listServerProcesses(profileId: string,
    limit: number): Promise<ServerMetricsCategory<ServerProcessSnapshot>> {
    this.operations.push('processes');
    return this.next(this.processResults,
      (): Promise<ServerMetricsCategory<ServerProcessSnapshot>> =>
        Promise.reject(OrcaSqlError.protocol('unplanned processes')));
  }

  readInnoDbMetrics(profileId: string): Promise<ServerMetricsCategory<InnoDbSnapshot>> {
    this.operations.push('innodb');
    return this.next(this.innoDbResults,
      (): Promise<ServerMetricsCategory<InnoDbSnapshot>> =>
        Promise.reject(OrcaSqlError.protocol('unplanned innodb')));
  }

  readQueryActivity(profileId: string): Promise<ServerMetricsCategory<QueryActivitySnapshot>> {
    this.operations.push('query-activity');
    return this.next(this.queryActivityResults,
      (): Promise<ServerMetricsCategory<QueryActivitySnapshot>> =>
        Promise.reject(OrcaSqlError.protocol('unplanned query activity')));
  }

  readReplicationStatus(profileId: string): Promise<ServerMetricsCategory<ReplicationSnapshot>> {
    this.operations.push('replication');
    return this.next(this.replicationResults,
      (): Promise<ServerMetricsCategory<ReplicationSnapshot>> =>
        Promise.reject(OrcaSqlError.protocol('unplanned replication')));
  }

  private next<T>(values: Promise<T>[], fallback: () => Promise<T>): Promise<T> {
    return values.length === 0 ? fallback() : values.shift()!;
  }
}

export default function serverMetricsPageControllerTest(): void {
  describe('ServerMetricsPageController', () => {
    it('publishesNullThenReadyAndRetainsTheSameProfile', 0, async () => {
      const port = new FakePagePort();
      let sawOpeningWithoutModel = false;
      let sawReadyModel = false;
      const controller = new ServerMetricsPageController(port,
        (renderModel: ServerMetricsPaneRenderModel): void => {
          sawOpeningWithoutModel = sawOpeningWithoutModel ||
            (renderModel.opening && renderModel.viewModel === null);
          sawReadyModel = sawReadyModel ||
            (!renderModel.opening && renderModel.viewModel !== null);
        });

      await controller.open(profile('profile'));
      const firstModel = controller.renderModel.viewModel;
      await controller.open(profile('profile'));

      expect(sawOpeningWithoutModel).assertTrue();
      expect(sawReadyModel).assertTrue();
      expect(firstModel === null).assertFalse();
      expect(controller.renderModel.viewModel === firstModel).assertTrue();
      expect(controller.renderModel.viewModel!.state.status).assertEqual(ServerMetricsLoadState.Idle);
      expect(port.operations.join(',')).assertEqual('password,open-metrics');
    });

    it('closesTheProfileOnceWhenNavigationAbandonsPasswordLookup', 0, async () => {
      const port = new FakePagePort();
      const password = new Deferred<string>();
      port.passwordResults.push(password.promise);
      const controller = new ServerMetricsPageController(port);

      const opening = controller.open(profile('profile'));
      await flush();
      const disposal = controller.disposeForTransition('');
      await flush();

      expect(port.operations.join(',')).assertEqual('password,close-metrics');
      password.resolve('password');
      await opening;
      await disposal;

      expect(controller.renderModel.viewModel).assertNull();
      expect(controller.renderModel.profileId).assertEqual('');
      expect(port.operations.join(',')).assertEqual('password,close-metrics');
    });

    it('doesNotCloseANewSameProfileSessionAfterAStalePasswordLookupResolves', 0, async () => {
      const port = new FakePagePort();
      const stalePassword = new Deferred<string>();
      port.passwordResults.push(stalePassword.promise);
      const controller = new ServerMetricsPageController(port);

      const staleOpening = controller.open(profile('profile'));
      await flush();
      await controller.disposeForTransition('');
      stalePassword.resolve('password');
      const currentOpening = controller.open(profile('profile'));
      await currentOpening;
      await staleOpening;
      await flush();

      expect(controller.renderModel.viewModel === null).assertFalse();
      expect(port.operations.join(',')).assertEqual(
        'password,close-metrics,password,open-metrics');
    });

    it('disposesAReadyMetricsSessionWhenNavigationLeavesThePage', 0, async () => {
      const port = new FakePagePort();
      const controller = new ServerMetricsPageController(port);

      await controller.open(profile('profile'));
      await controller.disposeForTransition('');

      expect(controller.renderModel.viewModel).assertNull();
      expect(controller.renderModel.profileId).assertEqual('');
      expect(port.operations.join(',')).assertEqual('password,open-metrics,close-metrics');
    });

    it('waitsForThePreviousMetricsCloseBeforeOpeningAnotherProfile', 0, async () => {
      const port = new FakePagePort();
      const closeMetrics = new Deferred<void>();
      port.closeMetricsResults.push(closeMetrics.promise);
      const controller = new ServerMetricsPageController(port);

      await controller.open(profile('previous'));
      const openingNext = controller.open(profile('next'));
      await flush();
      expect(port.operations.join(',')).assertEqual('password,open-metrics,close-metrics');
      closeMetrics.resolve();
      await openingNext;

      expect(controller.renderModel.profileId).assertEqual('next');
      expect(controller.renderModel.viewModel === null).assertFalse();
      expect(port.operations.join(',')).assertEqual(
        'password,open-metrics,close-metrics,password,open-metrics');
    });

    it('stopsTheReplacementOpenWhenThePreviousMetricsCloseFails', 0, async () => {
      const port = new FakePagePort();
      port.closeMetricsResults.push(Promise.reject(OrcaSqlError.network('raw metrics close failure')));
      const controller = new ServerMetricsPageController(port);
      let rejected = false;

      await controller.open(profile('previous'));
      await controller.open(profile('next')).then(
        (): void => {},
        (): void => { rejected = true; });

      expect(rejected).assertTrue();
      expect(controller.renderModel.opening).assertFalse();
      expect(controller.renderModel.profileId).assertEqual('next');
      expect(controller.renderModel.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Network);
      expect(port.operations.join(',')).assertEqual('password,open-metrics,close-metrics');
    });

    it('returnsAFinalCloseFailureToProfileTeardownCallers', 0, async () => {
      const port = new FakePagePort();
      port.closeProfileResults.push(Promise.reject(OrcaSqlError.protocol('raw profile close failure')));
      const controller = new ServerMetricsPageController(port);
      let rejected = false;

      await controller.open(profile('profile'));
      await controller.teardownProfile('profile').then(
        (): void => {},
        (): void => { rejected = true; });

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual(
        'password,open-metrics,close-metrics,close-profile');
    });

    it('publishesDistinctRenderModelsForOpeningReadyRefreshAndDisposedStates', 0, async () => {
      const port = new FakePagePort();
      let openingModel: ServerMetricsPaneRenderModel | null = null;
      const controller = new ServerMetricsPageController(port,
        (renderModel: ServerMetricsPaneRenderModel): void => {
          if (renderModel.opening) openingModel = renderModel;
        });

      await controller.open(profile('profile'));
      const readyModel = controller.renderModel;
      await controller.refresh();
      const updatedModel = controller.renderModel;
      await controller.disposeForTransition('');
      const disposedModel = controller.renderModel;

      expect(openingModel === null).assertFalse();
      expect(openingModel!.viewModel).assertNull();
      expect(readyModel.viewModel === null).assertFalse();
      expect(updatedModel.viewModel === readyModel.viewModel).assertTrue();
      expect(disposedModel.viewModel).assertNull();
      expect(openingModel !== readyModel).assertTrue();
      expect(readyModel !== updatedModel).assertTrue();
      expect(updatedModel !== disposedModel).assertTrue();
    });

    it('keepsTheDriverCapabilityOutsideMetricsOpenFailureAndPublishesOnlyTypedErrorMetadata', 0,
      async () => {
        const port = new FakePagePort();
        const diagnostics: string[] = [];
        let capability = true;
        port.openResults.push(Promise.reject(OrcaSqlError.network('raw open failure')));
        const controller = new ServerMetricsPageController(port,
          (): void => {}, (diagnostic: string): void => { diagnostics.push(diagnostic); });

        await controller.open(profile('profile'));

        expect(capability).assertTrue();
        expect(controller.renderModel.viewModel).assertNull();
        expect(controller.renderModel.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Network);
        expect(JSON.stringify(controller.renderModel).indexOf('raw open failure')).assertEqual(-1);
        expect(diagnostics.length).assertEqual(0);
      });

    it('waitsForCurrentOpenFailureCleanupBeforeAllowingARetry', 0, async () => {
      const port = new FakePagePort();
      const close = new Deferred<void>();
      port.openResults.push(Promise.reject(OrcaSqlError.timeout('open timed out')));
      port.closeMetricsResults.push(close.promise);
      const controller = new ServerMetricsPageController(port);

      const opening = controller.open(profile('profile'));
      await flush();
      const repeated = controller.open(profile('profile'));

      expect(opening === repeated).assertTrue();
      expect(controller.renderModel.opening).assertFalse();
      expect(controller.renderModel.lifecycleErrorKind).assertEqual(OrcaSqlErrorKind.Timeout);
      expect(port.operations.join(',')).assertEqual('password,open-metrics,close-metrics');

      close.resolve();
      await opening;
      await controller.open(profile('profile'));

      expect(port.operations.join(',')).assertEqual(
        'password,open-metrics,close-metrics,close-metrics,password,open-metrics');
      expect(controller.renderModel.viewModel === null).assertFalse();
    });

    it('publishesRefreshAndPollingErrorsWithoutLeakingRawErrorText', 0, async () => {
      const refreshPort = new FakePagePort();
      refreshPort.overviewResults.push(Promise.reject(OrcaSqlError.network('raw refresh failure')));
      const refreshController = new ServerMetricsPageController(refreshPort);
      await refreshController.open(profile('refresh'));

      await refreshController.refresh();

      expect(refreshController.renderModel.viewModel!.state.status)
        .assertEqual(ServerMetricsLoadState.Disconnected);
      expect(refreshController.renderModel.viewModel!.state.lifecycleErrorKind)
        .assertEqual(OrcaSqlErrorKind.Network);
      expect(JSON.stringify(refreshController.renderModel).indexOf('raw refresh failure')).assertEqual(-1);

      const pollPort = new FakePagePort();
      enqueueNonFatalFailures(pollPort);
      const pollController = new ServerMetricsPageController(pollPort);
      await pollController.open(profile('poll'));

      await pollController.togglePolling();

      expect(pollController.renderModel.viewModel!.state.status).assertEqual(ServerMetricsLoadState.Error);
      expect(pollController.renderModel.viewModel!.state.overview.errorKind)
        .assertEqual(OrcaSqlErrorKind.Server);
      await pollController.disposeForTransition('');
    });

  });
}

function profile(id: string): ConnectionProfile {
  return {
    id: id,
    name: id,
    host: 'host',
    port: 3306,
    user: 'user',
    kind: DbKind.MySQL,
    ssl: SslMode.PREFERRED,
    lastUsed: '',
    glyph: '',
    driverId: 'mysql',
    schema: ''
  };
}

function openResult(): TestResult {
  const result = new TestResult();
  result.ok = true;
  result.supportsServerMetrics = true;
  result.serverProduct = 'MySQL';
  result.serverVersion = '8.0';
  return result;
}

function enqueueNonFatalFailures(port: FakePagePort): void {
  port.overviewResults.push(Promise.reject(OrcaSqlError.server('raw overview failure', 1000, '42000')));
  port.processResults.push(Promise.reject(OrcaSqlError.server('raw process failure', 1001, '42000')));
  port.innoDbResults.push(Promise.reject(OrcaSqlError.server('raw innodb failure', 1002, '42000')));
  port.queryActivityResults.push(Promise.reject(OrcaSqlError.server('raw query failure', 1003, '42000')));
  port.replicationResults.push(Promise.reject(OrcaSqlError.server('raw replication failure', 1004, '42000')));
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}
