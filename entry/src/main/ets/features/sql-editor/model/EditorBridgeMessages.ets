import { isValidEditorScrollOffset } from './EditorTab';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';

export const EDITOR_BRIDGE_VERSION: number = 3;

export class EditorCommandPayload {
  text: string = '';
  mode: string = '';
  theme: string = '';
  tabKeyBehavior: string = '';
  language: string = '';
  diagnosticsJson: string = '';
  from: number = 0;
  to: number = 0;
  selectionAnchor: number = 0;
  selectionHead: number = 0;
  scrollLeft: number = 0;
  scrollTop: number = 0;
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
  scrollLeft: number;
  scrollTop: number;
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

export function historyExecutionRequest(tabId: string, documentVersion: number,
  sql: string): EditorExecutionRequest {
  if (tabId.length === 0 || !Number.isSafeInteger(documentVersion) || documentVersion < 0 ||
    sql.trim().length === 0) {
    throw new Error('Invalid history execution request.');
  }
  const request = new EditorExecutionRequest();
  request.requestId = 'history-rerun-' + tabId + '-' + documentVersion;
  request.tabId = tabId;
  request.documentVersion = documentVersion;
  request.mode = 'statement';
  request.to = sql.length;
  const statement = new EditorExecutionStatement();
  statement.to = sql.length;
  statement.delimiter = ';';
  statement.sql = sql;
  for (let index = 0; index < sql.length; index++) {
    if (sql.charCodeAt(index) === 10) statement.endLine++;
  }
  request.statements.push(statement);
  return request;
}

export function activateTabCommand(tabId: string, text: string, documentVersion: number,
  selectionAnchor: number = 0, selectionHead: number = 0,
  scrollLeft: number = 0, scrollTop: number = 0): EditorCommand {
  if (!isValidEditorScrollOffset(scrollLeft) || !isValidEditorScrollOffset(scrollTop)) {
    throw new Error('Invalid editor viewport.');
  }
  const command = new EditorCommand();
  command.requestId = 'activate-' + tabId + '-' + documentVersion;
  command.command = 'activateTab';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.text = text;
  command.payload.selectionAnchor = selectionAnchor;
  command.payload.selectionHead = selectionHead;
  command.payload.scrollLeft = scrollLeft;
  command.payload.scrollTop = scrollTop;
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

export function revealRangeCommand(requestId: string, tabId: string, documentVersion: number,
  from: number, to: number): EditorCommand {
  if (requestId.length === 0 || tabId.length === 0 ||
    !Number.isSafeInteger(documentVersion) || documentVersion < 0 ||
    !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) {
    throw new Error('Invalid editor reveal range.');
  }
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = 'revealRange';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.from = from;
  command.payload.to = to;
  return command;
}

export function insertTextCommand(requestId: string, tabId: string, documentVersion: number,
  text: string): EditorCommand {
  if (requestId.length === 0 || tabId.length === 0 ||
    !Number.isSafeInteger(documentVersion) || documentVersion < 0 ||
    text.length === 0 || text.length > 64 * 1024) {
    throw new Error('Invalid editor text insertion.');
  }
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = 'insertText';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.text = text;
  return command;
}

export function requestExecutionCommand(requestId: string, tabId: string,
  documentVersion: number, mode: string): EditorCommand {
  if (requestId.length === 0 || tabId.length === 0 ||
    !Number.isSafeInteger(documentVersion) || documentVersion < 0 ||
    (mode !== 'statement' && mode !== 'script')) {
    throw new Error('Invalid toolbar execution request.');
  }
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = 'requestExecution';
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  command.payload.mode = mode;
  return command;
}

export function themeCommand(requestId: string, tabId: string, documentVersion: number,
  theme: string): EditorCommand {
  const command = preferenceCommand(requestId, tabId, documentVersion, 'setTheme');
  if (theme !== 'light' && theme !== 'dark') throw new Error('Invalid editor theme.');
  command.payload.theme = theme;
  return command;
}

export function keymapCommand(requestId: string, tabId: string, documentVersion: number,
  tabKeyBehavior: string): EditorCommand {
  const command = preferenceCommand(requestId, tabId, documentVersion, 'setKeymap');
  if (tabKeyBehavior !== 'indent' && tabKeyBehavior !== 'focus') {
    throw new Error('Invalid Tab key behavior.');
  }
  command.payload.tabKeyBehavior = tabKeyBehavior;
  return command;
}

export function languageCommand(requestId: string, tabId: string, documentVersion: number,
  language: AppLanguage): EditorCommand {
  const command = preferenceCommand(requestId, tabId, documentVersion, 'setLanguage');
  if (language !== AppLanguage.Chinese && language !== AppLanguage.English) {
    throw new Error('Invalid editor language.');
  }
  command.payload.language = language;
  return command;
}

function preferenceCommand(requestId: string, tabId: string, documentVersion: number,
  commandName: string): EditorCommand {
  if (requestId.length === 0 || tabId.length === 0 ||
    !Number.isSafeInteger(documentVersion) || documentVersion < 0) {
    throw new Error('Invalid editor preference command.');
  }
  const command = new EditorCommand();
  command.requestId = requestId;
  command.command = commandName;
  command.tabId = tabId;
  command.documentVersion = documentVersion;
  return command;
}

export function diagnosticsCommand(requestId: string, tabId: string,
  documentVersion: number, diagnosticsJson: string): EditorCommand {
  const command = preferenceCommand(requestId, tabId, documentVersion, 'setDiagnostics');
  if (diagnosticsJson.length === 0 || diagnosticsJson.length > 64 * 1024) {
    throw new Error('Invalid server diagnostics payload.');
  }
  command.payload.diagnosticsJson = diagnosticsJson;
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