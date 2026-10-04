import { describe, expect, it } from '@ohos/hypium';
import { MetricCounterPresentation, MetricCounterRateState, ServerMetricsCategoryAvailability,
  ServerMetricsFreshness, ServerMetricsLoadState } from
  '../../main/ets/features/server-metrics/model/ServerMetricsState';
import { formatLastRefresh, formatMetricCounter, formatMetricGauge, metricCounterRateStateLabel, processAccessibilityLabel,
  replicationAccessibilityLabel, serverMetricsAvailabilityLabel, serverMetricsCardDisplayLabel,
  serverMetricsFreshnessLabel, ServerMetricsLabels } from '../../main/ets/features/server-metrics/components/ServerMetricsPane';
import { OrcaSqlErrorKind, ReplicationChannelInfo, ReplicationIoRunning, ReplicationSqlRunning,
  ServerProcessInfo } from '@arkdb/mysql';

export default function serverMetricsPaneTest(): void {
  describe('ServerMetricsPane display helpers', () => {
    it('localizesLabelsWithoutTranslatingServerValuesOrRoundingTotals', 0, () => {
      const labels = new ServerMetricsLabels();
      labels.command = '命令：';
      labels.processState = '；状态：';
      labels.duration = '；持续时间：';
      labels.seconds = ' 秒';
      labels.unknown = '未知';
      labels.perSecond = '/秒';
      const process = new ServerProcessInfo();
      process.command = 'Sleep';
      process.state = null;
      process.durationSeconds = 12;
      expect(processAccessibilityLabel(process, labels))
        .assertEqual('命令：Sleep；状态：未知；持续时间：12 秒');
      const counter = new MetricCounterPresentation();
      counter.value = 18446744073709551615n;
      counter.ratePerSecond = 2.5;
      counter.rateState = MetricCounterRateState.Available;
      expect(formatMetricCounter('连接尝试', counter, '次尝试', labels))
        .assertEqual('连接尝试: 18446744073709551615 次尝试; 2.5 次尝试/秒');
    });

    it('labelsEveryCategoryAvailabilityAndRetainedFreshnessExplicitly', 0, () => {
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.Available))
        .assertEqual('Available');
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.Unsupported))
        .assertEqual('Unsupported');
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.Disabled))
        .assertEqual('Disabled');
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.PermissionDenied))
        .assertEqual('Permission denied');
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.Empty))
        .assertEqual('Empty');
      expect(serverMetricsAvailabilityLabel(ServerMetricsCategoryAvailability.UnexpectedFailure))
        .assertEqual('Unexpected failure');
      expect(serverMetricsFreshnessLabel(ServerMetricsFreshness.Stale, true))
        .assertEqual('Stale retained');
      expect(serverMetricsFreshnessLabel(ServerMetricsFreshness.Stale, false))
        .assertEqual('Stale');
    });

    it('keepsBigIntTotalsExactAndLabelsFiniteOrUnavailableCounterRates', 0, () => {
      const counter = new MetricCounterPresentation();
      counter.value = 18446744073709551615n;
      counter.ratePerSecond = 2.5;
      counter.rateState = MetricCounterRateState.Available;

      expect(formatMetricGauge('Threads connected', 12n, 'connections'))
        .assertEqual('Threads connected: 12 connections');
      expect(formatMetricCounter('Connection attempts', counter, 'attempts'))
        .assertEqual('Connection attempts: 18446744073709551615 attempts; 2.5 attempts per second');

      counter.ratePerSecond = null;
      counter.rateState = MetricCounterRateState.Initial;
      expect(formatMetricCounter('Connection attempts', counter, 'attempts'))
        .assertEqual('Connection attempts: 18446744073709551615 attempts; Rate: initial');
    });

    it('localizesEveryCounterRateStateWithoutChangingItsIdentity', 0, () => {
      const states: MetricCounterRateState[] = [
        MetricCounterRateState.Initial, MetricCounterRateState.Available,
        MetricCounterRateState.CounterDecreased, MetricCounterRateState.InvalidInterval,
        MetricCounterRateState.NonFinite
      ];
      const chinese: string[] = ['首次采样', '可用', '计数器下降', '采样间隔无效', '非有限值'];
      const labels = chineseRateLabels();
      for (let index = 0; index < states.length; index++) {
        expect(metricCounterRateStateLabel(states[index], labels)).assertEqual(chinese[index]);
        expect(metricCounterRateStateLabel(states[index])).assertEqual(states[index]);
      }
    });

    it('formatsUnavailableRateStatesWithoutInventingRatesOrMutatingCounters', 0, () => {
      const states: MetricCounterRateState[] = [
        MetricCounterRateState.Initial, MetricCounterRateState.CounterDecreased,
        MetricCounterRateState.InvalidInterval, MetricCounterRateState.NonFinite
      ];
      const chinese: string[] = ['首次采样', '计数器下降', '采样间隔无效', '非有限值'];
      const values: bigint[] = [0n, 18446744073709551615n];
      const labels = chineseRateLabels();
      for (const value of values) {
        for (let index = 0; index < states.length; index++) {
          const counter = new MetricCounterPresentation();
          counter.value = value;
          counter.rateState = states[index];
          const total = '连接尝试: ' + value.toString() + ' 次尝试';
          expect(formatMetricCounter('连接尝试', counter, '次尝试', labels))
            .assertEqual(total + '；速率：' + chinese[index]);
          expect(counter.ratePerSecond).assertNull();
          counter.ratePerSecond = 2.5;
          expect(formatMetricCounter('连接尝试', counter, '次尝试', labels))
            .assertEqual(total + '；速率：' + chinese[index]);
          expect(formatMetricCounter('Attempts', counter, 'attempts'))
            .assertEqual('Attempts: ' + value.toString() + ' attempts; Rate: ' + states[index]);
          expect(counter.value.toString()).assertEqual(value.toString());
          expect(counter.rateState).assertEqual(states[index]);
          expect(counter.ratePerSecond).assertEqual(2.5);
        }
      }
    });

    it('preservesZeroAndFractionalAvailableRatesAcrossLanguages', 0, () => {
      const counter = new MetricCounterPresentation();
      counter.value = 18446744073709551615n;
      counter.rateState = MetricCounterRateState.Available;
      const rates: number[] = [0, 2.5];
      const labels = chineseRateLabels();
      for (const rate of rates) {
        counter.ratePerSecond = rate;
        expect(formatMetricCounter('连接尝试', counter, '次尝试', labels))
          .assertEqual('连接尝试: 18446744073709551615 次尝试; ' + String(rate) + ' 次尝试/秒');
        expect(formatMetricCounter('Attempts', counter, 'attempts'))
          .assertEqual('Attempts: 18446744073709551615 attempts; ' + String(rate) + ' attempts per second');
        expect(counter.ratePerSecond).assertEqual(rate);
        expect(counter.rateState).assertEqual(MetricCounterRateState.Available);
        expect(counter.value.toString()).assertEqual('18446744073709551615');
      }
    });

    it('exposesOnlyApprovedProcessAndReplicationFields', 0, () => {
      const process = new ServerProcessInfo();
      process.command = 'Sleep';
      process.state = null;
      process.durationSeconds = 12;
      const channel = new ReplicationChannelInfo();
      channel.channelName = '';
      channel.ioRunning = ReplicationIoRunning.Yes;
      channel.sqlRunning = ReplicationSqlRunning.No;
      channel.secondsBehindSource = null;

      expect(processAccessibilityLabel(process))
        .assertEqual('Command: Sleep; State: unknown; Duration: 12 seconds');
      expect(replicationAccessibilityLabel(channel))
        .assertEqual('Channel: default; I/O state: yes; SQL state: no; Lag: unknown');
    });

    it('formatsLastRefreshWithoutAValueOrWithAStableTime', 0, () => {
      expect(formatLastRefresh(null)).assertEqual('Last refreshed: not yet');
      expect(formatLastRefresh(Date.UTC(2026, 7, 28, 9, 5, 7)))
        .assertEqual('Last refreshed: 09:05:07 UTC');
    });

    it('usesAggregateLifecycleBeforeMappedCategoryAvailability', 0, () => {
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Idle, false, false,
        ServerMetricsCategoryAvailability.Unsupported, ServerMetricsFreshness.Fresh, false, null, null, null))
        .assertEqual('Not loaded');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Loading, true, false,
        ServerMetricsCategoryAvailability.Unsupported, ServerMetricsFreshness.Fresh, false, null, null, null))
        .assertEqual('Opening');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Loading, false, false,
        ServerMetricsCategoryAvailability.Unsupported, ServerMetricsFreshness.Fresh, false, null, null, null))
        .assertEqual('Loading');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Disconnected, false, false,
        ServerMetricsCategoryAvailability.Unsupported, ServerMetricsFreshness.Fresh, false,
        OrcaSqlErrorKind.Network, null, null))
        .assertEqual('Disconnected · Error kind: network');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Ready, false, true,
        ServerMetricsCategoryAvailability.Available, ServerMetricsFreshness.Fresh, false, null, null, null))
        .assertEqual('Available · Fresh');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Ready, false, true,
        ServerMetricsCategoryAvailability.Unsupported, ServerMetricsFreshness.Stale, true, null, null, null))
        .assertEqual('Unsupported · Stale retained');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Ready, false, true,
        ServerMetricsCategoryAvailability.Disabled, ServerMetricsFreshness.Fresh, false, null, null, null))
        .assertEqual('Disabled · Fresh');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Ready, false, true,
        ServerMetricsCategoryAvailability.PermissionDenied, ServerMetricsFreshness.Fresh, false,
        null, null, null))
        .assertEqual('Permission denied · Fresh');
      expect(serverMetricsCardDisplayLabel(ServerMetricsLoadState.Error, false, true,
        ServerMetricsCategoryAvailability.UnexpectedFailure, ServerMetricsFreshness.Fresh, false,
        OrcaSqlErrorKind.Server, 1142, '42000'))
        .assertEqual('Unexpected failure · Fresh · Error kind: server; code: 1142; SQLSTATE: 42000');
    });
  });
}

function chineseRateLabels(): ServerMetricsLabels {
  const labels = new ServerMetricsLabels();
  labels.rate = '；速率：';
  labels.perSecond = '/秒';
  labels.rateInitial = '首次采样';
  labels.rateAvailable = '可用';
  labels.rateCounterDecreased = '计数器下降';
  labels.rateInvalidInterval = '采样间隔无效';
  labels.rateNonFinite = '非有限值';
  return labels;
}
