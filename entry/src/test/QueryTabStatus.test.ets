import { describe, it, expect } from '@ohos/hypium';
import { QueryExecutionState } from
  '../main/ets/features/sql-editor/model/QueryExecution';
import { queryTabStatusMarker } from
  '../main/ets/features/sql-editor/services/QueryTabStatus';
import { WorkspaceExecutionState } from
  '../main/ets/features/sql-editor/services/WorkspaceViewModel';

export default function queryTabStatusTest() {
  describe('QueryTabStatus', () => {
    it('projectsRuntimeBeforeLatestTerminalOutcome', 0, () => {
      expect(queryTabStatusMarker(WorkspaceExecutionState.Planning, QueryExecutionState.Failed))
        .assertEqual('OPEN');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Running, QueryExecutionState.Succeeded))
        .assertEqual('RUN');
      expect(queryTabStatusMarker(WorkspaceExecutionState.CancelRequested, QueryExecutionState.Running))
        .assertEqual('STOP');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Succeeded))
        .assertEqual('OK');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Failed))
        .assertEqual('ERR');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Cancelled))
        .assertEqual('CXL');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.TimedOut))
        .assertEqual('TIME');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.UnknownOutcome))
        .assertEqual('?');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Pending))
        .assertEqual('');
    });
  });
}