import { QueryExecutionState } from '../model/QueryExecution';
import { WorkspaceExecutionState } from './WorkspaceViewModel';

export enum QueryTabStatusTone {
  Success = 'success',
  Error = 'error',
  Warning = 'warning',
  Muted = 'muted'
}

export function queryTabStatusMarker(executionState: WorkspaceExecutionState,
  runState: QueryExecutionState): string {
  if (executionState === WorkspaceExecutionState.Planning) return 'OPEN';
  if (executionState === WorkspaceExecutionState.Running) return 'RUN';
  if (executionState === WorkspaceExecutionState.CancelRequested) return 'STOP';
  if (runState === QueryExecutionState.Succeeded) return 'OK';
  if (runState === QueryExecutionState.Failed) return 'ERR';
  if (runState === QueryExecutionState.Cancelled) return 'CXL';
  if (runState === QueryExecutionState.TimedOut) return 'TIME';
  if (runState === QueryExecutionState.UnknownOutcome) return '?';
  if (runState === QueryExecutionState.Interrupted) return 'INT';
  return '';
}

export function queryTabStatusDescription(marker: string): ResourceStr {
  if (marker === 'OPEN') return $r('app.string.query_tab_status_opening');
  if (marker === 'RUN') return $r('app.string.query_tab_status_running');
  if (marker === 'STOP') return $r('app.string.query_tab_status_cancelling');
  if (marker === 'OK') return $r('app.string.query_tab_status_succeeded');
  if (marker === 'ERR') return $r('app.string.query_tab_status_failed');
  if (marker === 'CXL') return $r('app.string.query_tab_status_cancelled');
  if (marker === 'TIME') return $r('app.string.query_tab_status_timed_out');
  if (marker === '?') return $r('app.string.query_tab_status_unknown');
  if (marker === 'INT') return $r('app.string.query_tab_status_interrupted');
  return '';
}

export function queryTabStatusTone(marker: string): QueryTabStatusTone {
  if (marker === 'OK') return QueryTabStatusTone.Success;
  if (marker === 'ERR') return QueryTabStatusTone.Error;
  if (marker === 'CXL' || marker === 'TIME' || marker === '?' ||
    marker === 'STOP' || marker === 'INT') {
    return QueryTabStatusTone.Warning;
  }
  return QueryTabStatusTone.Muted;
}