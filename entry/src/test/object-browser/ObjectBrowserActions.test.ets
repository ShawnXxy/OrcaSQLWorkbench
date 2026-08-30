import { describe, it, expect } from '@ohos/hypium';
import { TreeKind, TreeNode, TreeRow } from '../../main/ets/features/object-browser/model/ObjectTree';
import { canDispatchDisconnect, ObjectBrowserAction, objectBrowserActions, objectBrowserQueryStatus } from
  '../../main/ets/features/object-browser/model/ObjectBrowserActions';
import { qualifiedObjectName, selectFirstRowsSql } from
  '../../main/ets/features/sql-editor/services/ObjectBrowserSql';
import { requireSqlDialectProfile } from
  '../../main/ets/features/sql-editor/services/SqlDialectRegistry';

export default function objectBrowserActionsTest() {
  describe('ObjectBrowserActions', () => {
    it('offersOnlySafeActionsForEachNodeKind', 0, () => {
      expect(actionNames(objectBrowserActions(row(TreeKind.Database), true, false)))
        .assertEqual('newQuery,insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Table), true, false)))
        .assertEqual('selectFirstRows,insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.View), false, false)))
        .assertEqual('selectFirstRows,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Routine), true, false)))
        .assertEqual('insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.ObjectGroup), true, false)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.TableDetailGroup), true, false)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Column), true, false))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.Index), true, false))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.ForeignKey), true, false))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.SystemGroup), true, false))).assertEqual('');
    });

    it('offersDisconnectOnlyForConnectedConnectionRows', 0, () => {
      expect(actionNames(objectBrowserActions(connectionRow('connected'), false, true)))
        .assertEqual('disconnect,refresh');
      expect(actionNames(objectBrowserActions(connectionRow('connecting'), false, false)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(connectionRow('disconnected'), false, false)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(connectionRow('error'), false, false)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Database), true, true)))
        .assertEqual('newQuery,insertQualifiedName,copyQualifiedName,refresh');
    });

    it('dispatchesDisconnectOnlyForTheCurrentConnectedProfileNode', 0, () => {
      expect(canDispatchDisconnect(connectionNode('connected'), 'profile')).assertTrue();
      expect(canDispatchDisconnect(connectionNode('disconnected'), 'profile')).assertFalse();
      expect(canDispatchDisconnect(null, 'profile')).assertFalse();
      expect(canDispatchDisconnect(connectionNode('connected'), 'replacement-profile')).assertFalse();
    });

    it('formatsNewQueryStatusWithoutAnEmptySchemaSuffix', 0, () => {
      expect(objectBrowserQueryStatus(false, 'sales')).assertEqual('New query in sales');
      expect(objectBrowserQueryStatus(false, '')).assertEqual('New query');
      expect(objectBrowserQueryStatus(true, '')).assertEqual('Running first 100 rows');
    });

    it('quotesQualifiedNamesAndGeneratesABoundedSelect', 0, () => {
      const table = row(TreeKind.Table);
      table.schema = 'sales`archive';
      table.label = 'order items';
      const dialect = requireSqlDialectProfile('mysql');

      expect(qualifiedObjectName(table, dialect)).assertEqual('`sales``archive`.`order items`');
      expect(selectFirstRowsSql(table, dialect, 100))
        .assertEqual('SELECT *\nFROM `sales``archive`.`order items`\nLIMIT 100;');
      expectRejected((): void => { selectFirstRowsSql(table, dialect, 0); });
      expectRejected((): void => { selectFirstRowsSql(row(TreeKind.Routine), dialect, 100); });
      expectRejected((): void => { qualifiedObjectName(row(TreeKind.Column), dialect); });
    });
  });
}

function row(kind: TreeKind): TreeRow {
  const value = new TreeRow();
  value.kind = kind;
  value.connId = 'profile';
  value.schema = 'sales';
  value.group = kind === TreeKind.View ? 'views' : 'tables';
  value.label = kind === TreeKind.Database ? 'sales' : 'orders';
  return value;
}

function connectionRow(state: string): TreeRow {
  const value = row(TreeKind.Connection);
  value.connState = state;
  return value;
}

function connectionNode(state: string): TreeNode {
  const value = new TreeNode();
  value.kind = TreeKind.Connection;
  value.connId = 'profile';
  value.connState = state;
  return value;
}

function actionNames(actions: ObjectBrowserAction[]): string {
  return actions.join(',');
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}