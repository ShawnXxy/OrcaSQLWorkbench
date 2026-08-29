import { OrcaSqlError, OrcaSqlErrorKind } from '@arkdb/mysql';
import { ConnectionProfile } from '../../connections/model/ConnectionProfile';
import { TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { ServerMetricsViewModel, ServerMetricsSource } from './ServerMetricsViewModel';

export class ServerMetricsPaneRenderModel {
  viewModel: ServerMetricsViewModel | null = null;
  profileId: string = '';
  profileName: string = '';
  serverProduct: string = '';
  serverVersion: string = '';
  opening: boolean = false;
  lifecycleErrorKind: OrcaSqlErrorKind | null = null;
  lifecycleErrorCode: number | null = null;
  lifecycleErrorSqlState: string | null = null;
}

export interface ServerMetricsPagePort extends ServerMetricsSource {
  getPassword(profileId: string): Promise<string>;
  openMetrics(profile: ConnectionProfile, password: string): Promise<TestResult>;
  closeProfile(profileId: string): Promise<void>;
}

export class ServerMetricsPageController {
  private port: ServerMetricsPagePort;
  private changeListener: (renderModel: ServerMetricsPaneRenderModel) => void;
  private diagnosticListener: (diagnostic: string) => void;
  private viewModel: ServerMetricsViewModel | null = null;
  private profileId: string = '';
  private profileName: string = '';
  private serverProduct: string = '';
  private serverVersion: string = '';
  private opening: boolean = false;
  private lifecycleErrorKind: OrcaSqlErrorKind | null = null;
  private lifecycleErrorCode: number | null = null;
  private lifecycleErrorSqlState: string | null = null;
  private openGeneration: number = 0;
  private openPromise: Promise<void> | null = null;
  private renderModelInternal: ServerMetricsPaneRenderModel = new ServerMetricsPaneRenderModel();

  constructor(port: ServerMetricsPagePort,
    changeListener: (renderModel: ServerMetricsPaneRenderModel) => void = (): void => {},
    diagnosticListener: (diagnostic: string) => void = (): void => {}) {
    this.port = port;
    this.changeListener = changeListener;
    this.diagnosticListener = diagnosticListener;
  }

  get renderModel(): ServerMetricsPaneRenderModel {
    return this.renderModelInternal;
  }

  open(profile: ConnectionProfile): Promise<void> {
    if (this.profileId === profile.id &&
      (this.opening || this.viewModel !== null || this.openPromise !== null)) {
      return this.openPromise === null ? Promise.resolve() : this.openPromise;
    }
    const disposal = this.disposeForProfile(this.profileId);
    const generation = ++this.openGeneration;
    this.profileId = profile.id;
    this.profileName = profile.name;
    this.serverProduct = '';
    this.serverVersion = '';
    this.opening = true;
    this.clearLifecycleError();
    this.publish();
    const opening = this.openAfterDisposal(profile, generation, disposal);
    this.openPromise = opening;
    opening.then(
      (): void => { if (this.openPromise === opening) this.openPromise = null; },
      (): void => { if (this.openPromise === opening) this.openPromise = null; }
    );
    return opening;
  }

  disposeForTransition(nextProfileId: string, forced: boolean = false): Promise<void> {
    if (!forced && (this.profileId.length === 0 || this.profileId === nextProfileId)) {
      return Promise.resolve();
    }
    return this.disposeForProfile(this.profileId);
  }

  async teardownProfile(profileId: string): Promise<void> {
    let metricsCloseError: Object | null = null;
    try {
      await this.disposeForProfile(profileId);
    } catch (error) {
      metricsCloseError = error as Object;
    }
    try {
      await this.port.closeProfile(profileId);
    } catch (error) {
      this.setLifecycleError(error as Object);
      this.publish();
      throw error as Error;
    }
    if (metricsCloseError !== null) this.diagnosticListener('Server metrics close failed');
  }

  refresh(): Promise<void> {
    const model = this.viewModel;
    if (model === null) return Promise.resolve();
    return model.refresh().then(
      (): void => {},
      (error: Object): void => { this.reportUnrepresentedOperationFailure(model, 'Server metrics refresh failed'); }
    );
  }

  togglePolling(): Promise<void> {
    const model = this.viewModel;
    if (model === null) return Promise.resolve();
    if (model.state.isPolling) {
      model.pausePolling();
      return Promise.resolve();
    }
    return model.startPolling().then(
      (): void => {},
      (error: Object): void => { this.reportUnrepresentedOperationFailure(model, 'Server metrics polling failed'); }
    );
  }

  private async openAfterDisposal(profile: ConnectionProfile, generation: number,
    disposal: Promise<void>): Promise<void> {
    try {
      await disposal;
    } catch (error) {
      if (this.isCurrentOpen(generation, profile.id)) {
        this.opening = false;
        this.setLifecycleError(error as Object);
        this.publish();
      }
      throw error as Error;
    }
    if (!this.isCurrentOpen(generation, profile.id)) return;
    let metricsOpenDispatched = false;
    try {
      const password = await this.port.getPassword(profile.id);
      if (!this.isCurrentOpen(generation, profile.id)) return;
      const openingMetrics = this.port.openMetrics(profile, password);
      metricsOpenDispatched = true;
      const result = await openingMetrics;
      if (!this.isCurrentOpen(generation, profile.id)) {
        await this.closeAbandonedOpen(profile.id);
        return;
      }
      if (!result.ok || !result.supportsServerMetrics) {
        this.opening = false;
        this.publish();
        await this.closeAbandonedOpen(profile.id);
        return;
      }
      this.serverProduct = result.serverProduct;
      this.serverVersion = result.serverVersion;
      const model = new ServerMetricsViewModel(profile.id, 'metrics:' + profile.id, this.port);
      model.setChangeListener((): void => {
        if (this.viewModel === model) this.publish();
      });
      this.viewModel = model;
      this.opening = false;
      this.publish();
    } catch (error) {
      if (!this.isCurrentOpen(generation, profile.id)) {
        if (metricsOpenDispatched) await this.closeAbandonedOpen(profile.id);
        return;
      }
      this.opening = false;
      this.setLifecycleError(error as Object);
      this.publish();
      if (metricsOpenDispatched) await this.closeAbandonedOpen(profile.id);
    }
  }

  private disposeForProfile(profileId: string): Promise<void> {
    if (profileId.length === 0 || this.profileId !== profileId) return Promise.resolve();
    const model = this.viewModel;
    const closingProfileId = this.profileId;
    ++this.openGeneration;
    this.viewModel = null;
    this.profileId = '';
    this.profileName = '';
    this.serverProduct = '';
    this.serverVersion = '';
    this.opening = false;
    this.clearLifecycleError();
    this.publish();
    const close = model === null ? this.port.closeMetricsSession(closingProfileId) : model.dispose();
    return close.then(
      (): void => {},
      (error: Object): Promise<void> => {
        this.setLifecycleError(error);
        this.publish();
        return Promise.reject(error);
      }
    );
  }

  private closeAbandonedOpen(profileId: string): Promise<void> {
    return this.port.closeMetricsSession(profileId).then(
      (): void => {},
      (error: Object): void => { this.diagnosticListener('Server metrics close failed'); }
    );
  }

  private isCurrentOpen(generation: number, profileId: string): boolean {
    return generation === this.openGeneration && this.opening && this.profileId === profileId;
  }

  private reportUnrepresentedOperationFailure(model: ServerMetricsViewModel, diagnostic: string): void {
    if (model.state.lifecycleErrorKind !== null || model.state.status === 'error' ||
      model.state.status === 'partial') {
      return;
    }
    this.diagnosticListener(diagnostic);
  }

  private setLifecycleError(error: Object): void {
    if (error instanceof OrcaSqlError) {
      this.lifecycleErrorKind = error.kind;
      this.lifecycleErrorCode = error.code === undefined ? null : error.code;
      this.lifecycleErrorSqlState = error.sqlState === undefined ? null : error.sqlState;
      return;
    }
    this.lifecycleErrorKind = OrcaSqlErrorKind.Protocol;
    this.lifecycleErrorCode = null;
    this.lifecycleErrorSqlState = null;
  }

  private clearLifecycleError(): void {
    this.lifecycleErrorKind = null;
    this.lifecycleErrorCode = null;
    this.lifecycleErrorSqlState = null;
  }

  private publish(): void {
    const renderModel = new ServerMetricsPaneRenderModel();
    renderModel.viewModel = this.viewModel;
    renderModel.profileId = this.profileId;
    renderModel.profileName = this.profileName;
    renderModel.serverProduct = this.serverProduct;
    renderModel.serverVersion = this.serverVersion;
    renderModel.opening = this.opening;
    renderModel.lifecycleErrorKind = this.lifecycleErrorKind;
    renderModel.lifecycleErrorCode = this.lifecycleErrorCode;
    renderModel.lifecycleErrorSqlState = this.lifecycleErrorSqlState;
    this.renderModelInternal = renderModel;
    this.changeListener(renderModel);
  }
}
