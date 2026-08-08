const NAVIGATOR_DRAWER_MAX_WIDTH: number = 970;

export enum ShellPage {
  Home = 'home',
  Detail = 'detail',
  Workspace = 'workspace'
}

export function shellPageForConnection(connected: boolean): ShellPage {
  return connected ? ShellPage.Workspace : ShellPage.Detail;
}

export function navigatorUsesDrawer(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  return width <= NAVIGATOR_DRAWER_MAX_WIDTH || height > width;
}

export function navigatorShownAfterResize(current: boolean,
  wasDrawer: boolean, usesDrawer: boolean): boolean {
  if (wasDrawer === usesDrawer) return current;
  return !usesDrawer;
}