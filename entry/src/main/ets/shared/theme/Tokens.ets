/**
 * OrcaSQL design tokens — the single source of truth for the UI shell.
 * Colors mirror docs/ui/mockup.html. When dark mode is added, these can
 * graduate to resource-based theming (resources/base|dark/element/color.json).
 */
export class AppColors {
  static readonly ocean: string = '#103A5C';
  static readonly ocean2: string = '#0C2C47';
  static readonly accent: string = '#0A7EA4';
  static readonly accentHover: string = '#0B8DB8';
  static readonly bg: string = '#EEF2F6';
  static readonly bgTop: string = '#DCE6EF';
  static readonly panel: string = '#FFFFFF';
  static readonly panel2: string = '#F7F9FB';
  static readonly border: string = '#D8DEE6';
  static readonly text: string = '#1F2D3D';
  static readonly muted: string = '#6B7A8D';
  static readonly ok: string = '#2E9E5B';
  static readonly okBg: string = '#E7F6EC';
  static readonly warn: string = '#D9822B';
  static readonly warnBg: string = '#FDEEE0';
  static readonly err: string = '#D64545';
  static readonly errBg: string = '#FBE9E9';
  static readonly select: string = '#E6EEF5';
  static readonly titleText: string = '#EAF2F9';
  static readonly titleMuted: string = '#9DB8CD';
  static readonly menuText: string = '#CFE0EE';
}

export class AppDimens {
  static readonly titleBarH: number = 40;
  static readonly menuBarH: number = 36;
  static readonly toolbarH: number = 50;
  static readonly statusBarH: number = 28;
  static readonly sideBarW: number = 250;
  static readonly radiusSm: number = 7;
  static readonly radiusMd: number = 10;
  static readonly radiusLg: number = 14;
  static readonly gap: number = 12;
  static readonly pad: number = 16;
}

export class AppFonts {
  static readonly xs: number = 11;
  static readonly sm: number = 12;
  static readonly md: number = 13;
  static readonly lg: number = 15;
  static readonly xl: number = 20;
}
