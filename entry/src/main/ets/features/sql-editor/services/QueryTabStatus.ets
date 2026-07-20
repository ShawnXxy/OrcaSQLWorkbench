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