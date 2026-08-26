import { describe, it, expect } from '@ohos/hypium';
import { TreeKind, TreeRow } from '../../main/ets/features/object-browser/model/ObjectTree';
import { ObjectBrowserAction, objectBrowserActions } from
  '../../main/ets/features/object-browser/model/ObjectBrowserActions';
import { qualifiedObjectName, selectFirstRowsSql } from
  '../../main/ets/features/sql-editor/services/ObjectBrowserSql';
import { requireSqlDialectProfile } from
  '../../main/ets/features/sql-editor/services/SqlDialectRegistry';

export default function objectBrowserActionsTest() {
  describe('ObjectBrowserActions', () => {
    it('offersOnlySafeActionsForEachNodeKind', 0, () => {
      expect(actionNames(objectBrowserActions(row(TreeKind.Database), true)))
        .assertEqual('newQuery,insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Table), true)))
        .assertEqual('selectFirstRows,insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.View), false)))
        .assertEqual('selectFirstRows,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Routine), true)))
        .assertEqual('insertQualifiedName,copyQualifiedName,refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.ObjectGroup), true)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.TableDetailGroup), true)))
        .assertEqual('refresh');
      expect(actionNames(objectBrowserActions(row(TreeKind.Column), true))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.Index), true))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.ForeignKey), true))).assertEqual('');
      expect(actionNames(objectBrowserActions(row(TreeKind.SystemGroup), true))).assertEqual('');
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