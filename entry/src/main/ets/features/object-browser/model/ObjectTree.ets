/**
 * Object-browser tree model + builders. The canonical forest of TreeNode lives in
 * the page; the UI renders a flattened TreeRow[] (recomputed on every change). No
 * ArkUI imports here — pure view-model, independently checkable.
 */
import { ConnectionProfile } from '../../connections/model/ConnectionProfile';
import { MetadataObject } from '../../../infrastructure/metadata/MetadataModels';

export enum TreeKind {
  Connection,
  SystemGroup,
  Database,
  ObjectGroup,
  Table,
  View,
  Routine,
  Trigger,
  Event
}

/** The five object-group folders under a database, in display order. */
export const OBJECT_GROUPS: string[] = ['tables', 'views', 'routines', 'triggers', 'events'];

const SYSTEM_SCHEMAS: string[] = ['information_schema', 'mysql', 'performance_schema', 'sys'];

/** Canonical tree node. Mutated in place; the page reflattens to render. */
export class TreeNode {
  key: string = '';
  kind: TreeKind = TreeKind.Connection;
  label: string = '';
  glyph: string = '';
  connId: string = '';
  schema: string = '';
  group: string = '';
  sub: string = '';
  expandable: boolean = false;
  expanded: boolean = false;
  loaded: boolean = false;
  loading: boolean = false;
  stale: boolean = false;
  loadVersion: number = 0;
  metadataLoading: boolean = false;
  connectionVersion: number = 0;
  error: string = '';
  connState: string = 'disconnected';   // meaningful for Connection nodes
  children: TreeNode[] = [];
}

/** Flat render struct — one per visible row. */
export class TreeRow {
  key: string = '';
  depth: number = 0;
  label: string = '';
  glyph: string = '';
  kind: TreeKind = TreeKind.Connection;
  connId: string = '';
  schema: string = '';
  group: string = '';
  sub: string = '';
  connState: string = '';
  expandable: boolean = false;
  expanded: boolean = false;
  loading: boolean = false;
  stale: boolean = false;
  isPlaceholder: boolean = false;
  isError: boolean = false;
  message: string = '';
}

function groupLabel(group: string): string {
  if (group === 'tables') {
    return 'Tables';
  }
  if (group === 'views') {
    return 'Views';
  }
  if (group === 'routines') {
    return 'Routines';
  }
  if (group === 'triggers') {
    return 'Triggers';
  }
  if (group === 'events') {
    return 'Events';
  }
  return group;
}

function groupGlyph(group: string): string {
  if (group === 'tables') {
    return '📋';
  }
  if (group === 'views') {
    return '👁';
  }
  if (group === 'routines') {
    return '⚙';
  }
  if (group === 'triggers') {
    return '⚡';
  }
  if (group === 'events') {
    return '⏰';
  }
  return '📂';
}

function leafKindForGroup(group: string): TreeKind {
  if (group === 'tables') {
    return TreeKind.Table;
  }
  if (group === 'views') {
    return TreeKind.View;
  }
  if (group === 'routines') {
    return TreeKind.Routine;
  }
  if (group === 'triggers') {
    return TreeKind.Trigger;
  }
  if (group === 'events') {
    return TreeKind.Event;
  }
  return TreeKind.Table;
}

function leafGlyph(kind: TreeKind, sub: string): string {
  if (kind === TreeKind.Table) {
    return '▦';
  }
  if (kind === TreeKind.View) {
    return '◳';
  }
  if (kind === TreeKind.Routine) {
    return sub === 'FUNCTION' ? 'ƒ' : '⚙';
  }
  if (kind === TreeKind.Trigger) {
    return '⚡';
  }
  if (kind === TreeKind.Event) {
    return '⏰';
  }
  return '•';
}

function isSystemSchema(name: string): boolean {
  const lower = name.toLowerCase();
  for (const s of SYSTEM_SCHEMAS) {
    if (s === lower) {
      return true;
    }
  }
  return false;
}

