import { describe, expect, it } from '@ohos/hypium';
import { navigatorShownAfterResize, navigatorUsesDrawer } from
  '../main/ets/app/shell/NavigatorLayout';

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
  });
}