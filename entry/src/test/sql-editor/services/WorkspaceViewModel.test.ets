import { describe, it, expect } from '@ohos/hypium';
import { encodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot } from
  '../../../main/ets/features/sql-editor/model/EditorTab';
import { QueryHistoryEntry } from '../../../main/ets/features/sql-editor/model/QueryHistory';
import { WorkspaceCloseDecision, WorkspaceExecutionState, WorkspaceSessionState,
  WorkspaceViewModel } from '../../../main/ets/features/sql-editor/services/WorkspaceViewModel';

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

    it('mergesRecoveredTabsWithoutReplacingCurrentEditsOrLiveRuntime', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('existing', true));
      model.updateDocument('existing', 'edited while recovery paused', 2, true, 2, 5, 10, 120);
      model.setSessionState('existing', WorkspaceSessionState.Ready, 'live-session',
        true, false, true);
      model.setExecutionState('existing', WorkspaceExecutionState.Running);
      model.openTab(tab('local', true));
      const recovered = new EditorWorkspaceSnapshot();
      recovered.tabs = [tab('existing', false), tab('missing', true)];
      recovered.activeTabId = 'missing';

      model.mergeRecovered(recovered);
      model.mergeRecovered(recovered);

      expect(model.tabs().map((value: EditorTab): string => value.id).join(','))
        .assertEqual('existing,local,missing');
      expect(model.activeTab()!.id).assertEqual('local');
      expect(model.tabById('existing')!.text).assertEqual('edited while recovery paused');
      expect(model.tabById('existing')!.documentVersion).assertEqual(2);
      expect(model.tabById('existing')!.selectionHead).assertEqual(5);
      expect(model.tabById('existing')!.scrollTop).assertEqual(120);
      expect(model.runtime('existing').sessionId).assertEqual('live-session');
      expect(model.runtime('existing').inTransaction).assertTrue();
      expect(model.runtime('existing').executionState).assertEqual(WorkspaceExecutionState.Running);
      expect(model.runtime('missing').sessionState).assertEqual(WorkspaceSessionState.Offline);
      expect(model.runtime('missing').executionState).assertEqual(WorkspaceExecutionState.Idle);
    });

    it('allocatesFreshRecoveryRevisionsWithoutChangingLiveSessionIdentity', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('existing', true));
      model.setSessionState('existing', WorkspaceSessionState.Ready, 'live-session', true, false, true);
      const liveRevision = model.runtime('existing').sessionRevision;
      model.openTab(tab('local', true));
      const localRevision = model.runtime('local').sessionRevision;
      const recovered = new EditorWorkspaceSnapshot();
      recovered.tabs = [tab('existing', false), tab('first', true), tab('second', true)];
      recovered.activeTabId = 'second';

      model.mergeRecovered(recovered);

      const firstRevision = model.runtime('first').sessionRevision;
      const secondRevision = model.runtime('second').sessionRevision;
      expect(firstRevision > localRevision).assertTrue();
      expect(secondRevision > firstRevision).assertTrue();
      expect(model.runtime('existing').sessionRevision).assertEqual(liveRevision);
      expect(model.runtime('existing').sessionId).assertEqual('live-session');
      expect(model.runtime('existing').inTransaction).assertTrue();
      expect(model.runtime('first').sessionState).assertEqual(WorkspaceSessionState.Offline);
      model.mergeRecovered(recovered);
      expect(model.runtime('first').sessionRevision).assertEqual(firstRevision);
      expect(model.runtime('second').sessionRevision).assertEqual(secondRevision);
      model.closeTab('first', true);
      expect(model.retainedCloseCount).assertEqual(1);
      model.openTab(tab('first', false));
      expect(model.retainedCloseCount).assertEqual(0);
      expect(model.runtime('first').sessionRevision > secondRevision).assertTrue();
      expect(model.runtime('existing').sessionRevision).assertEqual(liveRevision);
      expect(encodeEditorWorkspace(model.snapshot()).includes('sessionRevision')).assertFalse();
      const reopenedRevision = model.runtime('first').sessionRevision;
      model.restore(model.snapshot());
      for (const restored of model.tabs()) {
        expect(model.runtime(restored.id).sessionRevision > reopenedRevision).assertTrue();
        expect(model.runtime(restored.id).sessionState).assertEqual(WorkspaceSessionState.Offline);
      }
    });

    it('rejectsRecoveryOverTheTabBudgetWithoutChangingCurrentDocumentsOrRuntime', 0, () => {
      const current = new EditorWorkspaceSnapshot();
      for (let index = 0; index < 100; index++) current.tabs.push(tab('tab-' + index, true));
      current.activeTabId = 'tab-0';
      const model = new WorkspaceViewModel(current);
      model.setSessionState('tab-0', WorkspaceSessionState.Ready, 'live-session', true, false, true);
      const recovered = new EditorWorkspaceSnapshot();
      recovered.tabs = [tab('additional', true)];
      recovered.activeTabId = 'additional';
      let rejected = false;

      try {
        model.mergeRecovered(recovered);
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
      expect(encodeEditorWorkspace(model.snapshot())).assertEqual(encodeEditorWorkspace(current));
      expect(model.tabById('additional')).assertEqual(null);
      expect(model.runtime('tab-0').sessionId).assertEqual('live-session');
      expect(model.runtime('tab-0').inTransaction).assertTrue();
    });

    it('keepsConfirmedCloseIntentOutOfRecoveryAndOutOfThePersistedSnapshot', 0, () => {
      const original = new EditorWorkspaceSnapshot();
      original.tabs = [tab('first', true), tab('second', true)];
      original.activeTabId = 'second';
      const model = new WorkspaceViewModel(original);
      model.closeTab('first', true);
      model.closeTab('second', true);

      model.mergeRecovered(original);

      expect(model.tabs().length).assertEqual(0);
      expect(model.snapshot().activeTabId).assertEqual('');
      expect(encodeEditorWorkspace(model.snapshot()).includes('closedTabIds')).assertFalse();
      model.openTab(tab('first', false));
      model.mergeRecovered(original);
      expect(model.tabs().length).assertEqual(1);
      expect(model.activeTab()!.id).assertEqual('first');
      model.restore(original);
      expect(model.tabs().length).assertEqual(2);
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

    it('returnsProfileTabsInWorkspaceOrderAsDefensiveCopies', 0, () => {
      const model = new WorkspaceViewModel();
      const first = tab('first', false);
      first.profileId = 'profile-a';
      const other = tab('other', false);
      other.profileId = 'profile-b';
      const second = tab('second', false);
      second.profileId = 'profile-a';
      model.openTab(first);
      model.openTab(other);
      model.openTab(second);

      const profileTabs = model.tabsForProfile('profile-a');
      expect(profileTabs.length).assertEqual(2);
      expect(profileTabs[0].id).assertEqual('first');
      expect(profileTabs[1].id).assertEqual('second');
      profileTabs[0].title = 'mutated';
      expect(model.tabById('first')!.title).assertEqual('Query first');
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
      const updated = model.updateDocument('query', 'SELECT 1;', 4, true, 2, 4, 16, 240);
      expect(updated.scrollLeft).assertEqual(16);
      expect(updated.scrollTop).assertEqual(240);
      let rejected = false;
      try {
        model.updateDocument('query', 'SELECT 2;', 3, true, 0, 0, 0, 0);
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
      const copy = model.activeTab()!;
      copy.text = 'mutated outside model';
      expect(model.activeTab()!.text).assertEqual('SELECT 1;');
    });

    it('tracksDirtyStateByTabBeforeDebouncedSnapshotsArrive', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('first', false));
      model.openTab(tab('second', false));
      model.markDirty('first', true);
      expect(model.tabById('first')!.dirty).assertTrue();
      expect(model.tabById('second')!.dirty).assertFalse();
    });

    it('updatesOnlyOneTabsDurableSchemaBinding', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('first', false));
      model.openTab(tab('second', false));

      model.updateBinding('first', 'profile-first', 'archive');

      expect(model.tabById('first')!.schema).assertEqual('archive');
      expect(model.tabById('second')!.schema).assertEqual('');
      expect(model.snapshot().tabs[0].schema).assertEqual('archive');
      expect(encodeEditorWorkspace(model.snapshot()).includes('sessionId')).assertFalse();
    });

    it('bindsSavedDocumentsAndAllowsCleanClose', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', true));
      const saved = model.markSaved('query', 'file:///documents/saved.sql', 'saved.sql');
      expect(saved.documentUri).assertEqual('file:///documents/saved.sql');
      expect(saved.title).assertEqual('saved.sql');
      expect(saved.dirty).assertFalse();
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.Close);
    });

    it('opensHistoryAsAnActiveDirtyDocumentWithItsOriginalBinding', 0, () => {
      const model = new WorkspaceViewModel();
      const history = new QueryHistoryEntry();
      history.profileId = 'profile-history';
      history.schema = 'sales';
      history.sql = 'SELECT * FROM orders;';

      const opened = model.openHistoryTab('history-tab', 'Query 1', history);

      expect(opened.id).assertEqual('history-tab');
      expect(opened.title).assertEqual('Query 1');
      expect(opened.text).assertEqual(history.sql);
      expect(opened.profileId).assertEqual(history.profileId);
      expect(opened.schema).assertEqual(history.schema);
      expect(opened.documentVersion).assertEqual(0);
      expect(opened.documentUri).assertEqual('');
      expect(opened.dirty).assertTrue();
      expect(model.activeTab()!.id).assertEqual(opened.id);
    });

    it('tracksRuntimeWithoutLeakingItIntoPersistence', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', false));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'runtime-session',
        true, false, true, true, true);
      model.setCommandPending('query', true);
      expect(model.closeDecision('query')).assertEqual(WorkspaceCloseDecision.WaitForCommand);
      expect(model.runtime('query').sessionId).assertEqual('runtime-session');
      expect(model.runtime('query').supportsGracefulCancel).assertTrue();
      expect(model.runtime('query').tlsActive).assertTrue();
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

    it('selectsOnlyTransactionTabsForOneProfileInWorkspaceOrder', 0, () => {
      const model = new WorkspaceViewModel();
      const first = tab('first', false);
      first.profileId = 'profile';
      const other = tab('other', false);
      other.profileId = 'other-profile';
      const second = tab('second', false);
      second.profileId = 'profile';
      model.openTab(first);
      model.openTab(other);
      model.openTab(second);
      model.setSessionState('first', WorkspaceSessionState.Ready, 'session-first', true, false, true);
      model.setSessionState('other', WorkspaceSessionState.Ready, 'session-other', true, false, true);

      expect(model.transactionTabIdsForProfile('profile').join(',')).assertEqual('first');
      expect(model.transactionTabIdsForProfile('other-profile').join(',')).assertEqual('other');
      model.setSessionState('first', WorkspaceSessionState.Ready, 'session-first', true, false, false);
      expect(model.transactionTabIdsForProfile('profile').length).assertEqual(0);
    });

    it('disconnectsEveryRuntimeForAProfileWithoutRemovingDocuments', 0, () => {
      const model = new WorkspaceViewModel();
      const first = tab('first', true);
      first.profileId = 'profile';
      const second = tab('second', false);
      second.profileId = 'profile';
      model.openTab(first);
      model.openTab(second);
      model.setSessionState('first', WorkspaceSessionState.Ready, 'session-first', true, false, false, true, true);
      model.setSessionState('second', WorkspaceSessionState.Ready, 'session-second', true, true, false, true, true);

      model.markProfileDisconnected('profile');

      expect(model.runtime('first').sessionState).assertEqual(WorkspaceSessionState.Disconnected);
      expect(model.runtime('second').sessionId).assertEqual('');
      expect(model.runtime('second').supportsGracefulCancel).assertFalse();
      expect(model.runtime('second').tlsActive).assertFalse();
      expect(model.tabsForProfile('profile').length).assertEqual(2);
      expect(model.tabById('first')!.dirty).assertTrue();
    });

    it('disconnectsAllRuntimesAfterEngineFailureWithoutRemovingDocuments', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('first', true));
      model.openTab(tab('second', false));
      model.setSessionState('first', WorkspaceSessionState.Ready, 'session-first', true, false, true, true, true);
      model.setSessionState('second', WorkspaceSessionState.Ready, 'session-second', true, true, false, true, true);
      model.setExecutionState('first', WorkspaceExecutionState.Running);
      model.setCommandPending('second', true);

      model.markAllDisconnected();

      expect(model.runtime('first').sessionState).assertEqual(WorkspaceSessionState.Disconnected);
      expect(model.runtime('first').executionState).assertEqual(WorkspaceExecutionState.Idle);
      expect(model.runtime('first').inTransaction).assertFalse();
      expect(model.runtime('second').sessionId).assertEqual('');
      expect(model.runtime('second').commandPending).assertFalse();
      expect(model.runtime('second').supportsGracefulCancel).assertFalse();
      expect(model.tabs().length).assertEqual(2);
      expect(model.tabById('first')!.dirty).assertTrue();
    });

    it('recordsLiveServerIdentityOnlyWhileTheSessionIsReady', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', false));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query', true, true,
        false, true, true, 'MariaDB', '11.4.2');

      expect(model.runtime('query').serverProduct).assertEqual('MariaDB');
      expect(model.runtime('query').serverVersion).assertEqual('11.4.2');

      model.setSessionState('query', WorkspaceSessionState.Disconnected, '', false, true, false);
      expect(model.runtime('query').serverProduct).assertEqual('');
      expect(model.runtime('query').serverVersion).assertEqual('');
    });

    it('keepsServerIdentityAcrossOrdinarySessionStatusUpdates', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', false));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query', true, true,
        false, true, true, 'MySQL', '8.0.44');
      const runtime = model.runtime('query');

      // Mirrors applyContextSessionStatus: a transaction toggle must not erase identity.
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query',
        runtime.supportsTransactions, false, true, runtime.supportsGracefulCancel,
        runtime.tlsActive, runtime.serverProduct, runtime.serverVersion);

      expect(model.runtime('query').inTransaction).assertTrue();
      expect(model.runtime('query').serverProduct).assertEqual('MySQL');
      expect(model.runtime('query').serverVersion).assertEqual('8.0.44');
    });

    it('clearsServerIdentityPerProfileAndAfterEngineFailure', 0, () => {
      const model = new WorkspaceViewModel();
      const mine = tab('mine', false);
      mine.profileId = 'profile-a';
      const other = tab('other', false);
      other.profileId = 'profile-b';
      model.openTab(mine);
      model.openTab(other);
      model.setSessionState('mine', WorkspaceSessionState.Ready, 'session-mine', true, true,
        false, true, true, 'MySQL', '8.0.44');
      model.setSessionState('other', WorkspaceSessionState.Ready, 'session-other', true, true,
        false, true, true, 'PostgreSQL', '17.2');

      model.markProfileDisconnected('profile-a');
      expect(model.runtime('mine').serverProduct).assertEqual('');
      expect(model.runtime('mine').serverVersion).assertEqual('');
      expect(model.runtime('other').serverProduct).assertEqual('PostgreSQL');
      expect(model.runtime('other').serverVersion).assertEqual('17.2');

      model.markAllDisconnected();
      expect(model.runtime('other').serverProduct).assertEqual('');
      expect(model.runtime('other').serverVersion).assertEqual('');
    });

    it('neverPersistsLiveServerIdentity', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('query', false));
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query', true, true,
        false, true, true, 'MariaDB', '11.4.2');

      const encoded = encodeEditorWorkspace(model.snapshot());
      expect(encoded.includes('serverProduct')).assertFalse();
      expect(encoded.includes('11.4.2')).assertFalse();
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