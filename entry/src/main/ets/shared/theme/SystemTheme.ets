import { ConfigurationConstant } from '@kit.AbilityKit';

export function updateSystemColorMode(colorMode: ConfigurationConstant.ColorMode | undefined): void {
  // Configuration updates can contain only language, scale, or window changes.
  if (colorMode !== ConfigurationConstant.ColorMode.COLOR_MODE_DARK &&
    colorMode !== ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT) return;
  if (AppStorage.get<ConfigurationConstant.ColorMode>('currentColorMode') !== colorMode) {
    AppStorage.setOrCreate<ConfigurationConstant.ColorMode>('currentColorMode', colorMode);
  }
}

export function resolvedEditorTheme(preference: string,
  colorMode: ConfigurationConstant.ColorMode): string {
  if (preference === 'light' || preference === 'dark') return preference;
  if (preference !== 'system') throw new Error('Invalid editor theme.');
  return colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK ? 'dark' : 'light';
}
