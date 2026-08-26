import { describe, it, expect } from '@ohos/hypium';
import { decodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot, encodeEditorWorkspace } from
  '../../../main/ets/features/sql-editor/model/EditorTab';
import { activateTabCommand, closeTabCommand, historyExecutionRequest, insertTextCommand,
  revealRangeCommand } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { requestExecutionCommand } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { EDITOR_BRIDGE_VERSION, keymapCommand, themeCommand } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { diagnosticsCommand } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { sqlDocumentTitle } from '../../../main/ets/features/sql-editor/data/SqlDocumentFileService';

export default function editorTabTest() {
  describe('EditorTab', () => {
    it('roundTripsOnlyDurableDocumentState', 0, () => {
      const snapshot = new EditorWorkspaceSnapshot();
      snapshot.activeTabId = 'query-profile-1';
      const tab = new EditorTab();
      tab.id = snapshot.activeTabId;
      tab.title = 'Query 1';
      tab.text = "SELECT 'draft';";
      tab.documentVersion = 7;
      tab.dirty = true;
      tab.profileId = 'profile-1';
      tab.schema = 'sales';
      tab.documentUri = 'file://query.sql';
      tab.selectionAnchor = 3;
      tab.selectionHead = 9;
      tab.scrollLeft = 12;
      tab.scrollTop = 480;
      snapshot.tabs.push(tab);

      const recovered = decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
      expect(recovered.activeTabId).assertEqual(tab.id);
      expect(recovered.tabs.length).assertEqual(1);
      expect(recovered.tabs[0].text).assertEqual(tab.text);
      expect(recovered.tabs[0].documentVersion).assertEqual(7);
      expect(recovered.tabs[0].dirty).assertTrue();
      expect(recovered.tabs[0].selectionHead).assertEqual(9);
      expect(recovered.tabs[0].scrollLeft).assertEqual(12);
      expect(recovered.tabs[0].scrollTop).assertEqual(480);
      expect(encodeEditorWorkspace(recovered).includes('sessionId')).assertFalse();
      expect(encodeEditorWorkspace(recovered).includes('resultRows')).assertFalse();
      expect(encodeEditorWorkspace(recovered).includes('inTransaction')).assertFalse();
    });

    it('rejectsCorruptOrAmbiguousManifests', 0, () => {
      expectRejected('{');
      expectRejected('{"version":3,"activeTabId":"","tabs":[]}');
      expectRejected('{"version":1,"activeTabId":"missing","tabs":[]}');
      expectRejected('{"version":1,"activeTabId":"same","tabs":[' +
        validRawTab('same') + ',' + validRawTab('same') + ']}');
    });

    it('migratesVersionOneWorkspacesToZeroScrollOffsets', 0, () => {
      const recovered = decodeEditorWorkspace('{"version":1,"activeTabId":"tab","tabs":[' +
        validRawTab('tab') + ']}');
      expect(recovered.version).assertEqual(2);
      expect(recovered.tabs[0].scrollLeft).assertEqual(0);
      expect(recovered.tabs[0].scrollTop).assertEqual(0);
    });

    it('rejectsInvalidRecoveredScrollOffsets', 0, () => {
      expectRejected('{"version":2,"activeTabId":"tab","tabs":[' +
        validRawTab('tab', 0, -1, 0) + ']}');
      expectRejected('{"version":2,"activeTabId":"tab","tabs":[' +
        validRawTab('tab', 0, 0, 1000000001) + ']}');
    });

    it('rejectsSelectionsOutsideTheRecoveredDocument', 0, () => {
      expectRejected('{"version":1,"activeTabId":"tab","tabs":[' +
        validRawTab('tab', 99) + ']}');
    });

    it('buildsAnAddressedCloseCommandWithoutDocumentText', 0, () => {
      const command = closeTabCommand('tab-to-close', 7);
      expect(command.command).assertEqual('closeTab');
      expect(command.tabId).assertEqual('tab-to-close');
      expect(command.documentVersion).assertEqual(7);
      expect(command.payload.text).assertEqual('');
    });

    it('buildsActivationWithRecoveredSelectionAndViewport', 0, () => {
      const command = activateTabCommand('tab', 'SELECT 1;', 7, 2, 5, 14, 320);
      expect(command.payload.selectionAnchor).assertEqual(2);
      expect(command.payload.selectionHead).assertEqual(5);
      expect(command.payload.scrollLeft).assertEqual(14);
      expect(command.payload.scrollTop).assertEqual(320);
    });

    it('derivesDisplayTitlesFromDocumentUris', 0, () => {
      expect(sqlDocumentTitle('file:///data/Monthly%20Sales.sql')).assertEqual('Monthly Sales.sql');
      expect(sqlDocumentTitle('datashare:///documents/query.sql?token=1#part')).assertEqual('query.sql');
      expect(sqlDocumentTitle('file:///data/')).assertEqual('Query.sql');
      expect(sqlDocumentTitle('file:///data/bad%2.sql')).assertEqual('bad%2.sql');
    });

    it('buildsHistoryRerunAsOneExactNativeStatement', 0, () => {
      const sql = 'CREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\nEND';
      const request = historyExecutionRequest('history-tab', 0, sql);
      expect(request.tabId).assertEqual('history-tab');
      expect(request.documentVersion).assertEqual(0);
      expect(request.mode).assertEqual('statement');
      expect(request.from).assertEqual(0);
      expect(request.to).assertEqual(sql.length);
      expect(request.statements.length).assertEqual(1);
      expect(request.statements[0].sql).assertEqual(sql);
      expect(request.statements[0].startLine).assertEqual(1);
      expect(request.statements[0].endLine).assertEqual(4);
      expect(request.statements[0].delimiter).assertEqual(';');
    });

    it('buildsAnAddressedRevealRangeWithoutDocumentText', 0, () => {
      const command = revealRangeCommand('message-1', 'tab', 8, 4, 12);
      expect(command.command).assertEqual('revealRange');
      expect(command.tabId).assertEqual('tab');
      expect(command.documentVersion).assertEqual(8);
      expect(command.payload.from).assertEqual(4);
      expect(command.payload.to).assertEqual(12);
      expect(command.payload.text).assertEqual('');
    });

    it('buildsABoundedAddressedInsertTextCommand', 0, () => {
      const command = insertTextCommand('insert-1', 'tab', 9, '`sales`.`orders`');
      expect(command.command).assertEqual('insertText');
      expect(command.requestId).assertEqual('insert-1');
      expect(command.tabId).assertEqual('tab');
      expect(command.documentVersion).assertEqual(9);
      expect(command.payload.text).assertEqual('`sales`.`orders`');
    });

    it('buildsAnAddressedToolbarExecutionCommand', 0, () => {
      const command = requestExecutionCommand('execute-1', 'tab', 10, 'script');
      expect(command.command).assertEqual('requestExecution');
      expect(command.tabId).assertEqual('tab');
      expect(command.documentVersion).assertEqual(10);
      expect(command.payload.mode).assertEqual('script');
    });

    it('buildsWritableEditorPreferencesAtBridgeVersionThree', 0, () => {
      const theme = themeCommand('theme-1', 'tab', 10, 'dark');
      const keymap = keymapCommand('keys-1', 'tab', 10, 'focus');
      expect(EDITOR_BRIDGE_VERSION).assertEqual(3);
      expect(theme.version).assertEqual(3);
      expect(theme.payload.theme).assertEqual('dark');
      expect(keymap.payload.tabKeyBehavior).assertEqual('focus');
      expect(JSON.stringify(theme.payload).includes('"readOnly"')).assertFalse();
    });

    it('buildsAnAddressedServerDiagnosticsCommand', 0, () => {
      const command = diagnosticsCommand('diagnostics-1', 'tab', 10,
        '[{"from":0,"to":8,"severity":"error","source":"MySQL","message":"Syntax error"}]');
      expect(command.command).assertEqual('setDiagnostics');
      expect(command.payload.diagnosticsJson.includes('Syntax error')).assertTrue();
    });
  });
}

function validRawTab(id: string, selectionHead: number = 0,
  scrollLeft?: number, scrollTop?: number): string {
  const scroll = scrollLeft === undefined || scrollTop === undefined ? '' :
    ',"scrollLeft":' + scrollLeft + ',"scrollTop":' + scrollTop;
  return '{"id":"' + id + '","title":"Query","text":"SELECT 1;",' +
    '"documentVersion":1,"dirty":true,"profileId":"profile","schema":"",' +
    '"documentUri":"","selectionAnchor":0,"selectionHead":' + selectionHead + scroll + '}';
}

function expectRejected(json: string): void {
  let rejected = false;
  try {
    decodeEditorWorkspace(json);
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}