export const BRIDGE_VERSION = 1;

export type EditorCommandName =
  'activateTab' | 'closeTab' | 'replaceDocument' | 'getSnapshot' |
  'setDialectContext' | 'formatRange' | 'focusEditor' | 'revealRange' | 'insertText' |
  'requestExecution';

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
  'requestExecution'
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