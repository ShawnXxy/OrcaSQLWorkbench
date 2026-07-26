export const BRIDGE_VERSION = 2;
const MAX_EDITOR_SCROLL_OFFSET = 1_000_000_000;

export type EditorCommandName =
  'activateTab' | 'closeTab' | 'replaceDocument' | 'getSnapshot' |
  'setDialectContext' | 'formatRange' | 'focusEditor' | 'revealRange' | 'insertText' |
  'requestExecution' | 'setTheme' | 'setReadOnly' | 'setKeymap' | 'setDiagnostics';

export interface EditorCommand {
  version: number;
  requestId: string;
  command: EditorCommandName;
  tabId: string;
  documentVersion: number;
  payload?: Record<string, unknown>;
}

export interface EditorEvent {
  version: number;
  event: string;
  requestId: string;
  tabId: string;
  documentVersion: number;
  payload: Record<string, unknown>;
}

const COMMAND_NAMES = new Set<EditorCommandName>([
  'activateTab', 'closeTab', 'replaceDocument', 'getSnapshot',
  'setDialectContext', 'formatRange', 'focusEditor', 'revealRange', 'insertText',
  'requestExecution', 'setTheme', 'setReadOnly', 'setKeymap', 'setDiagnostics'
]);

export interface EditorRange {
  from: number;
  to: number;
}

export function parseEditorCommand(value: unknown): EditorCommand {
  if (typeof value !== 'object' || value === null) throw new Error('Command must be an object');
  const candidate = value as Partial<EditorCommand>;
  if (candidate.version !== BRIDGE_VERSION) throw new Error('Unsupported bridge version');
  if (typeof candidate.requestId !== 'string') throw new Error('requestId must be a string');
  if (typeof candidate.command !== 'string' || !COMMAND_NAMES.has(candidate.command as EditorCommandName)) {
    throw new Error('Unknown editor command');
  }
  if (typeof candidate.tabId !== 'string' || candidate.tabId.length === 0) throw new Error('tabId is required');
  if (!Number.isSafeInteger(candidate.documentVersion) || (candidate.documentVersion as number) < 0) {
    throw new Error('documentVersion must be a non-negative integer');
  }
  if (candidate.payload !== undefined && (typeof candidate.payload !== 'object' || candidate.payload === null)) {
    throw new Error('payload must be an object');
  }
  return candidate as EditorCommand;
}

export function eventFor(command: EditorCommand, event: string, payload: Record<string, unknown>): EditorEvent {
  return {
    version: BRIDGE_VERSION,
    event,
    requestId: command.requestId,
    tabId: command.tabId,
    documentVersion: command.documentVersion,
    payload
  };
}

export function commandErrorEvent(command: EditorCommand, message: string): EditorEvent {
  return eventFor(command, 'bridgeError', { message });
}

export function revealRangePayload(command: EditorCommand, documentLength: number): EditorRange {
  const from = command.payload?.from;
  const to = command.payload?.to;
  if (!Number.isSafeInteger(documentLength) || documentLength < 0 ||
    !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
    (from as number) < 0 || (to as number) <= (from as number) ||
    (to as number) > documentLength) {
    throw new Error('Invalid reveal range');
  }
  return { from: from as number, to: to as number };
}

export function insertTextPayload(command: EditorCommand, activeTabId: string,
  documentVersion: number): string {
  const text = command.payload?.text;
  if (command.tabId !== activeTabId) throw new Error('Insert text requires the active tab');
  if (command.documentVersion !== documentVersion) throw new Error('Insert text document version is stale');
  if (typeof text !== 'string' || text.length === 0 || text.length > 64 * 1024) {
    throw new Error('Invalid insert text payload');
  }
  return text;
}

export function executionModePayload(command: EditorCommand, activeTabId: string,
  documentVersion: number): 'statement' | 'script' {
  const mode = command.payload?.mode;
  if (command.tabId !== activeTabId) throw new Error('Toolbar execution requires the active tab');
  if (command.documentVersion !== documentVersion) {
    throw new Error('Toolbar execution document version is stale');
  }
  if (mode !== 'statement' && mode !== 'script') throw new Error('Invalid toolbar execution mode');
  return mode;
}

