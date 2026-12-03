import { describe, it, expect } from '@ohos/hypium';
import { MetadataColumn, MetadataForeignKey, MetadataForeignKeyColumn, MetadataIndex, MetadataIndexColumn,
  MetadataObject } from '../../main/ets/infrastructure/metadata/MetadataModels';
import { beginConnectionLoad, beginNodeLoad, cancelConnectionLoad, cancelStaleLoads,
  buildDatabaseChildren, columnNodes, flatten, foreignKeyNodes, indexNodes, isAttachedNode, isCurrentConnectionLoad,
  isCurrentConnectionVersion, isCurrentNodeLoad, leafNodes, markProfileStale, markSchemaStale, markTableStale,
  objectGroupNodes, tableDetailGroupNodeKey, tableDetailGroupNodes, TreeKind, TreeNode } from
  '../../main/ets/features/object-browser/model/ObjectTree';

export default function objectTreeTest() {
  describe('ObjectTree', () => {
    it('marksOnlyLoadedNodesInOneSchemaStaleWithoutCollapsingThem', 0, () => {
      const root = node('profile', TreeKind.Connection, 'profile', '', true);
      const sales = node('sales', TreeKind.Database, 'profile', 'sales', true);
      const tables = node('tables', TreeKind.ObjectGroup, 'profile', 'sales', true);
      const analytics = node('analytics', TreeKind.Database, 'profile', 'analytics', true);
      sales.children = [tables];
      root.children = [sales, analytics];

      expect(markSchemaStale([root], 'profile', 'sales')).assertTrue();

      expect(root.stale).assertFalse();
      expect(sales.stale).assertTrue();
      expect(tables.stale).assertTrue();
      expect(analytics.stale).assertFalse();
      expect(sales.expanded).assertTrue();
      expect(sales.children.length).assertEqual(1);
      expect(flatten([root])[1].stale).assertTrue();
    });

    it('marksTheLoadedProfileSubtreeStaleAndIgnoresOtherProfiles', 0, () => {
      const first = node('first', TreeKind.Connection, 'first', '', true);
      const unloaded = node('unloaded', TreeKind.Database, 'first', 'later', false);
      const loading = node('loading', TreeKind.ObjectGroup, 'first', 'sales', false);
      beginNodeLoad(loading);
      const system = node('system', TreeKind.SystemGroup, 'first', '', true);
      const systemDatabase = node('mysql', TreeKind.Database, 'first', 'mysql', true);
      system.children = [systemDatabase];
      first.children = [unloaded, loading, system];
      const second = node('second', TreeKind.Connection, 'second', '', true);

      expect(markProfileStale([first, second], 'first')).assertTrue();

      expect(first.stale).assertTrue();
      expect(unloaded.stale).assertFalse();
      expect(loading.stale).assertTrue();
      expect(system.stale).assertFalse();
      expect(systemDatabase.stale).assertTrue();
      expect(second.stale).assertFalse();
    });

    it('supersedesInvalidatedAndDetachedNodeLoads', 0, () => {
      const root = node('profile', TreeKind.Connection, 'profile', '', false);
      const forest = [root];
      const firstLoad = beginNodeLoad(root);
      expect(isCurrentNodeLoad(forest, root, firstLoad)).assertTrue();

      markProfileStale(forest, 'profile');
      expect(cancelStaleLoads(forest, 'profile', '')).assertTrue();
      expect(root.loading).assertFalse();
      expect(isCurrentNodeLoad(forest, root, firstLoad)).assertFalse();

      const nextLoad = beginNodeLoad(root);
      expect(root.stale).assertFalse();
      expect(isCurrentNodeLoad(forest, root, nextLoad)).assertTrue();
      const replacement = node('profile', TreeKind.Connection, 'profile', '', false);
      expect(isCurrentNodeLoad([replacement], root, nextLoad)).assertFalse();
      expect(isCurrentNodeLoad([], root, nextLoad)).assertFalse();
      expect(isAttachedNode([replacement], root)).assertFalse();
    });

    it('doesNotCancelConnectionAuthenticationAsMetadata', 0, () => {
      const root = node('profile', TreeKind.Connection, 'profile', '', false);
      const connectionVersion = beginConnectionLoad(root);

      markProfileStale([root], 'profile');
      expect(cancelStaleLoads([root], 'profile', '')).assertFalse();
      expect(root.loading).assertTrue();
      expect(root.stale).assertFalse();
      expect(isCurrentConnectionLoad([root], root, connectionVersion)).assertTrue();
      cancelConnectionLoad(root);
      expect(root.loading).assertFalse();
      expect(isCurrentConnectionLoad([root], root, connectionVersion)).assertFalse();
    });

    it('invalidatesCapturedConnectionVersionsWhenTeardownCancelsTheirNode', 0, () => {
      const root = node('profile', TreeKind.Connection, 'profile', '', false);
      const capturedVersion = root.connectionVersion;

      expect(isCurrentConnectionVersion([root], root, capturedVersion)).assertTrue();
      cancelConnectionLoad(root);

      expect(isCurrentConnectionVersion([root], root, capturedVersion)).assertFalse();
      const replacement = node('profile', TreeKind.Connection, 'profile', '', false);
      expect(isCurrentConnectionVersion([replacement], root, capturedVersion)).assertFalse();
    });

    it('preservesObjectContextInFlattenedRows', 0, () => {
      const leaf = node('orders', TreeKind.Table, 'profile', 'sales', true);
      leaf.group = 'tables';
      leaf.sub = 'BASE TABLE';
      leaf.label = 'orders';

      const row = flatten([leaf])[0];

      expect(row.schema).assertEqual('sales');
      expect(row.group).assertEqual('tables');
      expect(row.sub).assertEqual('BASE TABLE');
    });

    it('makesOnlyTableObjectLeavesExpandable', 0, () => {
      const table = leafNodes('profile', 'sales', 'tables', [metadataObject('orders')])[0];
      const view = leafNodes('profile', 'sales', 'views', [metadataObject('active_orders')])[0];

      expect(table.kind).assertEqual(TreeKind.Table);
      expect(table.expandable).assertTrue();
      expect(table.loaded).assertFalse();
      expect(table.objectName).assertEqual('orders');
      expect(view.kind).assertEqual(TreeKind.View);
      expect(view.expandable).assertFalse();
    });

    it('buildsStableLazyTableDetailGroups', 0, () => {
      const groups = tableDetailGroupNodes('profile', 'sales', 'orders');

      expect(groups.length).assertEqual(3);
      expect(groups[0].kind).assertEqual(TreeKind.TableDetailGroup);
      expect(groups[0].key).assertEqual(
        tableDetailGroupNodeKey('profile', 'sales', 'orders', 'columns'));
      expect(groups[0].label).assertEqual('Columns');
      expect(groups[0].group).assertEqual('columns');
      expect(groups[1].key).assertEqual(
        tableDetailGroupNodeKey('profile', 'sales', 'orders', 'indexes'));
      expect(groups[1].group).assertEqual('indexes');
      expect(groups[2].key).assertEqual(
        tableDetailGroupNodeKey('profile', 'sales', 'orders', 'foreignKeys'));
      expect(groups[2].label).assertEqual('Foreign Keys');
      expect(groups[2].objectName).assertEqual('orders');
      expect(groups[2].expandable).assertTrue();
      expect(groups[2].loaded).assertFalse();
    });

    it('keepsMetadataKeysUniqueWhenNamesContainPathDelimiters', 0, () => {
      const collidingTable = leafNodes('profile', 'sales', 'tables',
        [metadataObject('orders::columns')])[0];
      const columnsGroup = tableDetailGroupNodes('profile', 'sales', 'orders')[0];
      const collidingDatabase = buildDatabaseChildren('profile', ['sales::tables::orders'])[0];
      const ordersTable = leafNodes('profile', 'sales', 'tables', [metadataObject('orders')])[0];

      expect(collidingTable.key === columnsGroup.key).assertFalse();
      expect(collidingDatabase.key === ordersTable.key).assertFalse();
      expect(tableDetailGroupNodes('profile', 'sales', 'orders')[0].key)
        .assertEqual(columnsGroup.key);
    });

    it('preservesCompositeColumnOrderInDetailLabels', 0, () => {
      const column = new MetadataColumn();
      column.name = 'order_no';
      column.nativeTypeName = 'varchar';
      column.ordinal = 2;
      column.nullable = false;
      const firstIndexColumn = new MetadataIndexColumn();
      firstIndexColumn.name = 'tenant_id';
      firstIndexColumn.ordinal = 1;
      const secondIndexColumn = new MetadataIndexColumn();
      secondIndexColumn.name = 'order_no';
      secondIndexColumn.ordinal = 2;
      const index = new MetadataIndex();
      index.name = 'ux_order';
      index.unique = true;
      index.columns = [firstIndexColumn, secondIndexColumn];

      const firstForeignKeyColumn = new MetadataForeignKeyColumn();
      firstForeignKeyColumn.localName = 'tenant_id';
      firstForeignKeyColumn.referencedName = 'tenant_id';
      firstForeignKeyColumn.ordinal = 1;
      const secondForeignKeyColumn = new MetadataForeignKeyColumn();
      secondForeignKeyColumn.localName = 'product_id';
      secondForeignKeyColumn.referencedName = 'id';
      secondForeignKeyColumn.ordinal = 2;
      const foreignKey = new MetadataForeignKey();
      foreignKey.name = 'fk_product';
      foreignKey.referencedSchema = 'catalog';
      foreignKey.referencedTable = 'products';
      foreignKey.columns = [firstForeignKeyColumn, secondForeignKeyColumn];

      const columns = columnNodes('profile', 'sales', 'orders', [column]);
      const indexes = indexNodes('profile', 'sales', 'orders', [index]);
      const foreignKeys = foreignKeyNodes('profile', 'sales', 'orders', [foreignKey]);

      expect(columns[0].label).assertEqual('order_no : varchar · NOT NULL');
      expect(indexes[0].label).assertEqual('ux_order (tenant_id, order_no) · UNIQUE');
      expect(foreignKeys[0].label)
        .assertEqual('fk_product (tenant_id, product_id) → catalog.products (tenant_id, id)');
    });

    it('flattensTableDetailLoadingErrorAndEmptyStates', 0, () => {
      const loading = tableDetailGroupNodes('profile', 'sales', 'orders')[0];
      loading.expanded = true;
      beginNodeLoad(loading);
      expect(flatten([loading])[1].message).assertEqual('Loading…');

      loading.loading = false;
      loading.metadataLoading = false;
      loading.error = 'permission denied';
      expect(flatten([loading])[1].isError).assertTrue();

      loading.error = '';
      loading.loaded = true;
      expect(flatten([loading])[1].message).assertEqual('(empty)');
    });

    it('invalidatesOnlyMatchingTableDetailLoads', 0, () => {
      const orders = node('orders', TreeKind.Table, 'profile', 'sales', true);
      orders.objectName = 'orders';
      const ordersGroup = tableDetailGroupNodes('profile', 'sales', 'orders')[1];
      ordersGroup.expanded = true;
      const loadVersion = beginNodeLoad(ordersGroup);
      orders.children = [ordersGroup];
      const customers = node('customers', TreeKind.Table, 'profile', 'sales', true);
      customers.objectName = 'customers';
      const customerGroup = tableDetailGroupNodes('profile', 'sales', 'customers')[1];
      customerGroup.loaded = true;
      customers.children = [customerGroup];

      expect(markTableStale([orders, customers], 'profile', 'sales', 'orders')).assertTrue();
      expect(cancelStaleLoads([orders, customers], 'profile', 'sales', 'orders')).assertTrue();
      expect(ordersGroup.loading).assertFalse();
      expect(ordersGroup.loadVersion).assertEqual(loadVersion);
      expect(isCurrentNodeLoad([orders, customers], ordersGroup, loadVersion)).assertFalse();
      expect(customerGroup.stale).assertFalse();
    });

    it('groupsPostgresSystemSchemasOmitsUnsupportedEventsAndFormatsZeroColumnIndexes', 0, () => {
      const pgChildren = buildDatabaseChildren(
        'pg', ['public', 'sales', 'sys', 'pg_catalog', 'pg_toast', 'information_schema'], 'postgresql');
      expect(pgChildren.length).assertEqual(4);
      expect(pgChildren[0].label).assertEqual('public');
      expect(pgChildren[1].label).assertEqual('sales');
      expect(pgChildren[2].label).assertEqual('sys');
      expect(pgChildren[3].kind).assertEqual(TreeKind.SystemGroup);
      expect(pgChildren[3].children.length).assertEqual(3);

      const mysqlChildren = buildDatabaseChildren(
        'my', ['pg_sales', 'pg_catalog', 'app', 'mysql', 'information_schema', 'performance_schema', 'sys'], 'mysql');
      expect(mysqlChildren.length).assertEqual(4);
      expect(mysqlChildren[0].label).assertEqual('pg_sales');
      expect(mysqlChildren[1].label).assertEqual('pg_catalog');
      expect(mysqlChildren[2].label).assertEqual('app');
      expect(mysqlChildren[3].kind).assertEqual(TreeKind.SystemGroup);
      expect(mysqlChildren[3].children.length).assertEqual(4);

      const groups = objectGroupNodes('pg', 'public', false);
      expect(groups.length).assertEqual(4);
      expect(groups[0].group).assertEqual('tables');
      expect(groups[1].group).assertEqual('views');
      expect(groups[2].group).assertEqual('routines');
      expect(groups[3].group).assertEqual('triggers');

      const zeroKey = new MetadataIndex();
      zeroKey.name = 'idx_include_only';
      zeroKey.unique = true;
      zeroKey.primary = false;
      zeroKey.columns = [];
      const rendered = indexNodes('pg', 'public', 'orders', [zeroKey]);
      expect(rendered[0].label).assertEqual('idx_include_only · UNIQUE');
    });
  });
}

function node(key: string, kind: TreeKind, connId: string,
  schema: string, loaded: boolean): TreeNode {
  const value = new TreeNode();
  value.key = key;
  value.kind = kind;
  value.connId = connId;
  value.schema = schema;
  value.expandable = true;
  value.expanded = true;
  value.loaded = loaded;
  return value;
}

function metadataObject(name: string): MetadataObject {
  const object = new MetadataObject();
  object.name = name;
  return object;
}