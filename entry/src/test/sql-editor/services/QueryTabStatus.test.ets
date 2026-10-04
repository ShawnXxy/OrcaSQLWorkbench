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

    it('mapsEveryStatusMarkerToALocalizableDescription', 0, () => {
      const markers: string[] = ['OPEN', 'RUN', 'STOP', 'OK', 'ERR', 'CXL', 'TIME', '?', 'INT'];
      const descriptions: Resource[] = [
        $r('app.string.query_tab_status_opening'),
        $r('app.string.query_tab_status_running'),
        $r('app.string.query_tab_status_cancelling'),
        $r('app.string.query_tab_status_succeeded'),
        $r('app.string.query_tab_status_failed'),
        $r('app.string.query_tab_status_cancelled'),
        $r('app.string.query_tab_status_timed_out'),
        $r('app.string.query_tab_status_unknown'),
        $r('app.string.query_tab_status_interrupted')
      ];
      for (let index = 0; index < markers.length; index++) {
        expect(JSON.stringify(queryTabStatusDescription(markers[index])))
          .assertEqual(JSON.stringify(descriptions[index]));
      }
    });

    it('omitsDescriptionsForIdleOrUnknownMarkers', 0, () => {
      expect(queryTabStatusDescription('')).assertEqual('');
      expect(queryTabStatusDescription('UNKNOWN')).assertEqual('');
    });

    it('usesWarningToneForInterruptedRuns', 0, () => {
      expect(queryTabStatusTone('OK')).assertEqual(QueryTabStatusTone.Success);
      expect(queryTabStatusTone('ERR')).assertEqual(QueryTabStatusTone.Error);
      expect(queryTabStatusTone('INT')).assertEqual(QueryTabStatusTone.Warning);
      expect(queryTabStatusTone('RUN')).assertEqual(QueryTabStatusTone.Muted);
    });
  });
}