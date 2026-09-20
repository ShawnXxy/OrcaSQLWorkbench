export const EDITOR_WORKSPACE_VERSION: number = 2;
export const MAX_EDITOR_SCROLL_OFFSET: number = 1000000000;
export const MAX_EDITOR_TABS: number = 100;
export const MAX_EDITOR_WORKSPACE_CHARS: number = 16 * 1024 * 1024;

const MAX_DOCUMENT_CHARS: number = 4 * 1024 * 1024;
const MAX_ID_CHARS: number = 256;
const MAX_TITLE_CHARS: number = 512;
const MAX_SCHEMA_CHARS: number = 4096;
const MAX_URI_CHARS: number = 8192;

export class EditorTab {
  id: string = '';
  title: string = 'Untitled';
  text: string = '';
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

export class EditorWorkspaceSnapshot {
  version: number = EDITOR_WORKSPACE_VERSION;
  activeTabId: string = '';
  tabs: EditorTab[] = [];
}

export function createRecoveryScratchTab(uniqueId: string, profileId: string, schema: string): EditorTab {
  const tab = new EditorTab();
  // The profile's default tab id may belong to an unreadable saved draft.
  tab.id = 'recovery-' + uniqueId;
  tab.title = 'Recovery scratch';
  tab.dirty = true;
  tab.profileId = profileId;
  tab.schema = schema;
  return tab;
}

interface RawEditorTab {
  id: string;
  title: string;
  text: string;
  documentVersion: number;
  dirty: boolean;
  profileId: string;
  schema: string;
  documentUri: string;
  selectionAnchor: number;
  selectionHead: number;
  scrollLeft?: number;
  scrollTop?: number;
}

interface RawEditorWorkspaceSnapshot {
  version: number;
  activeTabId: string;
  tabs: RawEditorTab[];
}

export function encodeEditorWorkspace(snapshot: EditorWorkspaceSnapshot): string {
  return JSON.stringify(snapshot);
}

export function decodeEditorWorkspace(json: string): EditorWorkspaceSnapshot {
  if (json.length === 0 || json.length > MAX_EDITOR_WORKSPACE_CHARS) {
    throw new Error('Invalid editor workspace size.');
  }
  let raw: RawEditorWorkspaceSnapshot;
  try {
    raw = JSON.parse(json) as RawEditorWorkspaceSnapshot;
  } catch (error) {
    throw new Error('Invalid editor workspace JSON.');
  }
  if (raw === null || (raw.version !== 1 && raw.version !== EDITOR_WORKSPACE_VERSION) ||
    !validText(raw.activeTabId, MAX_ID_CHARS, true) || !Array.isArray(raw.tabs) ||
    raw.tabs.length > MAX_EDITOR_TABS) {
    throw new Error('Invalid editor workspace manifest.');
  }

  const snapshot = new EditorWorkspaceSnapshot();
  snapshot.activeTabId = raw.activeTabId;
  const ids = new Set<string>();
  let totalDocumentChars = 0;
  for (const rawTab of raw.tabs) {
    const tab = decodeTab(rawTab, raw.version);
    if (ids.has(tab.id)) throw new Error('Duplicate editor tab id.');
    ids.add(tab.id);
    totalDocumentChars += tab.text.length;
    if (totalDocumentChars > MAX_EDITOR_WORKSPACE_CHARS) {
      throw new Error('Editor workspace documents are too large.');
    }
    snapshot.tabs.push(tab);
  }
  if ((snapshot.tabs.length === 0 && snapshot.activeTabId.length > 0) ||
    (snapshot.tabs.length > 0 && !ids.has(snapshot.activeTabId))) {
    throw new Error('Invalid active editor tab.');
  }
  return snapshot;
}

function decodeTab(raw: RawEditorTab, sourceVersion: number): EditorTab {
  const scrollLeft = sourceVersion === 1 ? 0 : raw.scrollLeft;
  const scrollTop = sourceVersion === 1 ? 0 : raw.scrollTop;
  if (raw === null || !validText(raw.id, MAX_ID_CHARS) ||
    !validText(raw.title, MAX_TITLE_CHARS) || typeof raw.text !== 'string' ||
    raw.text.length > MAX_DOCUMENT_CHARS || !nonNegativeInteger(raw.documentVersion) ||
    typeof raw.dirty !== 'boolean' || !validText(raw.profileId, MAX_ID_CHARS, true) ||
    !validText(raw.schema, MAX_SCHEMA_CHARS, true) || !validText(raw.documentUri, MAX_URI_CHARS, true) ||
    !nonNegativeInteger(raw.selectionAnchor) || !nonNegativeInteger(raw.selectionHead) ||
    raw.selectionAnchor > raw.text.length || raw.selectionHead > raw.text.length ||
    !isValidEditorScrollOffset(scrollLeft as number) ||
    !isValidEditorScrollOffset(scrollTop as number)) {
    throw new Error('Invalid editor tab.');
  }
  const tab = new EditorTab();
  tab.id = raw.id;
  tab.title = raw.title;
  tab.text = raw.text;
  tab.documentVersion = raw.documentVersion;
  tab.dirty = raw.dirty;
  tab.profileId = raw.profileId;
  tab.schema = raw.schema;
  tab.documentUri = raw.documentUri;
  tab.selectionAnchor = raw.selectionAnchor;
  tab.selectionHead = raw.selectionHead;
  tab.scrollLeft = scrollLeft as number;
  tab.scrollTop = scrollTop as number;
  return tab;
}

export function isValidEditorScrollOffset(value: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= 0 && value <= MAX_EDITOR_SCROLL_OFFSET;
}

function nonNegativeInteger(value: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validText(value: string, maxChars: number, emptyAllowed: boolean = false): boolean {
  return typeof value === 'string' && value.length <= maxChars && (emptyAllowed || value.length > 0);
}