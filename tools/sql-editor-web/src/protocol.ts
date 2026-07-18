export const BRIDGE_VERSION = 1;

export type EditorCommandName =
  'activateTab' | 'closeTab' | 'replaceDocument' | 'getSnapshot' |
  'setDialectContext' | 'formatRange' | 'focusEditor';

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
  'setDialectContext', 'formatRange', 'focusEditor'
]);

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