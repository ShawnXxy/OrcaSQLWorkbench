#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, parse, posix, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_LAYOUT_CONFIGURATIONS, testLayoutViolations } from '../checks/check-ohos-test-layout.mjs';
import { computeProductionSourceFingerprint } from '../shared/source-fingerprint.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMMENT_ONLY = /^(?:\s|\/\/[^\r\n\u2028\u2029]*|\/\*(?:[^*]|\*(?!\/))*\*\/)*$/u;
const IMPLEMENTATIONS = [
  '.github/workflows/branch-policy.yml',
  '.github/workflows/branch-promotion.yml',
  '.github/workflows/version-preparation.yml',
  'tools/branches/branch-policy.mjs',
  'tools/branches/branch-workflow.mjs',
  'tools/branches/check-branch-policy.mjs',
  'tools/branches/promote-branch.mjs',
  'tools/release/release-version.mjs',
  'tools/release/prepare-release-version.mjs',
  '.github/actions/setup-harmonyos/action.yml',
  '.github/workflows/build.yml',
  '.github/workflows/release.yml',
  'tools/evidence/check-mysql-v1-code-complete.mjs',
  'tools/evidence/mysql-v1-campaign.mjs',
  'tools/test-fixtures/mysql-v1-campaign-fixtures.mjs',
  'tools/evidence/audit-mysql-v1-logs.mjs',
  'tools/evidence/verify-mysql-v1-migration.mjs',
  'tools/evidence/mysql-v1-evidence-input.mjs',
  'tools/test-fixtures/mysql-v1-verifier-test-fixtures.mjs',
  'tools/evidence/mysql-v1-hdc-install.mjs',
  'tools/release/setup-harmonyos.mjs',
  'tools/release/build-unsigned.mjs',
  'tools/release/build-app.mjs',
  'tools/release/app-release-artifact.mjs',
  'tools/release/invoke-local-app-release.ps1',
  'tools/release/toolchain-zip.mjs',
  'tools/release/release-har.mjs',
  'tools/shared/release-io.mjs',
  'tools/release/release-cli.mjs',
  'tools/release/release-policy.mjs',
  'tools/release/release-credentials.mjs',
  'tools/release/sdk-signing-provider.mjs',
  'tools/release/set-app-version.mjs',
  'tools/release/materialize-signing.mjs',
  'tools/release/run-fallback-signing.mjs',
  'tools/release/agc-publish.mjs'
];
const NODE_SUITES = [
  { path: 'tools/branches/branch-policy.test.mjs', sources: ['tools/branches/branch-policy.mjs', 'tools/branches/check-branch-policy.mjs'] },
  { path: 'tools/branches/promote-branch.test.mjs', sources: ['tools/branches/promote-branch.mjs', 'tools/branches/branch-workflow.mjs'] },
  { path: 'tools/release/release-version.test.mjs', sources: ['tools/release/release-version.mjs'] },
  { path: 'tools/release/prepare-release-version.test.mjs', sources: ['tools/release/prepare-release-version.mjs'], timeout: 900_000 },
  { path: 'tools/evidence/check-mysql-v1-code-complete.test.mjs', sources: [] },
  { path: 'tools/checks/check-architecture.test.mjs', sources: [] },
  { path: 'tools/checks/check-signing-secrets.test.mjs', sources: [] },
  { path: 'tools/checks/check-localization.test.mjs', sources: [] },
  { path: 'tools/harmonyos/run-hvigor.test.mjs', sources: [] },
  { path: 'tools/harmonyos/run-ohos-tests.test.mjs', sources: [] },
  { path: 'tools/checks/check-ohos-test-layout.test.mjs', sources: [] },
  { path: 'tools/release/release-workflow.test.mjs', sources: ['tools/release/release-policy.mjs'] },
  { path: 'tools/release/delivery-readiness.test.mjs', sources: [] },
  { path: 'tools/evidence/check-connector-evidence.test.mjs', sources: [] },
  { path: 'tools/evidence/check-editor-device-evidence.test.mjs', sources: [] },
  { path: 'tools/evidence/check-mysql-v1-evidence.test.mjs', sources: [] },
  { path: 'tools/evidence/project-mysql-v1-evidence.test.mjs', sources: [] },
  { path: 'tools/shared/source-fingerprint.test.mjs', sources: [] },
  { path: 'tools/evidence/mysql-v1-campaign.test.mjs', sources: ['tools/evidence/mysql-v1-campaign.mjs'] },
  {
    path: 'tools/evidence/mysql-v1-hdc-install.test.mjs',
    sources: ['tools/evidence/mysql-v1-hdc-install.mjs'],
    timeout: 600_000
  },
  { path: 'tools/evidence/mysql-v1-evidence-input.test.mjs', sources: ['tools/evidence/mysql-v1-evidence-input.mjs'] },
  { path: 'tools/evidence/audit-mysql-v1-logs.test.mjs', sources: ['tools/evidence/audit-mysql-v1-logs.mjs'] },
  { path: 'tools/evidence/verify-mysql-v1-migration.test.mjs', sources: ['tools/evidence/verify-mysql-v1-migration.mjs'] },
  { path: 'tools/release/setup-harmonyos.test.mjs', sources: ['tools/release/setup-harmonyos.mjs'] },
  { path: 'tools/release/toolchain-zip.test.mjs', sources: ['tools/release/toolchain-zip.mjs'] },
  { path: 'tools/release/build-unsigned.test.mjs', sources: ['tools/release/build-unsigned.mjs'] },
  { path: 'tools/release/build-app.test.mjs', sources: ['tools/release/build-app.mjs'] },
  { path: 'tools/release/app-release-artifact.test.mjs', sources: ['tools/release/app-release-artifact.mjs'] },
  { path: 'tools/release/invoke-local-app-release.test.mjs', sources: [] },
  { path: 'tools/release/release-har.test.mjs', sources: ['tools/release/release-har.mjs'] },
  { path: 'tools/shared/release-io.test.mjs', sources: ['tools/shared/release-io.mjs'] },
  { path: 'tools/release/release-cli.test.mjs', sources: ['tools/release/release-cli.mjs'] },
  { path: 'tools/release/release-credentials.test.mjs', sources: ['tools/release/release-credentials.mjs'] },
  { path: 'tools/release/sdk-signing-provider.test.mjs', sources: ['tools/release/sdk-signing-provider.mjs'] },
  { path: 'tools/release/set-app-version.test.mjs', sources: ['tools/release/set-app-version.mjs'] },
  { path: 'tools/release/materialize-signing.test.mjs', sources: ['tools/release/materialize-signing.mjs'] },
  { path: 'tools/release/run-fallback-signing.test.mjs', sources: ['tools/release/run-fallback-signing.mjs'] },
  { path: 'tools/release/agc-publish.test.mjs', sources: ['tools/release/agc-publish.mjs'] }
];
const PACKAGE_SCRIPTS = {
  'test:branch-workflow': 'node --test --test-concurrency=1 tools/branches/branch-policy.test.mjs tools/branches/promote-branch.test.mjs',
  'test:release-versioning':
    'node --test --test-concurrency=1 tools/release/release-version.test.mjs tools/release/prepare-release-version.test.mjs',
  'test:mysql-v1-code-complete': 'node --test tools/evidence/check-mysql-v1-code-complete.test.mjs',
  'check:mysql-v1-code-complete': 'node tools/evidence/check-mysql-v1-code-complete.mjs',
  'test:mysql-v1-campaign':
    'node --test --test-concurrency=1 tools/evidence/mysql-v1-campaign.test.mjs tools/evidence/mysql-v1-hdc-install.test.mjs',
  'test:mysql-v1-verifiers':
    'node --test --test-concurrency=1 tools/evidence/mysql-v1-evidence-input.test.mjs ' +
    'tools/evidence/audit-mysql-v1-logs.test.mjs tools/evidence/verify-mysql-v1-migration.test.mjs',
  'test:release-tools':
    'node --test --test-concurrency=1 tools/release/release-workflow.test.mjs tools/release/delivery-readiness.test.mjs ' +
    'tools/shared/release-io.test.mjs tools/release/set-app-version.test.mjs tools/release/setup-harmonyos.test.mjs ' +
    'tools/release/toolchain-zip.test.mjs tools/release/build-unsigned.test.mjs tools/release/build-app.test.mjs ' +
    'tools/release/app-release-artifact.test.mjs tools/release/invoke-local-app-release.test.mjs ' +
    'tools/release/release-har.test.mjs tools/release/release-cli.test.mjs tools/release/release-credentials.test.mjs ' +
    'tools/release/sdk-signing-provider.test.mjs tools/release/materialize-signing.test.mjs ' +
    'tools/release/run-fallback-signing.test.mjs tools/release/agc-publish.test.mjs'
};
const NATIVE_SUITES = [
  {
    root: 'orcasql_core/src/test', path: 'core/transport/TcpTransport.test.ets',
    cases: [
      'closesWhenSocketDeliveriesExceedTheBudgetWithoutAReader',
      'acceptsExactly32MiBOfDistinctDeliveriesAndReusesTheBudgetAfterReading',
      'appliesTheSameBudgetToTlsAndIgnoresTransferredTcpCallbacks',
      'boundsSocketCleanupEvenWhenThePlatformCloseNeverSettles'
    ]
  },
  {
    root: 'orcasql_core/src/test', path: 'mysql/protocol/PacketChannel.test.ets',
    cases: [
      'readsAnExact64MiBLogicalPacketThroughTheBoundedTransport',
      'rejectsLogicalOverflowBeforeConsumingItsSocketBufferedPayload'
    ]
  },
  {
    root: 'orcasql_core/src/test', path: 'mysql/command/QueryStream.test.ets',
    cases: [
      'failsOnReceiveOverflowBeforeAckAndNeverEmitsALateResultEnd',
      'finishesNormalMultiChunkSocketResultsOnlyAfterEachAck',
      'rejectsSocketFailureDuringTheFinalAckWithoutALateSuccess'
    ]
  },
  { root: 'entry/src/test', path: 'infrastructure/rpc/EngineRpcLifecycle.test.ets', cases: [] },
  { root: 'entry/src/test', path: 'workers/StreamAckRegistry.test.ets', cases: [] },
  {
    root: 'entry/src/ohosTest/ets/test',
    path: 'sql-editor/CampaignRecoveryDevice.test.ets',
    cases: [
      'settlesPendingWorkAcrossTerminalFaults',
      'rejectsLateChunksAndRequiresFreshClient',
      'restoresLatestDraftWithoutRestoringRuntime',
      'repeatsSnapshotReactivationWithoutAutomaticExecution'
    ]
  },
  {
    root: 'entry/src/ohosTest/ets/test',
    path: 'sql-editor/WorkspaceDevice.test.ets',
    cases: [
      'retainsIndependentTabStateAcrossActivation',
      'recoversDurableWorkspaceFromTheAppSandboxWithAFreshStore'
    ]
  },
  {
    root: 'entry/src/ohosTest/ets/test',
    path: 'sql-editor/LargeGridDevice.test.ets',
    cases: ['navigatesTheBoundedRowLimitThroughTheArkUIDataSource']
  }
];
const DISABLED_RELEASE_PROBE = `
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[1];
let effects = 0;
const adapter = new Proxy(() => { effects++; throw new Error('disabled factory accessed'); }, {
  get() { effects++; throw new Error('disabled adapter accessed'); },
  apply() { effects++; throw new Error('disabled factory called'); }
});
for (const [file, variable] of [
  ['release/materialize-signing.mjs', 'RELEASE_SIGNING_ENABLED'],
  ['release/run-fallback-signing.mjs', 'RELEASE_SIGNING_ENABLED'],
  ['release/agc-publish.mjs', 'RELEASE_AGC_ENABLED']
]) {
  const { run } = await import(pathToFileURL(resolve(root, 'tools', file)).href);
  assert.equal(typeof run, 'function', file + ' must implement its guarded operation');
  for (const value of [undefined, false, true, '', 'false', 'TRUE', ' true', 'true ']) {
    await assert.rejects(run({ root, environment: { [variable]: value } }, adapter),
      new RegExp(variable + ' must equal the exact string'));
  }
}
assert.equal(effects, 0);
console.log('Disabled release operations accessed no adapter or factory.');
`;
const SCENARIO_NATIVE_SUPPORT = new Map([
  ['worker-exit-recovery', ['CampaignRecoveryDevice.test.ets', 'settlesPendingWorkAcrossTerminalFaults']],
  ['editor-retained-state', ['WorkspaceDevice.test.ets', 'recoversDurableWorkspaceFromTheAppSandboxWithAFreshStore']],
  ['editor-mixed-profile', ['WorkspaceDevice.test.ets', 'retainsIndependentTabStateAcrossActivation']],
  ['editor-large-grid', ['LargeGridDevice.test.ets', 'navigatesTheBoundedRowLimitThroughTheArkUIDataSource']],
  ['editor-worker-web-recovery', ['CampaignRecoveryDevice.test.ets', 'repeatsSnapshotReactivationWithoutAutomaticExecution']]
]);
const NATIVE_ARTIFACTS = [
  { path: 'build-core.har', format: 'tar.gz',
    requiredMembers: [
      'package/Index.d.ets', 'package/oh-package.json5', 'package/ets/modules.abc',
      'package/src/main/module.json'
    ] },
  { path: 'build-entry.hap', format: 'zip',
    requiredMembers: ['module.json', 'ets/modules.abc', 'resources.index', 'pack.info'] },
  { path: 'build-target-tests.hap', format: 'zip',
    requiredMembers: ['module.json', 'ets/modules.abc', 'resources.index', 'pack.info'] }
];
const NATIVE_ARTIFACT_PROBE = `
const { inspectArtifact } = await import(process.argv[1]);
const root = process.argv[2];
const results = [];
for (const spec of ${JSON.stringify(NATIVE_ARTIFACTS)}) {
  results.push({ path: spec.path, format: spec.format, ...await inspectArtifact({
    root, ...spec, maximumBytes: 512 * 1024 * 1024, maximumEntries: 100000,
    maximumExpandedBytes: 512 * 1024 * 1024, maximumEntryBytes: 256 * 1024 * 1024
  }) });
}
console.log(JSON.stringify(results));
`;
const IMPLEMENTATION_PROBE = `
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[1];
const kind = process.argv[2];
const file = kind === 'release' ? 'release/release-cli.mjs' : 'evidence/audit-mysql-v1-logs.mjs';
const implementation = await import(pathToFileURL(resolve(root, 'tools', file)).href);
const result = kind === 'release'
  ? await implementation.inspectReleaseImplementation()
  : implementation.MYSQL_V1_LOG_AUDIT_COVERAGE;
if (result === undefined) throw new Error('implementation inspection is missing');
console.log(JSON.stringify(result));
`;
const REPOSITORY_PROBE = `
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
const root = process.argv[1];
const tools = process.argv[2];
const { findArchitectureViolations } = await import(new URL('checks/check-architecture.mjs', tools));
const { releaseConfigurationReadiness, parseJson5Document } =
  await import(new URL('release/check-release-readiness.mjs', tools));
const { connectorEvidenceViolations } = await import(new URL('evidence/check-connector-evidence.mjs', tools));
const { editorEvidenceViolations } = await import(new URL('evidence/check-editor-device-evidence.mjs', tools));
const violations = await findArchitectureViolations(root);
violations.push(...(await releaseConfigurationReadiness(root)).violations);
for (const [segments, file, check] of [
  [['release', 'evidence', 'mysql-v1', 'projections', 'connector'], 'live-compatibility-matrix.json', connectorEvidenceViolations],
  [['release', 'evidence', 'mysql-v1', 'projections', 'sql-editor'], 'matrix.json', editorEvidenceViolations]
]) {
  const evidenceRoot = join(root, ...segments);
  violations.push(...check(JSON.parse(await readFile(join(evidenceRoot, file), 'utf8')), evidenceRoot));
}
const profile = parseJson5Document(await readFile(join(root, 'build-profile.json5'), 'utf8'));
if (!Array.isArray(profile.app?.signingConfigs) || profile.app.signingConfigs.length !== 0) {
  violations.push('Code completeness builds are unsigned; signingConfigs must remain empty.');
}
if (violations.length > 0) throw new Error(violations.join('\\n'));
console.log('Repository consistency checks passed.');
`;

