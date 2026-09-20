import { describe, expect, it } from '@ohos/hypium';
import { EditorWorkspaceLoadState, EditorWorkspaceStore } from
  '../../../main/ets/features/sql-editor/data/EditorWorkspaceStore';
import { PrivateFileSystem } from
  '../../../main/ets/features/sql-editor/data/PrivateFileSystem';
import { QueryHistoryStore } from
  '../../../main/ets/features/sql-editor/data/QueryHistoryStore';
import { createRecoveryScratchTab, decodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot,
  encodeEditorWorkspace } from
  '../../../main/ets/features/sql-editor/model/EditorTab';
import { QueryHistoryEntry, QueryHistoryLimits, QueryHistoryOutcome } from
  '../../../main/ets/features/sql-editor/model/QueryHistory';
import { WorkspaceSessionState, WorkspaceViewModel } from
  '../../../main/ets/features/sql-editor/services/WorkspaceViewModel';
import { WorkspaceDraftRecovery, WorkspaceDraftRecoveryStatus } from
  '../../../main/ets/features/sql-editor/services/WorkspaceDraftRecovery';

class MemoryPrivateFileSystem implements PrivateFileSystem {
  files: Map<string, string> = new Map<string, string>();
  directories: Set<string> = new Set<string>();
  operations: string[] = [];
  failRenameTarget: string = '';
  failWriteTarget: string = '';
  failReadTarget: string = '';
  failExistsTarget: string = '';
  failStatTarget: string = '';
  failList: boolean = false;
  sizes: Map<string, number> = new Map<string, number>();
  stats: string[] = [];
  reads: string[] = [];

  exists(path: string): boolean {
    if (path === this.failExistsTarget) {
      this.failExistsTarget = '';
      throw new Error('Injected existence check failure');
    }
    return this.files.has(path) || this.directories.has(path);
  }

  statSize(path: string): number {
    this.stats.push(path);
    if (path === this.failStatTarget) {
      this.failStatTarget = '';
      throw new Error('Injected stat failure');
    }
    const size = this.sizes.get(path);
    if (size !== undefined) return size;
    const value = this.files.get(path);
    if (value === undefined) throw new Error('Missing memory file');
    return value.length;
  }

  readText(path: string): string {
    this.reads.push(path);
    if (path === this.failReadTarget) {
      this.failReadTarget = '';
      throw new Error('Injected read failure');
    }
    const value = this.files.get(path);
    if (value === undefined) throw new Error('Missing memory file: ' + path);
    return value;
  }

  writeDurable(path: string, text: string): void {
    this.operations.push('write:' + path);
    this.files.set(path, text);
    if (this.failWriteTarget.length > 0 && path.endsWith(this.failWriteTarget)) {
      this.failWriteTarget = '';
      throw new Error('Injected partial write failure');
    }
  }

  rename(from: string, to: string): void {
    this.operations.push('rename:' + from + '->' + to);
    if (this.failRenameTarget.length > 0 && to.endsWith(this.failRenameTarget)) {
      this.failRenameTarget = '';
      throw new Error('Injected rename failure');
    }
    const value = this.readText(from);
    this.files.set(to, value);
    this.files.delete(from);
  }

  list(directory: string): string[] {
    if (this.failList) {
      this.failList = false;
      throw new Error('Injected directory read failure');
    }
    const names: string[] = [];
    const prefix = directory + '/';
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const name = path.substring(prefix.length);
      if (!name.includes('/')) names.push(name);
    }
    return names;
  }

  mkdir(path: string): void {
    this.operations.push('mkdir:' + path);
    this.directories.add(path);
  }

  unlink(path: string): void {
    this.operations.push('unlink:' + path);
    this.files.delete(path);
  }

  seed(path: string, text: string): void {
    this.files.set(path, text);
  }
}

