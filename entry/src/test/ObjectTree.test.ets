import { describe, it, expect } from '@ohos/hypium';
import { flatten, markProfileStale, markSchemaStale, TreeKind, TreeNode } from
  '../main/ets/features/object-browser/model/ObjectTree';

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
      loading.loading = true;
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