import { autocompletion, closeBrackets } from '@codemirror/autocomplete';
import { history } from '@codemirror/commands';
import { bracketMatching, foldGutter } from '@codemirror/language';
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql';
import { closeSearchPanel, getSearchQuery, highlightSelectionMatches, openSearchPanel,
  searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { diagnosticCount, lintGutter, linter } from '@codemirror/lint';
import type { Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState, Extension, Prec } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { EditorBridge } from './bridge';
import { completionNamespace, completionRequestAt, CompletionMetadataSnapshot,
  mergeCompletionMetadata, parseCompletionMetadata } from './completion-metadata';
import { FormatEdit, formatSelectionOrCurrentStatement, formatSqlRange,
  SqlFormatterLanguage, SqlKeywordCase } from './formatting';
import { editorKeymap, editorLabel, editorLanguage, EditorLanguage, editorStatusText, editorTheme } from './editor-preferences';
import { parserHintDiagnosticsFromView } from './parser-hints';
import { activationViewportPayload, BRIDGE_VERSION, commandErrorEvent, EditorCommand,
  eventFor, parseEditorCommand,
  executionModePayload, insertTextPayload, keymapPreferencePayload, languagePreferencePayload,
  revealRangePayload, serverDiagnosticsPayload,
  themePreferencePayload } from './protocol';
import type { ServerDiagnostic } from './protocol';
import { MySqlStatementPlanner, planExecution, PostgresStatementPlanner, StatementPlanner } from './statement-planner';
import { TabStateStore } from './tab-store';

declare global {
  interface Window {
    OrcaSqlEditor: {
      receive(command: unknown): void;
      receiveBase64(encoded: string): void;
      inspect(): Record<string, unknown>;
    };
  }
}

const root = document.getElementById('editor');
const status = document.getElementById('editor-status');
if (root === null || status === null) throw new Error('Editor host elements are missing');

let bridge: EditorBridge;
let view: EditorView;
let snapshotTimer = 0;
let completionRequestTimer = 0;
interface TabDialectContext {
  dialect: SqlFormatterLanguage;
  keywordCase: SqlKeywordCase;
  completionMetadata: CompletionMetadataSnapshot | null;
}

const mysqlStatementPlanner = new MySqlStatementPlanner();
const postgresStatementPlanner = new PostgresStatementPlanner();
const tabDialects = new Map<string, TabDialectContext>();
let activeDialect: SqlFormatterLanguage = 'mysql';
let statementPlanner: StatementPlanner = mysqlStatementPlanner;
const dialectCompartment = new Compartment();
const diagnosticsCompartment = new Compartment();
const themeCompartment = new Compartment();
const keymapCompartment = new Compartment();
const languageCompartment = new Compartment();
let appLanguage: EditorLanguage = 'zh-Hans';
let completionMetadata: CompletionMetadataSnapshot | null = null;
let formatterKeywordCase: SqlKeywordCase = 'upper';
const requestedCompletionColumns = new Set<string>();

function applyTabDialectContext(tabId: string): void {
  const saved = tabDialects.get(tabId);
  activeDialect = saved?.dialect ?? 'mysql';
  statementPlanner = activeDialect === 'postgresql' ? postgresStatementPlanner : mysqlStatementPlanner;
  formatterKeywordCase = saved?.keywordCase ?? 'upper';
  completionMetadata = saved?.completionMetadata ?? null;
  requestedCompletionColumns.clear();
}
let lastDiagnosticCount = 0;
const initialTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
document.documentElement.dataset.theme = initialTheme;

const executeKeymap = Prec.highest(keymap.of([
  { key: 'Mod-Enter', run: () => requestExecution('statement') },
  { key: 'Alt-x', run: () => requestExecution('script') },
  { key: 'Mod-Shift-f', run: () => requestFormatting() }
]));

const extensions: Extension[] = [
  lineNumbers(), highlightActiveLineGutter(), history(), foldGutter(), drawSelection(),
  EditorState.allowMultipleSelections.of(true), bracketMatching(), closeBrackets(), autocompletion(),
  languageCompartment.of(editorLanguage(appLanguage)),
  highlightActiveLine(), highlightSelectionMatches(),
  dialectCompartment.of(sql({ dialect: MySQL, upperCaseKeywords: true })), executeKeymap,
  themeCompartment.of(editorTheme(initialTheme)),
  keymapCompartment.of(editorKeymap('indent')),
  diagnosticsCompartment.of(diagnosticsExtension('', 0, [])),
  EditorView.updateListener.of(update => {
    if (store.activeTabId.length === 0) return;
    store.save(store.activeTabId, update.state);
    if (update.docChanged) {
      const changedTabId = store.activeTabId;
      const documentVersion = store.bumpVersion(changedTabId);
      emit('documentChanged', '', { dirty: true, length: update.state.doc.length }, documentVersion);
      scheduleTabSnapshot(changedTabId);
    }
    if (update.selectionSet) {
      const main = update.state.selection.main;
      emit('selectionChanged', '', { anchor: main.anchor, head: main.head }, store.version(store.activeTabId));
    }
    if (update.docChanged || update.selectionSet) scheduleCompletionMetadataRequest();
    const parserHintCount = diagnosticCount(update.state);
    if (parserHintCount !== lastDiagnosticCount) {
      lastDiagnosticCount = parserHintCount;
      emit('diagnosticsChanged', '', { source: 'Parser hint', count: parserHintCount },
        store.version(store.activeTabId));
    }
  })
];

const store = new TabStateStore(extensions);
const firstState = EditorState.create({
  doc: '-- OrcaSQL Workbench SQL editor\nSELECT 1;',
  extensions
});
view = new EditorView({ state: firstState, parent: root });
bridge = new EditorBridge(receive);
view.scrollDOM.addEventListener('scroll', () => {
  if (store.activeTabId.length === 0) return;
  captureActiveViewport();
  scheduleTabSnapshot(store.activeTabId);
});

window.OrcaSqlEditor = {
  receive,
  receiveBase64(encoded: string): void {
    try {
      if (encoded.length > 8 * 1024 * 1024 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
        throw new Error('Invalid base64 editor command');
      }
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      receive(JSON.parse(decoded));
    } catch (error) {
      reportBridgeError(error);
    }
  },
  inspect(): Record<string, unknown> {
    return {
      bridgeVersion: BRIDGE_VERSION,
      language: appLanguage,
      activeTabId: store.activeTabId,
      tabCount: store.size,
      text: view.state.doc.toString(),
      selection: { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head },
      viewport: {
        scrollLeft: Math.round(view.scrollDOM.scrollLeft),
        scrollTop: Math.round(view.scrollDOM.scrollTop)
      }
    };
  }
};

status.textContent = editorStatusText(appLanguage, 'ready');
emit('ready', '', { capabilities: ['metadataCompletion', 'parserHints', 'retainedTabs', 'formatMySql', 'plannedExecution', 'structuredBridge'] }, 0);

function receive(raw: unknown): void {
  let command: EditorCommand | null = null;
  try {
    command = parseEditorCommand(typeof raw === 'string' ? JSON.parse(raw) : raw);
    handle(command);
  } catch (error) {
    reportBridgeError(error, command);
  }
}

function handle(command: EditorCommand): void {
  if (command.command === 'activateTab') {
    window.clearTimeout(snapshotTimer);
    window.clearTimeout(completionRequestTimer);
    snapshotTimer = 0;
    completionRequestTimer = 0;
    if (store.activeTabId.length > 0 && store.activeTabId !== command.tabId) {
      emitTabSnapshot(store.activeTabId, '');
    }
    const text = stringPayload(command, 'text', '');
    const viewport = activationViewportPayload(command);
    const state = store.activate({
      id: command.tabId,
      text,
      documentVersion: command.documentVersion,
      selectionAnchor: numberPayload(command, 'selectionAnchor', 0),
      selectionHead: numberPayload(command, 'selectionHead', 0),
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop
    }, view.state, view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop);
    view.setState(state);
    applyTabDialectContext(command.tabId);
    restoreTabViewport(command.tabId);
    status.textContent = editorStatusText(appLanguage, 'active', command.tabId);
    bridge.emit(eventFor(command, 'commandComplete', { active: true }));
  } else if (command.command === 'closeTab') {
    if (store.activeTabId === command.tabId) captureActiveViewport();
    tabDialects.delete(command.tabId);
    const nextId = store.close(command.tabId);
    if (nextId.length > 0) {
      view.setState(store.state(nextId));
      applyTabDialectContext(nextId);
      restoreTabViewport(nextId);
    } else {
      applyTabDialectContext('');
    }
    bridge.emit(eventFor(command, 'commandComplete', { nextTabId: nextId }));
  } else if (command.command === 'replaceDocument') {
    const previousState = store.activeTabId === command.tabId ? view.state : store.state(command.tabId);
    const previousDialect = dialectCompartment.get(previousState);
    let state = store.replace(command.tabId, stringPayload(command, 'text', ''), command.documentVersion);
    if (previousDialect !== undefined) {
      state = state.update({ effects: dialectCompartment.reconfigure(previousDialect) }).state;
      store.save(command.tabId, state);
    }
    if (store.activeTabId === command.tabId) {
      view.setState(state);
      restoreTabViewport(command.tabId);
    }
    bridge.emit(eventFor(command, 'commandComplete', { replaced: true }));
  } else if (command.command === 'getSnapshot') {
    emitTabSnapshot(command.tabId, command.requestId);
  } else if (command.command === 'formatRange') {
    formatCommand(command);
  } else if (command.command === 'setDialectContext') {
    configureDialect(command);
  } else if (command.command === 'focusEditor') {
    view.focus();
    bridge.emit(eventFor(command, 'commandComplete', { focused: true }));
  } else if (command.command === 'revealRange') {
    revealRange(command);
  } else if (command.command === 'insertText') {
    insertText(command);
  } else if (command.command === 'requestExecution') {
    requestExecution(executionModePayload(command, store.activeTabId, store.version(command.tabId)));
  } else if (command.command === 'setTheme') {
    configureTheme(command);
  } else if (command.command === 'setKeymap') {
    configureKeymap(command);
  } else if (command.command === 'setLanguage') {
    configureLanguage(command);
  } else if (command.command === 'setDiagnostics') {
    configureServerDiagnostics(command);
  }
}

function configureLanguage(command: EditorCommand): void {
  const language = languagePreferencePayload(command);
  if (language === appLanguage) {
    bridge.emit(eventFor(command, 'commandComplete', { language }));
    return;
  }
  const refreshSearch = searchPanelOpen(view.state);
  const activeElement = document.activeElement;
  const focusedName = activeElement instanceof HTMLElement && activeElement.closest('.cm-search') !== null ?
    activeElement.getAttribute('name') : null;
  const searchInputs = refreshSearch ? Array.from(view.dom.querySelectorAll<HTMLInputElement>('.cm-search input'),
    input => ({ name: input.name, value: input.value, checked: input.checked,
      start: input.selectionStart, end: input.selectionEnd })) : [];
  const tabId = store.activeTabId;
  const scrollLeft = view.scrollDOM.scrollLeft;
  const scrollTop = view.scrollDOM.scrollTop;
  if (refreshSearch) closeSearchPanel(view);
  // Closing the panel commits pending input edits on blur.
  const query = refreshSearch ? getSearchQuery(view.state) : null;
  appLanguage = language;
  const extension = editorLanguage(appLanguage);
  store.reconfigure(languageCompartment, extension);
  view.dispatch({ effects: languageCompartment.reconfigure(extension) });
  // CodeMirror's existing search panel does not rebuild its labels when phrases change.
  if (refreshSearch && query !== null) {
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(query) });
    for (const input of view.dom.querySelectorAll<HTMLInputElement>('.cm-search input')) {
      const previous = searchInputs.find(field => field.name === input.name);
      if (previous === undefined) continue;
      input.value = previous.value;
      input.checked = previous.checked;
      if (previous.start !== null && previous.end !== null) input.setSelectionRange(previous.start, previous.end);
    }
    const focusTarget = focusedName === null ? activeElement :
      Array.from(view.dom.querySelectorAll<HTMLElement>('.cm-search [name]'))
        .find(element => element.getAttribute('name') === focusedName &&
          element.tagName === activeElement?.tagName);
    if (focusTarget instanceof HTMLElement && focusTarget.isConnected) focusTarget.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (store.activeTabId !== tabId) return;
      view.scrollDOM.scrollLeft = scrollLeft;
      view.scrollDOM.scrollTop = scrollTop;
    });
  }
  document.documentElement.lang = appLanguage;
  if (root !== null) root.setAttribute('aria-label', editorLabel(appLanguage));
  if (status !== null) {
    status.textContent = editorStatusText(appLanguage, store.activeTabId.length > 0 ? 'active' : 'ready',
      store.activeTabId);
  }
  bridge.emit(eventFor(command, 'commandComplete', { language: appLanguage }));
}

