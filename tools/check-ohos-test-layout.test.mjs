import assert from 'node:assert/strict';
import test from 'node:test';
import { testLayoutViolations } from './check-ohos-test-layout.mjs';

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
