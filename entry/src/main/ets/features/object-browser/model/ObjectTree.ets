/**
 * Object-browser tree model + builders. The canonical forest of TreeNode lives in
 * the page; the UI renders a flattened TreeRow[] (recomputed on every change). No
 * ArkUI imports here — pure view-model, independently checkable.
 */
import { ConnectionProfile } from '../../connections/model/ConnectionProfile';
import { MetadataColumn, MetadataForeignKey, MetadataIndex, MetadataObject } from
  '../../../infrastructure/metadata/MetadataModels';

export enum TreeKind {
  Connection,
  SystemGroup,
  Database,
  ObjectGroup,
  Table,
  View,
  Routine,
  Trigger,
  Event,
  TableDetailGroup,
  Column,
  Index,
  ForeignKey
}

/** The five object-group folders under a database, in display order. */
export const OBJECT_GROUPS: string[] = ['tables', 'views', 'routines', 'triggers', 'events'];

const MYSQL_SYSTEM_SCHEMAS: string[] = ['information_schema', 'mysql', 'performance_schema', 'sys'];

/** Canonical tree node. Mutated in place; the page reflattens to render. */
export class TreeNode {
  key: string = '';
  kind: TreeKind = TreeKind.Connection;
  label: string = '';
  glyph: string = '';
  connId: string = '';
  schema: string = '';
  group: string = '';
  objectName: string = '';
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
  objectName: string = '';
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

function isSystemSchema(name: string, driverId: string = 'mysql'): boolean {
  const lower = name.toLowerCase();
  if (driverId === 'postgresql') {
    return lower === 'information_schema' || lower.startsWith('pg_');
  }
  for (const s of MYSQL_SYSTEM_SCHEMAS) {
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
  n.key = treePathKey([connId, 'database', name]);
  n.kind = TreeKind.Database;
  n.label = name;
  n.glyph = '🗄';
  n.connId = connId;
  n.schema = name;
  n.expandable = true;
  return n;
}

/** Split databases into user schemas + a collapsible "System Databases" folder. */
export function buildDatabaseChildren(connId: string, names: string[], driverId: string = 'mysql'): TreeNode[] {
  const user: TreeNode[] = [];
  const system: TreeNode[] = [];
  for (const name of names) {
    const node = databaseNode(connId, name);
    if (isSystemSchema(name, driverId)) {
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
    sys.key = treePathKey([connId, 'systemDatabases']);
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

/** Static object-group folders under a database/schema (loaded lazily each). */
export function objectGroupNodes(connId: string, schema: string, includeEvents: boolean = true): TreeNode[] {
  const out: TreeNode[] = [];
  for (const g of OBJECT_GROUPS) {
    if (g === 'events' && !includeEvents) {
      continue;
    }
    const n = new TreeNode();
    n.key = objectGroupNodeKey(connId, schema, g);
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
    n.key = objectLeafNodeKey(connId, schema, group, r.name);
    n.kind = kind;
    n.label = r.name;
    n.sub = r.sub;
    n.glyph = leafGlyph(kind, r.sub);
    n.connId = connId;
    n.schema = schema;
    n.group = group;
    n.objectName = r.name;
    n.expandable = kind === TreeKind.Table;
    out.push(n);
  }
  return out;
}

export function tableDetailGroupNodes(connId: string, schema: string, objectName: string): TreeNode[] {
  const groups: string[] = ['columns', 'indexes', 'foreignKeys'];
  const out: TreeNode[] = [];
  for (const group of groups) {
    const node = new TreeNode();
    node.key = tableDetailGroupNodeKey(connId, schema, objectName, group);
    node.kind = TreeKind.TableDetailGroup;
    node.label = tableDetailLabel(group);
    node.glyph = tableDetailGlyph(group);
    node.connId = connId;
    node.schema = schema;
    node.group = group;
    node.objectName = objectName;
    node.expandable = true;
    out.push(node);
  }
  return out;
}

export function columnNodes(connId: string, schema: string, objectName: string,
  columns: MetadataColumn[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const column of columns) {
    const node = new TreeNode();
    node.key = tableDetailLeafNodeKey(connId, schema, objectName, 'columns', column.name);
    node.kind = TreeKind.Column;
    node.label = column.name + ' : ' + column.nativeTypeName + (column.nullable ? '' : ' · NOT NULL');
    node.glyph = '▫';
    node.connId = connId;
    node.schema = schema;
    node.group = 'columns';
    node.objectName = objectName;
    node.sub = column.nativeTypeName;
    out.push(node);
  }
  return out;
}

export function indexNodes(connId: string, schema: string, objectName: string,
  indexes: MetadataIndex[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const index of indexes) {
    const node = new TreeNode();
    node.key = tableDetailLeafNodeKey(connId, schema, objectName, 'indexes', index.name);
    node.kind = TreeKind.Index;
    const columnsText = indexColumnNames(index);
    node.label = index.name + (columnsText.length > 0 ? ' (' + columnsText + ')' : '') +
      (index.primary ? '' : (index.unique ? ' · UNIQUE' : ''));
    node.glyph = '⌗';
    node.connId = connId;
    node.schema = schema;
    node.group = 'indexes';
    node.objectName = objectName;
    node.sub = index.primary ? 'PRIMARY' : (index.unique ? 'UNIQUE' : '');
    out.push(node);
  }
  return out;
}

export function foreignKeyNodes(connId: string, schema: string, objectName: string,
  foreignKeys: MetadataForeignKey[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const foreignKey of foreignKeys) {
    const node = new TreeNode();
    node.key = tableDetailLeafNodeKey(connId, schema, objectName, 'foreignKeys', foreignKey.name);
    node.kind = TreeKind.ForeignKey;
    node.label = foreignKey.name + ' (' + foreignKeyLocalNames(foreignKey) + ') → ' +
      foreignKey.referencedSchema + '.' + foreignKey.referencedTable +
      ' (' + foreignKeyReferencedNames(foreignKey) + ')';
    node.glyph = '⇢';
    node.connId = connId;
    node.schema = schema;
    node.group = 'foreignKeys';
    node.objectName = objectName;
    out.push(node);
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

export function markTableStale(forest: TreeNode[], profileId: string, schema: string,
  objectName: string): boolean {
  let changed = false;
  for (const node of forest) {
    if (markTableDetailStale(node, profileId, schema, objectName)) changed = true;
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

export function cancelStaleLoads(forest: TreeNode[], profileId: string, schema: string,
  objectName: string = ''): boolean {
  let changed = false;
  for (const node of forest) {
    if (cancelStaleLoad(node, profileId, schema, objectName)) changed = true;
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
    isCurrentConnectionVersion(forest, node, connectionVersion);
}

export function isCurrentConnectionVersion(forest: TreeNode[], node: TreeNode,
  connectionVersion: number): boolean {
  return node.connectionVersion === connectionVersion && isAttachedNode(forest, node);
}

export function isAttachedNode(forest: TreeNode[], node: TreeNode): boolean {
  return findNode(forest, node.key) === node;
}

function cancelStaleLoad(node: TreeNode, profileId: string, schema: string, objectName: string): boolean {
  let changed = false;
  const matches = node.connId === profileId && (schema.length === 0 || node.schema === schema) &&
    (objectName.length === 0 || node.objectName === objectName);
  if (matches && ownsRefresh(node) && node.metadataLoading && node.stale) {
    node.loading = false;
    node.metadataLoading = false;
    changed = true;
  }
  for (const child of node.children) {
    if (cancelStaleLoad(child, profileId, schema, objectName)) changed = true;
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

function markTableDetailStale(node: TreeNode, profileId: string, schema: string,
  objectName: string): boolean {
  let changed = false;
  const matches = node.connId === profileId && node.schema === schema &&
    node.objectName === objectName && node.kind === TreeKind.TableDetailGroup;
  if (matches && (node.loaded || node.metadataLoading) && !node.stale) {
    node.stale = true;
    changed = true;
  }
  for (const child of node.children) {
    if (markTableDetailStale(child, profileId, schema, objectName)) changed = true;
  }
  return changed;
}

function ownsRefresh(node: TreeNode): boolean {
  return node.kind === TreeKind.Connection || node.kind === TreeKind.Database ||
    node.kind === TreeKind.ObjectGroup || node.kind === TreeKind.TableDetailGroup;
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
  row.objectName = node.objectName;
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
    pushPlaceholder(out, treePathKey([node.key, 'placeholder', 'error']), depth + 1, node.error, true);
  } else if (node.loading && node.children.length === 0) {
    pushPlaceholder(out, treePathKey([node.key, 'placeholder', 'loading']), depth + 1, 'Loading…', false);
  } else if (node.loaded && node.children.length === 0) {
    pushPlaceholder(out, treePathKey([node.key, 'placeholder', 'empty']), depth + 1, '(empty)', false);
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

export function objectGroupNodeKey(connId: string, schema: string, group: string): string {
  return treePathKey([connId, 'schema', schema, 'group', group]);
}

export function tableObjectNodeKey(connId: string, schema: string, objectName: string): string {
  return objectLeafNodeKey(connId, schema, 'tables', objectName);
}

export function tableDetailGroupNodeKey(connId: string, schema: string,
  objectName: string, group: string): string {
  return treePathKey([connId, 'schema', schema, 'group', 'tables', 'object', objectName, 'detail', group]);
}

function objectLeafNodeKey(connId: string, schema: string, group: string, objectName: string): string {
  return treePathKey([connId, 'schema', schema, 'group', group, 'object', objectName]);
}

function tableDetailLeafNodeKey(connId: string, schema: string, objectName: string,
  group: string, name: string): string {
  return treePathKey(
    [connId, 'schema', schema, 'group', 'tables', 'object', objectName, 'detail', group, 'leaf', name]);
}

function treePathKey(segments: string[]): string {
  return 'tree:' + JSON.stringify(segments);
}

function tableDetailLabel(group: string): string {
  if (group === 'columns') return 'Columns';
  if (group === 'indexes') return 'Indexes';
  return 'Foreign Keys';
}

function tableDetailGlyph(group: string): string {
  if (group === 'columns') return '▤';
  if (group === 'indexes') return '⌗';
  return '⇢';
}

function indexColumnNames(index: MetadataIndex): string {
  let names = '';
  for (const column of index.columns) {
    if (names.length > 0) names += ', ';
    names += column.name;
  }
  return names;
}

function foreignKeyLocalNames(foreignKey: MetadataForeignKey): string {
  let names = '';
  for (const column of foreignKey.columns) {
    if (names.length > 0) names += ', ';
    names += column.localName;
  }
  return names;
}

function foreignKeyReferencedNames(foreignKey: MetadataForeignKey): string {
  let names = '';
  for (const column of foreignKey.columns) {
    if (names.length > 0) names += ', ';
    names += column.referencedName;
  }
  return names;
}
