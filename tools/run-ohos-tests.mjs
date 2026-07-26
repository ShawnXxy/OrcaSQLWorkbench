#!/usr/bin/env node
/**
 * Strict runner for the ArkTS (Hypium) unit tests.
 *
 * hvigor reports a FAILED assertion by printing `hvigor ERROR:` while still exiting 0 and
 * ending with `BUILD SUCCESSFUL`, and it writes no pass/fail report — only coverage. Running
 * the raw hvigorw command therefore looks green even when tests fail. This wrapper fails on a
 * non-zero exit code OR on any `hvigor ERROR:` line, so a red test run cannot read as green.
 *
 * Usage: node tools/run-ohos-tests.mjs [module ...]   (default: orcasql_core entry)
 * Requires DevEco Studio locally; override the install path with DEVECO_HOME.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const DEVECO_HOME = process.env.DEVECO_HOME ?? 'C:\\Program Files\\Huawei\\DevEco Studio';
const SDK_HOME = process.env.DEVECO_SDK_HOME ?? join(DEVECO_HOME, 'sdk');
const HVIGORW = join(DEVECO_HOME, 'tools', 'hvigor', 'bin', 'hvigorw.bat');
const BUNDLED_NODE = join(DEVECO_HOME, 'tools', 'node');

const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR_LINE = /hvigor ERROR/;

const modules = process.argv.slice(2);
if (modules.length === 0) modules.push('orcasql_core', 'entry');

if (!existsSync(HVIGORW)) {
  console.error(`hvigorw not found at ${HVIGORW}. Set DEVECO_HOME to your DevEco Studio install.`);
  process.exit(1);
}

let failed = false;
for (const module of modules) {
  process.stdout.write(`\n== ${module}: ArkTS unit tests ==\n`);
  // shell:true is required to run the .bat, so the spaced install path must stay quoted.
  const result = spawnSync(`"${HVIGORW}"`, [
    '--mode', 'module',
    '-p', `module=${module}@default`,
    '-p', 'product=default',
    'test', '--no-daemon'
  ], {
    encoding: 'utf8',
    shell: true,
    env: {
      ...process.env,
      DEVECO_SDK_HOME: SDK_HOME,
      PATH: `${BUNDLED_NODE};${process.env.PATH ?? ''}`
    }
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.replace(ANSI, '');
  const errorLines = output.split('\n').filter(line => ERROR_LINE.test(line));

  if (result.status !== 0 || errorLines.length > 0) {
    failed = true;
    console.error(`FAILED ${module} (exit ${result.status}, ${errorLines.length} error lines)`);
    // Assertion failures read `hvigor ERROR: Error in <testName>, expect X equals Y`;
    // the rest of each block is Hypium stack noise, so show the leading lines only.
    for (const line of errorLines.slice(0, 15)) console.error(line.trim());
    // No error lines means the build/toolchain itself failed, so show the raw tail instead.
    if (errorLines.length === 0) console.error(output.trim().split('\n').slice(-15).join('\n'));
  } else {
    console.log(`PASSED ${module}`);
  }
}

if (failed) {
  console.error('\nArkTS unit tests failed.');
  process.exit(1);
}
console.log('\nAll ArkTS unit tests passed.');
