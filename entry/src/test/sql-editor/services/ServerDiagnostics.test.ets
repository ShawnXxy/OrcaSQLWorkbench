import { describe, it, expect } from '@ohos/hypium';
import { QueryExecutionState, RunResultState, StatementResultState } from
  '../../../main/ets/features/sql-editor/model/QueryExecution';
import { serverDiagnosticsJson } from
  '../../../main/ets/features/sql-editor/services/ServerDiagnostics';

export default function serverDiagnosticsTest() {
  describe('ServerDiagnostics', () => {
    it('projectsOnlyTheLatestMatchingFailedStatement', 0, () => {
      const run = new RunResultState();
      const first = statement('first', QueryExecutionState.Failed, 5, 0, 8, 'First error');
      const latest = statement('latest', QueryExecutionState.Failed, 5, 9, 20, 'Syntax error');
      run.statements = [first, latest];

      expect(serverDiagnosticsJson(run, 5))
        .assertEqual('[{"from":9,"to":20,"severity":"error","source":"MySQL","message":"Syntax error"}]');
      expect(serverDiagnosticsJson(run, 6)).assertEqual('[]');
      latest.state = QueryExecutionState.Succeeded;
      expect(serverDiagnosticsJson(run, 5))
        .assertEqual('[{"from":0,"to":8,"severity":"error","source":"MySQL","message":"First error"}]');
      expect(serverDiagnosticsJson(run, 5, 'PostgreSQL'))
        .assertEqual('[{"from":0,"to":8,"severity":"error","source":"PostgreSQL","message":"First error"}]');
    });
  });
}

function statement(id: string, state: QueryExecutionState, version: number,
  from: number, to: number, message: string): StatementResultState {
  const value = new StatementResultState();
  value.statementId = id;
  value.state = state;
  value.documentVersion = version;
  value.sourceFrom = from;
  value.sourceTo = to;
  value.errorMessage = message;
  value.errorKind = 'server';
  return value;
}