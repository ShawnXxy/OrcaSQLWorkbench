import { MetricCounterPresentation, ServerMetricsCategoryAvailability, ServerMetricsFreshness,
  ServerMetricsLoadState } from '../model/ServerMetricsState';
import { ServerMetricsViewModel } from '../services/ServerMetricsViewModel';
import { ServerMetricsPaneRenderModel } from '../services/ServerMetricsPageController';
import { OrcaSqlErrorKind, ReplicationChannelInfo, ServerMetricsErrorKind, ServerProcessInfo } from
  '@arkdb/mysql';
import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';

export function serverMetricsAvailabilityLabel(availability: ServerMetricsCategoryAvailability): string {
  switch (availability) {
    case ServerMetricsCategoryAvailability.Available: return 'Available';
    case ServerMetricsCategoryAvailability.Unsupported: return 'Unsupported';
    case ServerMetricsCategoryAvailability.Disabled: return 'Disabled';
    case ServerMetricsCategoryAvailability.PermissionDenied: return 'Permission denied';
    case ServerMetricsCategoryAvailability.Empty: return 'Empty';
    case ServerMetricsCategoryAvailability.UnexpectedFailure: return 'Unexpected failure';
  }
  return 'Unexpected failure';
}

export function serverMetricsFreshnessLabel(freshness: ServerMetricsFreshness,
  retained: boolean): string {
  if (freshness === ServerMetricsFreshness.Stale && retained) return 'Stale retained';
  return freshness === ServerMetricsFreshness.Stale ? 'Stale' : 'Fresh';
}

export function serverMetricsCardDisplayLabel(status: ServerMetricsLoadState, opening: boolean,
  hasCategoryResult: boolean, availability: ServerMetricsCategoryAvailability,
  freshness: ServerMetricsFreshness, retained: boolean,
  errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null, errorCode: number | null,
  errorSqlState: string | null): string {
  if (opening) return 'Opening';
  if (status === ServerMetricsLoadState.Idle) return 'Not loaded';
  if (status === ServerMetricsLoadState.Loading && !hasCategoryResult) return 'Loading';
  if (status === ServerMetricsLoadState.Disconnected) {
    return 'Disconnected' + typedErrorLabel(errorKind, errorCode, errorSqlState);
  }
  if (!hasCategoryResult) return status === ServerMetricsLoadState.Loading ? 'Loading' : 'Not loaded';
  return serverMetricsAvailabilityLabel(availability) + ' · ' +
    serverMetricsFreshnessLabel(freshness, retained) +
    (availability === ServerMetricsCategoryAvailability.UnexpectedFailure ?
      typedErrorLabel(errorKind, errorCode, errorSqlState) : '');
}

function typedErrorLabel(errorKind: ServerMetricsErrorKind | OrcaSqlErrorKind | null,
  errorCode: number | null, errorSqlState: string | null): string {
  if (errorKind === null) return '';
  let label = ' · Error kind: ' + errorKind;
  if (errorCode !== null) label = label + '; code: ' + String(errorCode);
  if (errorSqlState !== null) label = label + '; SQLSTATE: ' + errorSqlState;
  return label;
}

export function formatMetricGauge(name: string, value: bigint, unit: string): string {
  return name + ': ' + value.toString() + ' ' + unit;
}

export function formatMetricCounter(name: string, counter: MetricCounterPresentation,
  unit: string): string {
  const total = name + ': ' + counter.value.toString() + ' ' + unit;
  if (counter.rateState === 'available' && counter.ratePerSecond !== null &&
    Number.isFinite(counter.ratePerSecond) && counter.ratePerSecond >= 0) {
    return total + '; ' + String(counter.ratePerSecond) + ' ' + unit + ' per second';
  }
  return total + '; Rate: ' + counter.rateState;
}

