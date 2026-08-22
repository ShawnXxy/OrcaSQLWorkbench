import { describe, it, expect } from '@ohos/hypium';
import { beginConnectionLoad, beginNodeLoad, cancelConnectionLoad, cancelStaleLoads,
  flatten, isAttachedNode, isCurrentConnectionLoad, isCurrentNodeLoad,
  markProfileStale, markSchemaStale, TreeKind, TreeNode } from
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