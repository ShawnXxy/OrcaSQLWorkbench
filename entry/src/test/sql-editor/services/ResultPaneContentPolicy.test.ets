import { describe, it, expect } from '@ohos/hypium';
import { QueryExecutionState } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { resultPaneContentMode, ResultPaneContentMode, resultPaneNoResultMessage,
  resultPaneNoResultState } from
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

    it('projectsInterruptedRunsWhenTheLastStatementSucceeded', 0, () => {
      expect(resultPaneNoResultMessage(QueryExecutionState.Interrupted,
        QueryExecutionState.Succeeded, '')).assertEqual(
        'Engine Worker disconnected; remaining statements were not executed');
      expect(resultPaneNoResultState(QueryExecutionState.Interrupted,
        QueryExecutionState.Succeeded)).assertEqual(QueryExecutionState.Interrupted);
    });

    it('preservesStatementFailureDetailsWithinAnInterruptedRun', 0, () => {
      expect(resultPaneNoResultMessage(QueryExecutionState.Interrupted,
        QueryExecutionState.Failed, 'Syntax error')).assertEqual('Syntax error');
      expect(resultPaneNoResultState(QueryExecutionState.Interrupted,
        QueryExecutionState.Failed)).assertEqual(QueryExecutionState.Failed);
    });

    it('preservesTheCauseOfAnUnknownStatementOutcome', 0, () => {
      expect(resultPaneNoResultMessage(QueryExecutionState.UnknownOutcome,
        QueryExecutionState.UnknownOutcome,
        'Statement outcome is unknown. Engine Worker disconnected.')).assertEqual(
        'Statement outcome is unknown. Engine Worker disconnected.');
      expect(resultPaneNoResultMessage(QueryExecutionState.UnknownOutcome,
        QueryExecutionState.UnknownOutcome, '')).assertEqual('Statement outcome is unknown');
    });
  });
}
