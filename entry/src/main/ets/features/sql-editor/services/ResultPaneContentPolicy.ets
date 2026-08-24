import { QueryExecutionState } from '../model/QueryExecution';

export enum ResultPaneContentMode {
  Results = 'results',
  Messages = 'messages',
  History = 'history',
  Pressure = 'pressure'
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
  statementState: QueryExecutionState | null, errorMessage: string): string {
  const state = resultPaneNoResultState(runState, statementState);
  if (state === QueryExecutionState.Interrupted) {
    return 'Engine Worker disconnected; remaining statements were not executed';
  }
  if (statementState === null || state === QueryExecutionState.Running) {
    return 'Waiting for a result set';
  }
  if (state === QueryExecutionState.UnknownOutcome) {
    return errorMessage.length > 0 ? errorMessage : 'Statement outcome is unknown';
  }
  if (state === QueryExecutionState.Cancelled) return 'Statement cancelled';
  if (state === QueryExecutionState.TimedOut) return 'Statement timed out';
  if (state === QueryExecutionState.Failed) {
    return errorMessage.length > 0 ? errorMessage : 'Statement failed';
  }
  return 'Statement completed without a result set';
}