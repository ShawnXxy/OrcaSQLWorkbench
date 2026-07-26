import { QueryExecutionState } from '../model/QueryExecution';
import { WorkspaceExecutionState } from './WorkspaceViewModel';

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
  return '';
}

export function queryTabStatusDescription(marker: string): string {
  if (marker === 'OPEN') return 'opening session';
  if (marker === 'RUN') return 'query running';
  if (marker === 'STOP') return 'query cancelling';
  if (marker === 'OK') return 'last query succeeded';
  if (marker === 'ERR') return 'last query failed';
  if (marker === 'CXL') return 'last query cancelled';
  if (marker === 'TIME') return 'last query timed out';
  if (marker === '?') return 'last query outcome unknown';
  return '';
}