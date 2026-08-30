import { describe, expect, it } from '@ohos/hypium';
import { navigatorShownAfterResize, navigatorUsesDrawer, queryEditorMenuEnabled,
  shellPageForConnection, shellRefreshEnabled, ShellPage } from
  '../../main/ets/app/shell/NavigatorLayout';
import { TreeKind, TreeNode } from '../../main/ets/features/object-browser/model/ObjectTree';

export default function navigatorLayoutTest() {
  describe('NavigatorLayout', () => {
    it('usesDrawerForPortraitAndNarrowShellsWithoutGuessingBeforeMeasurement', 0, () => {
      expect(navigatorUsesDrawer(0, 0)).assertFalse();
      expect(navigatorUsesDrawer(1200, 700)).assertFalse();
      expect(navigatorUsesDrawer(1200, 1400)).assertTrue();
      expect(navigatorUsesDrawer(970, 600)).assertTrue();
      expect(navigatorUsesDrawer(971, 600)).assertFalse();
    });

    it('closesOnEnteringDrawerAndReopensOnReturningToEmbedded', 0, () => {
      expect(navigatorShownAfterResize(true, false, true)).assertFalse();
      expect(navigatorShownAfterResize(false, true, false)).assertTrue();
      expect(navigatorShownAfterResize(false, true, true)).assertFalse();
      expect(navigatorShownAfterResize(true, false, false)).assertTrue();
    });

    it('opensConnectedProfilesInTheirRetainedWorkspace', 0, () => {
      expect(shellPageForConnection(true)).assertEqual(ShellPage.Workspace);
      expect(shellPageForConnection(false)).assertEqual(ShellPage.Detail);
    });

    it('enablesQueryEditorOnlyForAnIdleConnectedProfile', 0, () => {
      expect(queryEditorMenuEnabled('profile', true, false)).assertTrue();
      expect(queryEditorMenuEnabled('', true, false)).assertFalse();
      expect(queryEditorMenuEnabled('profile', false, false)).assertFalse();
      expect(queryEditorMenuEnabled('profile', true, true)).assertFalse();
    });

    it('enablesRefreshOnlyForMetricsOrARefreshableNavigatorTarget', 0, () => {
      expect(shellRefreshEnabled(ShellPage.Home, null, false)).assertFalse();
      expect(shellRefreshEnabled(ShellPage.Home, connectionNode('connected'), false)).assertFalse();
      expect(shellRefreshEnabled(ShellPage.ServerMetrics, null, false)).assertTrue();
      expect(shellRefreshEnabled(ShellPage.Detail, connectionNode('connected'), false)).assertTrue();
      expect(shellRefreshEnabled(ShellPage.Detail, connectionNode('disconnected'), false)).assertFalse();
      expect(shellRefreshEnabled(ShellPage.Workspace, node(TreeKind.SystemGroup), false)).assertFalse();
      expect(shellRefreshEnabled(ShellPage.Workspace, node(TreeKind.Database), false)).assertTrue();
      expect(shellRefreshEnabled(ShellPage.ServerMetrics, null, true)).assertFalse();
      expect(shellRefreshEnabled(ShellPage.Detail, connectionNode('connected'), true)).assertFalse();
    });
  });
}

function connectionNode(state: string): TreeNode {
  const value = node(TreeKind.Connection);
  value.connState = state;
  return value;
}

function node(kind: TreeKind): TreeNode {
  const value = new TreeNode();
  value.kind = kind;
  return value;
}
