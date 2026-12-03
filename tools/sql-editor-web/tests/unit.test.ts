import assert from 'node:assert/strict';
import test from 'node:test';
import { MySQL, sql } from '@codemirror/lang-sql';
import { Compartment, EditorState } from '@codemirror/state';
import { history, undo, undoDepth } from '@codemirror/commands';
import { completionNamespace, completionRequestAt, mergeCompletionMetadata,
  parseCompletionMetadata } from '../src/completion-metadata';
import { formatSelectionOrCurrentStatement } from '../src/formatting';
import { editorKeymap, editorLabel, editorLanguage, editorStatusText, editorTheme } from '../src/editor-preferences';
import { parserHintDiagnostics, parserHintDiagnosticsFromView } from '../src/parser-hints';
import { activationViewportPayload, BRIDGE_VERSION, commandErrorEvent, executionModePayload, insertTextPayload,
  keymapPreferencePayload, languagePreferencePayload, parseEditorCommand,
  revealRangePayload, serverDiagnosticsPayload, themePreferencePayload } from '../src/protocol';
import { MySqlStatementPlanner, planExecution, PostgresStatementPlanner } from '../src/statement-planner';
import { TabStateStore } from '../src/tab-store';
import { EditorView, keymap } from '@codemirror/view';

const planner = new MySqlStatementPlanner();

test('switches language without changing retained documents, selections, undo history, or viewports', () => {
  const language = new Compartment();
  const store = new TabStateStore([history(), language.of(editorLanguage('zh-Hans'))]);
  let active = store.activate({ id: 'first', text: 'SELECT 1;', documentVersion: 4,
    selectionAnchor: 7, selectionHead: 8 });
  active = active.update({ changes: { from: 7, to: 8, insert: '11' } }).state;
  store.save('first', active, 24, 400);
  store.activate({ id: 'second', text: 'SELECT 2;', documentVersion: 9,
    selectionAnchor: 2, selectionHead: 4, scrollTop: 30 });
  const first = store.snapshot('first');
  const second = store.snapshot('second');

  store.reconfigure(language, editorLanguage('en'));
  assert.deepEqual(store.snapshot('first'), first);
  assert.deepEqual(store.snapshot('second'), second);
  assert.equal(store.state('first').phrase('Find'), 'Find');
  assert.equal(store.state('second').phrase('Find'), 'Find');
  assert.equal(undoDepth(store.state('first')), 1);
  assert.equal(undoState(store.state('first')).doc.toString(), 'SELECT 1;');
  const third = store.activate({ id: 'third', text: 'SELECT 3;', documentVersion: 0 });
  assert.equal(third.phrase('Find'), 'Find');
  assert.equal(store.replace('third', 'SELECT 33;', 1).phrase('Find'), 'Find');

  store.reconfigure(language, editorLanguage('zh-Hans'));
  assert.equal(store.state('first').phrase('Find'), '查找');
  assert.equal(store.state('second').phrase('replace all'), '全部替换');
  assert.deepEqual(store.snapshot('first'), first);
  assert.deepEqual(store.snapshot('second'), second);
  assert.equal(editorLabel('zh-Hans'), 'SQL 编辑器');
  assert.equal(editorLabel('en'), 'SQL editor');
  assert.equal(editorStatusText('zh-Hans', 'active', 'tab-1'), '当前标签页：tab-1');
});

test('validates application-wide language commands without tying them to SQL document versions', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION, requestId: 'language-1', command: 'setLanguage',
    tabId: 'first', documentVersion: 4, payload: { language: 'zh-Hans' }
  });
  assert.equal(languagePreferencePayload(command), 'zh-Hans');
  assert.equal(languagePreferencePayload({ ...command, payload: { language: 'en' } }), 'en');
  for (const language of ['', 'default', 'fr', null, 1]) {
    assert.throws(() => languagePreferencePayload({ ...command, payload: { language } }), /language/);
  }
});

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