function insertText(command: EditorCommand): void {
  const text = insertTextPayload(command, store.activeTabId, store.version(command.tabId));
  const selection = view.state.selection.main;
  view.dispatch({
    changes: { from: selection.from, to: selection.to, insert: text },
    selection: { anchor: selection.from + text.length }
  });
  bridge.emit(eventFor(command, 'commandComplete', {
    from: selection.from,
    to: selection.from + text.length
  }));
}

function revealRange(command: EditorCommand): void {
  if (store.activeTabId !== command.tabId) throw new Error('Reveal requires the active tab');
  const snapshot = store.snapshot(command.tabId);
  if (snapshot.documentVersion !== command.documentVersion) {
    throw new Error('Reveal range document version is stale');
  }
  const range = revealRangePayload(command, view.state.doc.length);
  view.dispatch({
    selection: { anchor: range.from, head: range.to },
    effects: EditorView.scrollIntoView(range.from, { y: 'center' })
  });
  view.focus();
  status.textContent = editorStatusText(appLanguage, 'revealed');
  bridge.emit(eventFor(command, 'commandComplete', range));
}

function formatCommand(command: EditorCommand): void {
  if (store.activeTabId !== command.tabId) throw new Error('Formatting requires the active tab');
  const text = view.state.doc.toString();
  const selection = view.state.selection.main;
  const requestedFrom = optionalNumberPayload(command, 'from');
  const requestedTo = optionalNumberPayload(command, 'to');
  const edit = requestedFrom !== null && requestedTo !== null ?
    formatSqlRange(text, requestedFrom, requestedTo, statementPlanner, undefined, formatterKeywordCase, activeDialect) :
    formatSelectionOrCurrentStatement(text, selection.from, selection.to, selection.head,
      statementPlanner, formatterKeywordCase, activeDialect);
  applyFormat(edit);
  bridge.emit(eventFor(command, 'commandComplete', { from: edit.from, to: edit.from + edit.text.length }));
}