export function processAccessibilityLabel(row: ServerProcessInfo): string {
  return 'Command: ' + row.command + '; State: ' + (row.state === null ? 'unknown' : row.state) +
    '; Duration: ' + String(row.durationSeconds) + ' seconds';
}

export function replicationAccessibilityLabel(channel: ReplicationChannelInfo): string {
  const channelName = channel.channelName.length === 0 ? 'default' : channel.channelName;
  const lag = channel.secondsBehindSource === null ? 'unknown' :
    channel.secondsBehindSource.toString() + ' seconds';
  return 'Channel: ' + channelName + '; I/O state: ' + channel.ioRunning +
    '; SQL state: ' + channel.sqlRunning + '; Lag: ' + lag;
}

export function formatLastRefresh(completedAtMs: number | null): string {
  if (completedAtMs === null) return 'Last refreshed: not yet';
  const time = new Date(completedAtMs);
  return 'Last refreshed: ' + twoDigits(time.getUTCHours()) + ':' + twoDigits(time.getUTCMinutes()) +
    ':' + twoDigits(time.getUTCSeconds()) + ' UTC';
}

function twoDigits(value: number): string {
  return value < 10 ? '0' + String(value) : String(value);
}

@Component
export struct ServerMetricsPane {
  @Prop renderModel: ServerMetricsPaneRenderModel;
  @Prop narrow: boolean = false;
  onRefresh: () => void = (): void => {};
  onTogglePolling: () => void = (): void => {};

  private metricsViewModel(): ServerMetricsViewModel | null {
    return this.renderModel.viewModel;
  }

  private stateLabel(): string {
    if (this.renderModel.opening) return 'Opening';
    const viewModel = this.metricsViewModel();
    if (viewModel === null) {
      return 'Disconnected' + typedErrorLabel(this.renderModel.lifecycleErrorKind,
        this.renderModel.lifecycleErrorCode, this.renderModel.lifecycleErrorSqlState);
    }
    switch (viewModel.state.status) {
      case ServerMetricsLoadState.Idle: return 'Not loaded';
      case ServerMetricsLoadState.Loading: return 'Loading';
      case ServerMetricsLoadState.Ready: return 'Ready';
      case ServerMetricsLoadState.Partial: return 'Partial';
      case ServerMetricsLoadState.Error:
        return 'Error' + typedErrorLabel(viewModel.state.lifecycleErrorKind,
          viewModel.state.lifecycleErrorCode, viewModel.state.lifecycleErrorSqlState);
      case ServerMetricsLoadState.Disconnected:
        return 'Disconnected' + typedErrorLabel(viewModel.state.lifecycleErrorKind,
          viewModel.state.lifecycleErrorCode, viewModel.state.lifecycleErrorSqlState);
    }
    return 'Disconnected';
  }

  private freshnessLabel(): string {
    const viewModel = this.metricsViewModel();
    if (this.renderModel.opening || viewModel === null ||
      viewModel.state.status === ServerMetricsLoadState.Disconnected) {
      return 'Freshness: unavailable';
    }
    if (viewModel.state.status === ServerMetricsLoadState.Idle) return 'Freshness: not loaded';
    if (viewModel.state.status === ServerMetricsLoadState.Loading && !this.hasCategoryData()) {
      return 'Freshness: loading';
    }
    return 'Freshness: ' + serverMetricsFreshnessLabel(viewModel.state.freshness, false);
  }

  private controlsEnabled(): boolean {
    const viewModel = this.metricsViewModel();
    return !this.renderModel.opening && viewModel !== null &&
      viewModel.state.status !== ServerMetricsLoadState.Disconnected;
  }

  private productVersionLabel(): string {
    if (this.renderModel.serverProduct.length === 0 && this.renderModel.serverVersion.length === 0) {
      return 'Product/version unavailable';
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
      retained, errorKind, errorCode, errorSqlState);
  }