export default function privateStoresTest() {
  describe('Private SQL editor stores', () => {
    it('writesDraftBeforeManifestAndRecoversTheCommittedSnapshot', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
      store.scheduleSave(workspace('first'));
      expect(store.flush()).assertTrue();

      const operations = files.operations.join('|');
      const draftWrite = operations.indexOf('write:/private/draft-');
      const manifestWrite = operations.indexOf('write:/private/manifest.json.tmp');
      expect(draftWrite >= 0).assertTrue();
      expect(manifestWrite > draftWrite).assertTrue();

      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(recovered.snapshot.tabs.length).assertEqual(1);
      expect(recovered.snapshot.tabs[0].text).assertEqual('first');
      expect(recovered.snapshot.tabs[0].scrollTop).assertEqual(240);
    });

    it('keepsTheOldWorkspaceRecoverableWhenManifestRenameFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      store.load();
      store.scheduleSave(workspace('committed'));
      expect(store.flush()).assertTrue();

      files.failRenameTarget = '/manifest.json';
      store.scheduleSave(workspace('not committed'));
      expect(store.flush()).assertFalse();
      expect(files.exists('/private/manifest.json.tmp')).assertFalse();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().snapshot.tabs[0].text)
        .assertEqual('committed');

      expect(store.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().snapshot.tabs[0].text)
        .assertEqual('not committed');
    });

    it('preservesCommittedDraftsWhenFreshStoresSaveAtTheSameTimestamp', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const now = (): number => 1800000000000;
      seedWorkspace(files, workspace('committed'), now);
      const manifest = files.readText('/private/manifest.json');
      const draft = draftPath(files, 0);
      const fresh = new EditorWorkspaceStore('/private', 60000, files, now);
      expect(fresh.load().state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(fresh.scheduleSave(workspace('not committed'))).assertTrue();
      files.failRenameTarget = '/manifest.json';

      expect(fresh.flush()).assertFalse();

      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.readText(draft)).assertEqual('committed');
      const restarted = new EditorWorkspaceStore('/private', 60000, files, now);
      expect(restarted.load().snapshot.tabs[0].text).assertEqual('committed');
      expect(restarted.scheduleSave(workspace('after restart'))).assertTrue();
      expect(restarted.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files, now).load().snapshot.tabs[0].text)
        .assertEqual('after restart');
    });

    it('doesNotReuseGenerationsReservedByTemporaryDrafts', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const now = (): number => 1800000000000;
      seedWorkspace(files, workspace('committed'), now);
      const manifest = files.readText('/private/manifest.json');
      const originalDraft = draftPath(files, 0);
      const temporary = '/private/draft-1800000000000-2-0.sql.tmp';
      files.seed(temporary, 'interrupted draft');
      const fresh = new EditorWorkspaceStore('/private', 60000, files, now);
      fresh.load();
      fresh.scheduleSave(workspace('not committed'));
      files.failRenameTarget = '/manifest.json';

      expect(fresh.flush()).assertFalse();

      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.readText(originalDraft)).assertEqual('committed');
      expect(files.readText(temporary)).assertEqual('interrupted draft');
      const restarted = new EditorWorkspaceStore('/private', 60000, files, now);
      expect(restarted.load().snapshot.tabs[0].text).assertEqual('committed');
      expect(restarted.scheduleSave(workspace('after restart'))).assertTrue();
      expect(restarted.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files, now).load().snapshot.tabs[0].text)
        .assertEqual('after restart');
    });

    it('doesNotWriteWhenExistingGenerationsCannotBeInspected', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const now = (): number => 1800000000000;
      seedWorkspace(files, workspace('committed'), now);
      const manifest = files.readText('/private/manifest.json');
      const draft = draftPath(files, 0);
      const fresh = new EditorWorkspaceStore('/private', 60000, files, now);
      fresh.load();
      fresh.scheduleSave(workspace('replacement'));
      const operations = files.operations.length;
      files.failList = true;

      expect(fresh.flush()).assertFalse();

      expect(files.operations.length).assertEqual(operations);
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.readText(draft)).assertEqual('committed');
    });

    it('preservesCommittedDraftsAndRejectsAutosaveAfterAReadFailure', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const writer = new EditorWorkspaceStore('/private', 60000, files);
      writer.load();
      writer.scheduleSave(workspace('recoverable draft'));
      expect(writer.flush()).assertTrue();
      const manifest = files.readText('/private/manifest.json');
      const draft = files.list('/private').filter((name: string): boolean => name.endsWith('.sql'))[0];
      const operations = files.operations.length;
      files.failReadTarget = '/private/' + draft;

      const reader = new EditorWorkspaceStore('/private', 60000, files);
      const recovered = reader.load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(reader.scheduleSave(recovered.snapshot)).assertFalse();
      const saved = reader.flush();

      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.readText('/private/' + draft)).assertEqual('recoverable draft');
      expect(files.operations.length).assertEqual(operations);
      expect(saved).assertFalse();
    });

    it('recoversOtherValidTabsWithoutReplacingAPartlyInvalidManifest', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      store.load();
      const original = workspace('invalid tab metadata');
      const healthy = workspace('healthy draft').tabs[0];
      healthy.id = 'healthy';
      original.tabs.push(healthy);
      store.scheduleSave(original);
      expect(store.flush()).assertTrue();
      const manifest = files.readText('/private/manifest.json')
        .replace('"documentVersion":1', '"documentVersion":-1');
      files.seed('/private/manifest.json', manifest);
      const operations = files.operations.length;

      const recovered = store.load();

      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(1);
      expect(recovered.snapshot.tabs[0].id).assertEqual('healthy');
      expect(recovered.snapshot.tabs[0].text).assertEqual('healthy draft');
      expect(recovered.snapshot.activeTabId).assertEqual('healthy');
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.list('/private').filter((name: string): boolean => name.endsWith('.sql')).length)
        .assertEqual(2);
      expect(files.operations.length).assertEqual(operations);
    });

    it('requiresSuccessfulLoadBeforeAdmittingWritesAndDistinguishesAnEmptySavedWorkspace', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      const empty = new EditorWorkspaceSnapshot();
      expect(store.scheduleSave(empty)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.operations.length).assertEqual(0);
      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
      expect(store.scheduleSave(empty)).assertTrue();
      expect(store.flush()).assertTrue();

      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(recovered.snapshot.tabs.length).assertEqual(0);
      expect(recovered.snapshot.activeTabId).assertEqual('');
    });

    it('retriesWithoutSavingAPartialSnapshotOrReplacingCurrentEdits', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      const manifest = files.readText('/private/manifest.json');
      const operations = files.operations.length;
      files.failReadTarget = draftPath(files, 0);
      const reader = new EditorWorkspaceStore('/private', 60000, files);
      const partial = reader.load();
      expect(partial.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(partial.snapshot.tabs.length).assertEqual(1);
      expect(partial.snapshot.activeTabId).assertEqual('healthy');
      const model = new WorkspaceViewModel(partial.snapshot);
      model.updateDocument('healthy', 'edited healthy draft', 2, true, 0, 0, 0, 0);
      const scratch = workspace('new local draft').tabs[0];
      scratch.id = 'scratch';
      model.openTab(scratch);
      expect(reader.scheduleSave(model.snapshot())).assertFalse();
      expect(reader.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.operations.length).assertEqual(operations);

      const retried = reader.load();
      expect(retried.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      model.mergeRecovered(retried.snapshot);
      expect(model.activeTab()!.id).assertEqual('scratch');
      expect(model.tabById('tab')!.text).assertEqual('first draft');
      expect(model.tabById('healthy')!.text).assertEqual('edited healthy draft');
      expect(model.tabById('scratch')!.text).assertEqual('new local draft');
      expect(reader.flush()).assertTrue();
      expect(files.operations.length).assertEqual(operations);

      expect(reader.scheduleSave(model.snapshot())).assertTrue();
      expect(reader.flush()).assertTrue();
      const restored = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(restored.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(encodeEditorWorkspace(restored.snapshot)).assertEqual(encodeEditorWorkspace(model.snapshot()));
    });

    it('neverReplaysAPendingSaveAfterFailedRecoveryAndSuccessfulRetry', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = seedWorkspace(files, workspace('committed'));
      const manifest = files.readText('/private/manifest.json');
      const operations = files.operations.length;
      expect(store.scheduleSave(workspace('queued before recovery'))).assertTrue();
      files.failReadTarget = '/private/manifest.json';

      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(store.flush()).assertFalse();
      const retried = store.load();
      expect(retried.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(retried.snapshot.tabs[0].text).assertEqual('committed');
      expect(store.flush()).assertTrue();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.operations.length).assertEqual(operations);
    });

    it('doesNotReloadOrReopenAClosedDraftOnOrdinaryReappearance', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      const model = new WorkspaceViewModel();
      const recovery = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      recovery.appear();
      recovery.closeTab('tab', true,
        (paused: boolean): EditorTab => createRecoveryScratchTab('unused', 'profile', ''));
      expect(recovery.scheduleSave()).assertTrue();
      files.failRenameTarget = '/manifest.json';
      expect(recovery.flush()).assertFalse();
      const readCount = files.reads.length;

      recovery.appear();

      expect(model.tabs().length).assertEqual(1);
      expect(model.tabById('tab')).assertEqual(null);
      expect(model.activeTab()!.id).assertEqual('healthy');
      expect(files.reads.length).assertEqual(readCount);
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(recovery.flush()).assertTrue();
      const persisted = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(persisted.snapshot.tabs.length).assertEqual(1);
      expect(persisted.snapshot.tabs[0].id).assertEqual('healthy');
    });

    it('keepsTheLiveModelAuthoritativeWhenTheWorkspaceRemounts', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      const model = new WorkspaceViewModel();
      const first = new WorkspaceDraftRecovery(model, new EditorWorkspaceStore('/private', 60000, files));
      first.appear();
      first.closeTab('tab', true,
        (paused: boolean): EditorTab => createRecoveryScratchTab('unused', 'profile', ''));
      expect(first.scheduleSave()).assertTrue();
      files.failRenameTarget = '/manifest.json';
      expect(first.flush()).assertFalse();
      model.updateDocument('healthy', 'current live edits', 2, true, 0, 0, 0, 0);
      const remounted = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));

      remounted.appear();

      expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(model.tabs().length).assertEqual(1);
      expect(model.tabById('tab')).assertEqual(null);
      expect(model.activeTab()!.text).assertEqual('current live edits');
      expect(remounted.flush()).assertTrue();
      const persisted = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(persisted.snapshot.tabs.length).assertEqual(1);
      expect(persisted.snapshot.tabs[0].text).assertEqual('current live edits');
    });

    it('keepsRecoveryPausedAcrossRemountUntilAnExplicitRetryMergesUnreadTabs', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      const manifest = files.readText('/private/manifest.json');
      files.failReadTarget = draftPath(files, 0);
      const operations = files.operations.length;
      const model = new WorkspaceViewModel();
      const first = new WorkspaceDraftRecovery(model, new EditorWorkspaceStore('/private', 60000, files));
      first.appear();
      model.updateDocument('healthy', 'current live edits', 2, true, 0, 0, 0, 0);
      model.setSessionState('healthy', WorkspaceSessionState.Ready, 'live-session', true, false, true);
      const remounted = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));

      remounted.appear();

      expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
      expect(model.tabs().length).assertEqual(1);
      expect(remounted.scheduleSave()).assertFalse();
      expect(remounted.flush()).assertFalse();
      expect(files.operations.length).assertEqual(operations);
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      remounted.retry();
      expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(model.tabs().length).assertEqual(2);
      expect(model.tabById('tab')!.text).assertEqual('first draft');
      expect(model.tabById('healthy')!.text).assertEqual('current live edits');
      expect(model.runtime('healthy').sessionId).assertEqual('live-session');
      expect(model.runtime('healthy').inTransaction).assertTrue();
      expect(model.runtime('tab').sessionState).assertEqual(WorkspaceSessionState.Offline);
      expect(encodeEditorWorkspace(model.snapshot()).includes('draftRecoveryPending')).assertFalse();
    });

    it('keepsAConfirmedCloseClosedAcrossRecoveryRetryAndPersistence', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      files.failReadTarget = draftPath(files, 0);
      const model = new WorkspaceViewModel();
      const recovery = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      recovery.appear();
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
      const local = workspace('new local work').tabs[0];
      local.id = 'local';
      model.openTab(local);
      recovery.closeTab('healthy', true,
        (paused: boolean): EditorTab => createRecoveryScratchTab('unused', 'profile', ''));
      expect(recovery.scheduleSave()).assertFalse();
      expect(recovery.flush()).assertFalse();

      files.failReadTarget = draftPath(files, 1);
      recovery.retry();
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
      expect(model.tabById('healthy')).assertEqual(null);
      expect(model.retainedCloseCount).assertEqual(1);
      recovery.retry();

      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(model.tabs().length).assertEqual(2);
      expect(model.tabById('healthy')).assertEqual(null);
      expect(model.tabById('tab')!.text).assertEqual('first draft');
      expect(model.tabById('local')!.text).assertEqual('new local work');
      expect(model.retainedCloseCount).assertEqual(1);
      expect(recovery.scheduleSave()).assertTrue();
      files.failRenameTarget = '/manifest.json';
      expect(recovery.flush()).assertFalse();
      expect(model.retainedCloseCount).assertEqual(1);
      expect(recovery.flush()).assertTrue();
      expect(model.retainedCloseCount).assertEqual(0);
      const persisted = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(persisted.snapshot.tabs.length).assertEqual(2);
      expect(new WorkspaceViewModel(persisted.snapshot).tabById('healthy')).assertEqual(null);
    });

    it('boundsCloseBookkeepingAcrossOrdinaryPersistedOpenCloseCycles', 0, () => {
      for (const persist of [false, true]) {
        const files = new MemoryPrivateFileSystem();
        seedWorkspace(files, workspace('anchor'));
        const model = new WorkspaceViewModel();
        const recovery = new WorkspaceDraftRecovery(model,
          new EditorWorkspaceStore('/private', 60000, files));
        recovery.appear();
        for (let index = 0; index < 250; index++) {
          const ephemeral = workspace('temporary').tabs[0];
          ephemeral.id = 'temporary-' + index;
          model.openTab(ephemeral);
          expect(recovery.scheduleSave()).assertTrue();
          if (persist) expect(recovery.flush()).assertTrue();
          recovery.closeTab(ephemeral.id, true,
            (paused: boolean): EditorTab => createRecoveryScratchTab('unused', 'profile', ''));
          expect(recovery.scheduleSave()).assertTrue();
          if (persist) expect(recovery.flush()).assertTrue();
        }
        expect(model.tabs().length).assertEqual(1);
        expect(model.retainedCloseCount).assertEqual(0);
        expect(recovery.flush()).assertTrue();
      }
    });

    it('keepsCloseIntentThroughAReadFailedRemountUntilItsRemovalIsDurable', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, twoTabWorkspace());
      const model = new WorkspaceViewModel();
      const first = new WorkspaceDraftRecovery(model, new EditorWorkspaceStore('/private', 60000, files));
      first.appear();
      first.closeTab('tab', true,
        (paused: boolean): EditorTab => createRecoveryScratchTab('unused', 'profile', ''));
      expect(first.scheduleSave()).assertTrue();
      files.failRenameTarget = '/manifest.json';
      expect(first.flush()).assertFalse();
      expect(model.retainedCloseCount).assertEqual(1);
      files.failReadTarget = '/private/manifest.json';
      const remounted = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      remounted.appear();
      expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
      expect(model.retainedCloseCount).assertEqual(1);

      remounted.retry();

      expect(remounted.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(model.tabById('tab')).assertEqual(null);
      expect(model.retainedCloseCount).assertEqual(1);
      expect(remounted.scheduleSave()).assertTrue();
      files.failRenameTarget = '/manifest.json';
      expect(remounted.flush()).assertFalse();
      expect(model.retainedCloseCount).assertEqual(1);
      expect(remounted.flush()).assertTrue();
      expect(model.retainedCloseCount).assertEqual(0);
      expect(new EditorWorkspaceStore('/private', 60000, files).load().snapshot.tabs.length).assertEqual(1);
    });

    it('recoversAFullWorkspaceAfterClosingTheOnlyScratchWithoutCreatingAnother', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const original = new EditorWorkspaceSnapshot();
      for (let index = 0; index < 100; index++) {
        const tab = workspace('saved draft ' + index).tabs[0];
        tab.id = 'tab-' + index;
        original.tabs.push(tab);
      }
      original.activeTabId = 'tab-42';
      seedWorkspace(files, original);
      const manifest = files.readText('/private/manifest.json');
      files.failReadTarget = '/private/manifest.json';
      const model = new WorkspaceViewModel();
      const recovery = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      recovery.appear();
      const scratch = createRecoveryScratchTab('initial', 'profile', '');
      model.openTab(scratch);
      model.updateDocument(scratch.id, 'unsaved scratch', 1, true, 0, 0, 0, 0);
      recovery.retry();
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.WorkspaceLimit);
      expect(model.tabs().length).assertEqual(1);
      expect(model.activeTab()!.text).assertEqual('unsaved scratch');
      expect(recovery.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      let fallbackCount = 0;

      const active = recovery.closeTab(scratch.id, true, (paused: boolean): EditorTab => {
        fallbackCount++;
        return createRecoveryScratchTab('replacement', 'profile', '');
      });

      expect(model.tabs().length).assertEqual(100);
      expect(fallbackCount).assertEqual(0);
      expect(active.id).assertEqual('tab-42');
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.Ready);
      expect(encodeEditorWorkspace(model.snapshot())).assertEqual(encodeEditorWorkspace(original));
      expect(recovery.scheduleSave()).assertTrue();
      expect(recovery.flush()).assertTrue();
      const persisted = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(encodeEditorWorkspace(persisted.snapshot)).assertEqual(encodeEditorWorkspace(original));
    });

    it('doesNotDiscardAnEditedScratchWithoutCloseConfirmation', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, workspace('saved'));
      files.failReadTarget = '/private/manifest.json';
      const operations = files.operations.length;
      const model = new WorkspaceViewModel();
      const recovery = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      recovery.appear();
      const scratch = createRecoveryScratchTab('edited', 'profile', '');
      model.openTab(scratch);
      model.updateDocument(scratch.id, 'unsaved work', 1, true, 0, 0, 0, 0);
      const readCount = files.reads.length;
      let rejected = false;
      try {
        recovery.closeTab(scratch.id, false,
          (paused: boolean): EditorTab => createRecoveryScratchTab('replacement', 'profile', ''));
      } catch (error) {
        rejected = true;
      }
      expect(rejected).assertTrue();
      expect(model.activeTab()!.id).assertEqual(scratch.id);
      expect(model.activeTab()!.text).assertEqual('unsaved work');
      expect(files.reads.length).assertEqual(readCount);
      expect(files.operations.length).assertEqual(operations);
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
    });

    it('keepsSavesBlockedWhenRecoveryAfterTheLastCloseStillFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      seedWorkspace(files, workspace('saved'));
      const manifest = files.readText('/private/manifest.json');
      const operations = files.operations.length;
      files.failReadTarget = '/private/manifest.json';
      const model = new WorkspaceViewModel();
      const recovery = new WorkspaceDraftRecovery(model,
        new EditorWorkspaceStore('/private', 60000, files));
      recovery.appear();
      const scratch = createRecoveryScratchTab('initial', 'profile', '');
      model.openTab(scratch);
      files.failReadTarget = '/private/manifest.json';
      let fallbackPaused = false;

      const active = recovery.closeTab(scratch.id, true, (paused: boolean): EditorTab => {
        fallbackPaused = paused;
        return createRecoveryScratchTab('replacement', 'profile', '');
      });

      expect(fallbackPaused).assertTrue();
      expect(active.id).assertEqual('recovery-replacement');
      expect(recovery.status).assertEqual(WorkspaceDraftRecoveryStatus.RecoveryRequired);
      expect(recovery.scheduleSave()).assertFalse();
      expect(recovery.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.operations.length).assertEqual(operations);
    });

    it('preservesNewFallbackEditsAndAnUnreadableDefaultTabAfterRetryAndSave', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const original = workspace('previously saved SQL');
      original.tabs[0].id = 'query-profile';
      original.activeTabId = 'query-profile';
      seedWorkspace(files, original);
      const manifest = files.readText('/private/manifest.json');
      files.failReadTarget = '/private/manifest.json';
      const reader = new EditorWorkspaceStore('/private', 60000, files);
      const failed = reader.load();
      expect(failed.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(failed.snapshot.tabs.length).assertEqual(0);
      const model = new WorkspaceViewModel(failed.snapshot);
      const scratch = createRecoveryScratchTab('unique-recovery', 'profile', '');
      model.openTab(scratch);
      model.updateDocument(scratch.id, 'new fallback edits', 1, true, 0, 0, 0, 0);
      expect(reader.scheduleSave(model.snapshot())).assertFalse();
      expect(reader.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);

      const retried = reader.load();
      expect(retried.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      model.mergeRecovered(retried.snapshot);
      expect(reader.scheduleSave(model.snapshot())).assertTrue();
      expect(reader.flush()).assertTrue();

      const persisted = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(persisted.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(persisted.snapshot.tabs.length).assertEqual(2);
      const restored = new WorkspaceViewModel(persisted.snapshot);
      expect(restored.activeTab()!.id).assertEqual(scratch.id);
      expect(restored.tabById(scratch.id)!.text).assertEqual('new fallback edits');
      expect(restored.tabById('query-profile')!.text).assertEqual('previously saved SQL');
    });

    it('preservesDraftFilesAcrossMalformedAndUnsupportedManifests', 0, () => {
      const invalidManifests: string[] = [
        '{',
        'null',
        '{"version":99,"activeTabId":"","tabs":[]}',
        '{"version":2,"activeTabId":"","tabs":null}'
      ];
      for (const invalid of invalidManifests) {
        const files = new MemoryPrivateFileSystem();
        const store = seedWorkspace(files, workspace('recoverable'));
        const manifest = files.readText('/private/manifest.json');
        const draft = draftPath(files, 0);
        files.seed('/private/manifest.json', invalid);
        const operations = files.operations.length;

        expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(store.scheduleSave(workspace('replacement'))).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/manifest.json')).assertEqual(invalid);
        expect(files.readText(draft)).assertEqual('recoverable');
        expect(files.operations.length).assertEqual(operations);

        files.seed('/private/manifest.json', manifest);
        const retried = store.load();
        expect(retried.state).assertEqual(EditorWorkspaceLoadState.Loaded);
        expect(retried.snapshot.tabs[0].text).assertEqual('recoverable');
      }
    });

    it('doesNotTreatExistenceOrStatFailuresAsAnAbsentWorkspace', 0, () => {
      for (const operation of ['exists', 'stat', 'read']) {
        const files = new MemoryPrivateFileSystem();
        const store = seedWorkspace(files, workspace('recoverable'));
        const manifest = files.readText('/private/manifest.json');
        const operations = files.operations.length;
        if (operation === 'exists') files.failExistsTarget = '/private/manifest.json';
        if (operation === 'stat') files.failStatTarget = '/private/manifest.json';
        if (operation === 'read') files.failReadTarget = '/private/manifest.json';

        expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(store.scheduleSave(new EditorWorkspaceSnapshot())).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.operations.length).assertEqual(operations);
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Loaded);
      }
    });

    it('doesNotTreatMissingManifestWithRecoveryFilesAsFirstRun', 0, () => {
      for (const name of ['draft-1-1-0.sql', 'draft-1-1-0.sql.tmp', 'manifest.json.tmp']) {
        const files = new MemoryPrivateFileSystem();
        files.directories.add('/private');
        files.seed('/private/' + name, 'recoverable');
        const store = new EditorWorkspaceStore('/private', 60000, files);
        expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(store.scheduleSave(workspace('replacement'))).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/' + name)).assertEqual('recoverable');
        expect(files.operations.length).assertEqual(0);
      }
      const files = new MemoryPrivateFileSystem();
      files.directories.add('/private');
      files.failList = true;
      const store = new EditorWorkspaceStore('/private', 60000, files);
      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(store.flush()).assertFalse();
      expect(files.operations.length).assertEqual(0);
      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
    });

    it('recoversValidTabsAroundMissingUnreadableOrOversizedDrafts', 0, () => {
      for (const failure of ['missing', 'stat', 'read', 'size']) {
        const files = new MemoryPrivateFileSystem();
        const store = seedWorkspace(files, twoTabWorkspace());
        const failedDraft = draftPath(files, 0);
        const text = files.readText(failedDraft);
        const manifest = files.readText('/private/manifest.json');
        if (failure === 'missing') files.files.delete(failedDraft);
        if (failure === 'stat') files.failStatTarget = failedDraft;
        if (failure === 'read') files.failReadTarget = failedDraft;
        if (failure === 'size') files.sizes.set(failedDraft, 16 * 1024 * 1024 + 1);
        const operations = files.operations.length;

        const recovered = store.load();
        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(recovered.snapshot.tabs.length).assertEqual(1);
        expect(recovered.snapshot.tabs[0].id).assertEqual('healthy');
        expect(recovered.snapshot.tabs[0].text).assertEqual('healthy draft');
        expect(store.scheduleSave(recovered.snapshot)).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(files.operations.length).assertEqual(operations);

        files.seed(failedDraft, text);
        files.sizes.delete(failedDraft);
        expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Loaded);
      }
    });

    it('keepsValidDraftsWhenActiveTabOrIndividualManifestEntriesAreInvalid', 0, () => {
      const invalidEntries: string[] = [
        'null',
        storedTab('bad', '../outside.sql'),
        storedTab('healthy', 'draft-1-1-1.sql'),
        storedTab('duplicate-file', 'draft-1-1-0.sql')
      ];
      for (const invalid of invalidEntries) {
        const files = new MemoryPrivateFileSystem();
        files.seed('/private/draft-1-1-0.sql', 'healthy draft');
        files.seed('/private/draft-1-1-1.sql', 'other draft');
        const manifest = '{"version":2,"activeTabId":"missing","tabs":[' +
          storedTab('healthy', 'draft-1-1-0.sql') + ',' + invalid + ']}';
        files.seed('/private/manifest.json', manifest);
        const store = new EditorWorkspaceStore('/private', 60000, files);

        const recovered = store.load();
        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(recovered.snapshot.tabs.length).assertEqual(1);
        expect(recovered.snapshot.activeTabId).assertEqual('healthy');
        expect(recovered.snapshot.tabs[0].text).assertEqual('healthy draft');
        expect(store.scheduleSave(recovered.snapshot)).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(files.reads.includes('/private/../outside.sql')).assertFalse();
        expect(files.operations.length).assertEqual(0);
      }
    });

    it('doesNotLetAnInvalidEntryHideAValidEntryForTheSameDraftFile', 0, () => {
      const files = new MemoryPrivateFileSystem();
      files.seed('/private/draft-1-1-0.sql', 'recoverable');
      const invalid = storedTab('invalid', 'draft-1-1-0.sql')
        .replace('"documentVersion":1', '"documentVersion":-1');
      const valid = storedTab('valid', 'draft-1-1-0.sql');
      const manifest = '{"version":2,"activeTabId":"valid","tabs":[' + invalid + ',' + valid + ']}';
      files.seed('/private/manifest.json', manifest);
      const store = new EditorWorkspaceStore('/private', 60000, files);

      const recovered = store.load();

      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(1);
      expect(recovered.snapshot.tabs[0].id).assertEqual('valid');
      expect(recovered.snapshot.tabs[0].text).assertEqual('recoverable');
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.readText('/private/manifest.json')).assertEqual(manifest);
      expect(files.operations.length).assertEqual(0);
    });

    it('recoversAValidAliasAfterRepeatedInvalidMetadataWithoutRereadingTheDraft', 0, () => {
      for (const invalidField of ['version', 'selection']) {
        const files = new MemoryPrivateFileSystem();
        files.seed('/private/draft-1-1-0.sql', 'a'.repeat(4 * 1024 * 1024));
        const tabs: string[] = [];
        for (let index = 0; index < 20; index++) {
          const entry = storedTab('invalid-' + index, 'draft-1-1-0.sql');
          tabs.push(invalidField === 'version' ?
            entry.replace('"documentVersion":1', '"documentVersion":-1') :
            entry.replace('"selectionHead":0', '"selectionHead":4194305'));
        }
        tabs.push(storedTab('valid', 'draft-1-1-0.sql'));
        const manifest = '{"version":2,"activeTabId":"valid","tabs":[' + tabs.join(',') + ']}';
        files.seed('/private/manifest.json', manifest);
        const store = new EditorWorkspaceStore('/private', 60000, files);

        const recovered = store.load();

        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(recovered.snapshot.tabs.length).assertEqual(1);
        expect(recovered.snapshot.tabs[0].id).assertEqual('valid');
        expect(files.stats.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(1);
        expect(files.reads.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(1);
        expect(store.scheduleSave(recovered.snapshot)).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(files.operations.length).assertEqual(0);
      }
    });

    it('rejectsInvalidMetadataBeforeAnyDraftIo', 0, () => {
      const files = new MemoryPrivateFileSystem();
      files.seed('/private/draft-1-1-0.sql', 'recoverable');
      files.seed('/private/manifest.json', '{"version":2,"activeTabId":"invalid","tabs":[' +
        storedTab('invalid', 'draft-1-1-0.sql').replace('"documentVersion":1', '"documentVersion":-1') + ']}');
      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(files.stats.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(0);
      expect(files.reads.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(0);
      expect(files.operations.length).assertEqual(0);
    });

    it('rejectsAcceptedDuplicateIdsBeforeTheyCanConsumeTheReadBudget', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const large = 'a'.repeat(4 * 1024 * 1024);
      const tabs: string[] = [storedTab('same', 'draft-1-1-0.sql')];
      files.seed('/private/draft-1-1-0.sql', 'first');
      for (let index = 1; index <= 16; index++) {
        const draft = 'draft-1-1-' + index + '.sql';
        files.seed('/private/' + draft, large);
        tabs.push(storedTab('same', draft));
      }
      files.seed('/private/draft-1-1-17.sql', large);
      tabs.push(storedTab('unique', 'draft-1-1-17.sql'));
      files.seed('/private/manifest.json',
        '{"version":2,"activeTabId":"unique","tabs":[' + tabs.join(',') + ']}');
      const store = new EditorWorkspaceStore('/private', 60000, files);

      const recovered = store.load();

      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(2);
      expect(recovered.snapshot.activeTabId).assertEqual('unique');
      expect(recovered.snapshot.tabs[1].text.length).assertEqual(4 * 1024 * 1024);
      expect(files.stats.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(2);
      expect(files.reads.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(2);
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.files.size).assertEqual(19);
      expect(files.operations.length).assertEqual(0);
    });

    it('capsRecoveryAtOneHundredTabsWithoutDeletingTheUnloadedDraft', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const tabs: string[] = [];
      for (let index = 0; index < 101; index++) {
        const draft = 'draft-1-1-' + index + '.sql';
        files.seed('/private/' + draft, 'draft ' + index);
        tabs.push(storedTab('tab-' + index, draft));
      }
      files.seed('/private/manifest.json',
        '{"version":2,"activeTabId":"tab-0","tabs":[' + tabs.join(',') + ']}');
      const store = new EditorWorkspaceStore('/private', 60000, files);

      const recovered = store.load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(100);
      expect(files.reads.includes('/private/draft-1-1-100.sql')).assertFalse();
      expect(decodeEditorWorkspace(encodeEditorWorkspace(recovered.snapshot)).tabs.length).assertEqual(100);
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.files.size).assertEqual(102);
      expect(files.operations.length).assertEqual(0);
    });

    it('recoversValidDraftsAfterOneHundredInvalidManifestEntries', 0, () => {
      for (const failure of ['malformed', 'missing']) {
        const files = new MemoryPrivateFileSystem();
        files.seed('/private/draft-1-1-0.sql', 'recoverable');
        const tabs: string[] = [];
        for (let index = 0; index < 100; index++) {
          tabs.push(failure === 'malformed' ? 'null' :
            storedTab('missing-' + index, 'draft-1-1-' + (index + 1) + '.sql'));
        }
        tabs.push(storedTab('valid', 'draft-1-1-0.sql'));
        const manifest = '{"version":2,"activeTabId":"valid","tabs":[' + tabs.join(',') + ']}';
        files.seed('/private/manifest.json', manifest);
        const store = new EditorWorkspaceStore('/private', 60000, files);

        const recovered = store.load();

        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
        expect(recovered.snapshot.tabs.length).assertEqual(1);
        expect(recovered.snapshot.tabs[0].id).assertEqual('valid');
        expect(recovered.snapshot.tabs[0].text).assertEqual('recoverable');
        expect(store.scheduleSave(recovered.snapshot)).assertFalse();
        expect(store.flush()).assertFalse();
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(files.operations.length).assertEqual(0);
      }
    });

    it('boundsCumulativeReadsOfInvalidDraftsAndStillLoadsASmallLaterDraft', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const tabs: string[] = [];
      const oversized = 'a'.repeat(4 * 1024 * 1024 + 1);
      for (let index = 0; index < 100; index++) {
        const draft = 'draft-1-1-' + index + '.sql';
        files.seed('/private/' + draft, index < 99 ? oversized : 'recoverable');
        tabs.push(storedTab('tab-' + index, draft));
      }
      files.seed('/private/manifest.json',
        '{"version":2,"activeTabId":"tab-99","tabs":[' + tabs.join(',') + ']}');
      const store = new EditorWorkspaceStore('/private', 60000, files);

      const recovered = store.load();

      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(1);
      expect(recovered.snapshot.tabs[0].text).assertEqual('recoverable');
      expect(files.reads.filter((path: string): boolean => path.endsWith('.sql')).length).assertEqual(16);
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.files.size).assertEqual(101);
      expect(files.operations.length).assertEqual(0);
    });

    it('boundsRecoveredTextWithoutDiscardingLaterSmallValidDrafts', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const tabs: string[] = [];
      for (let index = 0; index < 5; index++) {
        const draft = 'draft-1-1-' + index + '.sql';
        files.seed('/private/' + draft, index < 4 ? 'a'.repeat(4 * 1024 * 1024) : 'small draft');
        tabs.push(storedTab('tab-' + index, draft));
      }
      files.seed('/private/manifest.json',
        '{"version":2,"activeTabId":"tab-4","tabs":[' + tabs.join(',') + ']}');
      const store = new EditorWorkspaceStore('/private', 60000, files);

      const recovered = store.load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(recovered.snapshot.tabs.length).assertEqual(4);
      expect(recovered.snapshot.activeTabId).assertEqual('tab-4');
      expect(recovered.snapshot.tabs[3].text).assertEqual('small draft');
      expect(decodeEditorWorkspace(encodeEditorWorkspace(recovered.snapshot)).tabs.length).assertEqual(4);
      expect(store.scheduleSave(recovered.snapshot)).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.files.size).assertEqual(6);
      expect(files.operations.length).assertEqual(0);
    });

    it('rejectsOversizedManifestBeforeReadingIt', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = seedWorkspace(files, workspace('recoverable'));
      files.sizes.set('/private/manifest.json', 1024 * 1024 + 1);
      files.reads = [];
      const operations = files.operations.length;

      expect(store.load().state).assertEqual(EditorWorkspaceLoadState.RecoveryRequired);
      expect(files.reads.length).assertEqual(0);
      expect(store.scheduleSave(workspace('replacement'))).assertFalse();
      expect(store.flush()).assertFalse();
      expect(files.operations.length).assertEqual(operations);
    });

    it('rejectsOversizedManifestBytesBeforeWritingAnyDraftGeneration', 0, () => {
      for (const encoding of ['ascii', 'utf8']) {
        const files = new MemoryPrivateFileSystem();
        const store = seedWorkspace(files, workspace('committed'));
        const manifest = files.readText('/private/manifest.json');
        const draft = draftPath(files, 0);
        const operations = files.operations.length;
        const candidate = new EditorWorkspaceSnapshot();
        candidate.activeTabId = 'tab-0';
        const count = encoding === 'ascii' ? 100 : 80;
        for (let index = 0; index < count; index++) {
          const tab = workspace('candidate').tabs[0];
          tab.id = 'tab-' + index;
          tab.schema = encoding === 'ascii' ? 's'.repeat(4096) : '\u754c'.repeat(2048);
          tab.documentUri = 'u'.repeat(encoding === 'ascii' ? 8192 : 7000);
          candidate.tabs.push(tab);
        }
        if (encoding === 'utf8') {
          expect(encodeEditorWorkspace(candidate).length < 1024 * 1024).assertTrue();
        }

        expect(store.scheduleSave(candidate)).assertTrue();
        expect(store.flush()).assertFalse();

        expect(files.operations.length).assertEqual(operations);
        expect(files.readText('/private/manifest.json')).assertEqual(manifest);
        expect(files.readText(draft)).assertEqual('committed');
        const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
        expect(recovered.state).assertEqual(EditorWorkspaceLoadState.Loaded);
        expect(recovered.snapshot.tabs[0].text).assertEqual('committed');
      }
    });

    it('acceptsTheManifestByteBoundaryAndRejectsOneAdditionalByte', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const candidate = new EditorWorkspaceSnapshot();
      candidate.activeTabId = 'tab-0';
      for (let index = 0; index < 100; index++) {
        const tab = workspace('draft').tabs[0];
        tab.id = 'tab-' + index;
        tab.documentUri = 'u'.repeat(7000);
        candidate.tabs.push(tab);
      }
      const store = seedWorkspace(files, candidate, (): number => 1800000000000);
      let padding = 1024 * 1024 - files.readText('/private/manifest.json').length;
      for (const tab of candidate.tabs) {
        const count = Math.min(4095, padding);
        tab.schema = 's'.repeat(count);
        padding -= count;
      }
      expect(padding).assertEqual(0);
      expect(store.scheduleSave(candidate)).assertTrue();
      expect(store.flush()).assertTrue();
      const boundary = files.readText('/private/manifest.json');
      expect(boundary.length).assertEqual(1024 * 1024);
      expect(new EditorWorkspaceStore('/private', 60000, files).load().state)
        .assertEqual(EditorWorkspaceLoadState.Loaded);
      const operations = files.operations.length;
      candidate.tabs[0].schema += 's';

      expect(store.scheduleSave(candidate)).assertTrue();
      expect(store.flush()).assertFalse();

      expect(files.readText('/private/manifest.json')).assertEqual(boundary);
      expect(files.operations.length).assertEqual(operations);
    });

    it('migratesAStoredVersionOneWorkspaceWithZeroScroll', 0, () => {
      const files = new MemoryPrivateFileSystem();
      files.seed('/private/draft-1-1-0.sql', 'legacy');
      files.seed('/private/manifest.json', '{"version":1,"activeTabId":"tab","tabs":[{' +
        '"id":"tab","title":"Legacy","draftFile":"draft-1-1-0.sql",' +
        '"documentVersion":3,"dirty":true,"profileId":"profile","schema":"",' +
        '"documentUri":"","selectionAnchor":1,"selectionHead":2}]}');

      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.state).assertEqual(EditorWorkspaceLoadState.Loaded);
      expect(recovered.snapshot.version).assertEqual(2);
      expect(recovered.snapshot.tabs.length).assertEqual(1);
      expect(recovered.snapshot.tabs[0].text).assertEqual('legacy');
      expect(recovered.snapshot.tabs[0].scrollLeft).assertEqual(0);
      expect(recovered.snapshot.tabs[0].scrollTop).assertEqual(0);
    });

    it('removesPartialTemporaryFilesWhenDurableWriteFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      store.load();
      files.failWriteTarget = '/manifest.json.tmp';
      store.scheduleSave(workspace('partial'));

      expect(store.flush()).assertFalse();
      expect(files.exists('/private/manifest.json.tmp')).assertFalse();
      expect(store.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().snapshot.tabs[0].text)
        .assertEqual('partial');
    });

    it('persistsHistoryCompactionAndClear', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const broad = historyLimits(10);
      const store = new QueryHistoryStore('/private', broad, files);
      expect(store.append(historyEntry('old', 1), 2)).assertTrue();
      expect(store.append(historyEntry('new', 2), 2)).assertTrue();
      expect(store.updateLimits(historyLimits(1), 2)).assertTrue();

      const recovered = new QueryHistoryStore('/private', historyLimits(1), files).load(2);
      expect(recovered.length).assertEqual(1);
      expect(recovered[0].id).assertEqual('new');
      expect(store.clear()).assertTrue();
      expect(files.exists('/private/history.json')).assertFalse();
      expect(store.all(2).length).assertEqual(0);
    });

    it('surfacesHistoryLoadFailureWithoutOverwritingItOrThrowingFromLaterActions', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const writer = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(writer.append(historyEntry('committed', 1), 2)).assertTrue();
      const committed = files.readText('/private/history.json');
      const reader = new QueryHistoryStore('/private', historyLimits(10), files);
      files.failExistsTarget = '/private/history.json';

      expect(reader.load(2).length).assertEqual(0);
      expect(reader.hasLoadFailure).assertTrue();
      files.failRenameTarget = '/history.json';
      expect(reader.clear()).assertFalse();
      const operations = files.operations.length;
      files.failExistsTarget = '/private/history.json';
      expect(reader.all(2).length).assertEqual(0);
      files.failExistsTarget = '/private/history.json';
      expect(reader.append(historyEntry('not-recorded', 2), 2)).assertFalse();
      files.failExistsTarget = '/private/history.json';
      expect(reader.updateLimits(historyLimits(1), 2)).assertFalse();
      expect(files.readText('/private/history.json')).assertEqual(committed);
      expect(files.operations.length).assertEqual(operations);
      expect(reader.hasLoadFailure).assertTrue();

      const retried = reader.load(2);
      expect(retried.length).assertEqual(1);
      expect(retried[0].id).assertEqual('committed');
      expect(reader.hasLoadFailure).assertFalse();
      expect(reader.append(historyEntry('after-retry', 2), 2)).assertTrue();
      expect(reader.all(2).length).assertEqual(1);
      const recovered = new QueryHistoryStore('/private', historyLimits(10), files).load(2);
      expect(recovered.length).assertEqual(1);
      expect(recovered.map((entry: QueryHistoryEntry): string => entry.id).sort().join(','))
        .assertEqual('after-retry');
    });

    it('retainsCachedHistoryAndBlocksWritesWhenAReadFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(store.append(historyEntry('committed', 1), 2)).assertTrue();
      const committed = files.readText('/private/history.json');
      const operations = files.operations.length;
      files.failReadTarget = '/private/history.json';

      const cached = store.load(2);

      expect(cached.length).assertEqual(1);
      expect(cached[0].id).assertEqual('committed');
      expect(store.hasLoadFailure).assertTrue();
      files.failReadTarget = '/private/history.json';
      expect(store.all(2)[0].id).assertEqual('committed');
      files.failReadTarget = '/private/history.json';
      expect(store.search('SELECT', 2).length).assertEqual(1);
      files.failReadTarget = '/private/history.json';
      expect(store.append(historyEntry('not-recorded', 2), 2)).assertFalse();
      files.failReadTarget = '/private/history.json';
      expect(store.updateLimits(historyLimits(1), 2)).assertFalse();
      expect(store.hasLoadFailure).assertTrue();
      expect(files.readText('/private/history.json')).assertEqual(committed);
      expect(files.operations.length).assertEqual(operations);
      expect(store.load(2)[0].id).assertEqual('committed');
      expect(store.hasLoadFailure).assertFalse();
    });

    it('keepsRequestedRetentionLimitsAcrossFailedLoadAndRetry', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const writer = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(writer.append(historyEntry('old', 1), 2)).assertTrue();
      expect(writer.append(historyEntry('new', 2), 2)).assertTrue();
      const committed = files.readText('/private/history.json');
      const operations = files.operations.length;
      const reader = new QueryHistoryStore('/private', historyLimits(10), files);
      files.failExistsTarget = '/private/history.json';
      reader.load(2);
      files.failExistsTarget = '/private/history.json';
      expect(reader.updateLimits(historyLimits(1), 2)).assertFalse();
      expect(reader.hasLoadFailure).assertTrue();
      expect(files.readText('/private/history.json')).assertEqual(committed);
      expect(files.operations.length).assertEqual(operations);

      const retried = reader.all(2);

      expect(retried.length).assertEqual(1);
      expect(retried[0].id).assertEqual('new');
      expect(reader.hasLoadFailure).assertFalse();
      expect(reader.append(historyEntry('latest', 3), 3)).assertTrue();
      expect(reader.all(3).length).assertEqual(1);
      expect(reader.all(3)[0].id).assertEqual('latest');
      const persisted = new QueryHistoryStore('/private', historyLimits(10), files).load(3);
      expect(persisted.length).assertEqual(1);
      expect(persisted[0].id).assertEqual('latest');
    });

    it('preservesCachedHistoryAfterParseFailureUntilExplicitClearSucceeds', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(store.append(historyEntry('committed', 1), 2)).assertTrue();
      files.seed('/private/history.json', '{');

      expect(store.load(2)[0].id).assertEqual('committed');
      expect(store.hasLoadFailure).assertTrue();
      expect(store.append(historyEntry('not-recorded', 2), 2)).assertFalse();
      expect(store.updateLimits(historyLimits(1), 2)).assertFalse();
      expect(files.readText('/private/history.json')).assertEqual('{');
      files.failRenameTarget = '/history.json';
      expect(store.clear()).assertFalse();
      expect(store.all(2)[0].id).assertEqual('committed');
      expect(store.hasLoadFailure).assertTrue();
      expect(store.clear()).assertTrue();
      expect(store.hasLoadFailure).assertFalse();
      expect(store.all(2).length).assertEqual(0);
      expect(files.exists('/private/history.json')).assertFalse();
    });

    it('keepsCommittedHistoryWhenAtomicRenameFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(store.append(historyEntry('committed', 1), 2)).assertTrue();
      files.failRenameTarget = '/history.json';
      expect(store.append(historyEntry('not-committed', 2), 2)).assertFalse();
      expect(files.exists('/private/history.json.tmp')).assertFalse();

      const recovered = new QueryHistoryStore('/private', historyLimits(10), files).load(2);
      expect(recovered.length).assertEqual(1);
      expect(recovered[0].id).assertEqual('committed');
    });

    it('keepsInMemoryAndCommittedHistoryWhenClearFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new QueryHistoryStore('/private', historyLimits(10), files);
      expect(store.append(historyEntry('committed', 1), 2)).assertTrue();
      files.failRenameTarget = '/history.json';

      expect(store.clear()).assertFalse();
      expect(store.all(2).length).assertEqual(1);
      expect(store.all(2)[0].id).assertEqual('committed');
      const recovered = new QueryHistoryStore('/private', historyLimits(10), files).load(2);
      expect(recovered.length).assertEqual(1);
      expect(recovered[0].id).assertEqual('committed');
    });
  });
}

