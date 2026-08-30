import { MAX_METRICS_PROFILE_ID_UTF8_BYTES } from '../../infrastructure/metrics/ServerMetricsModels';
import { TreeKind, TreeNode } from '../../features/object-browser/model/ObjectTree';

const NAVIGATOR_DRAWER_MAX_WIDTH: number = 970;

export enum ShellPage {
  Home = 'home',
  Detail = 'detail',
  Workspace = 'workspace',
  ServerMetrics = 'server-metrics'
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

export function metricsMenuEnabled(profileId: string, connected: boolean,
  supportsServerMetrics: boolean): boolean {
  return profileId.length > 0 &&
    utf8ByteLength(profileId) <= MAX_METRICS_PROFILE_ID_UTF8_BYTES &&
    connected && supportsServerMetrics;
}

export function queryEditorMenuEnabled(profileId: string, connected: boolean,
  profileOperationActive: boolean): boolean {
  return profileId.length > 0 && connected && !profileOperationActive;
}

export function shellRefreshEnabled(page: ShellPage, node: TreeNode | null,
  profileOperationActive: boolean): boolean {
  if (profileOperationActive) return false;
  if (page === ShellPage.Home) return false;
  if (page === ShellPage.ServerMetrics) return true;
  if (node === null || node.kind === TreeKind.SystemGroup) return false;
  return node.kind !== TreeKind.Connection || node.connState === 'connected';
}

export function serverStatusMenuText(enabled: boolean): string {
  return enabled ? 'Server Status' :
    'Server Status — requires a connected metrics-capable profile';
}

export function shouldDisposeServerMetrics(metricsProfileId: string, nextPage: ShellPage,
  nextProfileId: string, forced: boolean = false): boolean {
  if (metricsProfileId.length === 0) return false;
  return forced || nextPage !== ShellPage.ServerMetrics || nextProfileId !== metricsProfileId;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) {
      bytes++;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xDC00 && value.charCodeAt(index + 1) <= 0xDFFF) {
      bytes += 4;
      index++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}