function requestFormatting(): boolean {
  try {
    const selection = view.state.selection.main;
    const edit = formatSelectionOrCurrentStatement(view.state.doc.toString(),
      selection.from, selection.to, selection.head, statementPlanner, formatterKeywordCase, activeDialect);
    applyFormat(edit);
    status.textContent = editorStatusText(appLanguage, 'formatted');
  } catch (error) {
    reportBridgeError(error);
  }
  return true;
}

function applyFormat(edit: FormatEdit): void {
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.text },
    selection: { anchor: edit.from, head: edit.from + edit.text.length }
  });
}

function requestExecution(mode: 'statement' | 'script'): boolean {
  const selection = view.state.selection.main;
  const text = view.state.doc.toString();
  const statements = planExecution(statementPlanner, text, mode,
    selection.from, selection.to, selection.head);
  emit('executeRequested', '', {
    mode,
    from: selection.from,
    to: selection.to,
    statements: statements.map((statement, ordinal) => ({
      ordinal,
      from: statement.range.from,
      to: statement.range.to,
      startLine: statement.range.startLine,
      endLine: statement.range.endLine,
      delimiter: statement.delimiter
    }))
  }, store.version(store.activeTabId));
  return true;
}

function emitTabSnapshot(tabId: string, requestId: string): void {
  if (tabId === store.activeTabId) captureActiveViewport();
  const snapshot = store.snapshot(tabId);
  bridge.emit({
    version: BRIDGE_VERSION,
    event: 'snapshot',
    requestId,
    tabId,
    documentVersion: snapshot.documentVersion,
    payload: {
      text: snapshot.text,
      anchor: snapshot.selectionAnchor,
      head: snapshot.selectionHead,
      scrollLeft: snapshot.scrollLeft,
      scrollTop: snapshot.scrollTop
    }
  });
}