/** Root node for a saved connection (starts disconnected, collapsed). */
export function connectionNode(profile: ConnectionProfile): TreeNode {
  const n = new TreeNode();
  n.key = profile.id;
  n.kind = TreeKind.Connection;
  n.label = profile.name;
  n.glyph = profile.glyph.length > 0 ? profile.glyph : '🐬';
  n.connId = profile.id;
  n.expandable = true;
  n.connState = 'disconnected';
  return n;
}

function databaseNode(connId: string, name: string): TreeNode {
  const n = new TreeNode();
  n.key = connId + '::' + name;
  n.kind = TreeKind.Database;
  n.label = name;
  n.glyph = '🗄';
  n.connId = connId;
  n.schema = name;
  n.expandable = true;
  return n;
}

/** Split databases into user schemas + a collapsible "System Databases" folder. */
export function buildDatabaseChildren(connId: string, names: string[]): TreeNode[] {
  const user: TreeNode[] = [];
  const system: TreeNode[] = [];
  for (const name of names) {
    const node = databaseNode(connId, name);
    if (isSystemSchema(name)) {
      system.push(node);
    } else {
      user.push(node);
    }
  }
  const out: TreeNode[] = [];
  for (const u of user) {
    out.push(u);
  }
  if (system.length > 0) {
    const sys = new TreeNode();
    sys.key = connId + '::__system';
    sys.kind = TreeKind.SystemGroup;
    sys.label = 'System Databases';
    sys.glyph = '📁';
    sys.connId = connId;
    sys.expandable = true;
    sys.loaded = true;            // children already known
    sys.children = system;
    out.push(sys);
  }
  return out;
}

/** The five static object-group folders under a database (loaded lazily each). */
export function objectGroupNodes(connId: string, schema: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const g of OBJECT_GROUPS) {
    const n = new TreeNode();
    n.key = connId + '::' + schema + '::' + g;
    n.kind = TreeKind.ObjectGroup;
    n.label = groupLabel(g);
    n.glyph = groupGlyph(g);
    n.connId = connId;
    n.schema = schema;
    n.group = g;
    n.expandable = true;
    out.push(n);
  }
  return out;
}

/** Leaf nodes for one object group's fetched names. */
export function leafNodes(connId: string, schema: string, group: string, rows: MetadataObject[]): TreeNode[] {
  const kind = leafKindForGroup(group);
  const out: TreeNode[] = [];
  for (const r of rows) {
    const n = new TreeNode();
    n.key = connId + '::' + schema + '::' + group + '::' + r.name;
    n.kind = kind;
    n.label = r.name;
    n.sub = r.sub;
    n.glyph = leafGlyph(kind, r.sub);
    n.connId = connId;
    n.schema = schema;
    n.group = group;
    out.push(n);
  }
  return out;
}

