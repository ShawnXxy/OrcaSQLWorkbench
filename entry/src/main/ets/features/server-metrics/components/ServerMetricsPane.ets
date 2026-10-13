import { MetricCounterPresentation, MetricCounterRateState, ServerMetricsCategoryAvailability, ServerMetricsFreshness,
  ServerMetricsLoadState } from '../model/ServerMetricsState';
import { ServerMetricsViewModel } from '../services/ServerMetricsViewModel';
import { ServerMetricsPaneRenderModel } from '../services/ServerMetricsPageController';
import { OrcaSqlErrorKind, ReplicationChannelInfo, ServerMetricsErrorKind, ServerProcessInfo } from
  '@arkdb/mysql';
import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';

export class ServerMetricsLabels {
  available: string = 'Available';
  unsupported: string = 'Unsupported';
  disabled: string = 'Disabled';
  permissionDenied: string = 'Permission denied';
  empty: string = 'Empty';
  unexpectedFailure: string = 'Unexpected failure';
  staleRetained: string = 'Stale retained';
  stale: string = 'Stale';
  fresh: string = 'Fresh';
  opening: string = 'Opening';
  notLoaded: string = 'Not loaded';
  loading: string = 'Loading';
  disconnected: string = 'Disconnected';
  ready: string = 'Ready';
  partial: string = 'Partial';
  error: string = 'Error';
  errorKind: string = ' · Error kind: ';
  errorCode: string = '; code: ';
  sqlState: string = '; SQLSTATE: ';
  perSecond: string = ' per second';
  rate: string = '; Rate: ';
  rateInitial: string = 'initial';
  rateAvailable: string = 'available';
  rateCounterDecreased: string = 'counter-decreased';
  rateInvalidInterval: string = 'invalid-interval';
  rateNonFinite: string = 'non-finite';
  unknown: string = 'unknown';
  seconds: string = ' seconds';
  command: string = 'Command: ';
  processState: string = '; State: ';
  duration: string = '; Duration: ';
  defaultChannel: string = 'default';
  channel: string = 'Channel: ';
  ioState: string = '; I/O state: ';
  replicationState: string = '; SQL state: ';
  lag: string = '; Lag: ';
  lastRefreshedEmpty: string = 'Last refreshed: not yet';
  lastRefreshed: string = 'Last refreshed: ';
}

export function serverMetricsAvailabilityLabel(availability: ServerMetricsCategoryAvailability,
  labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  switch (availability) {
    case ServerMetricsCategoryAvailability.Available: return labels.available;
    case ServerMetricsCategoryAvailability.Unsupported: return labels.unsupported;
    case ServerMetricsCategoryAvailability.Disabled: return labels.disabled;
    case ServerMetricsCategoryAvailability.PermissionDenied: return labels.permissionDenied;
    case ServerMetricsCategoryAvailability.Empty: return labels.empty;
    case ServerMetricsCategoryAvailability.UnexpectedFailure: return labels.unexpectedFailure;
  }
  return labels.unexpectedFailure;
}

export function serverMetricsFreshnessLabel(freshness: ServerMetricsFreshness,
  retained: boolean, labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  if (freshness === ServerMetricsFreshness.Stale && retained) return labels.staleRetained;
  return freshness === ServerMetricsFreshness.Stale ? labels.stale : labels.fresh;
}

export function serverMetricsCardDisplayLabel(status: ServerMetricsLoadState, opening: boolean,
  hasCategoryResult: boolean, availability: ServerMetricsCategoryAvailability,
  freshness: ServerMetricsFreshness, retained: boolean,
  errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null, errorCode: number | null,
  errorSqlState: string | null,
  labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  if (opening) return labels.opening;
  if (status === ServerMetricsLoadState.Idle) return labels.notLoaded;
  if (status === ServerMetricsLoadState.Loading && !hasCategoryResult) return labels.loading;
  if (status === ServerMetricsLoadState.Disconnected) {
    return labels.disconnected + typedErrorLabel(errorKind, errorCode, errorSqlState, labels);
  }
  if (!hasCategoryResult) return status === ServerMetricsLoadState.Loading ? labels.loading : labels.notLoaded;
  return serverMetricsAvailabilityLabel(availability, labels) + ' · ' +
    serverMetricsFreshnessLabel(freshness, retained, labels) +
    (availability === ServerMetricsCategoryAvailability.UnexpectedFailure ?
      typedErrorLabel(errorKind, errorCode, errorSqlState, labels) : '');
}

