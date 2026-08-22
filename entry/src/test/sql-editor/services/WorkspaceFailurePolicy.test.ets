import { describe, it, expect } from '@ohos/hypium';
import { EditorFailureKind, editorFailureMessage } from
  '../../../main/ets/features/sql-editor/services/WorkspaceFailurePolicy';

export default function workspaceFailurePolicyTest() {
  describe('WorkspaceFailurePolicy', () => {
    it('usesBoundedNonSensitiveEditorFailureMessages', 0, () => {
      expect(editorFailureMessage(EditorFailureKind.None)).assertEqual('');
      expect(editorFailureMessage(EditorFailureKind.Load)).assertEqual('Editor files could not be loaded.');
      expect(editorFailureMessage(EditorFailureKind.Render)).assertEqual('Editor rendering stopped.');
      expect(editorFailureMessage(EditorFailureKind.Bridge)).assertEqual('Editor communication failed.');
      expect(editorFailureMessage(EditorFailureKind.Unresponsive)).assertEqual('Editor is not responding.');
    });
  });
}