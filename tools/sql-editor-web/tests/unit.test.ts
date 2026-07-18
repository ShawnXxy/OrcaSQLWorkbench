import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { BRIDGE_VERSION, parseEditorCommand } from '../src/protocol';
import { TabStateStore } from '../src/tab-store';

test('retains independent text and selection for ten tabs', () => {
  const store = new TabStateStore([]);
  let active: EditorState | undefined;
  for (let index = 0; index < 10; index += 1) {
    const text = 'SELECT ' + index + ';';
    active = store.activate({ id: 'tab-' + index, text, documentVersion: index, selectionAnchor: 7, selectionHead: 8 }, active);
  }
  assert.equal(store.size, 10);
  for (let index = 0; index < 10; index += 1) {
    const state = store.activate({ id: 'tab-' + index, text: '', documentVersion: 99 }, active);
    assert.equal(state.doc.toString(), 'SELECT ' + index + ';');
    assert.equal(state.selection.main.anchor, 7);
    assert.equal(state.selection.main.head, 8);
    active = state;
  }
});

test('rejects stale document replacement', () => {
  const store = new TabStateStore([]);
  store.activate({ id: 'tab', text: 'SELECT 1;', documentVersion: 3 });
  assert.throws(() => store.replace('tab', 'SELECT 2;', 2), /Stale document version/);
  assert.equal(store.replace('tab', 'SELECT 3;', 4).doc.toString(), 'SELECT 3;');
});

test('validates structured bridge commands', () => {
  const command = parseEditorCommand({ version: BRIDGE_VERSION, requestId: 'r1', command: 'activateTab', tabId: 'tab', documentVersion: 0, payload: { text: 'SELECT 1;' } });
  assert.equal(command.command, 'activateTab');
  assert.throws(() => parseEditorCommand({ ...command, version: 99 }), /Unsupported bridge version/);
  assert.throws(() => parseEditorCommand({ ...command, command: 'runArbitraryCode' }), /Unknown editor command/);
});