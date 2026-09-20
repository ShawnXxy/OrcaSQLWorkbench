import { decodeEditorWorkspace, EditorTab, EditorWorkspaceSnapshot, encodeEditorWorkspace,
  EDITOR_WORKSPACE_VERSION, MAX_EDITOR_TABS, MAX_EDITOR_WORKSPACE_CHARS,
  validateEditorTab, validateEditorTabMetadata } from '../model/EditorTab';
import { utf8Length } from '../model/Utf8Length';
import { HarmonyPrivateFileSystem, PrivateFileSystem } from './PrivateFileSystem';

const MANIFEST_NAME: string = 'manifest.json';
const MAX_MANIFEST_BYTES: number = 1024 * 1024;
const MAX_DRAFT_BYTES: number = 16 * 1024 * 1024;
const MAX_WORKSPACE_READ_BYTES: number = MAX_EDITOR_WORKSPACE_CHARS * 4;
const DEFAULT_DEBOUNCE_MS: number = 500;

export enum EditorWorkspaceLoadState {
  Absent = 'absent',
  Loaded = 'loaded',
  RecoveryRequired = 'recoveryRequired'
}

export class EditorWorkspaceLoadResult {
  state: EditorWorkspaceLoadState = EditorWorkspaceLoadState.RecoveryRequired;
  snapshot: EditorWorkspaceSnapshot = new EditorWorkspaceSnapshot();
}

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
  private writable: boolean = false;
  private sourceTabIds: string[] | null = null;
  private files: PrivateFileSystem;
  private nowMs: () => number;

  constructor(privateDir: string, debounceMs: number = DEFAULT_DEBOUNCE_MS,
    files: PrivateFileSystem = new HarmonyPrivateFileSystem(), nowMs: () => number = (): number => Date.now()) {
    this.dir = privateDir;
    this.manifestPath = privateDir + '/' + MANIFEST_NAME;
    this.debounceMs = debounceMs;
    this.files = files;
    this.nowMs = nowMs;
  }

  load(): EditorWorkspaceLoadResult {
    this.writable = false;
    this.pending = null;
    if (this.timerId !== 0) {
      clearTimeout(this.timerId);
      this.timerId = 0;
    }
    const result = new EditorWorkspaceLoadResult();
    try {
      if (!this.exists(this.manifestPath)) {
        if (this.exists(this.dir) && this.files.list(this.dir).some((name: string): boolean =>
          name === MANIFEST_NAME || name === MANIFEST_NAME + '.tmp' ||
          /^draft-[0-9]+-[0-9]+-[0-9]+\.sql(\.tmp)?$/.test(name))) {
          return result;
        }
        this.sourceTabIds = [];
        result.state = EditorWorkspaceLoadState.Absent;
        this.writable = true;
        return result;
      }
      if (this.files.statSize(this.manifestPath) > MAX_MANIFEST_BYTES) {
        return result;
      }
      const raw = JSON.parse(this.files.readText(this.manifestPath)) as StoredWorkspaceManifest;
      if (raw === null || (raw.version !== 1 && raw.version !== EDITOR_WORKSPACE_VERSION) ||
        !Array.isArray(raw.tabs)) {
        return result;
      }
      const sourceIds = new Set<string>();
      for (const stored of raw.tabs) {
        if (stored !== null && typeof stored.id === 'string') sourceIds.add(stored.id);
      }
      this.sourceTabIds = Array.from(sourceIds);
      const snapshot = result.snapshot;
      let complete = raw.tabs.length <= MAX_EDITOR_TABS;
      let workspaceChars = encodeEditorWorkspace(snapshot).length;
      let draftBytesRead = 0;
      const draftFiles = new Set<string>();
      const tabIds = new Set<string>();
      const draftTexts = new Map<string, string>();
      for (const stored of raw.tabs) {
        if (snapshot.tabs.length >= MAX_EDITOR_TABS) {
          complete = false;
          break;
        }
        try {
          if (stored === null || typeof stored.draftFile !== 'string' ||
            !/^draft-[0-9]+-[0-9]+-[0-9]+\.sql$/.test(stored.draftFile) ||
            draftFiles.has(stored.draftFile) || tabIds.has(stored.id)) {
            complete = false;
            continue;
          }
          const tab = this.tabMetadata(stored, raw.version);
          let text = draftTexts.get(stored.draftFile);
          if (text === undefined) {
            const draftPath = this.dir + '/' + stored.draftFile;
            const draftBytes = this.files.statSize(draftPath);
            if (!Number.isSafeInteger(draftBytes) || draftBytes < 0 || draftBytes > MAX_DRAFT_BYTES ||
              draftBytes > MAX_WORKSPACE_READ_BYTES - draftBytesRead) {
              complete = false;
              continue;
            }
            draftBytesRead += draftBytes;
            text = this.files.readText(draftPath);
            draftTexts.set(stored.draftFile, text);
          }
          tab.text = text;
          validateEditorTab(tab);
          const activeTabId = snapshot.tabs.length === 0 || tab.id === raw.activeTabId ?
            tab.id : snapshot.activeTabId;
          // Bound serialized size without repeatedly encoding all recovered SQL.
          const nextChars = workspaceChars + JSON.stringify(tab).length +
            (snapshot.tabs.length > 0 ? 1 : 0) +
            JSON.stringify(activeTabId).length - JSON.stringify(snapshot.activeTabId).length;
          if (nextChars > MAX_EDITOR_WORKSPACE_CHARS) {
            complete = false;
            continue;
          }
          draftFiles.add(stored.draftFile);
          tabIds.add(tab.id);
          snapshot.tabs.push(tab);
          snapshot.activeTabId = activeTabId;
          workspaceChars = nextChars;
        } catch (error) {
          complete = false;
        }
      }
      if (snapshot.activeTabId !== raw.activeTabId) complete = false;
      if (complete) {
        result.state = EditorWorkspaceLoadState.Loaded;
        this.writable = true;
      }
      return result;
    } catch (error) {
      return result;
    }
  }

  recoverySourceIds(): string[] | null {
    if (this.sourceTabIds === null) return null;
    const ids = new Set<string>(this.sourceTabIds);
    if (this.pending !== null) {
      for (const tab of this.pending.tabs) ids.add(tab.id);
    }
    return Array.from(ids);
  }

  private tabMetadata(stored: StoredEditorTab, sourceVersion: number): EditorTab {
    const tab = new EditorTab();
    tab.id = stored.id;
    tab.title = stored.title;
    tab.documentVersion = stored.documentVersion;
    tab.dirty = stored.dirty;
    tab.profileId = stored.profileId;
    tab.schema = stored.schema;
    tab.documentUri = stored.documentUri;
    tab.selectionAnchor = stored.selectionAnchor;
    tab.selectionHead = stored.selectionHead;
    tab.scrollLeft = sourceVersion === 1 ? 0 : stored.scrollLeft;
    tab.scrollTop = sourceVersion === 1 ? 0 : stored.scrollTop;
    validateEditorTabMetadata(tab);
    return tab;
  }

  scheduleSave(snapshot: EditorWorkspaceSnapshot): boolean {
    if (!this.writable) return false;
    this.pending = decodeEditorWorkspace(encodeEditorWorkspace(snapshot));
    if (this.timerId !== 0) clearTimeout(this.timerId);
    this.timerId = setTimeout((): void => {
      this.timerId = 0;
      this.flush();
    }, this.debounceMs);
    return true;
  }

  flush(): boolean {
    if (this.timerId !== 0) {
      clearTimeout(this.timerId);
      this.timerId = 0;
    }
    if (!this.writable) return false;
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
    const generation = this.nextGeneration();
    const manifest = new StoredWorkspaceManifest();
    manifest.activeTabId = snapshot.activeTabId;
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
      manifest.tabs.push(stored);
    }
    const manifestJson = JSON.stringify(manifest);
    if (utf8Length(manifestJson) > MAX_MANIFEST_BYTES) {
      throw new Error('Editor workspace manifest is too large.');
    }
    this.ensureDir();
    const retainedFiles = new Set<string>();
    for (let index = 0; index < manifest.tabs.length; index++) {
      const stored = manifest.tabs[index];
      this.writeAtomic(this.dir + '/' + stored.draftFile, snapshot.tabs[index].text);
      retainedFiles.add(stored.draftFile);
    }
    this.writeAtomic(this.manifestPath, manifestJson);
    this.sourceTabIds = snapshot.tabs.map((tab: EditorTab): string => tab.id);
    this.removeOrphanedDrafts(retainedFiles);
  }

  private nextGeneration(): string {
    const timestamp = this.nowMs();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw new Error('Invalid draft generation timestamp.');
    }
    const existing = new Set<string>();
    if (this.exists(this.dir)) {
      for (const name of this.files.list(this.dir)) {
        const match = /^draft-([0-9]+)-([0-9]+)-[0-9]+\.sql(\.tmp)?$/.exec(name);
        if (match !== null) existing.add(match[1] + '-' + match[2]);
      }
    }
    let generation = '';
    do {
      this.saveSequence++;
      if (!Number.isSafeInteger(this.saveSequence)) {
        throw new Error('Draft generation sequence is exhausted.');
      }
      generation = timestamp.toString() + '-' + this.saveSequence;
    } while (existing.has(generation));
    return generation;
  }

  private writeAtomic(path: string, text: string): void {
    const tempPath = path + '.tmp';
    try {
      this.files.writeDurable(tempPath, text);
      this.files.rename(tempPath, path);
    } catch (error) {
      this.unlinkQuiet(tempPath);
      throw error as Error;
    }
  }

  private removeOrphanedDrafts(retainedFiles: Set<string>): void {
    const names = this.files.list(this.dir);
    for (const name of names) {
      if (/^draft-[0-9]+-[0-9]+-[0-9]+\.sql$/.test(name) && !retainedFiles.has(name)) {
        this.unlinkQuiet(this.dir + '/' + name);
      } else if (name.endsWith('.tmp')) {
        this.unlinkQuiet(this.dir + '/' + name);
      }
    }
  }

  private ensureDir(): void {
    if (!this.exists(this.dir)) this.files.mkdir(this.dir);
  }

  private exists(path: string): boolean {
    return this.files.exists(path);
  }

  private unlinkQuiet(path: string): void {
    try {
      if (this.exists(path)) this.files.unlink(path);
    } catch (error) {
    }
  }
}