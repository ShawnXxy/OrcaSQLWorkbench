import { appendQueryHistory, compactQueryHistory, decodeQueryHistory, encodeQueryHistory,
  QueryHistoryEntry, QueryHistoryLimits, QueryHistorySnapshot, searchQueryHistory } from
  '../model/QueryHistory';
import { HarmonyPrivateFileSystem, PrivateFileSystem } from './PrivateFileSystem';

const HISTORY_FILE_NAME: string = 'history.json';
const MAX_HISTORY_FILE_BYTES: number = 16 * 1024 * 1024;

export class QueryHistoryStore {
  private dir: string;
  private path: string;
  private limits: QueryHistoryLimits;
  private snapshot: QueryHistorySnapshot = new QueryHistorySnapshot();
  private loaded: boolean = false;
  private loadFailed: boolean = false;
  private files: PrivateFileSystem;

  constructor(privateDir: string, limits: QueryHistoryLimits = new QueryHistoryLimits(),
    files: PrivateFileSystem = new HarmonyPrivateFileSystem()) {
    this.dir = privateDir;
    this.path = privateDir + '/' + HISTORY_FILE_NAME;
    this.limits = limits;
    this.files = files;
  }

  get hasLoadFailure(): boolean {
    return this.loadFailed;
  }

  load(nowMs: number = Date.now()): QueryHistoryEntry[] {
    try {
      if (!this.exists(this.path)) {
        this.snapshot = new QueryHistorySnapshot();
        this.loaded = true;
        this.loadFailed = false;
        return [];
      }
      if (this.files.statSize(this.path) > MAX_HISTORY_FILE_BYTES) {
        throw new Error('Query history file is too large.');
      }
      const decoded = decodeQueryHistory(this.files.readText(this.path));
      const compacted = compactQueryHistory(decoded.entries, this.limits, nowMs);
      this.snapshot = compacted;
      this.loaded = true;
      this.loadFailed = false;
      if (encodeQueryHistory(decoded) !== encodeQueryHistory(compacted)) {
        try {
          this.writeAtomic(compacted);
        } catch (error) {
        }
      }
      return compacted.entries.slice();
    } catch (error) {
      this.loaded = true;
      this.loadFailed = true;
      return this.snapshot.entries.slice();
    }
  }

  append(entry: QueryHistoryEntry, nowMs: number = Date.now()): boolean {
    this.ensureLoaded(nowMs);
    if (this.loadFailed) return false;
    this.snapshot = appendQueryHistory(this.snapshot, entry, this.limits, nowMs);
    try {
      this.writeAtomic(this.snapshot);
      return true;
    } catch (error) {
      return false;
    }
  }

  all(nowMs: number = Date.now()): QueryHistoryEntry[] {
    this.ensureLoaded(nowMs);
    return this.snapshot.entries.slice();
  }

  search(text: string, nowMs: number = Date.now()): QueryHistoryEntry[] {
    return searchQueryHistory(this.all(nowMs), text);
  }

  updateLimits(limits: QueryHistoryLimits, nowMs: number = Date.now()): boolean {
    this.limits = limits;
    this.ensureLoaded(nowMs);
    if (this.loadFailed) return false;
    this.snapshot = compactQueryHistory(this.snapshot.entries, limits, nowMs);
    try {
      this.writeAtomic(this.snapshot);
      return true;
    } catch (error) {
      return false;
    }
  }

  clear(): boolean {
    const empty = new QueryHistorySnapshot();
    try {
      this.writeAtomic(empty);
      try {
        this.files.unlink(this.path);
      } catch (error) {
      }
      this.snapshot = empty;
      this.loaded = true;
      this.loadFailed = false;
      return true;
    } catch (error) {
      return false;
    }
  }

  private ensureLoaded(nowMs: number): void {
    if (!this.loaded || this.loadFailed) this.load(nowMs);
  }

  private writeAtomic(snapshot: QueryHistorySnapshot): void {
    this.ensureDir();
    const json = encodeQueryHistory(snapshot);
    const tempPath = this.path + '.tmp';
    try {
      this.files.writeDurable(tempPath, json);
      this.files.rename(tempPath, this.path);
    } catch (error) {
      this.unlinkQuiet(tempPath);
      throw error as Error;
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