function typedErrorLabel(errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null,
  errorCode: number | null, errorSqlState: string | null,
  labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  if (errorKind === null) return '';
  let label = labels.errorKind + errorKind;
  if (errorCode !== null) label = label + labels.errorCode + String(errorCode);
  if (errorSqlState !== null) label = label + labels.sqlState + errorSqlState;
  return label;
}

export function formatMetricGauge(name: string, value: bigint, unit: string): string {
  return name + ': ' + value.toString() + ' ' + unit;
}

export function metricCounterRateStateLabel(state: MetricCounterRateState,
  labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  switch (state) {
    case MetricCounterRateState.Initial: return labels.rateInitial;
    case MetricCounterRateState.Available: return labels.rateAvailable;
    case MetricCounterRateState.CounterDecreased: return labels.rateCounterDecreased;
    case MetricCounterRateState.InvalidInterval: return labels.rateInvalidInterval;
    case MetricCounterRateState.NonFinite: return labels.rateNonFinite;
  }
  throw new Error('Unknown metric counter rate state.');
}

export function formatMetricCounter(name: string, counter: MetricCounterPresentation,
  unit: string, labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  const total = name + ': ' + counter.value.toString() + ' ' + unit;
  if (counter.rateState === MetricCounterRateState.Available && counter.ratePerSecond !== null &&
    Number.isFinite(counter.ratePerSecond) && counter.ratePerSecond >= 0) {
    return total + '; ' + String(counter.ratePerSecond) + ' ' + unit + labels.perSecond;
  }
  return total + labels.rate + metricCounterRateStateLabel(counter.rateState, labels);
}

export function processAccessibilityLabel(row: ServerProcessInfo, labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  return labels.command + row.command + labels.processState + (row.state === null ? labels.unknown : row.state) +
    labels.duration + String(row.durationSeconds) + labels.seconds;
}

export function replicationAccessibilityLabel(channel: ReplicationChannelInfo,
  labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  const channelName = channel.channelName.length === 0 ? labels.defaultChannel : channel.channelName;
  const lag = channel.secondsBehindSource === null ? labels.unknown :
    channel.secondsBehindSource.toString() + labels.seconds;
  return labels.channel + channelName + labels.ioState + channel.ioRunning +
    labels.replicationState + channel.sqlRunning + labels.lag + lag;
}

export function formatLastRefresh(completedAtMs: number | null, labels: ServerMetricsLabels = new ServerMetricsLabels()): string {
  if (completedAtMs === null) return labels.lastRefreshedEmpty;
  const time = new Date(completedAtMs);
  return labels.lastRefreshed + twoDigits(time.getUTCHours()) + ':' + twoDigits(time.getUTCMinutes()) +
    ':' + twoDigits(time.getUTCSeconds()) + ' UTC';
}

function twoDigits(value: number): string {
  return value < 10 ? '0' + String(value) : String(value);
}

@Component
export struct ServerMetricsPane {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  private localizedLabels: Map<AppLanguage, ServerMetricsLabels> = new Map<AppLanguage, ServerMetricsLabels>();

  @Prop renderModel: ServerMetricsPaneRenderModel;
  @Prop narrow: boolean = false;
  onRefresh: () => void = (): void => {};
  onTogglePolling: () => void = (): void => {};

  private text(resource: Resource, ...args: Array<string | number>): string {
    return localizedText(this.appLanguage, resource, ...args);
  }

