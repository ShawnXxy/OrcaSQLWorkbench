import { EditorSelection, EditorState, Extension } from '@codemirror/state';

export interface TabSeed {
  id: string;
  text: string;
  documentVersion: number;
  selectionAnchor?: number;
  selectionHead?: number;
}

export interface TabSnapshot {
  text: string;
  documentVersion: number;
  selectionAnchor: number;
  selectionHead: number;
}

interface TabRecord {
  state: EditorState;
  documentVersion: number;
}

export class TabStateStore {
  private readonly tabs = new Map<string, TabRecord>();
  private readonly extensions: Extension[];
  private activeId = '';

  constructor(extensions: Extension[]) {
    this.extensions = extensions;
  }

  get activeTabId(): string { return this.activeId; }
  get size(): number { return this.tabs.size; }

  has(tabId: string): boolean { return this.tabs.has(tabId); }

  activate(seed: TabSeed, currentState?: EditorState): EditorState {
    if (this.activeId.length > 0 && currentState !== undefined) this.save(this.activeId, currentState);
    let record = this.tabs.get(seed.id);
    if (record === undefined) {
      const anchor = clamp(seed.selectionAnchor ?? 0, seed.text.length);
      const head = clamp(seed.selectionHead ?? anchor, seed.text.length);
      record = {
        documentVersion: seed.documentVersion,
        state: EditorState.create({
          doc: seed.text,
          selection: EditorSelection.single(anchor, head),
          extensions: this.extensions
        })
      };
      this.tabs.set(seed.id, record);
    }
    this.activeId = seed.id;
    return record.state;
  }

  save(tabId: string, state: EditorState): void {
    const record = this.require(tabId);
    record.state = state;
  }

  replace(tabId: string, text: string, documentVersion: number): EditorState {
    const current = this.require(tabId);
    if (documentVersion < current.documentVersion) throw new Error('Stale document version');
    current.state = EditorState.create({ doc: text, extensions: this.extensions });
    current.documentVersion = documentVersion;
    return current.state;
  }

  close(tabId: string): string {
    this.tabs.delete(tabId);
    if (this.activeId === tabId) this.activeId = this.tabs.keys().next().value ?? '';
    return this.activeId;
  }

  state(tabId: string): EditorState { return this.require(tabId).state; }
  version(tabId: string): number { return this.require(tabId).documentVersion; }

  snapshot(tabId: string): TabSnapshot {
    const record = this.require(tabId);
    const selection = record.state.selection.main;
    return {
      text: record.state.doc.toString(),
      documentVersion: record.documentVersion,
      selectionAnchor: selection.anchor,
      selectionHead: selection.head
    };
  }

  bumpVersion(tabId: string): number {
    const record = this.require(tabId);
    record.documentVersion += 1;
    return record.documentVersion;
  }

  private require(tabId: string): TabRecord {
    const record = this.tabs.get(tabId);
    if (record === undefined) throw new Error('Unknown tab: ' + tabId);
    return record;
  }
}

function clamp(value: number, max: number): number {
  // CodeMirror positions include both document boundaries: 0 <= position <= length.
  return Math.max(0, Math.min(value, max));
}