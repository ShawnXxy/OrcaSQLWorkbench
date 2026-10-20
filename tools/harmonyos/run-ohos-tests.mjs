#!/usr/bin/env node
/**
 * Strict runner for the ArkTS (Hypium) unit tests.
 *
 * hvigor reports a FAILED assertion by printing `hvigor ERROR:` while still exiting 0 and
 * ending with `BUILD SUCCESSFUL`, and it writes no pass/fail report — only coverage. Running
 * the raw hvigorw command therefore looks green even when tests fail. This wrapper fails on a
 * non-zero exit code OR on any `hvigor ERROR:` line, so a red test run cannot read as green.
 *
 * Usage: node tools/harmonyos/run-ohos-tests.mjs [module ...]   (default: orcasql_core entry)
 * Requires Hvigor; configure it with HARMONYOS_HVIGORW or DEVECO_HOME.
 */
import { runHvigor } from './run-hvigor.mjs';

const ERROR_LINE = /hvigor ERROR/;

const modules = process.argv.slice(2);
if (modules.length === 0) modules.push('orcasql_core', 'entry');

let failed = false;
for (const module of modules) {
  process.stdout.write(`\n== ${module}: ArkTS unit tests ==\n`);
  let result;
  try {
    result = runHvigor([
      '--mode', 'module',
      '-p', `module=${module}@default`,
      '-p', 'product=default',
      'test', '--no-daemon'
    ]);
  } catch (error) {
    failed = true;
    console.error(`FAILED ${module} (Hvigor invocation failed)`);
    console.error(error instanceof Error ? error.message : String(error));
    break;
  }

  const output = result.output;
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