function emit(event: string, requestId: string, payload: Record<string, unknown>, documentVersion: number): void {
  bridge.emit({ version: BRIDGE_VERSION, event, requestId, tabId: store.activeTabId, documentVersion, payload });
}

function stringPayload(command: EditorCommand, key: string, fallback: string): string {
  const value = command.payload?.[key];
  return typeof value === 'string' ? value : fallback;
}

function numberPayload(command: EditorCommand, key: string, fallback: number): number {
  const value = command.payload?.[key];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
}

function reportBridgeError(error: unknown, command: EditorCommand | null = null): void {
  const message = error instanceof Error ? error.message : String(error);
  if (command !== null) {
    bridge.emit(commandErrorEvent(command, message));
  } else {
    bridge.emit({ version: BRIDGE_VERSION, event: 'bridgeError', requestId: '', tabId: store.activeTabId,
      documentVersion: store.activeTabId.length > 0 ? store.version(store.activeTabId) : 0,
      payload: { message } });
  }
  status.textContent = message;
}

function configureDialect(command: EditorCommand): void {
  if (store.activeTabId !== command.tabId) throw new Error('Dialect configuration requires the active tab');
  const dialect = stringPayload(command, 'dialect', '');
  const formatterLanguage = stringPayload(command, 'formatterLanguage', '');
  const keywordCase = stringPayload(command, 'keywordCase', 'upper');
  const defaultSchema = stringPayload(command, 'defaultSchema', '');
  const defaultDelimiter = stringPayload(command, 'defaultDelimiter', ';');
  const supportsDelimiterCommand = booleanPayload(command, 'supportsDelimiterCommand', false);
  const metadataJson = stringPayload(command, 'metadataJson', '');
  const isMySql = dialect === 'mysql' && formatterLanguage === 'mysql';
  const isPostgreSql = dialect === 'postgresql' && formatterLanguage === 'postgresql';
  if (!isMySql && !isPostgreSql) {
    throw new Error('Unsupported SQL editor dialect: ' + dialect);
  }
  if (keywordCase !== 'upper' && keywordCase !== 'lower') throw new Error('Unsupported keyword case');
  activeDialect = isPostgreSql ? 'postgresql' : 'mysql';
  statementPlanner = isPostgreSql ? postgresStatementPlanner : mysqlStatementPlanner;
  formatterKeywordCase = keywordCase;
  if (defaultDelimiter.length === 0 || defaultDelimiter.length > 128) throw new Error('Invalid default delimiter');
  const previousMetadata = tabDialects.get(command.tabId)?.completionMetadata ?? null;
  completionMetadata = metadataJson.length === 0 ? null :
    mergeCompletionMetadata(previousMetadata, parseCompletionMetadata(metadataJson));
  tabDialects.set(command.tabId, {
    dialect: activeDialect,
    keywordCase: formatterKeywordCase,
    completionMetadata
  });
  requestedCompletionColumns.clear();
  view.dispatch({ effects: dialectCompartment.reconfigure(sql({
    dialect: isPostgreSql ? PostgreSQL : MySQL,
    schema: completionNamespace(completionMetadata),
    defaultSchema: defaultSchema.length > 0 ? defaultSchema : undefined,
    upperCaseKeywords: keywordCase === 'upper'
  })) });
  bridge.emit(eventFor(command, 'commandComplete', {
    dialect,
    formatterLanguage,
    defaultSchema,
    defaultDelimiter,
    supportsDelimiterCommand,
    keywordCase,
    metadataGeneration: completionMetadata?.generation ?? 0
  }));
  scheduleCompletionMetadataRequest();
}