test('snapshots an inactive tab without reading the active editor state', () => {
  const store = new TabStateStore([]);
  let active = store.activate({
    id: 'first', text: 'SELECT first;', documentVersion: 4,
    selectionAnchor: 7, selectionHead: 12
  });
  active = store.activate({ id: 'second', text: 'SELECT second;', documentVersion: 9 }, active);

  const first = store.snapshot('first');
  assert.equal(store.activeTabId, 'second');
  assert.equal(first.text, 'SELECT first;');
  assert.equal(first.documentVersion, 4);
  assert.equal(first.selectionAnchor, 7);
  assert.equal(first.selectionHead, 12);
});

test('retains independent viewport offsets for inactive tabs', () => {
  const store = new TabStateStore([]);
  let active = store.activate({ id: 'first', text: 'SELECT first;', documentVersion: 4 });
  store.save('first', active, 18, 420);
  active = store.activate({ id: 'second', text: 'SELECT second;', documentVersion: 9 },
    active, 18, 420);
  store.save('second', active, 4, 80);

  assert.equal(store.snapshot('first').scrollLeft, 18);
  assert.equal(store.snapshot('first').scrollTop, 420);
  assert.equal(store.snapshot('second').scrollLeft, 4);
  assert.equal(store.snapshot('second').scrollTop, 80);
});

test('retains independent undo history across tab switches', () => {
  const store = new TabStateStore([history()]);
  let active = store.activate({ id: 'first', text: 'SELECT 1;', documentVersion: 1 });
  active = active.update({ changes: { from: 7, to: 8, insert: '11' } }).state;
  assert.equal(active.doc.toString(), 'SELECT 11;');
  assert.equal(undoDepth(active), 1);

  active = store.activate({ id: 'second', text: 'SELECT 2;', documentVersion: 1 }, active);
  active = active.update({ changes: { from: 7, to: 8, insert: '22' } }).state;
  assert.equal(active.doc.toString(), 'SELECT 22;');
  assert.equal(undoDepth(active), 1);

  active = store.activate({ id: 'first', text: '', documentVersion: 1 }, active);
  assert.equal(active.doc.toString(), 'SELECT 11;');
  assert.equal(undoDepth(active), 1);
  active = undoState(active);
  assert.equal(active.doc.toString(), 'SELECT 1;');

  active = store.activate({ id: 'second', text: '', documentVersion: 1 }, active);
  assert.equal(active.doc.toString(), 'SELECT 22;');
  assert.equal(undoDepth(active), 1);
  active = undoState(active);
  assert.equal(active.doc.toString(), 'SELECT 2;');
});

test('closes the active tab and activates a chosen retained state', () => {
  const store = new TabStateStore([]);
  let active = store.activate({ id: 'first', text: 'SELECT 1;', documentVersion: 1 });
  active = store.activate({ id: 'second', text: 'SELECT 2;', documentVersion: 2 }, active);
  active = store.activate({ id: 'third', text: 'SELECT 3;', documentVersion: 3 }, active);
  active = store.activate({ id: 'second', text: '', documentVersion: 2 }, active);

  assert.equal(store.close('second'), 'first');
  active = store.activate({ id: 'third', text: '', documentVersion: 3 }, store.state('first'));
  assert.equal(store.activeTabId, 'third');
  assert.equal(active.doc.toString(), 'SELECT 3;');
  assert.equal(store.size, 2);
});

test('rejects stale document replacement', () => {
  const store = new TabStateStore([]);
  store.activate({ id: 'tab', text: 'SELECT 1;', documentVersion: 3 });
  assert.throws(() => store.replace('tab', 'SELECT 2;', 2), /Stale document version/);
  assert.equal(store.replace('tab', 'SELECT 3;', 4).doc.toString(), 'SELECT 3;');
});

