import { describe, it, expect } from '@ohos/hypium';
import { ConfigurationConstant } from '@kit.AbilityKit';
import { resolvedEditorTheme } from '../../main/ets/shared/theme/SystemTheme';

export default function systemThemeTest(): void {
  describe('SystemTheme', () => {
    it('followsBothSystemModesWhenNoExplicitThemeWasChosen', 0, () => {
      expect(resolvedEditorTheme('system', ConfigurationConstant.ColorMode.COLOR_MODE_DARK))
        .assertEqual('dark');
      expect(resolvedEditorTheme('system', ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT))
        .assertEqual('light');
    });

    it('preservesExplicitEditorThemesAcrossSystemChanges', 0, () => {
      for (const mode of [ConfigurationConstant.ColorMode.COLOR_MODE_DARK,
        ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT]) {
        expect(resolvedEditorTheme('light', mode)).assertEqual('light');
        expect(resolvedEditorTheme('dark', mode)).assertEqual('dark');
      }
    });

    it('rejectsUnsupportedPreferences', 0, () => {
      let rejected = false;
      try {
        resolvedEditorTheme('neon', ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT);
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
    });
  });
}