  private unavailableText(availability: ServerMetricsCategoryAvailability,
    hasCategoryResult: boolean): string {
    const viewModel = this.metricsViewModel();
    if (this.renderModel.opening) return 'Opening metrics session';
    if (viewModel === null || viewModel.state.status === ServerMetricsLoadState.Disconnected) {
      return this.stateLabel();
    }
    if (viewModel.state.status === ServerMetricsLoadState.Idle) return 'Not loaded';
    if (viewModel.state.status === ServerMetricsLoadState.Loading && !hasCategoryResult) return 'Loading';
    if (availability === ServerMetricsCategoryAvailability.Empty) return 'No data reported';
    return serverMetricsAvailabilityLabel(availability);
  }

  private hasCategoryData(): boolean {
    const viewModel = this.metricsViewModel();
    if (viewModel === null) return false;
    return viewModel.state.overview.data !== null || viewModel.state.processes.data !== null ||
      viewModel.state.innoDb.data !== null || viewModel.state.queryActivity.data !== null ||
      viewModel.state.replication.data !== null;
  }

  @Builder
  cardHeading(title: string, availability: ServerMetricsCategoryAvailability,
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
  metricText(text: string) {
    Text(text)
      .width('100%')
      .fontSize(AppFonts.sm)
      .fontColor(AppColors.text)
      .margin({ bottom: 8 })
      .accessibilityText(text)
  }

  @Builder
  inactiveCardHeading(title: string) {
    Column({ space: 4 }) {
      Text(title).fontSize(AppFonts.lg).fontColor(AppColors.text).fontWeight(FontWeight.Bold)
      Text(this.renderModel.opening ? 'Opening' : this.stateLabel())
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
        this.cardHeading('Connections', this.metricsViewModel()!.state.overview.availability,
          this.metricsViewModel()!.state.overview.freshness,
          this.metricsViewModel()!.state.overview.hasRetainedData,
          this.metricsViewModel()!.state.overview.hasResult,
          this.metricsViewModel()!.state.overview.errorKind,
          this.metricsViewModel()!.state.overview.errorCode,
          this.metricsViewModel()!.state.overview.errorSqlState)
        if (this.metricsViewModel()!.state.overview.data !== null) {
          this.metricText(formatMetricGauge('Threads connected',
            this.metricsViewModel()!.state.overview.data!.threadsConnected.value,
            'connections'))
          this.metricText(formatMetricGauge('Threads running',
            this.metricsViewModel()!.state.overview.data!.threadsRunning.value, 'threads'))
          this.metricText(formatMetricCounter('Connection attempts',
            this.metricsViewModel()!.state.overview.data!.connectionAttempts, 'attempts'))
          this.metricText(formatMetricCounter('Aborted connection attempts',
            this.metricsViewModel()!.state.overview.data!.abortedConnectionAttempts, 'attempts'))
          this.metricText(formatMetricGauge('Maximum used connections',
            this.metricsViewModel()!.state.overview.data!.maxUsedConnections.value, 'connections'))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.overview.availability,
            this.metricsViewModel()!.state.overview.hasResult))
        }
      } else {
        this.inactiveCardHeading('Connections')
        this.metricText(this.renderModel.opening ? 'Opening metrics session' : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  processesCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading('Processes', this.metricsViewModel()!.state.processes.availability,
          this.metricsViewModel()!.state.processes.freshness,
          this.metricsViewModel()!.state.processes.hasRetainedData,
          this.metricsViewModel()!.state.processes.hasResult,
          this.metricsViewModel()!.state.processes.errorKind,
          this.metricsViewModel()!.state.processes.errorCode,
          this.metricsViewModel()!.state.processes.errorSqlState)
        if (this.metricsViewModel()!.state.processes.data !== null &&
          this.metricsViewModel()!.state.processes.data!.rows.length > 0) {
          if (this.metricsViewModel()!.state.processes.data!.truncated) {
            this.metricText('Process list is truncated')
          }
          Scroll() {
            Column() {
              Row() {
                Text('Command').width(150).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
                Text('State').width(220).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
                Text('Duration').width(120).fontSize(AppFonts.sm).fontWeight(FontWeight.Bold)
              }
              .width(490)
              .height(44)
              .accessibilityText('Process table columns: command, state, duration seconds')
              List({ space: 0 }) {
                ForEach(this.metricsViewModel()!.state.processes.data!.rows,
                  (row: ServerProcessInfo, index: number) => {
                  ListItem() {
                    Row() {
                      Text(row.command).width(150).fontSize(AppFonts.sm).fontColor(AppColors.text)
                      Text(row.state === null ? 'unknown' : row.state)
                        .width(220).fontSize(AppFonts.sm).fontColor(AppColors.text)
                      Text(String(row.durationSeconds) + ' seconds')
                        .width(120).fontSize(AppFonts.sm).fontColor(AppColors.text)
                    }
                    .width(490)
                    .height(44)
                    .focusable(true)
                    .accessibilityText(processAccessibilityLabel(row))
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
        this.inactiveCardHeading('Processes')
        this.metricText(this.renderModel.opening ? 'Opening metrics session' : this.stateLabel())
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
          this.metricText(formatMetricGauge('Buffer pool pages total',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesTotal.value,
            'pages'))
          this.metricText(formatMetricGauge('Buffer pool pages free',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesFree.value,
            'pages'))
          this.metricText(formatMetricGauge('Buffer pool pages data',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesData.value,
            'pages'))
          this.metricText(formatMetricGauge('Buffer pool pages dirty',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesDirty.value,
            'pages'))
          this.metricText(formatMetricCounter('Buffer pool read requests',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolReadRequests, 'read requests'))
          this.metricText(formatMetricCounter('Buffer pool reads',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolReads, 'reads'))
          this.metricText(formatMetricCounter('Buffer pool write requests',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolWriteRequests, 'write requests'))
          this.metricText(formatMetricCounter('Buffer pool pages flushed',
            this.metricsViewModel()!.state.innoDb.data!.bufferPoolPagesFlushed, 'pages'))
          this.metricText(formatMetricCounter('Rows read',
            this.metricsViewModel()!.state.innoDb.data!.rowsRead, 'rows'))
          this.metricText(formatMetricCounter('Rows inserted',
            this.metricsViewModel()!.state.innoDb.data!.rowsInserted, 'rows'))
          this.metricText(formatMetricCounter('Rows updated',
            this.metricsViewModel()!.state.innoDb.data!.rowsUpdated, 'rows'))
          this.metricText(formatMetricCounter('Rows deleted',
            this.metricsViewModel()!.state.innoDb.data!.rowsDeleted, 'rows'))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.innoDb.availability,
            this.metricsViewModel()!.state.innoDb.hasResult))
        }
      } else {
        this.inactiveCardHeading('InnoDB')
        this.metricText(this.renderModel.opening ? 'Opening metrics session' : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  queryActivityCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading('Query activity', this.metricsViewModel()!.state.queryActivity.availability,
          this.metricsViewModel()!.state.queryActivity.freshness,
          this.metricsViewModel()!.state.queryActivity.hasRetainedData,
          this.metricsViewModel()!.state.queryActivity.hasResult,
          this.metricsViewModel()!.state.queryActivity.errorKind,
          this.metricsViewModel()!.state.queryActivity.errorCode,
          this.metricsViewModel()!.state.queryActivity.errorSqlState)
        if (this.metricsViewModel()!.state.queryActivity.data !== null) {
          this.metricText(formatMetricCounter('Questions',
            this.metricsViewModel()!.state.queryActivity.data!.questions, 'statements'))
          this.metricText(formatMetricCounter('Queries',
            this.metricsViewModel()!.state.queryActivity.data!.queries, 'statements'))
          this.metricText(formatMetricCounter('Slow queries',
            this.metricsViewModel()!.state.queryActivity.data!.slowQueries, 'queries'))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.queryActivity.availability,
            this.metricsViewModel()!.state.queryActivity.hasResult))
        }
      } else {
        this.inactiveCardHeading('Query activity')
        this.metricText(this.renderModel.opening ? 'Opening metrics session' : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  @Builder
  replicationCard() {
    Column() {
      if (this.metricsViewModel() !== null) {
        this.cardHeading('Replication', this.metricsViewModel()!.state.replication.availability,
          this.metricsViewModel()!.state.replication.freshness,
          this.metricsViewModel()!.state.replication.hasRetainedData,
          this.metricsViewModel()!.state.replication.hasResult,
          this.metricsViewModel()!.state.replication.errorKind,
          this.metricsViewModel()!.state.replication.errorCode,
          this.metricsViewModel()!.state.replication.errorSqlState)
        if (this.metricsViewModel()!.state.replication.data !== null &&
          this.metricsViewModel()!.state.replication.data!.channels.length > 0) {
          if (this.metricsViewModel()!.state.replication.data!.truncated) {
            this.metricText('Replication channels are truncated')
          }
          ForEach(this.metricsViewModel()!.state.replication.data!.channels,
            (channel: ReplicationChannelInfo, index: number) => {
            Text(replicationAccessibilityLabel(channel))
              .width('100%')
              .fontSize(AppFonts.sm)
              .fontColor(AppColors.text)
              .margin({ bottom: 8 })
              .accessibilityText(replicationAccessibilityLabel(channel))
          }, (channel: ReplicationChannelInfo, index: number): string => String(index))
        } else {
          this.metricText(this.unavailableText(this.metricsViewModel()!.state.replication.availability,
            this.metricsViewModel()!.state.replication.hasResult))
        }
      } else {
        this.inactiveCardHeading('Replication')
        this.metricText(this.renderModel.opening ? 'Opening metrics session' : this.stateLabel())
      }
    }
    .width(this.cardWidth())
    .padding(8)
  }

  build() {
    Scroll() {
      Column() {
        Column({ space: 6 }) {
          Text('Server Metrics')
            .fontSize(AppFonts.xl)
            .fontColor(AppColors.ocean)
            .fontWeight(FontWeight.Bold)
            .accessibilityText('Server Metrics')
          Text(this.renderModel.profileName).fontSize(AppFonts.lg).fontColor(AppColors.text)
            .accessibilityText('Profile: ' + this.renderModel.profileName)
          Text(this.productVersionLabel()).fontSize(AppFonts.sm).fontColor(AppColors.muted)
            .accessibilityText('Live server: ' + this.productVersionLabel())
          Text('Status: ' + this.stateLabel()).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text(this.freshnessLabel()).fontSize(AppFonts.sm).fontColor(AppColors.muted)
          Text(formatLastRefresh(this.metricsViewModel() === null ? null :
            this.metricsViewModel()!.state.completedAtMs))
            .fontSize(AppFonts.sm).fontColor(AppColors.muted)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .margin({ bottom: 16 })

        Row({ space: 8 }) {
          Button('Refresh')
            .height(44)
            .padding({ left: 14, right: 14 })
            .backgroundColor(AppColors.accent)
            .fontColor(AppColors.panel)
            .enabled(this.controlsEnabled())
            .accessibilityText('Refresh server metrics')
            .onClick((): void => this.onRefresh())
          Button(this.metricsViewModel() !== null && this.metricsViewModel()!.state.isPolling ? 'Pause' :
            'Refresh every 5 seconds')
            .height(44)
            .padding({ left: 14, right: 14 })
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .enabled(this.controlsEnabled())
            .accessibilityText(this.metricsViewModel() !== null && this.metricsViewModel()!.state.isPolling ?
              'Pause server metrics refresh every 5 seconds' :
              'Refresh server metrics every 5 seconds')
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