test('validates structured bridge commands', () => {
  assert.equal(BRIDGE_VERSION, 3);
  const command = parseEditorCommand({ version: BRIDGE_VERSION, requestId: 'r1', command: 'activateTab', tabId: 'tab', documentVersion: 0, payload: { text: 'SELECT 1;' } });
  assert.equal(command.command, 'activateTab');
  assert.throws(() => parseEditorCommand({ ...command, version: 2 }), /Unsupported bridge version/);
  assert.throws(() => parseEditorCommand({ ...command, command: 'setReadOnly', payload: { readOnly: true } }),
    /Unknown editor command/);
  assert.throws(() => parseEditorCommand({ ...command, command: 'runArbitraryCode' }), /Unknown editor command/);
});

test('validates reveal ranges against the active document', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION,
    requestId: 'reveal-1',
    command: 'revealRange',
    tabId: 'tab',
    documentVersion: 3,
    payload: { from: 4, to: 10 }
  });
  assert.deepEqual(revealRangePayload(command, 20), { from: 4, to: 10 });
  assert.throws(() => revealRangePayload({ ...command, payload: { from: 10, to: 4 } }, 20), /range/);
  assert.throws(() => revealRangePayload({ ...command, payload: { from: 4, to: 21 } }, 20), /range/);
  const error = commandErrorEvent(command, 'stale range');
  assert.equal(error.event, 'bridgeError');
  assert.equal(error.requestId, 'reveal-1');
  assert.equal(error.tabId, 'tab');
  assert.equal(error.documentVersion, 3);
  assert.equal(error.payload.message, 'stale range');
});

test('validates insert text against the active tab and document version', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION,
    requestId: 'insert-1',
    command: 'insertText',
    tabId: 'tab',
    documentVersion: 3,
    payload: { text: '`sales`.`orders`' }
  });
  assert.equal(insertTextPayload(command, 'tab', 3), '`sales`.`orders`');
  assert.throws(() => insertTextPayload(command, 'other', 3), /active tab/);
  assert.throws(() => insertTextPayload(command, 'tab', 4), /version/);
  assert.throws(() => insertTextPayload({ ...command, payload: { text: '' } }, 'tab', 3), /text/);
});

test('validates toolbar execution against the active tab and document version', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION,
    requestId: 'execute-1',
    command: 'requestExecution',
    tabId: 'tab',
    documentVersion: 3,
    payload: { mode: 'statement' }
  });
  assert.equal(executionModePayload(command, 'tab', 3), 'statement');
  assert.throws(() => executionModePayload(command, 'other', 3), /active tab/);
  assert.throws(() => executionModePayload(command, 'tab', 4), /version/);
  assert.throws(() => executionModePayload({ ...command, payload: { mode: 'all' } }, 'tab', 3), /mode/);
});

test('validates keymap context while theme preferences are shared across all tabs', () => {
  const base = {
    version: BRIDGE_VERSION,
    requestId: 'preference-1',
    tabId: 'tab',
    documentVersion: 3
  };
  const theme = parseEditorCommand({ ...base, command: 'setTheme', payload: { theme: 'dark' } });
  assert.equal(themePreferencePayload(theme), 'dark');
  assert.equal(themePreferencePayload({ ...theme, tabId: 'inactive', documentVersion: 0 }), 'dark');
  assert.throws(() => themePreferencePayload({ ...theme, payload: { theme: 'system' } }), /theme/);
  assert.throws(() => themePreferencePayload({ ...theme, payload: { theme: 'neon' } }), /theme/);
  const keymap = parseEditorCommand({ ...base, command: 'setKeymap', payload: { tabKeyBehavior: 'focus' } });
  assert.equal(keymapPreferencePayload(keymap, 'tab', 3), 'focus');
  assert.throws(() => keymapPreferencePayload(keymap, 'other', 3), /active tab/);
  assert.throws(() => keymapPreferencePayload(keymap, 'tab', 4), /version/);
  assert.throws(() => keymapPreferencePayload({ ...keymap, payload: { tabKeyBehavior: 'vim' } }, 'tab', 3), /Tab key/);
});

