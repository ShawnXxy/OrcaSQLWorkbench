import { describe, it, expect } from '@ohos/hypium';
import { resultPaneContentMode, ResultPaneContentMode } from
  '../../../main/ets/features/sql-editor/services/ResultPaneContentPolicy';

export default function resultPaneContentPolicyTest() {
  describe('ResultPaneContentPolicy', () => {
    it('givesRetentionPressurePriorityOverEverySelectedPane', 0, () => {
      expect(resultPaneContentMode(true, 'results')).assertEqual(ResultPaneContentMode.Pressure);
      expect(resultPaneContentMode(true, 'messages')).assertEqual(ResultPaneContentMode.Pressure);
      expect(resultPaneContentMode(true, 'history')).assertEqual(ResultPaneContentMode.Pressure);
    });

    it('preservesTheSelectedPaneWithoutRetentionPressure', 0, () => {
      expect(resultPaneContentMode(false, 'results')).assertEqual(ResultPaneContentMode.Results);
      expect(resultPaneContentMode(false, 'messages')).assertEqual(ResultPaneContentMode.Messages);
      expect(resultPaneContentMode(false, 'history')).assertEqual(ResultPaneContentMode.History);
    });
  });
}
