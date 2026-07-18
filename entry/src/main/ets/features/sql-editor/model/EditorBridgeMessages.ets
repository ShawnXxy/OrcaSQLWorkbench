export const EDITOR_BRIDGE_VERSION: number = 1;

export class EditorCommandPayload {
  text: string = '';
}

export class EditorCommand {
  version: number = EDITOR_BRIDGE_VERSION;
  requestId: string = '';
  command: string = '';
  tabId: string = '';
  documentVersion: number = 0;
  payload: EditorCommandPayload = new EditorCommandPayload();
}

export interface EditorBridgeEvent {
  version: number;
  event: string;
  requestId: string;
  tabId: string;
  documentVersion: number;
  payload: Object;
}

export interface EditorExecutePayload {
  mode: string;
  from: number;
  to: number;
}

export interface EditorSnapshotPayload {
  text: string;
  anchor: number;
  head: number;
}

export class EditorExecutionRequest {
  requestId: string = '';
  tabId: string = '';
  documentVersion: number = 0;
  mode: string = 'statement';
  from: number = 0;
  to: number = 0;
  text: string = '';
}

export function activateTabCommand(tabId: string, text: string, documentVersion: number): EditorCommand {
  const command = new EditorCommand();
  command.requestId = 'activate-' + tabId + '-' + documentVersion;
  command.command = 'activateTab';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.text = text;
  return command;
}

export function snapshotCommand(tabId: string, documentVersion: number, requestId: string): EditorCommand {
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = 'getSnapshot';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  return command;
}