export const CODE_COMPLETENESS_CONTRACT = Object.freeze({
  implementations: Object.freeze([...IMPLEMENTATIONS]),
  nodeSuites: Object.freeze(NODE_SUITES.map((suite) =>
    Object.freeze({ ...suite, sources: Object.freeze([...suite.sources]) }))),
  nativeSuites: Object.freeze(NATIVE_SUITES.map((suite) =>
    Object.freeze({ ...suite, cases: Object.freeze([...suite.cases]) }))),
  packageScripts: Object.freeze({ ...PACKAGE_SCRIPTS }),
  minimumTestsPerSuite: 2,
  minimumLineCoverage: 80,
  minimumBranchCoverage: 60
});

export async function checkMysqlV1CodeComplete({
  root = DEFAULT_ROOT,
  expectedCommit,
  offlineOnly = false,
  outputDirectory,
  runCommand = executeCommand
} = {}) {
  const repositoryRoot = resolve(root);
  const blockers = [];
  const runId = randomUUID();
  // Native clean tasks must not remove this run's evidence.
  const artifactRoot = join(resolve(outputDirectory ??
    join(repositoryRoot, '.test', 'mysql-v1-code-complete')), runId);
  await assertUnlinkedPath(artifactRoot);
  await mkdir(artifactRoot, { recursive: true });
  const startedAt = new Date().toISOString();
  let source = null;
  let trackedInputs = new Set();
  try {
    const snapshot = await sourceIdentity(repositoryRoot, blockers);
    source = snapshot.identity;
    trackedInputs = snapshot.paths;
    if (expectedCommit !== undefined && expectedCommit !== source.commit) {
      blockers.push(`expected commit ${expectedCommit} does not match checkout ${source.commit}`);
    }
  } catch (error) {
    blockers.push(`source identity: ${error.message}`);
  }
  for (const path of [...IMPLEMENTATIONS, ...NODE_SUITES.map((suite) => suite.path)]) {
    try {
      const absolute = join(repositoryRoot, ...path.split('/'));
      await assertUnlinkedPath(absolute);
      const metadata = await lstat(absolute);
      if (!trackedInputs.has(path)) {
        blockers.push(`${path}: implementation/test input must be tracked in the checked commit`);
      }
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        blockers.push(`${path}: implementation must be a regular file`);
      } else if (COMMENT_ONLY.test(await readFile(absolute, 'utf8'))) {
        blockers.push(`${path}: implementation is empty or comment-only`);
      }
    } catch (error) {
      blockers.push(error.code === 'ENOENT'
        ? `${path}: implementation is missing`
        : `${path}: cannot read implementation: ${error.message}`);
    }
  }
  try {
    if (!trackedInputs.has('package.json')) blockers.push('package.json must be tracked in the checked commit');
    const { scripts } = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
    for (const [name, command] of Object.entries(PACKAGE_SCRIPTS)) {
      if (scripts?.[name] !== command) blockers.push(`package script ${name} must equal ${command}`);
    }
  } catch (error) {
    blockers.push(`package test registration: ${error.message}`);
  }
  const nativeRegistrations = await inspectNativeRegistrations(repositoryRoot, blockers, trackedInputs);

  const checks = [];
  let canRun = blockers.length === 0;
  const suiteRuns = [
    ...NODE_SUITES.map((suite) => ({ ...suite, sources: [] })),
    ...NODE_SUITES.filter((suite) => suite.sources.length > 0)
  ];
  const plan = suiteRuns.map((suite) => {
    const id = (suite.sources.length > 0 ? 'coverage-' : '') +
      posix.basename(suite.path, '.test.mjs');
    const coveragePath = join(artifactRoot, `${id}.lcov`);
    return {
      id,
      kind: 'node-test',
      native: false,
      executable: process.execPath,
      args: [
        '--test',
        '--test-reporter=tap',
        ...(suite.sources.length > 0 ? [
          '--experimental-test-coverage',
          '--test-reporter-destination=stdout',
          '--test-reporter=lcov',
          `--test-reporter-destination=${coveragePath}`,
          ...suite.sources.map((path) => `--test-coverage-include=${path}`)
        ] : []),
        suite.path
      ],
      cwd: repositoryRoot,
      coveragePath,
      sources: suite.sources,
      timeout: suite.timeout ?? 300_000
    };
  });
  plan.push({
    id: 'repository-consistency',
    kind: 'output', native: false, executable: process.execPath,
    args: ['--input-type=module', '-e', REPOSITORY_PROBE, repositoryRoot,
      new URL('../', import.meta.url).href],
    cwd: repositoryRoot, sources: [], expectedOutput: 'Repository consistency checks passed.',
    timeout: 120_000
  });
  for (const [id, file, flags, expectedOutput] of [
    ['mysql-evidence', 'evidence/check-mysql-v1-evidence.mjs', [], 'MySQL v1 evidence passed.'],
    ['mysql-projections', 'evidence/project-mysql-v1-evidence.mjs', ['--check'],
      'MySQL v1 evidence projections are current.']
  ]) {
    plan.push({
      id, kind: 'output', native: false, executable: process.execPath,
      args: [fileURLToPath(new URL(`../${file}`, import.meta.url)), '--root', repositoryRoot, ...flags],
      cwd: repositoryRoot, sources: [], expectedOutput, timeout: 120_000
    });
  }
  plan.push({
    id: 'sql-editor-behavior',
    kind: 'node-test', native: false, executable: process.execPath,
    args: ['scripts/test.mjs'],
    cwd: join(repositoryRoot, 'tools', 'sql-editor-web'), sources: [], timeout: 300_000
  }, {
    id: 'generated-editor-assets',
    kind: 'output', native: false, executable: process.execPath,
    args: ['scripts/check-generated.mjs'],
    cwd: join(repositoryRoot, 'tools', 'sql-editor-web'),
    sources: [], expectedOutput: 'Generated SQL editor assets are current.',
    timeout: 120_000
  });
  plan.push({
    id: 'disabled-release-effects',
    kind: 'output',
    native: false,
    executable: process.execPath,
    args: ['--input-type=module', '-e', DISABLED_RELEASE_PROBE, repositoryRoot],
    cwd: repositoryRoot,
    sources: [],
    expectedOutput: 'Disabled release operations accessed no adapter or factory.',
    timeout: 30_000
  });
  for (const [id, kind, argument] of [
    ['release-provider-bindings', 'release-bindings', 'release'],
    ['logging-capture-coverage', 'logging-coverage', 'logs']
  ]) {
    plan.push({
      id, kind, native: false, executable: process.execPath,
      args: ['--input-type=module', '-e', IMPLEMENTATION_PROBE, repositoryRoot, argument],
      cwd: repositoryRoot, sources: [], continueOnFailure: true, timeout: 30_000
    });
  }
  plan.push({
    id: 'campaign-scenarios',
    kind: 'campaign-inventory',
    native: false,
    executable: process.execPath,
    args: ['tools/evidence/mysql-v1-campaign.mjs', '--list-scenarios'],
    cwd: repositoryRoot,
    sources: [],
    nativeRegistrations,
    continueOnFailure: true,
    timeout: 30_000
  });
  for (const build of [
    {
      id: 'build-core', module: 'orcasql_core', target: 'default', task: 'assembleHar', extension: 'har',
      outputPath: 'orcasql_core/build/default/outputs/default/orcasql_core.har'
    },
    {
      id: 'build-entry', module: 'entry', target: 'default', task: 'assembleHap', extension: 'hap',
      outputPath: 'entry/build/default/outputs/default/entry-default-unsigned.hap'
    },
    {
      id: 'build-target-tests', module: 'entry', target: 'ohosTest', task: 'assembleHap', extension: 'hap',
      outputPath: 'entry/build/default/outputs/ohosTest/entry-ohosTest-unsigned.hap'
    }
  ]) {
    plan.push({
      ...build,
      kind: 'native-build',
      native: true,
      executable: process.execPath,
      args: [
        fileURLToPath(new URL('../harmonyos/run-hvigor.mjs', import.meta.url)), '--',
        '--mode', 'module', '-p', `module=${build.module}@${build.target}`,
        '-p', 'product=default', 'clean', build.task, '--no-daemon'
      ],
      cwd: repositoryRoot,
      sources: [],
      timeout: 1_200_000
    });
  }
  for (const module of ['orcasql_core', 'entry']) {
    plan.push({
      id: `hypium-${module}`,
      kind: 'native-unit',
      native: true,
      module,
      executable: process.execPath,
      args: [fileURLToPath(new URL('../harmonyos/run-ohos-tests.mjs', import.meta.url)), module],
      cwd: repositoryRoot,
      sources: [],
      resultPath: join(repositoryRoot, module, '.test', 'default', 'intermediates',
        'test', 'coverage_data', 'test_result.txt'),
      nativeRegistrations: nativeRegistrations.filter((suite) =>
        suite.path.startsWith(`${module}/src/test/`)),
      timeout: 1_200_000
    });
  }
  plan.push({
    id: 'native-artifact-shapes',
    kind: 'native-artifacts',
    native: true,
    executable: process.execPath,
    args: [
      '--input-type=module', '-e', NATIVE_ARTIFACT_PROBE,
      new URL('../shared/release-io.mjs', import.meta.url).href, artifactRoot
    ],
    cwd: repositoryRoot,
    sources: [],
    timeout: 120_000
  });
  for (const check of plan) {
    if (!canRun || (offlineOnly && check.native)) {
      checks.push({ id: check.id, native: check.native, status: 'not-run' });
      continue;
    }
    const result = await runCheck(check, artifactRoot, runCommand);
    checks.push(result);
    if (result.status !== 'passed') {
      blockers.push(...result.violations.map((message) => `${check.id}: ${message}`));
      if (!check.continueOnFailure) canRun = false;
    }
  }
  if (offlineOnly) {
    blockers.push('offline-only assessment: required native checks were not run; code completeness is unproven.');
  }
  let sourceStable = source !== null;
  if (source !== null) {
    try {
      const { identity: after } = await sourceIdentity(repositoryRoot, blockers);
      if (JSON.stringify(after) !== JSON.stringify(source)) {
        blockers.push('source identity changed during the assessment; all collected results are invalid');
        sourceStable = false;
      }
    } catch (error) {
      blockers.push(`final source identity: ${error.message}`);
      sourceStable = false;
    }
  }
  const report = {
    schemaVersion: 1,
    kind: 'mysql-v1-code-completeness',
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    source,
    codeComplete: blockers.length === 0 && checks.every((check) => check.status === 'passed'),
    cleanCheckoutReproduced: source?.clean === true && sourceStable &&
      checks.filter((check) => check.native).every((check) => check.status === 'passed'),
    nativeRegistrations,
    checks,
    blockers,
    reportPath: join(artifactRoot, 'report.json'),
    externalRequirements: [
      {
        id: 'physical-campaign',
        satisfied: false,
        evaluated: false,
        command: 'npm run check:mysql-v1-executed',
        description: 'Approved physical lab, frozen identities and executed campaign evidence.'
      },
      {
        id: 'delivery-certification',
        satisfied: false,
        evaluated: false,
        command: 'npm run check:mysql-v1-delivery-ready',
        description: 'Approved delivery configuration, signed smoke and publication evidence.'
      }
    ]
  };
  await writeFile(report.reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

async function inspectNativeRegistrations(root, blockers, trackedInputs) {
  const registered = [];
  for (const configuration of TEST_LAYOUT_CONFIGURATIONS) {
    const sources = new Map();
    const sourceRoot = join(root, ...configuration.label.split('/'));
    try {
      await loadDirectory(sourceRoot, '');
    } catch (error) {
      blockers.push(`native registration: ${configuration.label}: ${error.message}`);
      continue;
    }
    blockers.push(...testLayoutViolations(sources, configuration.allowedAreas)
      .map((violation) => `native registration: ${configuration.label}/${violation}`));
    const called = new Set();
    const calledBy = new Map();
    visit('List.test.ets');
    for (const [path, source] of sources) {
      if (!path.endsWith('.test.ets') || path.endsWith('List.test.ets')) continue;
      if (!called.has(path)) {
        blockers.push(`native registration: ${configuration.label}/${path}: suite is not registered by a call`);
        continue;
      }
      const uncommented = withoutComments(source);
      const cases = [...uncommented.matchAll(/^\s*it\(\s*['"]([^'"]+)['"]\s*,\s*0\s*,/gm)]
        .map((match) => match[1]);
      if (cases.length === 0 || !/\.\s*assert[A-Za-z]+\s*\(/.test(uncommented) ||
        /\b(?:it|describe)\s*\.\s*(?:skip|todo)\s*\(/.test(uncommented)) {
        blockers.push(`native registration: ${configuration.label}/${path}: ` +
          'requires active test cases and behavioral assertions, without skip/todo');
      }
      const suiteNames = [...uncommented.matchAll(/^\s*describe\(\s*['"]([^'"]+)['"]/gm)]
        .map((match) => match[1]);
      if (suiteNames.length === 0) {
        blockers.push(`native registration: ${configuration.label}/${path}: named suite is missing`);
      }
      registered.push({
        path: `${configuration.label}/${path}`, cases, suiteNames, ...calledBy.get(path)
      });
    }

    async function loadDirectory(directory, prefix) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = prefix + entry.name;
        if (entry.isSymbolicLink()) throw new Error(`${path}: linked test inputs are not allowed`);
        if (entry.isDirectory()) await loadDirectory(join(directory, entry.name), `${path}/`);
        else if (entry.isFile() && path.endsWith('.ets')) {
          if (!trackedInputs.has(`${configuration.label}/${path}`)) {
            blockers.push(`native registration: ${configuration.label}/${path}: test input must be tracked`);
          }
          sources.set(path, await readFile(join(directory, entry.name), 'utf8'));
        }
      }
    }

    function visit(path) {
      if (called.has(path)) return;
      const source = sources.get(path);
      if (source === undefined) {
        blockers.push(`native registration: ${configuration.label}/${path}: source is missing`);
        return;
      }
      called.add(path);
      if (!path.endsWith('List.test.ets')) return;
      let remaining = withoutComments(source);
      const imports = new Map();
      remaining = remaining.replace(
        /import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])(\.[^'"]+)\2\s*;/g,
        (match, name, quote, target) => {
          imports.set(name, posix.normalize(posix.join(posix.dirname(path),
            target.endsWith('.ets') ? target : `${target}.ets`)));
          return '';
        });
      const declaration = /^\s*export\s+default\s+function\s+\w+\s*\(\s*\)\s*(?::\s*void\s*)?\{([\s\S]*)\}\s*$/
        .exec(remaining);
      let body = declaration?.[1] ?? '';
      const calls = new Set();
      body = body.replace(/\b([A-Za-z_$][\w$]*)\s*\(\s*\)\s*;/g, (match, name) => {
        calls.add(name);
        return '';
      });
      if (!declaration || body.trim() !== '') {
        blockers.push(`native registration: ${configuration.label}/${path}: ` +
          'registry must unconditionally call its directly imported suites');
        return;
      }
      for (const [name, target] of imports) {
        if (!calls.has(name)) {
          blockers.push(`native registration: ${configuration.label}/${path}: ${name} is imported but not called`);
        } else if (target.startsWith('../') || target.startsWith('/')) {
          blockers.push(`native registration: ${configuration.label}/${path}: registry escapes its source set`);
        } else {
          calledBy.set(target, {
            registry: `${configuration.label}/${path}`, registration: name
          });
          visit(target);
        }
      }
      for (const name of calls) {
        if (!imports.has(name)) {
          blockers.push(`native registration: ${configuration.label}/${path}: ${name} has no suite import`);
        }
      }
    }
  }
  for (const requirement of NATIVE_SUITES) {
    const path = `${requirement.root}/${requirement.path}`;
    const registration = registered.find((suite) => suite.path === path);
    if (!registration) blockers.push(`native registration: ${path}: required suite is not registered`);
    for (const name of requirement.cases) {
      if (!registration?.cases.includes(name)) {
        blockers.push(`native registration: ${path}: required case ${name} is missing`);
      }
    }
  }
  return registered;
}

function withoutComments(source) {
  return source.replace(/(['"])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (part) => part.startsWith('/') ? part.replace(/[^\r\n]/g, ' ') : part);
}

async function runCheck(check, artifactRoot, runCommand) {
  const started = performance.now();
  let result;
  try {
    if (check.kind === 'native-build') {
      await removeGeneratedResult(join(check.cwd, ...check.outputPath.split('/')), 'build artifact');
    } else if (check.kind === 'native-unit') {
      await removeGeneratedResult(check.resultPath);
    }
    result = await runCommand(check);
  } catch (error) {
    result = { status: null, stdout: '', stderr: '', error };
  }
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const log = `${stdout}${stderr}`;
  const logPath = join(artifactRoot, `${check.id}.log`);
  await writeFile(logPath, log, { flag: 'wx' });
  const violations = [];
  if (result.error) violations.push(`command could not complete: ${result.error.message}`);
  if (result.status !== 0 || result.signal) {
    violations.push(`command failed (exit ${result.status ?? 'none'}, signal ${result.signal ?? 'none'})`);
  }
  if (check.native && /hvigor ERROR/.test(log)) {
    violations.push('strict native check reported hvigor ERROR despite the process exit');
  }
  const tests = check.kind === 'node-test' ? testCounts(stdout, violations) : null;
  if (check.kind === 'output' && stdout.trim() !== check.expectedOutput) {
    violations.push('required behavioral probe did not produce its verified result');
  }
  let scenarioCoverage;
  if (check.kind === 'campaign-inventory') {
    try {
      const acceptance = JSON.parse(await readFile(
        join(check.cwd, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
      scenarioCoverage = inspectScenarioInventory(
        JSON.parse(stdout), acceptance, check.nativeRegistrations, violations);
    } catch (error) {
      violations.push(`scenario coverage could not be established: ${error.message}`);
    }
  }
  let implementationAssessment;
  if (check.kind === 'release-bindings' || check.kind === 'logging-coverage') {
    try {
      implementationAssessment = JSON.parse(stdout);
      if (check.kind === 'release-bindings') {
        inspectReleaseBindings(implementationAssessment, violations);
      } else {
        inspectLogCoverage(implementationAssessment, violations);
      }
    } catch (error) {
      violations.push(`implementation inspection is missing or invalid: ${error.message}`);
    }
  }
  let nativeEvidence;
  if (check.kind === 'native-build' && violations.length === 0) {
    if (!/BUILD SUCCESSFUL/.test(log)) {
      violations.push('native build did not report completion');
    } else {
      try {
        const path = join(check.cwd, ...check.outputPath.split('/'));
        await assertUnlinkedPath(path);
        const metadata = await lstat(path);
        if (!metadata.isFile() || metadata.isSymbolicLink() ||
          metadata.size < 1 || metadata.size > 512 * 1024 * 1024) {
          throw new Error('fresh native artifact must be a bounded non-empty regular file');
        }
        const captured = join(artifactRoot, `${check.id}.${check.extension}`);
        await copyFile(path, captured, constants.COPYFILE_EXCL);
        const content = await readFile(captured);
        nativeEvidence = {
          path: captured,
          buildOutput: relative(check.cwd, path).split(sep).join('/'),
          byteLength: content.byteLength,
          sha256: createHash('sha256').update(content).digest('hex')
        };
      } catch (error) {
        violations.push(`native artifact capture: ${error.message}`);
      }
    }
  } else if (check.kind === 'native-unit') {
    if (!log.includes(`PASSED ${check.module}`) || !log.includes('All ArkTS unit tests passed.')) {
      violations.push('trusted strict Hypium runner did not confirm the requested module');
    }
    try {
      nativeEvidence = await inspectNativeTestResult(check, artifactRoot, violations);
    } catch (error) {
      violations.push(`fresh native test result is missing or invalid: ${error.message}`);
    }
  } else if (check.kind === 'native-artifacts') {
    try {
      const artifacts = JSON.parse(stdout);
      if (!Array.isArray(artifacts) || artifacts.length !== NATIVE_ARTIFACTS.length) {
        throw new Error('all three typed build artifacts are required');
      }
      for (const { path, format, requiredMembers } of NATIVE_ARTIFACTS) {
        const matches = artifacts.filter((artifact) => artifact.path === path);
        const content = await readFile(join(artifactRoot, path));
        if (matches.length !== 1 || matches[0].byteLength !== content.byteLength ||
          matches[0].sha256 !== createHash('sha256').update(content).digest('hex') ||
          !Array.isArray(matches[0].members) || matches[0].members.length === 0) {
          throw new Error(`${path}: bounded archive inspection does not match the captured build`);
        }
        if (matches[0].format !== format || requiredMembers.some((name) =>
          matches[0].members.filter((member) =>
            member.path === name && member.type === 'file' && member.byteLength > 0).length !== 1)) {
          throw new Error(`${path}: required package members or archive format are missing`);
        }
      }
      nativeEvidence = artifacts;
    } catch (error) {
      violations.push(`native artifact shape: ${error.message}`);
    }
  }
  const coverage = [];
  if (check.sources.length > 0 && violations.length === 0) {
    try {
      const lcov = await readFile(check.coveragePath, 'utf8');
      for (const path of check.sources) {
        coverage.push(coverageForSource(lcov, path, violations));
      }
    } catch (error) {
      violations.push(`fresh coverage report is missing or unreadable: ${error.message}`);
    }
  }
  return {
    id: check.id,
    native: check.native,
    command: [check.executable, ...check.args],
    status: violations.length === 0 ? 'passed' : 'failed',
    exitCode: result.status ?? null,
    durationMs: Math.round(performance.now() - started),
    tests,
    coverage,
    ...(scenarioCoverage ? { scenarioCoverage } : {}),
    ...(implementationAssessment ? { implementationAssessment } : {}),
    ...(nativeEvidence ? { nativeEvidence } : {}),
    log: { path: logPath, sha256: createHash('sha256').update(log).digest('hex') },
    violations
  };
}

function inspectReleaseBindings(assessment, violations) {
  if (assessment?.schemaVersion !== 1 || !Array.isArray(assessment.operations)) {
    throw new Error('release binding assessment schema is invalid');
  }
  for (const operation of [
    'setup-harmonyos', 'build-unsigned', 'build-app', 'release-har', 'set-app-version',
    'materialize-signing', 'run-fallback-signing', 'agc-publish'
  ]) {
    const records = assessment.operations.filter((record) => record.operation === operation);
    if (records.length !== 1) {
      violations.push(`${operation}: concrete operation binding assessment is missing or ambiguous`);
      continue;
    }
    const binding = records[0];
    if (!nonemptyIdentifiers(binding.providerIds)) {
      violations.push(`${operation}: reviewed default provider is not implemented`);
    }
    if (!Array.isArray(binding.implementationBlockers) ||
      binding.implementationBlockers.some((value) => typeof value !== 'string' || value.trim() === '')) {
      violations.push(`${operation}: explicit implementation blocker assessment is missing`);
    } else {
      violations.push(...binding.implementationBlockers.map((blocker) => `${operation}: ${blocker}`));
    }
  }
}

function inspectLogCoverage(coverage, violations) {
  const required = ['main-file', 'engine-file', 'native-hilog'];
  const sameSet = (actual, expected) => Array.isArray(actual) &&
    actual.length === expected.length && expected.every((value) => actual.includes(value));
  if (!sameSet(coverage?.requiredSources, required) ||
    !Array.isArray(coverage.supportedSources) || !Array.isArray(coverage.unsupportedSources)) {
    throw new Error('logging capture assessment must preserve all canonical capture sources');
  }
  const missing = required.filter((source) => !coverage.supportedSources.includes(source));
  for (const source of missing) violations.push(`logging capture source ${source} is not implemented`);
  if (!sameSet(coverage.unsupportedSources, missing) ||
    coverage.supportedSources.some((source) => !required.includes(source)) ||
    new Set(coverage.supportedSources).size !== coverage.supportedSources.length ||
    coverage.complete !== (missing.length === 0)) {
    violations.push('logging scope/completeness flags disagree with the actual capture-source contract');
  }
}

async function removeGeneratedResult(path, label = 'test result') {
  await assertUnlinkedPath(path);
  try {
    const metadata = await lstat(path, { bigint: true });
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`generated native ${label} must be a regular file before invalidation`);
    }
    if (label === 'test result' && metadata.nlink !== 1n) {
      throw new Error('generated native test result must be single-link before invalidation');
    }
    await unlink(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function inspectNativeTestResult(check, artifactRoot, violations) {
  await assertUnlinkedPath(check.resultPath);
  const before = await lstat(check.resultPath, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
    before.size < 1n || before.size > 16n * 1024n * 1024n) {
    throw new Error('native test result must be a bounded non-empty regular single-link file');
  }
  const sameSnapshot = (left, right, compareChangeTime = true) =>
    right.isFile() && !right.isSymbolicLink() && right.nlink === 1n &&
    left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mode === right.mode && left.mtimeNs === right.mtimeNs &&
    (!compareChangeTime || left.ctimeNs === right.ctimeNs);
  const handle = await open(check.resultPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let bytes;
  try {
    const opened = await handle.stat({ bigint: true });
    // NTFS can finalize change time on the first reopen; identity and write time must still match.
    if (!sameSnapshot(before, opened, process.platform !== 'win32')) {
      throw new Error('native test result changed while opening');
    }
    bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
      if (bytesRead === 0) throw new Error('native test result was truncated while reading');
      offset += bytesRead;
    }
    const { bytesRead: extraBytes } = await handle.read(Buffer.alloc(1), 0, 1, bytes.length);
    if (extraBytes !== 0) throw new Error('native test result grew while reading');
    const after = await handle.stat({ bigint: true });
    await assertUnlinkedPath(check.resultPath);
    const named = await lstat(check.resultPath, { bigint: true });
    if (!sameSnapshot(opened, after) || !sameSnapshot(after, named)) {
      throw new Error('native test result changed while reading');
    }
  } finally {
    await handle.close();
  }
  const assessment = assessHypiumResult(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes), check.nativeRegistrations);
  violations.push(...assessment.violations);
  const captured = join(artifactRoot, `${check.id}.test-result.txt`);
  await writeFile(captured, bytes, { flag: 'wx' });
  return {
    path: captured,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...assessment.counts
  };
}

// This assesses report syntax/cases, not freshness or code completeness.
export function assessHypiumResult(content, registrations) {
  const violations = [];
  const records = [];
  let activeClass = null;
  let pendingTest = null;
  let summary = null;
  for (const line of content.replaceAll('\r\n', '\n').split('\n')) {
    if (line === '') continue;
    if (summary !== null) throw new Error('native test summary must be the final record');
    if (line.startsWith('class=') && line.length > 6 && pendingTest === null) {
      activeClass = line.slice(6);
    } else if (line.startsWith('test=') && line.length > 5 &&
      activeClass !== null && pendingTest === null) {
      pendingTest = line.slice(5);
    } else if (line.startsWith('result=') && line.length > 7 &&
      activeClass !== null && pendingTest !== null) {
      records.push(['', activeClass, pendingTest, line.slice(7)]);
      pendingTest = null;
    } else {
      const match = /^Tests run: (\d+), Failure: (\d+), Error: (\d+), Pass: (\d+), Ignore: (\d+)$/.exec(line);
      if (match === null || pendingTest !== null) {
        throw new Error('native test result contains incomplete or out-of-order class/test/result records');
      }
      summary = match.slice(1).map(Number);
    }
  }
  if (summary === null) throw new Error('native test summary is missing or ambiguous');
  const [tests, failures, errors, passed, ignored] = summary;
  if (tests < 1 || tests !== records.length || passed !== tests ||
    failures !== 0 || errors !== 0 || ignored !== 0 ||
    records.some((record) => record[3] !== 'Success')) {
    violations.push('native test records/counts must be non-empty, complete, passing, and have zero ignored tests');
  }
  const identities = new Set(records.map((record) => `${record[1]}\0${record[2]}`));
  if (identities.size !== records.length) violations.push('native test result contains duplicate case identities');
  for (const suite of registrations) {
    for (const name of suite.cases) {
      if (!suite.suiteNames.some((label) => identities.has(`${label}\0${name}`))) {
        violations.push(`${suite.path}: fresh Hypium result is missing registered case ${name}`);
      }
    }
  }
  return { counts: { tests, passed, failures, errors, ignored }, violations };
}

async function assertUnlinkedPath(path) {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const segment of relative(root, absolute).split(sep)) {
    current = join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`linked path is not allowed: ${current}`);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
}

function inspectScenarioInventory(inventory, acceptance, registrations, violations) {
  if (!Array.isArray(inventory) || acceptance?.requiredRequirementsByScenario === undefined) {
    throw new Error('expected a scenario inventory and the canonical acceptance requirements');
  }
  const required = Object.keys(acceptance.requiredRequirementsByScenario);
  if (required.length === 0) throw new Error('canonical acceptance has no required scenarios');
  const knownAssertions = new Set(inventory.flatMap((scenario) =>
    Array.isArray(scenario?.assertionIds) ? scenario.assertionIds : []));
  const seen = new Set();
  const coverage = [];
  for (const scenario of inventory) {
    const id = scenario?.scenarioId;
    if (!required.includes(id) || seen.has(id)) {
      violations.push(`unknown or duplicate acceptance scenario ${String(id)}`);
      continue;
    }
    seen.add(id);
    if (scenario.defaultRunnerAvailable !== true) {
      violations.push(`${id}: reviewed default physical runner is not implemented`);
    }
    if (!Array.isArray(scenario.implementationBlockers) ||
      scenario.implementationBlockers.some((value) => typeof value !== 'string' || value.trim() === '')) {
      violations.push(`${id}: explicit implementation blocker assessment is missing`);
    } else {
      violations.push(...scenario.implementationBlockers.map((value) =>
        `${id}: implementation blocker ${value}`));
    }
    const assertions = scenario.assertionIds;
    const physicalOnly = scenario.physicalOnlyAssertions;
    if (!nonemptyIdentifiers(assertions) || new Set(assertions).size !== assertions.length ||
      !Array.isArray(physicalOnly) || physicalOnly.some((value) => !assertions.includes(value)) ||
      new Set(physicalOnly).size !== physicalOnly.length ||
      !Array.isArray(scenario.deterministicSupport)) {
      violations.push(`${id}: explicit unique assertion and native/physical coverage obligations are required`);
      continue;
    }
    const observationKind = id.startsWith('connector-') ||
      id === 'table-metadata-compatibility' ? 'connector' :
      id === 'logging-pii-audit' ? 'logs' : id === 'backup-restore-migration' ? 'migration' : 'assertions';
    if (scenario.observationKind !== observationKind ||
      scenario.minimumRepetitions !== (id === 'editor-worker-web-recovery' ? 3 : 1) ||
      scenario.physicalExecutionRequired !== true) {
      violations.push(`${id}: observation, repetition, or physical-execution obligation is incorrect`);
    }
    const supported = new Set();
    for (const support of scenario.deterministicSupport) {
      const native = registrations.find((value) => value.path === support.file);
      if (!native || support.registry !== native.registry ||
        support.registration !== native.registration || !native.suiteNames.includes(support.suite) ||
        !nonemptyIdentifiers(support.cases) || support.cases.some((value) => !native.cases.includes(value)) ||
        !nonemptyIdentifiers(support.assertionIds) ||
        support.assertionIds.some((value) => !knownAssertions.has(value))) {
        violations.push(`${id}: native support must name actually called suites, cases, and assertion obligations`);
        continue;
      }
      for (const value of support.assertionIds) {
        if (assertions.includes(value)) supported.add(value);
      }
    }
    const expectedNative = SCENARIO_NATIVE_SUPPORT.get(id);
    if (expectedNative && !scenario.deterministicSupport.some((support) =>
      support.file === `entry/src/ohosTest/ets/test/sql-editor/${expectedNative[0]}` &&
      support.cases?.includes(expectedNative[1]))) {
      violations.push(`${id}: required native behavior ${expectedNative.join(':')} is missing`);
    }
    if (assertions.some((value) => !supported.has(value) && !physicalOnly.includes(value)) ||
      physicalOnly.some((value) => supported.has(value))) {
      violations.push(`${id}: every assertion must have non-overlapping deterministic or physical-only coverage`);
    }
    coverage.push({
      scenarioId: id,
      assertionIds: assertions,
      deterministicAssertions: [...supported],
      physicalOnlyAssertions: physicalOnly,
      physicalExecutionRequired: true
    });
  }
  for (const id of required) {
    if (!seen.has(id)) violations.push(`acceptance scenario ${id} is missing`);
  }
  return coverage;
}

function nonemptyIdentifiers(values) {
  return Array.isArray(values) && values.length > 0 &&
    values.every((value) => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,160}$/.test(value));
}

function testCounts(output, violations) {
  const counts = {};
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...output.matchAll(new RegExp(`^# ${name} (\\d+)\\r?$`, 'gm'))];
    if (matches.length !== 1) {
      violations.push(`test report is missing an unambiguous ${name} count`);
      return null;
    }
    counts[name] = Number(matches[0][1]);
  }
  if (counts.tests < CODE_COMPLETENESS_CONTRACT.minimumTestsPerSuite ||
    counts.pass !== counts.tests) {
    violations.push('no executed tests or insufficient passing tests in the required suite');
  }
  if (['fail', 'cancelled', 'skipped', 'todo'].some((name) => counts[name] !== 0)) {
    violations.push('required tests must not fail, cancel, skip, or remain todo');
  }
  return counts;
}

function coverageForSource(lcov, path, violations) {
  const records = lcov.replaceAll('\\', '/').split('end_of_record');
  const record = records.find((value) => value.split('\n').includes(`SF:${path}`));
  if (record === undefined) {
    violations.push(`${path}: required implementation was not covered by its behavioral tests`);
    return { path, lines: 0, branches: 0, functionsHit: 0 };
  }
  const count = (name) => Number(new RegExp(`^${name}:(\\d+)\\r?$`, 'm').exec(record)?.[1] ?? NaN);
  const lines = count('LH') / count('LF') * 100;
  const branches = count('BRF') === 0 ? 100 : count('BRH') / count('BRF') * 100;
  const functionsHit = count('FNH');
  if (!(lines >= CODE_COMPLETENESS_CONTRACT.minimumLineCoverage) ||
    !(branches >= CODE_COMPLETENESS_CONTRACT.minimumBranchCoverage) ||
    !(functionsHit > 0)) {
    violations.push(`${path}: required executable coverage is below ` +
      `${CODE_COMPLETENESS_CONTRACT.minimumLineCoverage}% lines / ` +
      `${CODE_COMPLETENESS_CONTRACT.minimumBranchCoverage}% branches or no functions executed`);
  }
  return { path, lines, branches, functionsHit };
}

function executeCommand(check) {
  const env = {};
  for (const key of [
    'PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'ComSpec', 'PATHEXT',
    'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
    'DEVECO_HOME', 'DEVECO_SDK_HOME', 'HARMONYOS_HVIGORW', 'JAVA_HOME'
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.RELEASE_SIGNING_ENABLED = 'false';
  env.RELEASE_AGC_ENABLED = 'false';
  return spawnSync(check.executable, check.args, {
    cwd: check.cwd,
    encoding: 'utf8',
    env,
    windowsHide: true,
    timeout: check.timeout,
    maxBuffer: 64 * 1024 * 1024
  });
}

async function sourceIdentity(root, blockers) {
  const commit = git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const tree = git(root, ['rev-parse', '--verify', `${commit}^{tree}`]).trim();
  const hidden = git(root, ['ls-files', '-v', '-z']).split('\0')
    .filter((entry) => /^[a-zS] /.test(entry));
  if (hidden.length > 0) {
    throw new Error(`assume-unchanged or skip-worktree inputs are not allowed: ${hidden.join(', ')}`);
  }
  const changes = git(root, ['status', '--porcelain=v1', '--untracked-files=all']).trim();
  if (changes !== '') blockers.push(`clean checkout is required: ${changes}`);

  const hash = createHash('sha256');
  const paths = new Set();
  for (const entry of git(root, ['ls-files', '--stage', '-z']).split('\0')) {
    if (entry === '') continue;
    const match = /^(100644|100755) [0-9a-f]{40} 0\t(.+)$/.exec(entry);
    if (!match) throw new Error('all gate inputs must be regular, merged Git blobs');
    const path = match[2];
    const absolute = join(root, ...path.split('/'));
    await assertUnlinkedPath(absolute);
    const metadata = await lstat(absolute);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`${path}: gate input must be a regular file`);
    }
    hash.update(`${match[1]}\0${path}\0`);
    hash.update(await readFile(absolute));
    hash.update('\0');
    paths.add(path);
  }
  return {
    identity: {
      commit,
      tree,
      inputSha256: hash.digest('hex'),
      productionSourceFingerprint: computeProductionSourceFingerprint(root),
      clean: changes === ''
    },
    paths
  };
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function cliOptions(args) {
  const options = {};
  const flags = new Map([
    ['--root', 'root'],
    ['--output', 'outputDirectory'],
    ['--expected-commit', 'expectedCommit']
  ]);
  const usage = 'usage: node tools/evidence/check-mysql-v1-code-complete.mjs ' +
    '[--root PATH] [--output DIRECTORY] [--expected-commit SHA] [--offline-only]';
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--offline-only' && options.offlineOnly === undefined) {
      options.offlineOnly = true;
      continue;
    }
    const key = flags.get(argument);
    if (key === undefined || options[key] !== undefined ||
      !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error(usage);
    }
    options[key] = args[++index];
  }
  if (options.expectedCommit !== undefined && !/^[0-9a-f]{40}$/.test(options.expectedCommit)) {
    throw new Error(`${usage}\n--expected-commit must be a full lowercase Git commit SHA`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await checkMysqlV1CodeComplete(cliOptions(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.exitCode = report.codeComplete ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
