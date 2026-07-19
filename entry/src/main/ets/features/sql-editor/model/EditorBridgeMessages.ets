export const EDITOR_BRIDGE_VERSION: number = 1;

export class EditorCommandPayload {
  text: string = '';
  selectionAnchor: number = 0;
  selectionHead: number = 0;
  dialect: string = '';
  formatterLanguage: string = '';
  defaultSchema: string = '';
  defaultDelimiter: string = ';';
  supportsDelimiterCommand: boolean = false;
  keywordCase: string = 'upper';
  metadataJson: string = '';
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
  statements: EditorPlannedStatementPayload[];
}

export interface EditorPlannedStatementPayload {
  ordinal: number;
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  delimiter: string;
}

export interface EditorSnapshotPayload {
  text: string;
  anchor: number;
  head: number;
}

export interface EditorCompletionMetadataRequestPayload {
  schema: string;
  objectName: string;
  generation: number;
}

export interface CompletionMetadataEnvelope {
  v: number;
  generation: number;
  schema: string;
}

export class EditorExecutionRequest {
  requestId: string = '';
  tabId: string = '';
  documentVersion: number = 0;
  mode: string = 'statement';
  from: number = 0;
  to: number = 0;
  statements: EditorExecutionStatement[] = [];
}

export class EditorExecutionStatement {
  ordinal: number = 0;
  from: number = 0;
  to: number = 0;
  startLine: number = 1;
  endLine: number = 1;
  delimiter: string = ';';
  sql: string = '';
}

export function activateTabCommand(tabId: string, text: string, documentVersion: number,
  selectionAnchor: number = 0, selectionHead: number = 0): EditorCommand {
  const command = new EditorCommand();
  command.requestId = 'activate-' + tabId + '-' + documentVersion;
  command.command = 'activateTab';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.text = text;
  command.payload.selectionAnchor = selectionAnchor;
  command.payload.selectionHead = selectionHead;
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

export function closeTabCommand(tabId: string, documentVersion: number): EditorCommand {
  const command = new EditorCommand();
  command.requestId = 'close-' + tabId + '-' + documentVersion;
  command.command = 'closeTab';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  return command;
}

export function dialectContextCommand(requestId: string, tabId: string, documentVersion: number, dialect: string,
  formatterLanguage: string, defaultSchema: string, defaultDelimiter: string,
  supportsDelimiterCommand: boolean, keywordCase: string, metadataJson: string): EditorCommand {
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = 'setDialectContext';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.dialect = dialect;
  command.payload.formatterLanguage = formatterLanguage;
  command.payload.defaultSchema = defaultSchema;
  command.payload.defaultDelimiter = defaultDelimiter;
  command.payload.supportsDelimiterCommand = supportsDelimiterCommand;
  command.payload.keywordCase = keywordCase;
  command.payload.metadataJson = metadataJson;
  return command;
}