test('builds theme and Tab-key compartments without disabling editing', () => {
  const dark = EditorState.create({ extensions: [editorTheme('dark')] });
  assert.equal(dark.facet(EditorView.darkTheme), true);
  const writable = EditorState.create({ doc: 'SELECT 1;' });
  const edited = writable.update({ changes: { from: 7, to: 8, insert: '2' } }).state;
  assert.equal(writable.readOnly, false);
  assert.equal(edited.doc.toString(), 'SELECT 2;');
  const indent = EditorState.create({ extensions: [editorKeymap('indent')] });
  const focus = EditorState.create({ extensions: [editorKeymap('focus')] });
  assert.equal(indent.facet(keymap).flat().some(binding => binding.key === 'Tab'), true);
  assert.equal(focus.facet(keymap).flat().some(binding => binding.key === 'Tab'), false);
});

test('validates bounded server diagnostics against active document context', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION,
    requestId: 'diagnostics-1',
    command: 'setDiagnostics',
    tabId: 'tab',
    documentVersion: 3,
    payload: { diagnosticsJson: '[{"from":0,"to":8,"severity":"error","source":"MySQL","message":"Syntax error"}]' }
  });
  assert.equal(serverDiagnosticsPayload(command, 'tab', 3, 20)[0]?.message, 'Syntax error');
  assert.throws(() => serverDiagnosticsPayload(command, 'other', 3, 20), /active tab/);
  assert.throws(() => serverDiagnosticsPayload(command, 'tab', 4, 20), /version/);
  assert.throws(() => serverDiagnosticsPayload({ ...command, payload: { diagnosticsJson: '[{"from":0,"to":21,"severity":"error","source":"MySQL","message":"x"}]' } }, 'tab', 3, 20), /range/);
});

test('attributes a trailing delimiter to the statement it closed', () => {
  const sql = 'SELECT 1;\n  SELECT 2;';
  assert.equal(planner.statementAt(sql, 0)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt(sql, sql.indexOf(';'))?.sql, 'SELECT 1');
  assert.equal(planner.statementAt(sql, sql.indexOf('\n'))?.sql, 'SELECT 1');
  const second = planner.statementAt(sql, sql.indexOf('SELECT 2'));
  assert.equal(second?.sql, 'SELECT 2');
  assert.equal(second?.range.startLine, 2);
  assert.equal(planner.statementAt(sql, sql.length)?.sql, 'SELECT 2');
});

test('resolves cursor boundaries without ever selecting the following statement', () => {
  const pair = 'SELECT 1;\nDELETE FROM t;';
  assert.equal(planner.statementAt(pair, 9)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt(pair, 10)?.sql, 'DELETE FROM t');

  assert.equal(planner.statementAt('SELECT 1;', 9)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt('SELECT 1;   ', 12)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt('SELECT 1;\n\n\n', 12)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt('SELECT 1', 8)?.sql, 'SELECT 1');

  const spaced = 'SELECT 1;\n\nSELECT 2;';
  assert.equal(planner.statementAt(spaced, 10)?.sql, 'SELECT 2');

  const inline = 'SELECT 1; SELECT 2;';
  assert.equal(planner.statementAt(inline, 9)?.sql, 'SELECT 1');
  assert.equal(planner.statementAt(inline, 10)?.sql, 'SELECT 2');
  assert.equal(planner.statementAt(inline, inline.length)?.sql, 'SELECT 2');

  const program = 'DELIMITER $$\nSELECT 1$$\n';
  assert.equal(planner.statementAt(program, program.lastIndexOf('$$') + 2)?.sql, 'SELECT 1');

  assert.equal(planner.statementAt('', 0), null);
  assert.equal(planner.statementAt('   \n\n', 5), null);
  assert.equal(planner.statementAt('-- just a comment\n', 18), null);
});

