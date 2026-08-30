import { TreeKind, TreeNode, TreeRow } from './ObjectTree';

export enum ObjectBrowserAction {
  NewQuery = 'newQuery',
  SelectFirstRows = 'selectFirstRows',
  InsertQualifiedName = 'insertQualifiedName',
  CopyQualifiedName = 'copyQualifiedName',
  Disconnect = 'disconnect',
  Refresh = 'refresh'
}

export function objectBrowserActions(row: TreeRow, canInsert: boolean,
  canDisconnect: boolean): ObjectBrowserAction[] {
  const actions: ObjectBrowserAction[] = [];
  if (row.kind === TreeKind.Connection) {
    if (canDisconnect) actions.push(ObjectBrowserAction.Disconnect);
    actions.push(ObjectBrowserAction.Refresh);
    return actions;
  }

  if (row.kind === TreeKind.SystemGroup) return actions;
  if (row.kind === TreeKind.TableDetailGroup) return [ObjectBrowserAction.Refresh];
  if (row.kind === TreeKind.Column || row.kind === TreeKind.Index || row.kind === TreeKind.ForeignKey) {
    return actions;
  }
  if (row.kind === TreeKind.Database) actions.push(ObjectBrowserAction.NewQuery);
  if (row.kind === TreeKind.Table || row.kind === TreeKind.View) {
    actions.push(ObjectBrowserAction.SelectFirstRows);
  }
  if (row.kind !== TreeKind.ObjectGroup) {
    if (canInsert) actions.push(ObjectBrowserAction.InsertQualifiedName);
    actions.push(ObjectBrowserAction.CopyQualifiedName);
  }
  actions.push(ObjectBrowserAction.Refresh);
  return actions;
}

export function canDispatchDisconnect(node: TreeNode | null, profileId: string): boolean {
  return profileId.length > 0 && node !== null && node.kind === TreeKind.Connection &&
    node.connId === profileId && node.connState === 'connected';
}

export function objectBrowserQueryStatus(execute: boolean, schema: string): string {
  if (execute) return 'Running first 100 rows';
  return schema.length > 0 ? 'New query in ' + schema : 'New query';
}