function workspace(text: string): EditorWorkspaceSnapshot {
  const snapshot = new EditorWorkspaceSnapshot();
  const tab = new EditorTab();
  tab.id = 'tab';
  tab.title = 'Query';
  tab.text = text;
  tab.documentVersion = 1;
  tab.dirty = true;
  tab.profileId = 'profile';
  tab.scrollTop = 240;
  snapshot.activeTabId = tab.id;
  snapshot.tabs.push(tab);
  return snapshot;
}

function twoTabWorkspace(): EditorWorkspaceSnapshot {
  const snapshot = workspace('first draft');
  const healthy = workspace('healthy draft').tabs[0];
  healthy.id = 'healthy';
  snapshot.tabs.push(healthy);
  snapshot.activeTabId = 'healthy';
  return snapshot;
}

function seedWorkspace(files: MemoryPrivateFileSystem,
  snapshot: EditorWorkspaceSnapshot, nowMs: () => number = (): number => Date.now()): EditorWorkspaceStore {
  const store = new EditorWorkspaceStore('/private', 60000, files, nowMs);
  expect(store.load().state).assertEqual(EditorWorkspaceLoadState.Absent);
  expect(store.scheduleSave(snapshot)).assertTrue();
  expect(store.flush()).assertTrue();
  return store;
}