test('does not split delimiters inside strings identifiers or comments', () => {
  const sql = [
    "SELECT ';', \"double;\", `semi;`, 'it\\\'s;';",
    '# a ; hash comment',
    '-- a ; valid dash comment',
    '/* a ; block comment */ SELECT 2;',
    'SELECT 3--not-a-comment;SELECT 4;'
  ].join('\n');
  const statements = planner.statementsIn(sql, 0, sql.length);
  assert.deepEqual(statements.map(statement => statement.sql), [
    "SELECT ';', \"double;\", `semi;`, 'it\\\'s;'",
    '# a ; hash comment\n-- a ; valid dash comment\n/* a ; block comment */ SELECT 2',
    'SELECT 3--not-a-comment',
    'SELECT 4'
  ]);
});

test('plans stored programs with custom delimiters and omits local commands', () => {
  const sql = [
    'DELIMITER $$',
    'CREATE PROCEDURE p()',
    'BEGIN',
    "  SELECT 'semi; and $$';",
    '  -- $$ in a comment',
    '  SELECT 2;',
    'END$$',
    'DELIMITER ;',
    'SELECT 3;'
  ].join('\n');
  const statements = planner.statementsIn(sql, 0, sql.length);
  assert.equal(statements.length, 2);
  assert.equal(statements[0].delimiter, '$$');
  assert.match(statements[0].sql, /^CREATE PROCEDURE/);
  assert.match(statements[0].sql, /SELECT 2;\nEND$/);
  assert.equal(statements[0].range.startLine, 2);
  assert.equal(statements[0].range.endLine, 7);
  assert.equal(statements[1].sql, 'SELECT 3');
  assert.equal(statements[1].delimiter, ';');
  assert.ok(statements.every(statement => !statement.sql.includes('DELIMITER')));
});

test('keeps function trigger and event bodies intact under custom delimiters', () => {
  const bodies = [
    'CREATE FUNCTION f() RETURNS INT\nBEGIN\nRETURN 1;\nEND',
    'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW\nBEGIN\nSET NEW.a = 1;\nEND',
    'CREATE EVENT ev ON SCHEDULE EVERY 1 DAY DO\nBEGIN\nDELETE FROM t;\nEND'
  ];
  for (const body of bodies) {
    const sql = 'DELIMITER //\n' + body + '//\nDELIMITER ;';
    const statements = planner.statementsIn(sql, 0, sql.length);
    assert.equal(statements.length, 1);
    assert.equal(statements[0].sql, body);
    assert.equal(statements[0].delimiter, '//');
  }
});

test('keeps MySQL version comments executable and ignores comment-only fragments', () => {
  const sql = '  # comment only; still comment\n;\n/*!80000 SET @x = 1 */;\n/* ordinary only */;';
  const statements = planner.statementsIn(sql, 0, sql.length);
  assert.equal(statements.length, 1);
  assert.equal(statements[0].sql, '/*!80000 SET @x = 1 */');
});

test('plans an explicit selection with document UTF-16 offsets', () => {
  const sql = "SELECT '😀';\nSELECT 2;\nSELECT 3;";
  const from = sql.indexOf('SELECT 2');
  const to = sql.indexOf('\nSELECT 3');
  const statements = planner.statementsIn(sql, from, to);
  assert.equal(statements.length, 1);
  assert.equal(statements[0].sql, 'SELECT 2');
  assert.equal(statements[0].range.from, from);
  assert.equal(statements[0].range.to, from + 'SELECT 2'.length);
  assert.equal(statements[0].range.startLine, 2);
  assert.equal(statements[0].range.endLine, 2);
});

test('inherits the active delimiter for a selected stored-program range', () => {
  const sql = 'DELIMITER //\nSELECT 1//\nSELECT 2//';
  const from = sql.indexOf('SELECT 2');
  const statements = planner.statementsIn(sql, from, sql.length);
  assert.equal(statements.length, 1);
  assert.equal(statements[0].sql, 'SELECT 2');
  assert.equal(statements[0].delimiter, '//');
});

test('rejects invalid planner offsets', () => {
  assert.throws(() => planner.statementAt('SELECT 1', -1), /cursor/);
  assert.throws(() => planner.statementsIn('SELECT 1', 5, 2), /must not precede/);
  assert.throws(() => planner.statementsIn('SELECT 1', 0, 20), /to/);
});