  private displayLabels(): ServerMetricsLabels {
    const existing = this.localizedLabels.get(this.appLanguage);
    if (existing !== undefined) return existing;
    const labels = new ServerMetricsLabels();
    labels.available = this.text($r('app.string.available'));
    labels.unsupported = this.text($r('app.string.unsupported'));
    labels.disabled = this.text($r('app.string.disabled'));
    labels.permissionDenied = this.text($r('app.string.permission_denied'));
    labels.empty = this.text($r('app.string.empty'));
    labels.unexpectedFailure = this.text($r('app.string.unexpected_failure'));
    labels.staleRetained = this.text($r('app.string.stale_retained'));
    labels.stale = this.text($r('app.string.stale_title'));
    labels.fresh = this.text($r('app.string.fresh'));
    labels.opening = this.text($r('app.string.opening'));
    labels.notLoaded = this.text($r('app.string.not_loaded'));
    labels.loading = this.text($r('app.string.loading_plain'));
    labels.disconnected = this.text($r('app.string.disconnected'));
    labels.ready = this.text($r('app.string.ready'));
    labels.partial = this.text($r('app.string.partial'));
    labels.error = this.text($r('app.string.error'));
    labels.errorKind = this.text($r('app.string.metrics_error_kind_prefix'));
    labels.errorCode = this.text($r('app.string.metrics_error_code_prefix'));
    labels.sqlState = this.text($r('app.string.metrics_sqlstate_prefix'));
    labels.perSecond = this.text($r('app.string.metrics_per_second_suffix'));
    labels.rate = this.text($r('app.string.metrics_rate_prefix'));
    labels.rateInitial = this.text($r('app.string.metrics_rate_initial'));
    labels.rateAvailable = this.text($r('app.string.metrics_rate_available'));
    labels.rateCounterDecreased = this.text($r('app.string.metrics_rate_counter_decreased'));
    labels.rateInvalidInterval = this.text($r('app.string.metrics_rate_invalid_interval'));
    labels.rateNonFinite = this.text($r('app.string.metrics_rate_non_finite'));
    labels.unknown = this.text($r('app.string.unknown'));
    labels.seconds = this.text($r('app.string.metrics_seconds_suffix'));
    labels.command = this.text($r('app.string.metrics_command_prefix'));
    labels.processState = this.text($r('app.string.metrics_state_prefix'));
    labels.duration = this.text($r('app.string.metrics_duration_prefix'));
    labels.defaultChannel = this.text($r('app.string.replication_default'));
    labels.channel = this.text($r('app.string.metrics_channel_prefix'));
    labels.ioState = this.text($r('app.string.metrics_io_state_prefix'));
    labels.replicationState = this.text($r('app.string.metrics_replication_state_prefix'));
    labels.lag = this.text($r('app.string.metrics_lag_prefix'));
    labels.lastRefreshedEmpty = this.text($r('app.string.last_refreshed_not_yet'));
    labels.lastRefreshed = this.text($r('app.string.metrics_last_refreshed_prefix'));
    this.localizedLabels.set(this.appLanguage, labels);
    return labels;
  }

  private counterText(name: string, counter: MetricCounterPresentation, unit: string): string {
    return formatMetricCounter(name, counter, unit, this.displayLabels());
  }

  private metricsViewModel(): ServerMetricsViewModel | null {
    return this.renderModel.viewModel;
  }

  private stateLabel(): string {
    if (this.renderModel.opening) return this.displayLabels().opening;
    const viewModel = this.metricsViewModel();
    if (viewModel === null) {
      return this.displayLabels().disconnected + typedErrorLabel(this.renderModel.lifecycleErrorKind,
        this.renderModel.lifecycleErrorCode, this.renderModel.lifecycleErrorSqlState, this.displayLabels());
    }
    switch (viewModel.state.status) {
      case ServerMetricsLoadState.Idle: return this.displayLabels().notLoaded;
      case ServerMetricsLoadState.Loading: return this.displayLabels().loading;
      case ServerMetricsLoadState.Ready: return this.displayLabels().ready;
      case ServerMetricsLoadState.Partial: return this.displayLabels().partial;
      case ServerMetricsLoadState.Error:
        return this.displayLabels().error + typedErrorLabel(viewModel.state.lifecycleErrorKind,
          viewModel.state.lifecycleErrorCode, viewModel.state.lifecycleErrorSqlState, this.displayLabels());
      case ServerMetricsLoadState.Disconnected:
        return this.displayLabels().disconnected + typedErrorLabel(viewModel.state.lifecycleErrorKind,
          viewModel.state.lifecycleErrorCode, viewModel.state.lifecycleErrorSqlState, this.displayLabels());
    }
    return this.displayLabels().disconnected;
  }