function scheduleCompletionMetadataRequest(): void {
  window.clearTimeout(completionRequestTimer);
  completionRequestTimer = window.setTimeout(() => {
    if (store.activeTabId.length === 0) return;
    const cursor = view.state.selection.main.head;
    const request = completionRequestAt(completionMetadata, view.state.doc.toString(),
      cursor, requestedCompletionColumns);
    if (request === null) return;
    emit('completionMetadataRequested', 'completion-' + request.generation + '-' + request.objectName,
      { schema: request.schema, objectName: request.objectName, generation: request.generation },
      store.version(store.activeTabId));
  }, 120);
}

function booleanPayload(command: EditorCommand, key: string, fallback: boolean): boolean {
  const value = command.payload?.[key];
  return typeof value === 'boolean' ? value : fallback;
}

function optionalNumberPayload(command: EditorCommand, key: string): number | null {
  const value = command.payload?.[key];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function configureTheme(command: EditorCommand): void {
  const theme = themePreferencePayload(command);
  const extension = editorTheme(theme);
  store.reconfigure(themeCompartment, extension);
  view.dispatch({ effects: themeCompartment.reconfigure(extension) });
  document.documentElement.dataset.theme = theme;
  bridge.emit(eventFor(command, 'commandComplete', { theme }));
}

function configureKeymap(command: EditorCommand): void {
  const tabKeyBehavior = keymapPreferencePayload(command, store.activeTabId,
    store.version(command.tabId));
  view.dispatch({ effects: keymapCompartment.reconfigure(editorKeymap(tabKeyBehavior)) });
  bridge.emit(eventFor(command, 'commandComplete', { tabKeyBehavior }));
}

function configureServerDiagnostics(command: EditorCommand): void {
  const diagnostics = serverDiagnosticsPayload(command, store.activeTabId,
    store.version(command.tabId), view.state.doc.length);
  view.dispatch({ effects: diagnosticsCompartment.reconfigure(
    diagnosticsExtension(command.tabId, command.documentVersion, diagnostics)) });
  bridge.emit(eventFor(command, 'commandComplete', { count: diagnostics.length }));
}

function diagnosticsExtension(tabId: string, documentVersion: number,
  serverDiagnostics: ServerDiagnostic[]): Extension {
  const mapped: Diagnostic[] = serverDiagnostics.map(diagnostic => ({
    from: diagnostic.from,
    to: diagnostic.to,
    severity: diagnostic.severity,
    source: diagnostic.source,
    message: diagnostic.message
  }));
  return [
    linter(view => {
      const parser = parserHintDiagnosticsFromView(view);
      if (tabId.length === 0 || !store.has(tabId) || store.activeTabId !== tabId ||
        store.version(tabId) !== documentVersion) return parser;
      return parser.concat(mapped);
    }, { delay: 450 }),
    lintGutter({ hoverTime: 250 })
  ];
}

function scheduleTabSnapshot(tabId: string): void {
  window.clearTimeout(snapshotTimer);
  snapshotTimer = window.setTimeout(() => emitTabSnapshot(tabId, ''), 250);
}

function captureActiveViewport(): void {
  if (store.activeTabId.length === 0) return;
  store.save(store.activeTabId, view.state, view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop);
}

function restoreTabViewport(tabId: string): void {
  const viewport = store.viewport(tabId);
  window.requestAnimationFrame(() => {
    if (store.activeTabId !== tabId) return;
    view.scrollDOM.scrollLeft = viewport.scrollLeft;
    view.scrollDOM.scrollTop = viewport.scrollTop;
  });
}