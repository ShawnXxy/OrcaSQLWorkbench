import { describe, it, expect } from '@ohos/hypium';
import { QueryExecutionState } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { queryTabStatusDescription, queryTabStatusMarker, queryTabStatusTone,
  QueryTabStatusTone } from
  '../../../main/ets/features/sql-editor/services/QueryTabStatus';
import { WorkspaceExecutionState } from
  '../../../main/ets/features/sql-editor/services/WorkspaceViewModel';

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
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Interrupted))
        .assertEqual('INT');
      expect(queryTabStatusMarker(WorkspaceExecutionState.Idle, QueryExecutionState.Pending))
        .assertEqual('');
    });

    it('expandsCompactMarkersForAccessibility', 0, () => {
      expect(queryTabStatusDescription('OPEN')).assertEqual('opening session');
      expect(queryTabStatusDescription('RUN')).assertEqual('query running');
      expect(queryTabStatusDescription('STOP')).assertEqual('query cancelling');
      expect(queryTabStatusDescription('OK')).assertEqual('last query succeeded');
      expect(queryTabStatusDescription('ERR')).assertEqual('last query failed');
      expect(queryTabStatusDescription('CXL')).assertEqual('last query cancelled');
      expect(queryTabStatusDescription('TIME')).assertEqual('last query timed out');
      expect(queryTabStatusDescription('?')).assertEqual('last query outcome unknown');
      expect(queryTabStatusDescription('INT')).assertEqual('last script interrupted');
      expect(queryTabStatusDescription('')).assertEqual('');
    });

    it('usesWarningToneForInterruptedRuns', 0, () => {
      expect(queryTabStatusTone('OK')).assertEqual(QueryTabStatusTone.Success);
      expect(queryTabStatusTone('ERR')).assertEqual(QueryTabStatusTone.Error);
      expect(queryTabStatusTone('INT')).assertEqual(QueryTabStatusTone.Warning);
      expect(queryTabStatusTone('RUN')).assertEqual(QueryTabStatusTone.Muted);
    });
  });
}