test('applies statement selection and script execution policy', () => {
  const sql = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
  const second = sql.indexOf('SELECT 2');
  const third = sql.indexOf('SELECT 3');
  assert.deepEqual(planExecution(planner, sql, 'statement', second, second, second)
    .map(statement => statement.sql), ['SELECT 2']);
  assert.deepEqual(planExecution(planner, sql, 'script', second, second, second)
    .map(statement => statement.sql), ['SELECT 1', 'SELECT 2', 'SELECT 3']);
  assert.deepEqual(planExecution(planner, sql, 'statement', second, sql.length, third)
    .map(statement => statement.sql), ['SELECT 2', 'SELECT 3']);
  assert.deepEqual(planExecution(planner, '# comments only', 'statement', 0, 0, 0), []);
});

test('formats only the current statement when there is no selection', () => {
  const sql = 'select 1;\nselect a,b from t where a=1;';
  const cursor = sql.indexOf('from t');
  const edit = formatSelectionOrCurrentStatement(sql, cursor, cursor, cursor, planner);
  assert.equal(edit.from, sql.indexOf('select a'));
  assert.equal(sql.slice(0, edit.from), 'select 1;\n');
  assert.match(edit.text, /^SELECT[\s\S]*FROM\s+t/);
  assert.equal(sql.charAt(edit.to), ';');
});

test('formats keywords using the configured lower case preference', () => {
  const sql = 'select id from users where active = 1;';
  const cursor = sql.indexOf('id');
  const edit = formatSelectionOrCurrentStatement(sql, cursor, cursor, cursor, planner, 'lower');
  assert.match(edit.text, /^select[\s\S]*from\s+users/);
  assert.doesNotMatch(edit.text, /SELECT|FROM/);
});

test('rejects formatting for stored programs and custom delimiters', () => {
  const sql = 'DELIMITER $$\nCREATE PROCEDURE p()\nBEGIN\nSELECT 1;\nEND$$';
  const cursor = sql.indexOf('SELECT 1');
  assert.throws(() => formatSelectionOrCurrentStatement(sql, cursor, cursor, cursor, planner),
    /Formatting unavailable/);
  const standalone = 'CREATE FUNCTION f() RETURNS INT RETURN 1';
  assert.throws(() => formatSelectionOrCurrentStatement(standalone, 0, 0, 10, planner),
    /Formatting unavailable/);
});

test('parses completion snapshots and builds a schema namespace', () => {
  const snapshot = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 3,
    schema: 'app',
    objects: [
      { name: 'users', kind: 'table', columns: ['id', 'name'], columnsLoaded: true },
      { name: 'active_users', kind: 'view', columns: [], columnsLoaded: false }
    ]
  }));
  assert.equal(snapshot?.generation, 3);
  const namespace = completionNamespace(snapshot) as Record<string, Record<string, string[]>>;
  assert.deepEqual(namespace.app.users, ['id', 'name']);
  assert.deepEqual(namespace.app.active_users, []);
});

test('requests unloaded columns once when typing a known table qualifier', () => {
  const snapshot = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 4,
    schema: 'app',
    objects: [{ name: 'users', kind: 'table', columns: [], columnsLoaded: false }]
  }));
  const requested = new Set<string>();
  const sql = 'SELECT users.na';
  const request = completionRequestAt(snapshot, sql, sql.length, requested);
  assert.deepEqual(request, {
    schema: 'app', objectName: 'users', generation: 4, key: '4\u0000app\u0000users'
  });
  assert.equal(completionRequestAt(snapshot, sql, sql.length, requested), null);
  assert.equal(completionRequestAt(snapshot, 'SELECT missing.', 15, requested), null);
});

