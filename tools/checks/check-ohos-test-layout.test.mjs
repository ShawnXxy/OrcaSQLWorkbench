import assert from 'node:assert/strict';
import test from 'node:test';
import { TEST_LAYOUT_CONFIGURATIONS, testLayoutViolations } from './check-ohos-test-layout.mjs';

const areas = new Set(['app', 'workers']);

test('accepts registered suites under allowed areas', () => {
  const files = new Map([
    ['List.test.ets', "import appTests from './app/List.test';\nappTests();"],
    ['app/List.test.ets', "import sampleTest from './Sample.test';\nsampleTest();"],
    ['app/Sample.test.ets', 'export default function sampleTest() {}']
  ]);
  assert.deepEqual(testLayoutViolations(files, areas), []);
});

test('rejects an unregistered suite', () => {
  const files = new Map([
    ['List.test.ets', "import appTests from './app/List.test';\nappTests();"],
    ['app/List.test.ets', 'export default function appTests() {}'],
    ['app/Orphan.test.ets', 'export default function orphanTest() {}']
  ]);
  assert.match(testLayoutViolations(files, areas).join('\n'), /Orphan\.test\.ets.*not registered/);
});

test('rejects flat suites beside the root registry', () => {
  const files = new Map([
    ['List.test.ets', "import sampleTest from './Sample.test';\nsampleTest();"],
    ['Sample.test.ets', 'export default function sampleTest() {}']
  ]);
  assert.match(testLayoutViolations(files, areas).join('\n'), /Sample\.test\.ets.*owning area/);
});

test('rejects suites under unknown areas', () => {
  const files = new Map([
    ['List.test.ets', "import miscTests from './misc/List.test';\nmiscTests();"],
    ['misc/List.test.ets', "import sampleTest from './Sample.test';\nsampleTest();"],
    ['misc/Sample.test.ets', 'export default function sampleTest() {}']
  ]);
  assert.match(testLayoutViolations(files, areas).join('\n'), /misc.*unknown test area/);
});

test('checks registration under the SQL editor device-test root', () => {
  const configuration = TEST_LAYOUT_CONFIGURATIONS.find((value) =>
    value.label === 'entry/src/ohosTest/ets/test');
  assert.ok(configuration);
  assert.deepEqual([...configuration.allowedAreas], ['sql-editor']);

  const files = new Map([
    ['List.test.ets', "import sqlEditorDeviceTests from './sql-editor/List.test';\nsqlEditorDeviceTests();"],
    ['sql-editor/List.test.ets', 'export default function sqlEditorDeviceTests() {}'],
    ['sql-editor/Orphan.test.ets', 'export default function orphanDeviceTest() {}']
  ]);
  assert.match(testLayoutViolations(files, configuration.allowedAreas).join('\n'),
    /Orphan\.test\.ets.*not registered/);
});

test('allows registered server metrics application suites', () => {
  const configuration = TEST_LAYOUT_CONFIGURATIONS.find((value) =>
    value.label === 'entry/src/test');
  assert.ok(configuration);
  assert.ok(configuration.allowedAreas.has('server-metrics'));

  const files = new Map([
    ['List.test.ets', "import serverMetricsTests from './server-metrics/List.test';\nserverMetricsTests();"],
    ['server-metrics/List.test.ets',
      "import viewModelTest from './ServerMetricsViewModel.test';\nviewModelTest();"],
    ['server-metrics/ServerMetricsViewModel.test.ets',
      'export default function viewModelTest() {}']
  ]);
  assert.deepEqual(testLayoutViolations(files, configuration.allowedAreas), []);
});