/** Find a node anywhere in the forest by its stable key. */
export function findNode(forest: TreeNode[], key: string): TreeNode | null {
  for (const n of forest) {
    const found = findIn(n, key);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

export function markProfileStale(forest: TreeNode[], profileId: string): boolean {
  let changed = false;
  for (const node of forest) {
    if (markStale(node, profileId, '')) changed = true;
  }
  return changed;
}

export function markSchemaStale(forest: TreeNode[], profileId: string, schema: string): boolean {
  let changed = false;
  for (const node of forest) {
    if (markStale(node, profileId, schema)) changed = true;
  }
  return changed;
}

export function beginNodeLoad(node: TreeNode): number {
  node.loadVersion++;
  node.loading = true;
  node.metadataLoading = true;
  node.stale = false;
  return node.loadVersion;
}

export function beginConnectionLoad(node: TreeNode): number {
  node.connectionVersion++;
  node.connState = 'connecting';
  node.loading = true;
  return node.connectionVersion;
}

export function cancelConnectionLoad(node: TreeNode): void {
  node.connectionVersion++;
  node.connState = 'disconnected';
  if (!node.metadataLoading) node.loading = false;
}

export function cancelStaleLoads(forest: TreeNode[], profileId: string, schema: string): boolean {
  let changed = false;
  for (const node of forest) {
    if (cancelStaleLoad(node, profileId, schema)) changed = true;
  }
  return changed;
}

export function isCurrentNodeLoad(forest: TreeNode[], node: TreeNode, loadVersion: number): boolean {
  return node.loading && node.metadataLoading && node.loadVersion === loadVersion &&
    isAttachedNode(forest, node);
}

export function isCurrentConnectionLoad(forest: TreeNode[], node: TreeNode,
  connectionVersion: number): boolean {
  return node.loading && !node.metadataLoading && node.connState === 'connecting' &&
    node.connectionVersion === connectionVersion && isAttachedNode(forest, node);
}

export function isAttachedNode(forest: TreeNode[], node: TreeNode): boolean {
  return findNode(forest, node.key) === node;
}

function cancelStaleLoad(node: TreeNode, profileId: string, schema: string): boolean {
  let changed = false;
  const matches = node.connId === profileId && (schema.length === 0 || node.schema === schema);
  if (matches && ownsRefresh(node) && node.metadataLoading && node.stale) {
    node.loadVersion++;
    node.loading = false;
    node.metadataLoading = false;
    changed = true;
  }
  for (const child of node.children) {
    if (cancelStaleLoad(child, profileId, schema)) changed = true;
  }
  return changed;
}

function markStale(node: TreeNode, profileId: string, schema: string): boolean {
  let changed = false;
  const matches = node.connId === profileId && (schema.length === 0 || node.schema === schema);
  if (matches && ownsRefresh(node) && (node.loaded || node.metadataLoading) && !node.stale) {
    node.stale = true;
    changed = true;
  }
  for (const child of node.children) {
    if (markStale(child, profileId, schema)) changed = true;
  }
  return changed;
}

function ownsRefresh(node: TreeNode): boolean {
  return node.kind === TreeKind.Connection || node.kind === TreeKind.Database ||
    node.kind === TreeKind.ObjectGroup;
}

function findIn(node: TreeNode, key: string): TreeNode | null {
  if (node.key === key) {
    return node;
  }
  for (const c of node.children) {
    const f = findIn(c, key);
    if (f !== null) {
      return f;
    }
  }
  return null;
}

/** Pre-order walk into expanded nodes → the visible render rows. */
export function flatten(forest: TreeNode[]): TreeRow[] {
  const out: TreeRow[] = [];
  for (const n of forest) {
    appendNode(n, 0, out);
  }
  return out;
}

function appendNode(node: TreeNode, depth: number, out: TreeRow[]): void {
  const row = new TreeRow();
  row.key = node.key;
  row.depth = depth;
  row.label = node.label;
  row.glyph = node.glyph;
  row.kind = node.kind;
  row.connId = node.connId;
  row.schema = node.schema;
  row.group = node.group;
  row.sub = node.sub;
  row.connState = node.connState;
  row.expandable = node.expandable;
  row.expanded = node.expanded;
  row.loading = node.loading;
  row.stale = node.stale;
  out.push(row);

  if (!node.expanded) {
    return;
  }

  if (node.error.length > 0) {
    pushPlaceholder(out, node.key + '::__error', depth + 1, node.error, true);
  } else if (node.loading && node.children.length === 0) {
    pushPlaceholder(out, node.key + '::__loading', depth + 1, 'Loading…', false);
  } else if (node.loaded && node.children.length === 0) {
    pushPlaceholder(out, node.key + '::__empty', depth + 1, '(empty)', false);
  } else {
    for (const c of node.children) {
      appendNode(c, depth + 1, out);
    }
  }
}

function pushPlaceholder(out: TreeRow[], key: string, depth: number, message: string, isError: boolean): void {
  const row = new TreeRow();
  row.key = key;
  row.depth = depth;
  row.isPlaceholder = true;
  row.isError = isError;
  row.message = message;
  out.push(row);
}