function draftPath(files: MemoryPrivateFileSystem, index: number): string {
  const name = files.list('/private').find((value: string): boolean => value.endsWith('-' + index + '.sql'));
  if (name === undefined) throw new Error('Missing test draft');
  return '/private/' + name;
}

function storedTab(id: string, draftFile: string): string {
  return '{"id":"' + id + '","title":"Query","draftFile":"' + draftFile + '",' +
    '"documentVersion":1,"dirty":true,"profileId":"profile","schema":"",' +
    '"documentUri":"","selectionAnchor":0,"selectionHead":0,"scrollLeft":0,"scrollTop":0}';
}

function historyEntry(id: string, timestampMs: number): QueryHistoryEntry {
  const entry = new QueryHistoryEntry();
  entry.id = id;
  entry.runId = 'run-' + id;
  entry.timestampMs = timestampMs;
  entry.profileId = 'profile';
  entry.profileName = 'Profile';
  entry.sql = 'SELECT ' + timestampMs;
  entry.outcome = QueryHistoryOutcome.Succeeded;
  return entry;
}

function historyLimits(maxEntries: number): QueryHistoryLimits {
  const limits = new QueryHistoryLimits();
  limits.maxAgeMs = 1000;
  limits.maxEntries = maxEntries;
  limits.maxBytes = 1024 * 1024;
  return limits;
}