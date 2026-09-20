import { fileIo } from '@kit.CoreFileKit';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';
import { EditorWorkspaceLoadState, EditorWorkspaceStore } from
  '../../../../main/ets/features/sql-editor/data/EditorWorkspaceStore';
import { EditorTab, EditorWorkspaceSnapshot, encodeEditorWorkspace } from
  '../../../../main/ets/features/sql-editor/model/EditorTab';
import { WorkspaceExecutionState, WorkspaceSessionState, WorkspaceViewModel } from
  '../../../../main/ets/features/sql-editor/services/WorkspaceViewModel';
import { WorkspaceDraftRecovery, WorkspaceDraftRecoveryStatus } from
  '../../../../main/ets/features/sql-editor/services/WorkspaceDraftRecovery';

export default function workspaceDeviceTest(): void {
  describe('SqlEditorWorkspaceDevice', () => {
    it('retainsIndependentTabStateAcrossActivation', 0, () => {
      const model = new WorkspaceViewModel();
      model.openTab(tab('first', 'profile-a', 'schema-a', 'first draft', 2, 5, 12, 240));
      model.openTab(tab('second', 'profile-b', 'schema-b', 'second draft', 1, 4, 8, 120));

      model.activateTab('first');
      model.activateTab('second');
      model.activateTab('first');

      const first = model.activeTab()!;
      const second = model.tabById('second')!;
      expect(first.text).assertEqual('first draft');
      expect(first.profileId).assertEqual('profile-a');
      expect(first.schema).assertEqual('schema-a');
      expect(first.selectionAnchor).assertEqual(2);
      expect(first.selectionHead).assertEqual(5);
      expect(first.scrollLeft).assertEqual(12);
      expect(first.scrollTop).assertEqual(240);
      expect(second.text).assertEqual('second draft');
      expect(second.profileId).assertEqual('profile-b');
      expect(second.schema).assertEqual('schema-b');
      expect(second.dirty).assertTrue();
    });

    it('recoversDurableWorkspaceFromTheAppSandboxWithAFreshStore', 0, () => {
      const context = abilityDelegatorRegistry.getAbilityDelegator().getAppContext();
      const directory = context.filesDir + '/sql-editor-device-recovery-' + Date.now().toString();
      removeDirectory(directory);
      try {
        const snapshot = new EditorWorkspaceSnapshot();
        snapshot.activeTabId = 'second';
        snapshot.tabs = [
          tab('first', 'profile-a', 'schema-a', 'first recovered draft', 1, 3, 10, 200),
          tab('second', 'profile-b', 'schema-b', 'second recovered draft', 2, 6, 20, 400)
        ];
        const writer = new EditorWorkspaceStore(directory, 0);
        expect(writer.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
        writer.scheduleSave(snapshot);
        expect(writer.flush()).assertTrue();

        const recovered = new EditorWorkspaceStore(directory).load();
        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.Loaded);
        expect(recovered.snapshot.activeTabId).assertEqual('second');
        expect(recovered.snapshot.tabs.length).assertEqual(2);
        expect(recovered.snapshot.tabs[0].text).assertEqual('first recovered draft');
        expect(recovered.snapshot.tabs[1].selectionHead).assertEqual(6);
        expect(recovered.snapshot.tabs[1].scrollTop).assertEqual(400);
        const encoded = encodeEditorWorkspace(recovered.snapshot);
        expect(encoded.includes('sessionId')).assertFalse();
        expect(encoded.includes('resultRows')).assertFalse();
        expect(encoded.includes('inTransaction')).assertFalse();
      } finally {
        removeDirectory(directory);
      }
    });

    it('preservesSandboxDraftsWhenOneFileIsMissingAndRecoversOnRetry', 0, () => {
      const context = abilityDelegatorRegistry.getAbilityDelegator().getAppContext();
      const directory = context.filesDir + '/sql-editor-device-retry-' + Date.now().toString();
      removeDirectory(directory);
      try {
        const snapshot = new EditorWorkspaceSnapshot();
        snapshot.activeTabId = 'first';
        snapshot.tabs = [
          tab('first', 'profile-a', 'schema-a', 'first recovered draft', 1, 3, 10, 200),
          tab('second', 'profile-b', 'schema-b', 'second recovered draft', 2, 6, 20, 400)
        ];
        const writer = new EditorWorkspaceStore(directory, 0);
        expect(writer.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
        expect(writer.scheduleSave(snapshot)).assertTrue();
        expect(writer.flush()).assertTrue();
        const manifest = fileIo.readTextSync(directory + '/manifest.json');
        const firstName = fileIo.listFileSync(directory)
          .find((name: string): boolean => name.endsWith('-0.sql'));
        if (firstName === undefined) throw new Error('Missing recovery fixture draft');
        const firstPath = directory + '/' + firstName;
        fileIo.renameSync(firstPath, firstPath + '.held');
        const reader = new EditorWorkspaceStore(directory, 0);

        const partial = reader.load();
        expect(partial.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(partial.snapshot.tabs.length).assertEqual(1);
        expect(partial.snapshot.tabs[0].id).assertEqual('second');
        expect(partial.snapshot.tabs[0].text).assertEqual('second recovered draft');
        expect(reader.scheduleSave(partial.snapshot)).assertFalse();
        expect(reader.flush()).assertFalse();
        expect(fileIo.readTextSync(directory + '/manifest.json')).assertEqual(manifest);
        expect(fileIo.readTextSync(firstPath + '.held')).assertEqual('first recovered draft');

        fileIo.renameSync(firstPath + '.held', firstPath);
        const retried = reader.load();
        expect(retried.state).assertEqual(EditorWorkspaceLoadState.Loaded);
        expect(encodeEditorWorkspace(retried.snapshot)).assertEqual(encodeEditorWorkspace(snapshot));
        expect(reader.flush()).assertTrue();
        expect(fileIo.readTextSync(directory + '/manifest.json')).assertEqual(manifest);
      } finally {
        removeDirectory(directory);
      }
    });

    it('keepsClosedSandboxDraftsClosedAcrossAppearanceAndRetry', 0, () => {
      const context = abilityDelegatorRegistry.getAbilityDelegator().getAppContext();
      const directory = context.filesDir + '/sql-editor-device-close-' + Date.now().toString();
      removeDirectory(directory);
      try {
        const snapshot = new EditorWorkspaceSnapshot();
        snapshot.activeTabId = 'second';
        snapshot.tabs = [
          tab('first', 'profile-a', 'schema-a', 'first draft', 0, 0, 0, 0),
          tab('second', 'profile-b', 'schema-b', 'second draft', 0, 0, 0, 0)
        ];
        const writer = new EditorWorkspaceStore(directory, 0);
        writer.load();
        expect(writer.scheduleSave(snapshot)).assertTrue();
        expect(writer.flush()).assertTrue();
        const model = new WorkspaceViewModel();
        const recovery = new WorkspaceDraftRecovery(model, new EditorWorkspaceStore(directory, 0));
        recovery.appear();
        recovery.closeTab('first', true, (paused: boolean): EditorTab =>
          tab('fallback', 'profile', '', '', 0, 0, 0, 0));
        expect(model.retainedCloseCount).assertEqual(1);
        recovery.appear();
        const remounted = new WorkspaceDraftRecovery(model, new EditorWorkspaceStore(directory, 0));
        remounted.appear();
        expect(remounted.flush()).assertTrue();
        expect(model.retainedCloseCount).assertEqual(0);
        expect(new EditorWorkspaceStore(directory).load().snapshot.tabs.length).assertEqual(1);
        remounted.retry();

        expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
        expect(model.tabs().length).assertEqual(1);
        expect(model.tabById('first')).assertEqual(null);
        expect(model.activeTab()!.id).assertEqual('second');
        expect(remounted.scheduleSave()).assertTrue();
        expect(remounted.flush()).assertTrue();
        const persisted = new EditorWorkspaceStore(directory).load();
        expect(persisted.snapshot.tabs.length).assertEqual(1);
        expect(persisted.snapshot.tabs[0].text).assertEqual('second draft');
      } finally {
        removeDirectory(directory);
      }
    });

    it('dropsStaleSnapshotsAndClearsRuntimeAfterFailureProjection', 0, () => {
      const model = new WorkspaceViewModel();
      const value = tab('query', 'profile', 'schema', 'current draft', 0, 0, 0, 0);
      value.documentVersion = 4;
      model.openTab(value);
      model.setSessionState('query', WorkspaceSessionState.Ready, 'session-query',
        true, false, true, true, true);
      model.setExecutionState('query', WorkspaceExecutionState.Running);

      expectRejected((): void => {
        model.updateDocument('query', 'stale draft', 3, true, 0, 0, 0, 0);
      });
      model.markAllDisconnected();

      expect(model.tabById('query')!.text).assertEqual('current draft');
      expect(model.runtime('query').sessionState).assertEqual(WorkspaceSessionState.Disconnected);
      expect(model.runtime('query').executionState).assertEqual(WorkspaceExecutionState.Idle);
      expect(model.runtime('query').sessionId).assertEqual('');
      expect(model.runtime('query').inTransaction).assertFalse();
      expect(encodeEditorWorkspace(model.snapshot()).includes('session-query')).assertFalse();
    });
  });
}

function tab(id: string, profileId: string, schema: string, text: string,
  selectionAnchor: number, selectionHead: number, scrollLeft: number, scrollTop: number): EditorTab {
  const value = new EditorTab();
  value.id = id;
  value.title = 'Query ' + id;
  value.text = text;
  value.documentVersion = 1;
  value.dirty = true;
  value.profileId = profileId;
  value.schema = schema;
  value.selectionAnchor = selectionAnchor;
  value.selectionHead = selectionHead;
  value.scrollLeft = scrollLeft;
  value.scrollTop = scrollTop;
  return value;
}

function removeDirectory(directory: string): void {
  let exists = false;
  try {
    exists = fileIo.accessSync(directory);
  } catch (error) {
    return;
  }
  if (!exists) return;
  for (const name of fileIo.listFileSync(directory)) {
    fileIo.unlinkSync(directory + '/' + name);
  }
  fileIo.rmdirSync(directory);
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}
