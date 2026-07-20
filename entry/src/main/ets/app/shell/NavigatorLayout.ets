const NAVIGATOR_DRAWER_MAX_WIDTH: number = 970;

export function navigatorUsesDrawer(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  return width <= NAVIGATOR_DRAWER_MAX_WIDTH || height > width;
}

export function navigatorShownAfterResize(current: boolean,
  wasDrawer: boolean, usesDrawer: boolean): boolean {
  if (wasDrawer === usesDrawer) return current;
  return !usesDrawer;
}