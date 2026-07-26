import { QueryExecutionState, RunResultState } from '../model/QueryExecution';

class EditorServerDiagnostic {
  from: number = 0;
  to: number = 0;
  severity: string = 'error';
  source: string = 'MySQL';
  message: string = '';
}

export function serverDiagnosticsJson(run: RunResultState | null,
  documentVersion: number): string {
  if (run === null || !Number.isSafeInteger(documentVersion) || documentVersion < 0) return '[]';
  for (let index = run.statements.length - 1; index >= 0; index--) {
    const statement = run.statements[index];
    if (statement.state !== QueryExecutionState.Failed ||
      statement.documentVersion !== documentVersion ||
      statement.sourceFrom < 0 || statement.sourceTo <= statement.sourceFrom ||
      statement.errorMessage.length === 0) continue;
    const diagnostic = new EditorServerDiagnostic();
    diagnostic.from = statement.sourceFrom;
    diagnostic.to = statement.sourceTo;
    diagnostic.message = statement.errorMessage.substring(0, 4096);
    return JSON.stringify([diagnostic]);
  }
  return '[]';
}