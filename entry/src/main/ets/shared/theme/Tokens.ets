/**
 * Keep resource references intact so ArkUI updates mounted controls and dialogs
 * when the system switches between resources/base and resources/dark.
 */
export class AppColors {
  static readonly ocean: Resource = $r('app.color.ocean');
  static readonly ocean2: Resource = $r('app.color.ocean2');
  static readonly heading: Resource = $r('app.color.heading');
  static readonly accent: Resource = $r('app.color.accent');
  static readonly accentHover: Resource = $r('app.color.accent_hover');
  static readonly onAccent: Resource = $r('app.color.on_accent');
  static readonly bg: Resource = $r('app.color.bg');
  static readonly bgTop: Resource = $r('app.color.bg_top');
  static readonly panel: Resource = $r('app.color.panel');
  static readonly panel2: Resource = $r('app.color.panel2');
  static readonly border: Resource = $r('app.color.border');
  static readonly text: Resource = $r('app.color.text');
  static readonly muted: Resource = $r('app.color.muted');
  static readonly mutedBg: Resource = $r('app.color.muted_bg');
  static readonly ok: Resource = $r('app.color.ok');
  static readonly okBg: Resource = $r('app.color.ok_bg');
  static readonly warn: Resource = $r('app.color.warn');
  static readonly warnBg: Resource = $r('app.color.warn_bg');
  static readonly err: Resource = $r('app.color.err');
  static readonly errBg: Resource = $r('app.color.err_bg');
  static readonly info: Resource = $r('app.color.info');
  static readonly infoBg: Resource = $r('app.color.info_bg');
  static readonly select: Resource = $r('app.color.select');
  static readonly titleText: Resource = $r('app.color.title_text');
  static readonly titleMuted: Resource = $r('app.color.title_muted');
  static readonly menuText: Resource = $r('app.color.menu_text');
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