export function themePreferencePayload(command: EditorCommand, activeTabId: string,
  documentVersion: number): 'light' | 'dark' {
  validatePreferenceContext(command, activeTabId, documentVersion);
  const theme = command.payload?.theme;
  if (theme !== 'light' && theme !== 'dark') throw new Error('Invalid editor theme');
  return theme;
}

export function readOnlyPreferencePayload(command: EditorCommand, activeTabId: string,
  documentVersion: number): boolean {
  validatePreferenceContext(command, activeTabId, documentVersion);
  const readOnly = command.payload?.readOnly;
  if (typeof readOnly !== 'boolean') throw new Error('Invalid read-only state');
  return readOnly;
}

export function keymapPreferencePayload(command: EditorCommand, activeTabId: string,
  documentVersion: number): 'indent' | 'focus' {
  validatePreferenceContext(command, activeTabId, documentVersion);
  const behavior = command.payload?.tabKeyBehavior;
  if (behavior !== 'indent' && behavior !== 'focus') throw new Error('Invalid Tab key behavior');
  return behavior;
}

function validatePreferenceContext(command: EditorCommand, activeTabId: string,
  documentVersion: number): void {
  if (command.tabId !== activeTabId) throw new Error('Editor preference requires the active tab');
  if (command.documentVersion !== documentVersion) throw new Error('Editor preference version is stale');
}

export interface ServerDiagnostic {
  from: number;
  to: number;
  severity: 'error' | 'warning' | 'info';
  source: string;
  message: string;
}

export function serverDiagnosticsPayload(command: EditorCommand, activeTabId: string,
  documentVersion: number, documentLength: number): ServerDiagnostic[] {
  validatePreferenceContext(command, activeTabId, documentVersion);
  const json = command.payload?.diagnosticsJson;
  if (typeof json !== 'string' || json.length === 0 || json.length > 64 * 1024 ||
    !Number.isSafeInteger(documentLength) || documentLength < 0) {
    throw new Error('Invalid server diagnostics payload');
  }
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new Error('Invalid server diagnostics JSON'); }
  if (!Array.isArray(raw) || raw.length > 20) throw new Error('Invalid server diagnostics list');
  return raw.map(value => validateServerDiagnostic(value, documentLength));
}

function validateServerDiagnostic(value: unknown, documentLength: number): ServerDiagnostic {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid server diagnostic');
  const diagnostic = value as Partial<ServerDiagnostic>;
  if (!Number.isSafeInteger(diagnostic.from) || !Number.isSafeInteger(diagnostic.to) ||
    (diagnostic.from as number) < 0 || (diagnostic.to as number) <= (diagnostic.from as number) ||
    (diagnostic.to as number) > documentLength) throw new Error('Invalid server diagnostic range');
  if (diagnostic.severity !== 'error' && diagnostic.severity !== 'warning' &&
    diagnostic.severity !== 'info') throw new Error('Invalid server diagnostic severity');
  if (typeof diagnostic.source !== 'string' || diagnostic.source.length === 0 ||
    diagnostic.source.length > 128 || typeof diagnostic.message !== 'string' ||
    diagnostic.message.length === 0 || diagnostic.message.length > 4096) {
    throw new Error('Invalid server diagnostic text');
  }
  return diagnostic as ServerDiagnostic;
}

export interface EditorViewport {
  scrollLeft: number;
  scrollTop: number;
}

export function activationViewportPayload(command: EditorCommand): EditorViewport {
  const scrollLeft = command.payload?.scrollLeft;
  const scrollTop = command.payload?.scrollTop;
  if (!validScrollOffset(scrollLeft) || !validScrollOffset(scrollTop)) {
    throw new Error('Invalid editor viewport');
  }
  return { scrollLeft: scrollLeft as number, scrollTop: scrollTop as number };
}

function validScrollOffset(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0 &&
    (value as number) <= MAX_EDITOR_SCROLL_OFFSET;
}