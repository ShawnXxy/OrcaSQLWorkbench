import { describe, it, expect } from '@ohos/hypium';
import { encodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot } from
  '../main/ets/features/sql-editor/model/EditorTab';
import { WorkspaceCloseDecision, WorkspaceExecutionState, WorkspaceSessionState,
  WorkspaceViewModel } from '../main/ets/features/sql-editor/services/WorkspaceViewModel';

export default function workspaceViewModelTest() {
  describe('WorkspaceViewModel', () => {
    it('restoresDurableTabsButResetsRuntimeState', 0, () => {
      const snapshot = new EditorWorkspaceSnapshot();
      snapshot.tabs = [tab('one', false), tab('two', true)];
      snapshot.activeTabId = 'two';
      const model = new WorkspaceViewModel(snapshot);

      expect(model.tabs().length).assertEqual(2);
      expect(model.activeTab()!.id).assertEqual('two');
      expect(model.runtime('two').sessionState).assertEqual(WorkspaceSessionState.Offline);
      expect(model.runtime('two').inTransaction).assertFalse();
      const encoded = encodeEditorWorkspace(model.snapshot());
      expect(encoded.includes('sessionId')).assertFalse();
      expect(encoded.includes('inTransaction')).assertFalse();
      expect(encoded.includes('executionState')).assertFalse();
    });

    it('keepsOrderAndSelectsTheAdjacentTabAfterClose', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('one', false));
      model.openTab(tab('two', false));
      model.openTab(tab('three', false));
      model.activateTab('two');
      expect(model.closeTab('two')).assertEqual('three');
      expect(model.tabs()[0].id).assertEqual('one');
      expect(model.tabs()[1].id).assertEqual('three');
      expect(model.closeTab('three')).assertEqual('one');
    });

    it('requiresExecutionTransactionAndDirtyResolutionsInOrder', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', true));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query', true, false, true);
      model.setExecutionState('query', WorkspaceExecutionState.Running);
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.StopExecution);
      model.setExecutionState('query', WorkspaceExecutionState.Idle);
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.ResolveTransaction);
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query', true, false, false);
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.ConfirmDirty);
      expect(model.closeTab('query', true)).assertEqual('');
    });

    it('rejectsStaleDocumentSnapshotsAndReturnsDefensiveCopies', 0, () => {
      const model = new WorkspaceViewModel();
      const seed = tab('query', false);
      seed.documentVersion = 4;
      model.openTab(seed);
      let rejected = false;
      try {
        model.updateDocument('query', 'SELECT 2;', 3, true, 0, 0);
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
      const copy = model.activeTab()!;
      copy.text = 'mutated outside model';
      expect(model.activeTab()!.text).assertEqual('SELECT 1;');
    });

    it('tracksRuntimeWithoutLeakingItIntoPersistence', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', false));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'runtime-session', true, false, true);
      model.setCommandPending('query', true);
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.WaitForCommand);
      expect(model.runtime('query').sessionId).assertEqual('runtime-session');
      expect(encodeEditorWorkspace(model.snapshot()).includes('runtime-session')).assertFalse();
    });

    it('blocksProfileDisconnectForRuntimeStateButNotDirtyDrafts', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('one', true));
      model.openTab(tab('two', false));
      expect(model.profileDisconnectDecision('profile-one')).assertEqual(WorkspaceCloseDecision.Close);
      model.setSessionState('one', WorkspaceSessionState.Ready, 'session-one', true, false, true);
      expect(model.profileDisconnectDecision('profile-one'))
        .assertEqual(WorkspaceCloseDecision.ResolveTransaction);
      model.setExecutionState('one', WorkspaceExecutionState.Running);
      expect(model.profileDisconnectDecision('profile-one')).assertEqual(WorkspaceCloseDecision.StopExecution);
      expect(model.profileDisconnectDecision('unrelated-profile')).assertEqual(WorkspaceCloseDecision.Close);
    });
  });
}

function tab(id: string, dirty: boolean): EditorTab {
  const value = new EditorTab();
  value.id = id;
  value.title = 'Query ' + id;
  value.text = 'SELECT 1;';
  value.documentVersion = 1;
  value.dirty = dirty;
  value.profileId = 'profile-' + id;
  return value;
}