test('rejects malformed completion snapshots', () => {
  assert.throws(() => parseCompletionMetadata('{'), /Invalid completion metadata JSON/);
  assert.throws(() => parseCompletionMetadata(JSON.stringify({ v: 2, generation: 1, schema: '', objects: [] })),
    /Unsupported completion metadata version/);
  assert.throws(() => parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 1,
    schema: 'app',
    objects: [
      { name: 'users', kind: 'table', columns: [], columnsLoaded: false },
      { name: 'users', kind: 'view', columns: [], columnsLoaded: false }
    ]
  })), /Duplicate completion metadata object/);
});

test('merges out-of-order column enrichment and ignores stale generations', () => {
  const usersLoaded = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 5,
    schema: 'app',
    objects: [
      { name: 'users', kind: 'table', columns: ['id'], columnsLoaded: true },
      { name: 'orders', kind: 'table', columns: [], columnsLoaded: false }
    ]
  }));
  const ordersLoaded = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 5,
    schema: 'app',
    objects: [
      { name: 'users', kind: 'table', columns: [], columnsLoaded: false },
      { name: 'orders', kind: 'table', columns: ['total'], columnsLoaded: true }
    ]
  }));
  const merged = mergeCompletionMetadata(usersLoaded, ordersLoaded);
  assert.deepEqual(merged?.objects.map(object => object.columns), [['id'], ['total']]);

  const stale = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 4,
    schema: 'app',
    objects: [{ name: 'legacy', kind: 'table', columns: [], columnsLoaded: false }]
  }));
  assert.equal(mergeCompletionMetadata(merged, stale), merged);
});

test('labels Lezer errors as non-blocking parser hints', () => {
  const valid = EditorState.create({ doc: 'SELECT 1;', extensions: [sql({ dialect: MySQL })] });
  const invalid = EditorState.create({ doc: 'SELECT (', extensions: [sql({ dialect: MySQL })] });
  assert.equal(parserHintDiagnostics(valid).length, 0);
  const diagnostics = parserHintDiagnostics(invalid);
  assert.ok(diagnostics.length > 0);
  assert.ok(diagnostics.every(diagnostic => diagnostic.severity === 'hint'));
  assert.ok(diagnostics.every(diagnostic => diagnostic.source === 'Parser hint'));
  assert.ok(diagnostics.every(diagnostic => diagnostic.message.includes('editor parser')));
  assert.deepEqual(parserHintDiagnosticsFromView({ state: invalid }), diagnostics);
});

test('validates bounded activation viewport offsets', () => {
  const command = parseEditorCommand({
    version: BRIDGE_VERSION,
    requestId: 'activate-tab-1',
    command: 'activateTab',
    tabId: 'tab',
    documentVersion: 0,
    payload: { text: 'SELECT 1;', scrollLeft: 12, scrollTop: 240 }
  });
  assert.deepEqual(activationViewportPayload(command), { scrollLeft: 12, scrollTop: 240 });
  assert.throws(() => activationViewportPayload({
    ...command, payload: { scrollLeft: -1, scrollTop: 0 }
  }), /viewport/);
  assert.throws(() => activationViewportPayload({
    ...command, payload: { scrollLeft: 0, scrollTop: 1_000_000_001 }
  }), /viewport/);
});

