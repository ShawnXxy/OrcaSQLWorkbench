import { describe, expect, it } from '@ohos/hypium';
import { navigatorShownAfterResize, navigatorUsesDrawer, queryEditorMenuEnabled,
  shellPageForConnection, ShellPage } from '../../main/ets/app/shell/NavigatorLayout';

export default function navigatorLayoutTest() {
  describe('NavigatorLayout', () => {
    it('usesDrawerForPortraitAndNarrowShellsWithoutGuessingBeforeMeasurement', 0, () => {
      expect(navigatorUsesDrawer(0, 0)).assertFalse();
      expect(navigatorUsesDrawer(1200, 700)).assertFalse();
      expect(navigatorUsesDrawer(1200, 1400)).assertTrue();
      expect(navigatorUsesDrawer(970, 600)).assertTrue();
      expect(navigatorUsesDrawer(971, 600)).assertFalse();
    });

    it('closesOnEnteringDrawerAndReopensOnReturningToEmbedded', 0, () => {
      expect(navigatorShownAfterResize(true, false, true)).assertFalse();
      expect(navigatorShownAfterResize(false, true, false)).assertTrue();
      expect(navigatorShownAfterResize(false, true, true)).assertFalse();
      expect(navigatorShownAfterResize(true, false, false)).assertTrue();
    });

    it('opensConnectedProfilesInTheirRetainedWorkspace', 0, () => {
      expect(shellPageForConnection(true)).assertEqual(ShellPage.Workspace);
      expect(shellPageForConnection(false)).assertEqual(ShellPage.Detail);
    });

    it('enablesQueryEditorOnlyForAnIdleConnectedProfile', 0, () => {
      expect(queryEditorMenuEnabled('profile', true, false)).assertTrue();
      expect(queryEditorMenuEnabled('', true, false)).assertFalse();
      expect(queryEditorMenuEnabled('profile', false, false)).assertFalse();
      expect(queryEditorMenuEnabled('profile', true, true)).assertFalse();
    });
  });
}
