import appTests from './app/List.test';
import connectionsTests from './connections/List.test';
import infrastructureTests from './infrastructure/List.test';
import objectBrowserTests from './object-browser/List.test';
import serverMetricsTests from './server-metrics/List.test';
import sqlEditorTests from './sql-editor/List.test';
import workersTests from './workers/List.test';

export default function testsuite(): void {
  appTests();
  connectionsTests();
  infrastructureTests();
  objectBrowserTests();
  serverMetricsTests();
  sqlEditorTests();
  workersTests();
}