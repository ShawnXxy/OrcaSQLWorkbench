import { describe, expect, it } from '@ohos/hypium';
import { EditorWorkspaceStore } from
  '../../../main/ets/features/sql-editor/data/EditorWorkspaceStore';
import { PrivateFileSystem } from
  '../../../main/ets/features/sql-editor/data/PrivateFileSystem';
import { QueryHistoryStore } from
  '../../../main/ets/features/sql-editor/data/QueryHistoryStore';
import { EditorTab, EditorWorkspaceSnapshot } from
  '../../../main/ets/features/sql-editor/model/EditorTab';
import { QueryHistoryEntry, QueryHistoryLimits, QueryHistoryOutcome } from
  '../../../main/ets/features/sql-editor/model/QueryHistory';

class MemoryPrivateFileSystem implements PrivateFileSystem {
  files: Map<string, string> = new Map<string, string>();
  directories: Set<string> = new Set<string>();
  operations: string[] = [];
  failRenameTarget: string = '';
  failWriteTarget: string = '';

  exists(path: string): boolean {
    return this.files.has(path) || this.directories.has(path);
  }

  statSize(path: string): number {
    return this.readText(path).length;
  }

  readText(path: string): string {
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
      store.scheduleSave(workspace('first'));
      expect(store.flush()).assertTrue();

      const operations = files.operations.join('|');
      const draftWrite = operations.indexOf('write:/private/draft-');
      const manifestWrite = operations.indexOf('write:/private/manifest.json.tmp');
      expect(draftWrite >= 0).assertTrue();
      expect(manifestWrite > draftWrite).assertTrue();

      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.tabs.length).assertEqual(1);
      expect(recovered.tabs[0].text).assertEqual('first');
      expect(recovered.tabs[0].scrollTop).assertEqual(240);
    });

    it('keepsTheOldWorkspaceRecoverableWhenManifestRenameFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      store.scheduleSave(workspace('committed'));
      expect(store.flush()).assertTrue();

      files.failRenameTarget = '/manifest.json';
      store.scheduleSave(workspace('not committed'));
      expect(store.flush()).assertFalse();
      expect(files.exists('/private/manifest.json.tmp')).assertFalse();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().tabs[0].text)
        .assertEqual('committed');

      expect(store.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().tabs[0].text)
        .assertEqual('not committed');
    });

    it('migratesAStoredVersionOneWorkspaceWithZeroScroll', 0, () => {
      const files = new MemoryPrivateFileSystem();
      files.seed('/private/draft-1-1-0.sql', 'legacy');
      files.seed('/private/manifest.json', '{"version":1,"activeTabId":"tab","tabs":[{' +
        '"id":"tab","title":"Legacy","draftFile":"draft-1-1-0.sql",' +
        '"documentVersion":3,"dirty":true,"profileId":"profile","schema":"",' +
        '"documentUri":"","selectionAnchor":1,"selectionHead":2}]}');

      const recovered = new EditorWorkspaceStore('/private', 60000, files).load();
      expect(recovered.version).assertEqual(2);
      expect(recovered.tabs.length).assertEqual(1);
      expect(recovered.tabs[0].text).assertEqual('legacy');
      expect(recovered.tabs[0].scrollLeft).assertEqual(0);
      expect(recovered.tabs[0].scrollTop).assertEqual(0);
    });

    it('removesPartialTemporaryFilesWhenDurableWriteFails', 0, () => {
      const files = new MemoryPrivateFileSystem();
      const store = new EditorWorkspaceStore('/private', 60000, files);
      files.failWriteTarget = '/manifest.json.tmp';
      store.scheduleSave(workspace('partial'));

      expect(store.flush()).assertFalse();
      expect(files.exists('/private/manifest.json.tmp')).assertFalse();
      expect(store.flush()).assertTrue();
      expect(new EditorWorkspaceStore('/private', 60000, files).load().tabs[0].text)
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