test('plans PostgreSQL statements with dollar quotes nested comments and double-quoted identifiers', () => {
  const pgPlanner = new PostgresStatementPlanner();
  const sql = [
    'SELECT "col;1", \'a\'\';b\', E\'it\\\';s\', $tag$SELECT 1; SELECT 2;$tag$;',
    '/* outer /* nested ; comment */ still comment */ SELECT 1 # 2;',
    '--comment without space;',
    'DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;',
    'SELECT 3;'
  ].join('\n');
  const statements = pgPlanner.statementsIn(sql, 0, sql.length);
  assert.equal(statements.length, 4);
  assert.equal(statements[0].sql, 'SELECT "col;1", \'a\'\';b\', E\'it\\\';s\', $tag$SELECT 1; SELECT 2;$tag$');
  assert.equal(statements[1].sql, '/* outer /* nested ; comment */ still comment */ SELECT 1 # 2');
  assert.equal(statements[2].sql, '--comment without space;\nDO $$ BEGIN PERFORM 1; PERFORM 2; END $$');
  assert.equal(statements[3].sql, 'SELECT 3');

  const cursor = sql.indexOf('PERFORM 2');
  assert.equal(pgPlanner.statementAt(sql, cursor)?.sql, statements[2].sql);

  const identDollars = 'SELECT a$b$c, v$session$x, foo$$ FROM t; SELECT 2;';
  assert.deepEqual(pgPlanner.statementsIn(identDollars, 0, identDollars.length).map(s => s.sql), [
    'SELECT a$b$c, v$session$x, foo$$ FROM t',
    'SELECT 2'
  ]);
  const partialDollar = 'SELECT $$abc$$; SELECT 2;';
  assert.deepEqual(pgPlanner.statementsIn(partialDollar, 0, partialDollar.indexOf('$$;') + 1).map(s => s.sql), [
    'SELECT $$abc$'
  ]);
});

test('formats PostgreSQL statements and rejects PostgreSQL stored-program regions', () => {
  const pgPlanner = new PostgresStatementPlanner();
  const sql = 'select id, active::bool from "public"."users" where id = 1;';
  const cursor = sql.indexOf('from');
  const edit = formatSelectionOrCurrentStatement(sql, cursor, cursor, cursor, pgPlanner, 'upper', 'postgresql');
  assert.match(edit.text, /^SELECT[\s\S]*FROM[\s\S]*"public"\."users"/);

  const fn = 'CREATE OR REPLACE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql;';
  assert.throws(() => formatSelectionOrCurrentStatement(fn, 0, 0, 10, pgPlanner, 'upper', 'postgresql'),
    /Formatting unavailable/);
  const doBlock = 'DO $$ BEGIN PERFORM 1; END $$;';
  assert.throws(() => formatSelectionOrCurrentStatement(doBlock, 0, 0, 5, pgPlanner, 'upper', 'postgresql'),
    /Formatting unavailable/);
});

test('requests unloaded columns for double-quoted PostgreSQL table qualifiers', () => {
  const snapshot = parseCompletionMetadata(JSON.stringify({
    v: 1,
    generation: 6,
    schema: 'public',
    objects: [
      { name: 'orders', kind: 'table', columns: [], columnsLoaded: false },
      { name: 'my"orders', kind: 'table', columns: [], columnsLoaded: false },
      { name: '"quoted', kind: 'table', columns: [], columnsLoaded: false },
      { name: 'my`items', kind: 'table', columns: [], columnsLoaded: false }
    ]
  }));
  const requested = new Set<string>();
  const sql = 'SELECT "orders".tot';
  const request = completionRequestAt(snapshot, sql, sql.length, requested);
  assert.deepEqual(request, {
    schema: 'public', objectName: 'orders', generation: 6, key: '6\u0000public\u0000orders'
  });

  const escapedSql = 'SELECT "my""orders".tot';
  assert.deepEqual(completionRequestAt(snapshot, escapedSql, escapedSql.length, requested), {
    schema: 'public', objectName: 'my"orders', generation: 6, key: '6\u0000public\u0000my"orders'
  });

  const leadingQuoteSql = 'SELECT "other", """quoted"."col""1';
  assert.deepEqual(completionRequestAt(snapshot, leadingQuoteSql, leadingQuoteSql.length, requested), {
    schema: 'public', objectName: '"quoted', generation: 6, key: '6\u0000public\u0000"quoted'
  });

  const backtickSql = 'SELECT `my``items`.qty';
  assert.deepEqual(completionRequestAt(snapshot, backtickSql, backtickSql.length, requested), {
    schema: 'public', objectName: 'my`items', generation: 6, key: '6\u0000public\u0000my`items'
  });
});

function undoState(state: EditorState): EditorState {
  let current = state;
  const applied = undo({
    state,
    dispatch(transaction) { current = transaction.state; }
  });
  assert.equal(applied, true);
  return current;
}