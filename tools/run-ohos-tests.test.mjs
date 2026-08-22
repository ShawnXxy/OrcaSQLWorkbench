import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const runnerPath = fileURLToPath(new URL('./run-ohos-tests.mjs', import.meta.url));

test('fails on hvigor ERROR output when Hvigor exits zero', async (t) => {
  const executable = await createHvigorFixture(t, 'hvigor ERROR: simulated assertion failure', 0);
  const result = runStrictRunner(executable);
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1);
  assert.match(output, /FAILED orcasql_core \(exit 0, 1 error lines\)/);
  assert.match(output, /hvigor ERROR: simulated assertion failure/);
  assert.match(output, /ArkTS unit tests failed/);
});

test('fails on a non-zero Hvigor exit without assertion output', async (t) => {
  const executable = await createHvigorFixture(t, 'simulated build failure', 9);
  const result = runStrictRunner(executable);
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1);
  assert.match(output, /FAILED orcasql_core \(exit 9, 0 error lines\)/);
  assert.match(output, /simulated build failure/);
});

test('reports Hvigor invocation errors without an uncaught stack', () => {
  const executable = join(tmpdir(), 'orcasql-missing-hvigorw');
  const result = runStrictRunner(executable);
  const output = `${result.stdout}${result.stderr}`;

  assert.equal(result.status, 1);
  assert.match(output, /FAILED orcasql_core \(Hvigor invocation failed\)/);
  assert.match(output, /hvigorw not found/);
  assert.match(output, /ArkTS unit tests failed/);
  assert.doesNotMatch(output, /\s+at runHvigor /);
});

function runStrictRunner(executable) {
  return spawnSync(process.execPath, [runnerPath, 'orcasql_core'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HARMONYOS_HVIGORW: executable,
      DEVECO_HOME: ''
    }
  });
}

async function createHvigorFixture(t, output, status) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-hvigor-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  if (process.platform === 'win32') {
    const executable = join(root, 'hvigorw.cmd');
    await writeFile(executable, `@echo off\r\necho ${output}\r\nexit /b ${status}\r\n`);
    return executable;
  }

  const executable = join(root, 'hvigorw');
  await writeFile(executable, `#!/bin/sh\nprintf '%s\\n' '${output}'\nexit ${status}\n`);
  await chmod(executable, 0o755);
  return executable;
}