  private freshnessLabel(): string {
    const viewModel = this.metricsViewModel();
    if (this.renderModel.opening || viewModel === null ||
      viewModel.state.status === ServerMetricsLoadState.Disconnected) {
      return this.text($r('app.string.freshness_unavailable'));
    }
    if (viewModel.state.status === ServerMetricsLoadState.Idle) return this.text($r('app.string.freshness_not_loaded'));
    if (viewModel.state.status === ServerMetricsLoadState.Loading && !this.hasCategoryData()) {
      return this.text($r('app.string.freshness_loading'));
    }
    return this.text($r('app.string.freshness'), serverMetricsFreshnessLabel(viewModel.state.freshness, false, this.displayLabels()));
  }

  private controlsEnabled(): boolean {
    const viewModel = this.metricsViewModel();
    return !this.renderModel.opening && viewModel !== null &&
      viewModel.state.status !== ServerMetricsLoadState.Disconnected;
  }

  private productVersionLabel(): string {
    if (this.renderModel.serverProduct.length === 0 && this.renderModel.serverVersion.length === 0) {
      return this.text($r('app.string.product_version_unavailable'));
    }
    if (this.renderModel.serverProduct.length === 0) return this.renderModel.serverVersion;
    if (this.renderModel.serverVersion.length === 0) return this.renderModel.serverProduct;
    return this.renderModel.serverProduct + ' ' + this.renderModel.serverVersion;
  }

  private cardWidth(): string {
    return this.narrow ? '100%' : '50%';
  }

  private cardStatus(availability: ServerMetricsCategoryAvailability,
    freshness: ServerMetricsFreshness, retained: boolean, hasCategoryResult: boolean,
    errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null, errorCode: number | null,
    errorSqlState: string | null): string {
    const viewModel = this.metricsViewModel();
    return serverMetricsCardDisplayLabel(viewModel === null ? ServerMetricsLoadState.Disconnected :
      viewModel.state.status, this.renderModel.opening, hasCategoryResult, availability, freshness,
      retained, errorKind, errorCode, errorSqlState, this.displayLabels());
  }

  private unavailableText(availability: ServerMetricsCategoryAvailability,
    hasCategoryResult: boolean): string {
    const viewModel = this.metricsViewModel();
    if (this.renderModel.opening) return this.text($r('app.string.opening_metrics'));
    if (viewModel === null || viewModel.state.status === ServerMetricsLoadState.Disconnected) {
      return this.stateLabel();
    }
    if (viewModel.state.status === ServerMetricsLoadState.Idle) return this.displayLabels().notLoaded;
    if (viewModel.state.status === ServerMetricsLoadState.Loading && !hasCategoryResult) return this.displayLabels().loading;
    if (availability === ServerMetricsCategoryAvailability.Empty) return this.text($r('app.string.no_data_reported'));
    return serverMetricsAvailabilityLabel(availability, this.displayLabels());
  }

  private hasCategoryData(): boolean {
    const viewModel = this.metricsViewModel();
    if (viewModel === null) return false;
    return viewModel.state.overview.data !== null || viewModel.state.processes.data !== null ||
      viewModel.state.innoDb.data !== null || viewModel.state.queryActivity.data !== null ||
      viewModel.state.replication.data !== null;
  }

