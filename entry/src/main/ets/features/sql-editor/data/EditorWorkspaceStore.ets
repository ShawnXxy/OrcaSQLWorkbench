import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { decodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot, encodeEditorWorkspace,
  EDITOR_WORKSPACE_VERSION } from '../model/EditorTab';

const MANIFEST_NAME: string = 'manifest.json';
const MAX_MANIFEST_BYTES: number = 1024 * 1024;
const MAX_DRAFT_BYTES: number = 16 * 1024 * 1024;
const DEFAULT_DEBOUNCE_MS: number = 500;

class StoredEditorTab {
  id: string = '';
  title: string = '';
  draftFile: string = '';
  documentVersion: number = 0;
  dirty: boolean = false;
  profileId: string = '';
  schema: string = '';
  documentUri: string = '';
  selectionAnchor: number = 0;
  selectionHead: number = 0;
  scrollLeft: number = 0;
  scrollTop: number = 0;
}

class StoredWorkspaceManifest {
  version: number = EDITOR_WORKSPACE_VERSION;
  activeTabId: string = '';
  tabs: StoredEditorTab[] = [];
}

export class EditorWorkspaceStore {
  private dir: string;
  private manifestPath: string;
  private debounceMs: number;
  private pending: EditorWorkspaceSnapshot | null = null;
  private timerId: number = 0;
  private saveSequence: number = 0;

  constructor(privateDir: string, debounceMs: number = DEFAULT_DEBOUNCE_MS) {
    this.dir = privateDir;
    this.manifestPath = privateDir + '/' + MANIFEST_NAME;
    this.debounceMs = debounceMs;
  }

  load(): EditorWorkspaceSnapshot {
    if (!this.exists(this.manifestPath)) return new EditorWorkspaceSnapshot();
    try {
      if (fileIo.statSync(this.manifestPath).size > MAX_MANIFEST_BYTES) {
        return new EditorWorkspaceSnapshot();
      }
      const raw = JSON.parse(fileIo.readTextSync(this.manifestPath)) as StoredWorkspaceManifest;
      if (raw === null || (raw.version !== 1 && raw.version !== EDITOR_WORKSPACE_VERSION) ||
        typeof raw.activeTabId !== 'string' || !Array.isArray(raw.tabs)) {
        return new EditorWorkspaceSnapshot();
      }
      const snapshot = new EditorWorkspaceSnapshot();
      snapshot.activeTabId = raw.activeTabId;
      const draftFiles = new Set<string>();
      for (const stored of raw.tabs) {
        if (stored === null || typeof stored.draftFile !== 'string' ||
          !/^draft-[0-9]+-[0-9]+-[0-9]+\.sql$/.test(stored.draftFile) ||
          draftFiles.has(stored.draftFile)) {
          return new EditorWorkspaceSnapshot();
        }
        draftFiles.add(stored.draftFile);
        const draftPath = this.dir + '/' + stored.draftFile;
        if (!this.exists(draftPath) || fileIo.statSync(draftPath).size > MAX_DRAFT_BYTES) {
          return new EditorWorkspaceSnapshot();
        }
        const tab = new EditorTab();
        tab.id = stored.id;
        tab.title = stored.title;
        tab.text = fileIo.readTextSync(draftPath);
        tab.documentVersion = stored.documentVersion;
        tab.dirty = stored.dirty;
        tab.profileId = stored.profileId;
        tab.schema = stored.schema;
        tab.documentUri = stored.documentUri;
        tab.selectionAnchor = stored.selectionAnchor;
        tab.selectionHead = stored.selectionHead;
        tab.scrollLeft = raw.version === 1 ? 0 : stored.scrollLeft;
        tab.scrollTop = raw.version === 1 ? 0 : stored.scrollTop;
        snapshot.tabs.push(tab);
      }
      return decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
    } catch (error) {
      return new EditorWorkspaceSnapshot();
    }
  }

  scheduleSave(snapshot: EditorWorkspaceSnapshot): void {
    this.pending = decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
    if (this.timerId !== 0) clearTimeout(this.timerId);
    this.timerId = setTimeout((): void => {
      this.timerId = 0;
      this.flush();
    }, this.debounceMs);
  }

  flush(): boolean {
    if (this.timerId !== 0) {
      clearTimeout(this.timerId);
      this.timerId = 0;
    }
    const snapshot = this.pending;
    if (snapshot === null) return true;
    try {
      this.save(snapshot);
      this.pending = null;
      return true;
    } catch (error) {
      return false;
    }
  }

  private save(snapshot: EditorWorkspaceSnapshot): void {
    this.ensureDir();
    this.saveSequence++;
    const generation = Date.now().toString() + '-' + this.saveSequence;
    const manifest = new StoredWorkspaceManifest();
    manifest.activeTabId = snapshot.activeTabId;
    const retainedFiles = new Set<string>();
    for (let index = 0; index < snapshot.tabs.length; index++) {
      const tab = snapshot.tabs[index];
      const stored = new StoredEditorTab();
      stored.id = tab.id;
      stored.title = tab.title;
      stored.draftFile = 'draft-' + generation + '-' + index + '.sql';
      stored.documentVersion = tab.documentVersion;
      stored.dirty = tab.dirty;
      stored.profileId = tab.profileId;
      stored.schema = tab.schema;
      stored.documentUri = tab.documentUri;
      stored.selectionAnchor = tab.selectionAnchor;
      stored.selectionHead = tab.selectionHead;
      stored.scrollLeft = tab.scrollLeft;
      stored.scrollTop = tab.scrollTop;
      this.writeAtomic(this.dir + '/' + stored.draftFile, tab.text);
      retainedFiles.add(stored.draftFile);
      manifest.tabs.push(stored);
    }
    this.writeAtomic(this.manifestPath, JSON.stringify(manifest));
    this.removeOrphanedDrafts(retainedFiles);
  }

  private writeAtomic(path: string, text: string): void {
    const tempPath = path + '.tmp';
    const file = fileIo.openSync(tempPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = fileIo.writeSync(file.fd, text);
      if (written !== new util.TextEncoder().encodeInto(text).length) {
        throw new Error('Incomplete editor workspace write.');
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    try {
      fileIo.renameSync(tempPath, path);
    } catch (error) {
      this.unlinkQuiet(tempPath);
      throw error as Error;
    }
  }

  private removeOrphanedDrafts(retainedFiles: Set<string>): void {
    const names = fileIo.listFileSync(this.dir);
    for (const name of names) {
      if (/^draft-[0-9]+-[0-9]+-[0-9]+\.sql$/.test(name) && !retainedFiles.has(name)) {
        this.unlinkQuiet(this.dir + '/' + name);
      } else if (name.endsWith('.tmp')) {
        this.unlinkQuiet(this.dir + '/' + name);
      }
    }
  }

  private ensureDir(): void {
    if (!this.exists(this.dir)) fileIo.mkdirSync(this.dir, true);
  }

  private exists(path: string): boolean {
    try {
      return fileIo.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  private unlinkQuiet(path: string): void {
    try {
      if (this.exists(path)) fileIo.unlinkSync(path);
    } catch (error) {
    }
  }
}