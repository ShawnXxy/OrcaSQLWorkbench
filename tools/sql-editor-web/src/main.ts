import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, syntaxHighlighting } from '@codemirror/language';
import { MySQL, sql } from '@codemirror/lang-sql';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { EditorState, Extension, Prec } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { format } from 'sql-formatter';
import { EditorBridge } from './bridge';
import { BRIDGE_VERSION, EditorCommand, eventFor, parseEditorCommand } from './protocol';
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

const executeKeymap = Prec.highest(keymap.of([
  { key: 'Mod-Enter', run: () => requestExecution('statement') },
  { key: 'Alt-x', run: () => requestExecution('script') }
]));

const extensions: Extension[] = [
  lineNumbers(), highlightActiveLineGutter(), history(), foldGutter(), drawSelection(),
  EditorState.allowMultipleSelections.of(true), bracketMatching(), closeBrackets(), autocompletion(),
  highlightActiveLine(), highlightSelectionMatches(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  sql({ dialect: MySQL, upperCaseKeywords: true }), executeKeymap,
  keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
  EditorView.updateListener.of(update => {
    if (store.activeTabId.length === 0) return;
    store.save(store.activeTabId, update.state);
    if (update.docChanged) {
      const documentVersion = store.bumpVersion(store.activeTabId);
      emit('documentChanged', '', { dirty: true, length: update.state.doc.length }, documentVersion);
      window.clearTimeout(snapshotTimer);
      snapshotTimer = window.setTimeout(() => emitSnapshot('', documentVersion), 250);
    }
    if (update.selectionSet) {
      const main = update.state.selection.main;
      emit('selectionChanged', '', { anchor: main.anchor, head: main.head }, store.version(store.activeTabId));
    }
  }),
  EditorView.theme({
    '&': { fontSize: '13px' },
    '.cm-content': { lineHeight: '1.65' },
    '.cm-gutterElement': { paddingLeft: '8px', paddingRight: '8px' }
  })
];

const store = new TabStateStore(extensions);
const firstState = EditorState.create({
  doc: '-- OrcaSQL SQL editor\nSELECT 1;',
  extensions
});
view = new EditorView({ state: firstState, parent: root });
bridge = new EditorBridge(receive);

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
      activeTabId: store.activeTabId,
      tabCount: store.size,
      text: view.state.doc.toString(),
      selection: { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }
    };
  }
};

status.textContent = 'MySQL editor ready';
emit('ready', '', { capabilities: ['retainedTabs', 'formatMySql', 'structuredBridge'] }, 0);

function receive(raw: unknown): void {
  let command: EditorCommand;
  try {
    command = parseEditorCommand(typeof raw === 'string' ? JSON.parse(raw) : raw);
    handle(command);
  } catch (error) {
    reportBridgeError(error);
  }
}

function handle(command: EditorCommand): void {
  if (command.command === 'activateTab') {
    const text = stringPayload(command, 'text', '');
    const state = store.activate({ id: command.tabId, text, documentVersion: command.documentVersion }, view.state);
    view.setState(state);
    status.textContent = 'Active tab: ' + command.tabId;
    bridge.emit(eventFor(command, 'commandComplete', { active: true }));
  } else if (command.command === 'closeTab') {
    const nextId = store.close(command.tabId);
    if (nextId.length > 0) view.setState(store.state(nextId));
    bridge.emit(eventFor(command, 'commandComplete', { nextTabId: nextId }));
  } else if (command.command === 'replaceDocument') {
    const state = store.replace(command.tabId, stringPayload(command, 'text', ''), command.documentVersion);
    if (store.activeTabId === command.tabId) view.setState(state);
    bridge.emit(eventFor(command, 'commandComplete', { replaced: true }));
  } else if (command.command === 'getSnapshot') {
    emitSnapshot(command.requestId, store.version(command.tabId));
  } else if (command.command === 'formatRange') {
    formatCommand(command);
  } else if (command.command === 'setDialectContext') {
    bridge.emit(eventFor(command, 'commandComplete', { dialect: 'mysql' }));
  } else if (command.command === 'focusEditor') {
    view.focus();
    bridge.emit(eventFor(command, 'commandComplete', { focused: true }));
  }
}

function formatCommand(command: EditorCommand): void {
  if (store.activeTabId !== command.tabId) throw new Error('Formatting requires the active tab');
  const text = view.state.doc.toString();
  if (/^\s*DELIMITER\s+/im.test(text) || /\bCREATE\s+(PROCEDURE|FUNCTION|TRIGGER|EVENT)\b/i.test(text)) {
    throw new Error('Formatting unavailable for stored-program or custom-delimiter regions');
  }
  const selection = view.state.selection.main;
  const from = numberPayload(command, 'from', selection.empty ? 0 : selection.from);
  const to = numberPayload(command, 'to', selection.empty ? view.state.doc.length : selection.to);
  const formatted = format(view.state.sliceDoc(from, to), { language: 'mysql', keywordCase: 'upper' });
  view.dispatch({ changes: { from, to, insert: formatted }, selection: { anchor: from, head: from + formatted.length } });
  bridge.emit(eventFor(command, 'commandComplete', { from, to: from + formatted.length }));
}

function requestExecution(mode: 'statement' | 'script'): boolean {
  const selection = view.state.selection.main;
  emit('executeRequested', '', { mode, from: selection.from, to: selection.to }, store.version(store.activeTabId));
  return true;
}

function emitSnapshot(requestId: string, documentVersion: number): void {
  const selection = view.state.selection.main;
  emit('snapshot', requestId, { text: view.state.doc.toString(), anchor: selection.anchor, head: selection.head }, documentVersion);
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

function reportBridgeError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  bridge.emit({ version: BRIDGE_VERSION, event: 'bridgeError', requestId: '', tabId: store.activeTabId,
    documentVersion: store.activeTabId.length > 0 ? store.version(store.activeTabId) : 0, payload: { message } });
  status.textContent = message;
}