  @Builder
  cardHeading(title: ResourceStr, availability: ServerMetricsCategoryAvailability,
    freshness: ServerMetricsFreshness, retained: boolean, hasCategoryResult: boolean,
    errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null, errorCode: number | null,
    errorSqlState: string | null) {
    Column({ space: 4 }) {
      Text(title).fontSize(AppFonts.lg).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
      Text(this.cardStatus(availability, freshness, retained, hasCategoryResult,
        errorKind, errorCode, errorSqlState))
        .fontSize(AppFonts.sm).fontColor(freshness === ServerMetricsFreshness.Stale ?
          AppColors.warn : AppColors.muted)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .margin({ bottom: 10 })
  }

  @Builder
  metricText(text: ResourceStr) {
    Text(text)
      .width('100%')
      .fontSize(AppFonts.sm)
      .fontColor(AppColors.text)
      .margin({ bottom: 8 })
  }

  @Builder
  inactiveCardHeading(title: ResourceStr) {
    Column({ space: 4 }) {
      Text(title).fontSize(AppFonts.lg).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
      Text(this.renderModel.opening ? this.displayLabels().opening : this.stateLabel())
        .fontSize(AppFonts.sm)
        .fontColor(this.renderModel.opening ? AppColors.muted : AppColors.err)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .margin({ bottom: 10 })
  }

  @Builder
  connectionsCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading($r('app.string.connections'), this.metricsViewModel()!.state.overview.availability,
          this.metricsViewModel()!.state.overview.freshness,
          this.metricsViewModel()!.state.overview.hasRetainedData,
          this.metricsViewModel()!.state.overview.hasResult,
          this.metricsViewModel()!.state.overview.errorKind,
          this.metricsViewModel()!.state.overview.errorCode,
          this.metricsViewModel()!.state.overview.errorSqlState)
        if (this.metricsViewModel()!.state.overview.data !== null) {
          this.metricText(formatMetricGauge(this.text($r('app.string.threads_connected')),
            this.metricsViewModel()!.state.overview.data!.threadsConnected.value,
            this.text($r('app.string.unit_connections'))))
          this.metricText(formatMetricGauge(this.text($r('app.string.threads_running')),
            this.metricsViewModel()!.state.overview.data!.threadsRunning.value, this.text($r('app.string.unit_threads'))))
          this.metricText(this.counterText(this.text($r('app.string.connection_attempts')),
            this.metricsViewModel()!.state.overview.data!.connectionAttempts, this.text($r('app.string.unit_attempts'))))
          this.metricText(this.counterText(this.text($r('app.string.aborted_connection_attempts')),
            this.metricsViewModel()!.state.overview.data!.abortedConnectionAttempts, this.text($r('app.string.unit_attempts'))))
          this.metricText(formatMetricGauge(this.text($r('app.string.maximum_used_connections')),
            this.metricsViewModel()!.state.overview.data!.maxUsedConnections.value, this.text($r('app.string.unit_connections'))))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.overview.availability,
            this.metricsViewModel()!.state.overview.hasResult))
        }
      } else {
        this.inactiveCardHeading($r('app.string.connections'))
        this.metricText(this.renderModel.opening ? this.text($r('app.string.opening_metrics')) : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  processesCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading($r('app.string.processes'), this.metricsViewModel()!.state.processes.availability,
          this.metricsViewModel()!.state.processes.freshness,
          this.metricsViewModel()!.state.processes.hasRetainedData,
          this.metricsViewModel()!.state.processes.hasResult,
          this.metricsViewModel()!.state.processes.errorKind,
          this.metricsViewModel()!.state.processes.errorCode,
          this.metricsViewModel()!.state.processes.errorSqlState)
        if (this.metricsViewModel()!.state.processes.data !== null &&
          this.metricsViewModel()!.state.processes.data!.rows.length > 0) {
          if (this.metricsViewModel()!.state.processes.data!.truncated) {
            this.metricText($r('app.string.process_list_truncated'))
          }
          Scroll() {
            Column() {
              Row() {
                Text($r('app.string.command')).width(150).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
                Text($r('app.string.state')).width(220).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
                Text($r('app.string.duration')).width(120).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
              }
              .width(490)
              .height(44)
              .accessibilityText($r('app.string.process_columns'))
              List({ space: 0 }) {
                ForEach(this.metricsViewModel()!.state.processes.data!.rows,
                  (row: ServerProcessInfo, index: number) => {
                  ListItem() {
                    Row() {
                      Text(row.command).width(150).fontSize(AppFonts.sm).fontColor(AppColors.text)
                      Text(row.state === null ? this.displayLabels().unknown : row.state)
                        .width(220).fontSize(AppFonts.sm).fontColor(AppColors.text)
                      Text(String(row.durationSeconds) + this.displayLabels().seconds)
                        .width(120).fontSize(AppFonts.sm).fontColor(AppColors.text)
                    }
                    .width(490)
                    .height(44)
                    .focusable(true)
                    .accessibilityText(processAccessibilityLabel(row, this.displayLabels()))
                  }
                  }, (row: ServerProcessInfo, index: number): string => String(index))
              }
              .width(490)
              .height(180)
              .scrollBar(BarState.Auto)
            }
            .width(490)
            .height(224)
            .alignItems(HorizontalAlign.Start)
          }
          .width('100%')
          .height(224)
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Auto)
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.processes.availability,
            this.metricsViewModel()!.state.processes.hasResult))
        }
      } else {
        this.inactiveCardHeading($r('app.string.processes'))
        this.metricText(this.renderModel.opening ? this.text($r('app.string.opening_metrics')) : this.stateLabel())
      }
    }
    .width('100%')
    .padding(8)
  }

  @Builder
  innoDbCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading('InnoDB', this.metricsViewModel()!.state.innoDb.availability,
          this.metricsViewModel()!.state.innoDb.freshness,
          this.metricsViewModel()!.state.innoDb.hasRetainedData,
          this.metricsViewModel()!.state.innoDb.hasResult,
          this.metricsViewModel()!.state.innoDb.errorKind,
          this.metricsViewModel()!.state.innoDb.errorCode,
          this.metricsViewModel()!.state.innoDb.errorSqlState)
        if (this.metricsViewModel()!.state.innoDb.data !== null) {
          this.metricText(formatMetricGauge(this.text($r('app.string.buffer_pool_pages_total')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesTotal.value,
            this.text($r('app.string.unit_pages'))))
          this.metricText(formatMetricGauge(this.text($r('app.string.buffer_pool_pages_free')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesFree.value,
            this.text($r('app.string.unit_pages'))))
          this.metricText(formatMetricGauge(this.text($r('app.string.buffer_pool_pages_data')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesData.value,
            this.text($r('app.string.unit_pages'))))
          this.metricText(formatMetricGauge(this.text($r('app.string.buffer_pool_pages_dirty')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesDirty.value,
            this.text($r('app.string.unit_pages'))))
          this.metricText(this.counterText(this.text($r('app.string.buffer_pool_read_requests')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolReadRequests, this.text($r('app.string.unit_read_requests'))))
          this.metricText(this.counterText(this.text($r('app.string.buffer_pool_reads')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolReads, this.text($r('app.string.unit_reads'))))
          this.metricText(this.counterText(this.text($r('app.string.buffer_pool_write_requests')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolWriteRequests, this.text($r('app.string.unit_write_requests'))))
          this.metricText(this.counterText(this.text($r('app.string.buffer_pool_pages_flushed')),
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesFlushed, this.text($r('app.string.unit_pages'))))
          this.metricText(this.counterText(this.text($r('app.string.rows_read')),
            this.metricsViewModel()!.state.innoDb.data!.rowsRead, this.text($r('app.string.unit_rows'))))
          this.metricText(this.counterText(this.text($r('app.string.rows_inserted')),
            this.metricsViewModel()!.state.innoDb.data!.rowsInserted, this.text($r('app.string.unit_rows'))))
          this.metricText(this.counterText(this.text($r('app.string.rows_updated')),
            this.metricsViewModel()!.state.innoDb.data!.rowsUpdated, this.text($r('app.string.unit_rows'))))
          this.metricText(this.counterText(this.text($r('app.string.rows_deleted')),
            this.metricsViewModel()!.state.innoDb.data!.rowsDeleted, this.text($r('app.string.unit_rows'))))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.innoDb.availability,
            this.metricsViewModel()!.state.innoDb.hasResult))
        }
      } else {
        this.inactiveCardHeading('InnoDB')
        this.metricText(this.renderModel.opening ? this.text($r('app.string.opening_metrics')) : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  queryActivityCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading($r('app.string.query_activity'), this.metricsViewModel()!.state.queryActivity.availability,
          this.metricsViewModel()!.state.queryActivity.freshness,
          this.metricsViewModel()!.state.queryActivity.hasRetainedData,
          this.metricsViewModel()!.state.queryActivity.hasResult,
          this.metricsViewModel()!.state.queryActivity.errorKind,
          this.metricsViewModel()!.state.queryActivity.errorCode,
          this.metricsViewModel()!.state.queryActivity.errorSqlState)
        if (this.metricsViewModel()!.state.queryActivity.data !== null) {
          this.metricText(this.counterText(this.text($r('app.string.questions')),
            this.metricsViewModel()!.state.queryActivity.data!.questions, this.text($r('app.string.unit_statements'))))
          this.metricText(this.counterText(this.text($r('app.string.queries')),
            this.metricsViewModel()!.state.queryActivity.data!.queries, this.text($r('app.string.unit_statements'))))
          this.metricText(this.counterText(this.text($r('app.string.slow_queries')),
            this.metricsViewModel()!.state.queryActivity.data!.slowQueries, this.text($r('app.string.unit_queries'))))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.queryActivity.availability,
            this.metricsViewModel()!.state.queryActivity.hasResult))
        }
      } else {
        this.inactiveCardHeading($r('app.string.query_activity'))
        this.metricText(this.renderModel.opening ? this.text($r('app.string.opening_metrics')) : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  replicationCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading($r('app.string.replication'), this.metricsViewModel()!.state.replication.availability,
          this.metricsViewModel()!.state.replication.freshness,
          this.metricsViewModel()!.state.replication.hasRetainedData,
          this.metricsViewModel()!.state.replication.hasResult,
          this.metricsViewModel()!.state.replication.errorKind,
          this.metricsViewModel()!.state.replication.errorCode,
          this.metricsViewModel()!.state.replication.errorSqlState)
        if (this.metricsViewModel()!.state.replication.data !== null &&
          this.metricsViewModel()!.state.replication.data!.channels.length > 0) {
          if (this.metricsViewModel()!.state.replication.data!.truncated) {
            this.metricText($r('app.string.replication_truncated'))
          }
          ForEach(this.metricsViewModel()!.state.replication.data!.channels,
            (channel: ReplicationChannelInfo, index: number) => {
            Text(replicationAccessibilityLabel(channel, this.displayLabels()))
              .width('100%')
              .fontSize(AppFonts.sm)
              .fontColor(AppColors.text)
              .margin({ bottom: 8 })
              .accessibilityText(replicationAccessibilityLabel(channel, this.displayLabels()))
          }, (channel: ReplicationChannelInfo, index: number): string => String(index))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.replication.availability,
            this.metricsViewModel()!.state.replication.hasResult))
        }
      } else {
        this.inactiveCardHeading($r('app.string.replication'))
        this.metricText(this.renderModel.opening ? this.text($r('app.string.opening_metrics')) : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  build() {
    Scroll() {
      Column() {
        Column({ space: 6 }) {
          Text($r('app.string.server_metrics'))
            .fontSize(AppFonts.xl)
            .fontColor(AppColors.heading)
            .fontWeight(FontWeight.Bold)
            .accessibilityText($r('app.string.server_metrics'))
          Text(this.renderModel.profileName).fontSize(AppFonts.lg).fontColor(AppColors.text)
            .accessibilityText(this.text($r('app.string.profile_label'), this.renderModel.profileName))
          Text(this.productVersionLabel()).fontSize(AppFonts.sm).fontColor(AppColors.muted)
            .accessibilityText(this.text($r('app.string.live_server'), this.productVersionLabel()))
          Text(this.text($r('app.string.status_label'), this.stateLabel())).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text(this.freshnessLabel()).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text(formatLastRefresh(this.metricsViewModel() === null ? null :
            this.metricsViewModel()!.state.completedAtMs, this.displayLabels()))
            .fontSize(AppFonts.sm).fontColor(AppColors.muted)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .margin({ bottom: 16 })

        Row({ space: 8 }) {
          Button($r('app.string.refresh'))
            .height(44)
            .padding({ left: 14, right: 14 })
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.onAccent)
            .enabled(this.controlsEnabled())
            .accessibilityText($r('app.string.refresh_server_metrics'))
            .onClick((): void => this.onRefresh())
          Button(this.metricsViewModel() !== null && this.metricsViewModel()!.state.isPolling ? $r('app.string.pause') :
            $r('app.string.refresh_five_seconds'))
            .height(44)
            .padding({ left: 14, right: 14 })
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .enabled(this.controlsEnabled())
            .accessibilityText(this.metricsViewModel() !== null && this.metricsViewModel()!.state.isPolling ?
              $r('app.string.pause_metrics_polling') :
              $r('app.string.start_metrics_polling'))
            .onClick((): void => this.onTogglePolling())
        }
        .width('100%')
        .margin({ bottom: 12 })

        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Start }) {
          this.connectionsCard()
          this.processesCard()
          this.innoDbCard()
          this.queryActivityCard()
          this.replicationCard()
        }
        .width('100%')
        .backgroundColor(AppColors.panel)
        .borderRadius(AppDimens.radiusMd)
        .border({ width: 1, color: AppColors.border })
      }
      .width('100%')
      .padding(20)
      .alignItems(HorizontalAlign.Start)
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .width('100%')
    .backgroundColor(AppColors.bg)
  }
}
