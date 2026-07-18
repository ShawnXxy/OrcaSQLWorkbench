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

export function activateTabCommand(tabId: string, text: string, documentVersion: number): EditorCommand {
  const command = new EditorCommand();
  command.requestId = 'activate-' + tabId + '-' + documentVersion;
  command.command = 'activateTab';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.text = text;
  return command;
}