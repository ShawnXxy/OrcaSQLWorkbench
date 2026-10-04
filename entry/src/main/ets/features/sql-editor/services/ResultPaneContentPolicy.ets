import { QueryExecutionState } from '../model/QueryExecution';

export enum ResultPaneContentMode {
  Results = 'results',
  Messages = 'messages',
  History = 'history',
  Pressure = 'pressure'
}

export class ResultPaneNoResultLabels {
  disconnected: string = 'Engine Worker disconnected; remaining statements were not executed';
  waiting: string = 'Waiting for a result set';
  unknown: string = 'Statement outcome is unknown';
  cancelled: string = 'Statement cancelled';
  timedOut: string = 'Statement timed out';
  failed: string = 'Statement failed';
  completed: string = 'Statement completed without a result set';
}

export function resultPaneContentMode(retentionBlocked: boolean,
  selectedPane: string): ResultPaneContentMode {
  if (retentionBlocked) return ResultPaneContentMode.Pressure;
  if (selectedPane === ResultPaneContentMode.Messages) return ResultPaneContentMode.Messages;
  if (selectedPane === ResultPaneContentMode.History) return ResultPaneContentMode.History;
  return ResultPaneContentMode.Results;
}

export function resultPaneNoResultState(runState: QueryExecutionState,
  statementState: QueryExecutionState | null): QueryExecutionState {
  if (statementState === QueryExecutionState.Failed ||
    statementState === QueryExecutionState.UnknownOutcome ||
    statementState === QueryExecutionState.Cancelled ||
    statementState === QueryExecutionState.TimedOut) {
    return statementState;
  }
  if (runState === QueryExecutionState.Interrupted) return runState;
  return statementState === null ? runState : statementState;
}

export function resultPaneNoResultMessage(runState: QueryExecutionState,
  statementState: QueryExecutionState | null, errorMessage: string,
  labels: ResultPaneNoResultLabels = new ResultPaneNoResultLabels()): string {
  const state = resultPaneNoResultState(runState, statementState);
  if (state === QueryExecutionState.Interrupted) {
    return labels.disconnected;
  }
  if (statementState === null || state === QueryExecutionState.Running) {
    return labels.waiting;
  }
  if (state === QueryExecutionState.UnknownOutcome) {
    return errorMessage.length > 0 ? errorMessage : labels.unknown;
  }
  if (state === QueryExecutionState.Cancelled) return labels.cancelled;
  if (state === QueryExecutionState.TimedOut) return labels.timedOut;
  if (state === QueryExecutionState.Failed) {
    return errorMessage.length > 0 ? errorMessage : labels.failed;
  }
  return labels.completed;
}