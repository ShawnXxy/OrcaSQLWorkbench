import { fileIo } from '@kit.CoreFileKit';
import { appendQueryHistory, compactQueryHistory, decodeQueryHistory, encodeQueryHistory,
  QueryHistoryEntry, QueryHistoryLimits, QueryHistorySnapshot, searchQueryHistory,
  serializedQueryHistoryBytes } from '../model/QueryHistory';

const HISTORY_FILE_NAME: string = 'history.json';
const MAX_HISTORY_FILE_BYTES: number = 16 * 1024 * 1024;

export class QueryHistoryStore {
  private dir: string;
  private path: string;
  private limits: QueryHistoryLimits;
  private snapshot: QueryHistorySnapshot = new QueryHistorySnapshot();
  private loaded: boolean = false;

  constructor(privateDir: string, limits: QueryHistoryLimits = new QueryHistoryLimits()) {
    this.dir = privateDir;
    this.path = privateDir + '/' + HISTORY_FILE_NAME;
    this.limits = limits;
  }

  load(nowMs: number = Date.now()): QueryHistoryEntry[] {
    if (!this.exists(this.path)) {
      this.snapshot = new QueryHistorySnapshot();
      this.loaded = true;
      return [];
    }
    try {
      if (fileIo.statSync(this.path).size > MAX_HISTORY_FILE_BYTES) {
        throw new Error('Query history file is too large.');
      }
      const decoded = decodeQueryHistory(fileIo.readTextSync(this.path));
      const compacted = compactQueryHistory(decoded.entries, this.limits, nowMs);
      this.snapshot = compacted;
      this.loaded = true;
      if (encodeQueryHistory(decoded) !== encodeQueryHistory(compacted)) {
        try {
          this.writeAtomic(compacted);
        } catch (error) {
        }
      }
      return compacted.entries.slice();
    } catch (error) {
      this.snapshot = new QueryHistorySnapshot();
      this.loaded = true;
      return [];
    }
  }

  append(entry: QueryHistoryEntry, nowMs: number = Date.now()): boolean {
    this.ensureLoaded(nowMs);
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
    this.ensureLoaded(nowMs);
    this.limits = limits;
    this.snapshot = compactQueryHistory(this.snapshot.entries, limits, nowMs);
    try {
      this.writeAtomic(this.snapshot);
      return true;
    } catch (error) {
      return false;
    }
  }

  clear(): boolean {
    this.snapshot = new QueryHistorySnapshot();
    this.loaded = true;
    try {
      this.writeAtomic(this.snapshot);
      try {
        fileIo.unlinkSync(this.path);
      } catch (error) {
      }
      return true;
    } catch (error) {
      return false;
    }
  }

  private ensureLoaded(nowMs: number): void {
    if (!this.loaded) this.load(nowMs);
  }

  private writeAtomic(snapshot: QueryHistorySnapshot): void {
    this.ensureDir();
    const json = encodeQueryHistory(snapshot);
    const tempPath = this.path + '.tmp';
    const file = fileIo.openSync(tempPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = fileIo.writeSync(file.fd, json);
      if (written !== serializedQueryHistoryBytes(snapshot)) {
        throw new Error('Incomplete query history write.');
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    try {
      fileIo.renameSync(tempPath, this.path);
    } catch (error) {
      this.unlinkQuiet(tempPath);
      throw error as Error;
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