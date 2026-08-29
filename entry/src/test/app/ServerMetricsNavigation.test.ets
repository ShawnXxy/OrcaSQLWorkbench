import { describe, expect, it } from '@ohos/hypium';
import { metricsMenuEnabled, serverStatusMenuText, shouldDisposeServerMetrics, ShellPage } from
  '../../main/ets/app/shell/NavigatorLayout';

export default function serverMetricsNavigationTest(): void {
  describe('ServerMetricsNavigation', () => {
    it('enablesServerStatusOnlyForAConnectedMetricsCapableProfile', 0, () => {
      expect(metricsMenuEnabled('', false, false)).assertFalse();
      expect(metricsMenuEnabled('profile', true, false)).assertFalse();
      expect(metricsMenuEnabled('profile', false, true)).assertFalse();
      expect(metricsMenuEnabled('profile', true, true)).assertTrue();
      expect(metricsMenuEnabled('x'.repeat(121), true, true)).assertFalse();
      expect(serverStatusMenuText(false))
        .assertEqual('Server Status — requires a connected metrics-capable profile');
      expect(serverStatusMenuText(true)).assertEqual('Server Status');
    });

    it('retainsMetricsOnlyWhenReopeningTheSameProfile', 0, () => {
      expect(shouldDisposeServerMetrics('profile', ShellPage.ServerMetrics, 'profile')).assertFalse();
      expect(shouldDisposeServerMetrics('profile', ShellPage.ServerMetrics, 'other')).assertTrue();
    });

    it('disposesMetricsWhenLeavingThePageOrTearingDownItsProfile', 0, () => {
      expect(shouldDisposeServerMetrics('profile', ShellPage.Home, '')).assertTrue();
      expect(shouldDisposeServerMetrics('profile', ShellPage.Workspace, 'profile')).assertTrue();
      expect(shouldDisposeServerMetrics('profile', ShellPage.Detail, 'profile')).assertTrue();
      expect(shouldDisposeServerMetrics('profile', ShellPage.Home, 'profile')).assertTrue();
      expect(shouldDisposeServerMetrics('profile', ShellPage.ServerMetrics, 'profile', true))
        .assertTrue();
      expect(shouldDisposeServerMetrics('', ShellPage.Home, '')).assertFalse();
    });
  });
}
