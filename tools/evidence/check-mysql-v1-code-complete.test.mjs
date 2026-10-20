import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, promises as mutableFs } from 'node:fs';
import {
  appendFile, link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CODE_COMPLETENESS_CONTRACT,
  assessHypiumResult,
  checkMysqlV1CodeComplete
} from './check-mysql-v1-code-complete.mjs';
import { releaseConfigurationReadiness } from '../release/check-release-readiness.mjs';
import { blockedReleasePrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const checkerPath = join(repositoryRoot, 'tools', 'evidence/check-mysql-v1-code-complete.mjs');

test('unsigned build binding is required exactly once with an implemented provider', async (t) => {
  const root = await createRunnableFixture(t);
  for (const kind of ['valid', 'missing', 'duplicate', 'unbound', 'blocked']) {
    await t.test(kind, async () => {
      const result = await checkMysqlV1CodeComplete({
        root,
        offlineOnly: true,
        async runCommand(check) {
          const value = await successfulNodeCommand(check);
          if (check.id === 'release-provider-bindings') {
            const assessment = JSON.parse(value.stdout);
            const binding = assessment.operations.find((record) => record.operation === 'build-unsigned');
            if (kind === 'missing') {
              assessment.operations = assessment.operations.filter((record) => record !== binding);
            } else if (kind === 'duplicate') {
              assessment.operations.push({ ...binding });
            } else if (kind === 'unbound') {
              binding.providerIds = [];
            } else if (kind === 'blocked') {
              binding.implementationBlockers = ['UNSIGNED_PROVIDER_REQUIRED'];
            }
            value.stdout = JSON.stringify(assessment);
          }
          return value;
        }
      });
      const bindingCheck = result.checks.find((check) => check.id === 'release-provider-bindings');
      assert.equal(bindingCheck.status, kind === 'valid' ? 'passed' : 'failed');
      if (kind !== 'valid') assert.match(bindingCheck.violations.join('\n'), /build-unsigned:/);
    });
  }
});

test('local APP binding cannot be omitted, duplicated or left without a provider', async (t) => {
  const root = await createRunnableFixture(t);
  for (const kind of ['missing', 'duplicate', 'unbound', 'blocked']) {
    const result = await checkMysqlV1CodeComplete({
      root, offlineOnly: true,
      async runCommand(check) {
        const value = await successfulNodeCommand(check);
        if (check.id === 'release-provider-bindings') {
          const assessment = JSON.parse(value.stdout);
          const binding = assessment.operations.find((record) => record.operation === 'build-app');
          if (kind === 'missing') assessment.operations = assessment.operations.filter((record) => record !== binding);
          if (kind === 'duplicate') assessment.operations.push({ ...binding });
          if (kind === 'unbound') binding.providerIds = [];
          if (kind === 'blocked') binding.implementationBlockers = ['LOCAL_APP_PROVIDER_REQUIRED'];
          value.stdout = JSON.stringify(assessment);
        }
        return value;
      }
    });
    const check = result.checks.find((value) => value.id === 'release-provider-bindings');
    assert.equal(check.status, 'failed', kind);
    assert.match(check.violations.join('\n'), /build-app:/);
  }
});

test('a consistent blocked scaffold is not code complete and does not launch native tools',
  async (t) => {
    const root = await createScaffold(t);
    const configuration = await releaseConfigurationReadiness(root);
    assert.deepEqual(configuration.violations, []);
    assert.equal(configuration.capabilities.hostedCiReady, false);

    const result = await checkMysqlV1CodeComplete({
      root,
      runCommand() {
        assert.fail('missing implementations must stop execution before any command');
      }
    });

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.codeComplete, false);
    assert.match(result.blockers.join('\n'), /mysql-v1-campaign\.mjs.*missing/);
    assert.match(result.blockers.join('\n'), /audit-mysql-v1-logs\.mjs.*missing/);
    assert.match(result.blockers.join('\n'), /verify-mysql-v1-migration\.mjs.*missing/);
    assert.equal(result.externalRequirements.some((requirement) =>
      requirement.id === 'physical-campaign' && requirement.satisfied === false), true);
  });

test('binds an assessment to a clean checkout and rejects a different expected commit',
  async (t) => {
    const root = await createScaffold(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      expectedCommit: '1'.repeat(40)
    });
    assert.equal(result.codeComplete, false);
    assert.equal(result.source.commit, git(root, ['rev-parse', 'HEAD']));
    assert.match(result.blockers.join('\n'), /expected commit.*does not match/);
    assert.match(result.source.inputSha256, /^[0-9a-f]{64}$/);
    assert.match(result.source.productionSourceFingerprint, /^[0-9a-f]{64}$/);

    await writeFixture(root, 'AppScope/app.json5', '{"app":{"vendor":"changed"}}');
    const dirty = await checkMysqlV1CodeComplete({ root });
    assert.equal(dirty.codeComplete, false);
    assert.match(dirty.blockers.join('\n'), /clean checkout.*AppScope\/app\.json5/);
  });

test('comment-only implementation placeholders cannot satisfy the code obligations', async (t) => {
  const root = await createScaffold(t);
  await writeFixture(root, 'tools/evidence/audit-mysql-v1-logs.mjs',
    '// All behavior is elsewhere.\n/* approved = true; */\n');
  const result = await checkMysqlV1CodeComplete({ root });
  assert.equal(result.codeComplete, false);
  assert.match(result.blockers.join('\n'),
    /audit-mysql-v1-logs\.mjs: implementation is empty or comment-only/);
});

test('an exit-zero no-op test command is failed rather than accepted as fresh evidence',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      runCommand: () => ({ status: 0, stdout: '', stderr: '' })
    });
    assert.equal(result.codeComplete, false);
    assert.equal(result.checks[0].status, 'failed');
    assert.match(result.blockers.join('\n'), /test report.*missing|no executed tests/);
    assert.equal(result.checks.some((check) => check.native && check.status === 'passed'), false);
    assert.match(result.reportPath, /report\.json$/);
    const report = JSON.parse(await readFile(result.reportPath, 'utf8'));
    assert.equal(report.runId, result.runId);
    assert.equal(report.codeComplete, false);
  });

test('the CLI emits a fresh incomplete report and rejects flags that bypass required checks',
  async (t) => {
    const root = await createScaffold(t);
    const result = spawnSync(process.execPath, [
      checkerPath, '--root', root, '--offline-only'
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.codeComplete, false);
    assert.equal(report.cleanCheckoutReproduced, false);
    assert.match(report.blockers.join('\n'), /offline-only.*native checks were not run/);
    assert.equal(JSON.parse(await readFile(report.reportPath, 'utf8')).runId, report.runId);

    const bypass = spawnSync(process.execPath, [
      checkerPath, '--root', root, '--skip-native', '--report-input', report.reportPath
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(bypass.status, 1);
    assert.match(bypass.stderr, /usage:/);
  });

test('importing a native suite without calling its registry does not register its tests',
  async (t) => {
    const root = await createRunnableFixture(t);
    await writeFixture(root, 'orcasql_core/src/test/List.test.ets',
      "import core from './core/List.test';\nexport default function testsuite(): void {}\n");
    commitFixture(root);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      runCommand: successfulNodeCommand
    });
    assert.equal(result.codeComplete, false);
    assert.match(result.blockers.join('\n'), /native registration:.*not called|suite is not registered/);
    assert.equal(result.checks[0].status, 'not-run');
  });

test('disabled registry lookalikes and omitted required native cases remain incomplete',
  async (t) => {
    const root = await createRunnableFixture(t);
    const registry = 'entry/src/ohosTest/ets/test/List.test.ets';
    const original = await readFile(join(root, ...registry.split('/')), 'utf8');
    for (const body of [
      '// area0();',
      '/* area0(); */',
      'if (false) { area0(); }'
    ]) {
      await writeFixture(root, registry, original.replace('area0();', body));
      commitFixture(root);
      const result = await checkMysqlV1CodeComplete({
        root, offlineOnly: true, runCommand: successfulNodeCommand
      });
      assert.equal(result.checks[0].status, 'not-run');
      assert.match(result.blockers.join('\n'), /native registration:/);
    }
    await writeFixture(root, registry, original);
    const suitePath = 'entry/src/ohosTest/ets/test/sql-editor/CampaignRecoveryDevice.test.ets';
    const suite = await readFile(join(root, ...suitePath.split('/')), 'utf8');
    await writeFixture(root, suitePath,
      suite.replace('settlesPendingWorkAcrossTerminalFaults', 'unrelatedFixtureCase'));
    commitFixture(root);
    const missingCase = await checkMysqlV1CodeComplete({
      root, offlineOnly: true, runCommand: successfulNodeCommand
    });
    assert.match(missingCase.blockers.join('\n'),
      /required case settlesPendingWorkAcrossTerminalFaults is missing/);
  });

test('a no-op guarded entry cannot pass the independent disabled-effects probe',
  async (t) => {
    const root = await createRunnableFixture(t);
    await writeFixture(root, 'tools/release/materialize-signing.mjs', 'export const run = async () => {};\n');
    commitFixture(root);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      runCommand(check) {
        if (check.id === 'disabled-release-effects') {
          return spawnSync(check.executable, check.args, {
            cwd: check.cwd, encoding: 'utf8', windowsHide: true
          });
        }
        return successfulNodeCommand(check);
      }
    });
    assert.equal(result.codeComplete, false);
    assert.equal(result.checks.find((check) => check.id === 'disabled-release-effects')?.status,
      'failed');
    assert.match(result.blockers.join('\n'), /disabled-release-effects: command failed/);
  });

test('empty scenario inventory cannot substitute for acceptance-mapped behavioral coverage',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      runCommand: (check) => check.id === 'campaign-scenarios'
        ? { status: 0, stdout: '[]\n', stderr: '' }
        : successfulNodeCommand(check)
    });
    assert.equal(result.checks.find((check) => check.id === 'campaign-scenarios')?.status, 'failed');
    assert.match(result.blockers.join('\n'), /acceptance scenario connector-tls-auth is missing/);
  });

test('a provider or capture implementation blocker cannot become an external-only prerequisite',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      async runCommand(check) {
        const value = await successfulNodeCommand(check);
        if (check.id === 'campaign-scenarios') {
          const inventory = JSON.parse(value.stdout);
          const logging = inventory.find((scenario) => scenario.scenarioId === 'logging-pii-audit');
          logging.implementationBlockers = ['native-hilog-contract'];
          logging.defaultRunnerAvailable = false;
          value.stdout = JSON.stringify(inventory);
        }
        return value;
      }
    });
    assert.equal(result.checks.find((check) => check.id === 'campaign-scenarios').status, 'failed');
    assert.match(result.blockers.join('\n'), /logging-pii-audit.*native-hilog-contract/);
    assert.match(result.blockers.join('\n'), /logging-pii-audit.*default.*runner/i);
  });

test('Git assume-unchanged cannot hide a different implementation behind a clean commit',
  async (t) => {
    const root = await createRunnableFixture(t);
    git(root, ['update-index', '--assume-unchanged', 'tools/evidence/audit-mysql-v1-logs.mjs']);
    await writeFixture(root, 'tools/evidence/audit-mysql-v1-logs.mjs',
      'export function implementation() { return true; }\n');
    assert.equal(git(root, ['status', '--porcelain=v1']), '');
    const result = await checkMysqlV1CodeComplete({
      root, offlineOnly: true, runCommand: successfulNodeCommand
    });
    assert.equal(result.checks[0].status, 'not-run');
    assert.match(result.blockers.join('\n'), /assume-unchanged|skip-worktree/);
  });

test('a fresh native success report cannot mask exit-zero Hvigor assertion errors', async (t) => {
  const root = await createRunnableFixture(t);
  const result = await checkMysqlV1CodeComplete({
    root,
    async runCommand(check) {
      const value = await successfulCommand(check);
      if (check.id === 'hypium-orcasql_core') value.stdout += '\nhvigor ERROR: fixture assertion\n';
      return value;
    }
  });
  assert.equal(result.codeComplete, false);
  assert.equal(result.checks.find((check) => check.id === 'hypium-orcasql_core')?.status, 'failed');
  assert.match(result.blockers.join('\n'), /hypium-orcasql_core:.*hvigor ERROR/);
});

test('native report custody rejects a fresh hardlink to a foreign report without deleting either name',
  async (t) => {
    const root = await createRunnableFixture(t);
    const foreignPath = join(root, '.test', 'foreign-hypium-result.txt');
    let resultPath;
    let foreignBytes;
    const result = await checkMysqlV1CodeComplete({
      root,
      async runCommand(check) {
        const value = await successfulCommand(check);
        if (check.id === 'hypium-orcasql_core') {
          resultPath = check.resultPath;
          foreignBytes = await readFile(resultPath);
          await mkdir(dirname(foreignPath), { recursive: true });
          await rename(resultPath, foreignPath);
          await link(foreignPath, resultPath);
        }
        return value;
      }
    });
    const core = result.checks.find((check) => check.id === 'hypium-orcasql_core');
    assert.equal(core.status, 'failed');
    assert.equal(result.codeComplete, false);
    assert.equal(core.nativeEvidence, undefined);
    assert.match(core.violations.join('\n'), /single-link/);
    assert.deepEqual(await readFile(foreignPath), foreignBytes);
    assert.deepEqual(await readFile(resultPath), foreignBytes);
    assert.equal((await lstat(foreignPath, { bigint: true })).nlink, 2n);
    await assert.rejects(readFile(join(dirname(result.reportPath), 'hypium-orcasql_core.test-result.txt')),
      { code: 'ENOENT' });
  });

test('native report custody refuses to invalidate a pre-existing foreign hardlink', async (t) => {
  const root = await createRunnableFixture(t);
  const foreignPath = join(root, '.test', 'foreign-report.txt');
  const target = join(root, 'orcasql_core', '.test', 'default', 'intermediates',
    'test', 'coverage_data', 'test_result.txt');
  const bytes = Buffer.from('foreign report must not be removed or overwritten');
  await mkdir(dirname(foreignPath), { recursive: true });
  await mkdir(dirname(target), { recursive: true });
  await writeFile(foreignPath, bytes);
  await link(foreignPath, target);
  let invoked = false;
  const result = await checkMysqlV1CodeComplete({
    root,
    runCommand(check) {
      if (check.id === 'hypium-orcasql_core') invoked = true;
      return successfulCommand(check);
    }
  });
  const core = result.checks.find((check) => check.id === 'hypium-orcasql_core');
  assert.equal(invoked, false);
  assert.equal(core.status, 'failed');
  assert.equal(core.nativeEvidence, undefined);
  assert.match(core.violations.join('\n'), /single-link before invalidation/);
  assert.deepEqual(await readFile(foreignPath), bytes);
  assert.deepEqual(await readFile(target), bytes);
  assert.equal((await lstat(foreignPath, { bigint: true })).nlink, 2n);
});

test('native report custody refuses a pathname replacement after its size and identity were inspected',
  async (t) => {
    const root = await createRunnableFixture(t);
    const heldPath = join(root, '.test', 'held-native-result.txt');
    const foreignPath = join(root, '.test', 'replacement-native-result.txt');
    const realLstat = mutableFs.lstat;
    let target;
    let pathChecks = 0;
    let bytes;
    let replaced = false;
    const pathMock = t.mock.method(mutableFs, 'lstat', async (path, options) => {
      const metadata = await realLstat(path, options);
      if (path === target && ++pathChecks === 2) {
        await rename(target, heldPath);
        await rename(foreignPath, target);
        replaced = true;
      }
      return metadata;
    });
    syncBuiltinESMExports();
    let result;
    try {
      result = await checkMysqlV1CodeComplete({
        root,
        async runCommand(check) {
          const value = await successfulCommand(check);
          if (check.id === 'hypium-orcasql_core') {
            bytes = await readFile(check.resultPath);
            await mkdir(dirname(foreignPath), { recursive: true });
            await writeFile(foreignPath, bytes);
            target = check.resultPath;
          }
          return value;
        }
      });
    } finally {
      pathMock.mock.restore();
      syncBuiltinESMExports();
    }
    const core = result.checks.find((check) => check.id === 'hypium-orcasql_core');
    assert.equal(replaced, true);
    assert.equal(core.status, 'failed');
    assert.equal(core.nativeEvidence, undefined);
    assert.match(core.violations.join('\n'), /changed while opening/);
    assert.deepEqual(await readFile(heldPath), bytes);
    assert.deepEqual(await readFile(target), bytes);
    assert.notEqual((await lstat(heldPath, { bigint: true })).ino,
      (await lstat(target, { bigint: true })).ino);
    await assert.rejects(readFile(join(dirname(result.reportPath), 'hypium-orcasql_core.test-result.txt')),
      { code: 'ENOENT' });
  });

test('native report custody refuses a linked ancestor without reading or cleaning its target', async (t) => {
  const root = await createRunnableFixture(t);
  const foreignDirectory = join(root, '.test', 'foreign-report-directory');
  let target;
  let bytes;
  const result = await checkMysqlV1CodeComplete({
    root,
    async runCommand(check) {
      const value = await successfulCommand(check);
      if (check.id === 'hypium-orcasql_core') {
        target = check.resultPath;
        bytes = await readFile(target);
        await mkdir(dirname(foreignDirectory), { recursive: true });
        await rename(dirname(target), foreignDirectory);
        await symlink(foreignDirectory, dirname(target), process.platform === 'win32' ? 'junction' : 'dir');
      }
      return value;
    }
  });
  const core = result.checks.find((check) => check.id === 'hypium-orcasql_core');
  assert.equal(core.status, 'failed');
  assert.equal(core.nativeEvidence, undefined);
  assert.match(core.violations.join('\n'), /linked path/);
  assert.deepEqual(await readFile(join(foreignDirectory, 'test_result.txt')), bytes);
  assert.equal((await lstat(dirname(target))).isSymbolicLink(), true);
});

test('native report custody validates exact descriptor snapshots and propagates read and close failures',
  async (t) => {
    const root = await createRunnableFixture(t);
    const target = join(root, 'orcasql_core', '.test', 'default', 'intermediates',
      'test', 'coverage_data', 'test_result.txt');
    const largeIdentity = 2n ** 54n;
    assert.equal(Number(largeIdentity), Number(largeIdentity + 1n));
    const realLstat = mutableFs.lstat;
    const realOpen = mutableFs.open;
    for (const scenario of [
      'stable', 'before-empty', 'before-oversize', 'before-missing', 'open-access',
      'opened-inode', 'opened-device', 'opened-nlink', 'opened-size', 'opened-mtimeNs',
      'after-inode', 'after-device', 'after-nlink', 'after-mtimeNs', 'after-ctimeNs',
      'named-inode', 'named-device', 'named-nlink', 'named-mode', 'named-mtimeNs', 'named-ctimeNs',
      'named-missing', 'named-link', 'read-growth', 'read-truncation', 'read-access', 'close-failure'
    ]) {
      await t.test(scenario, async (boundary) => {
        let armed = false;
        let pathSnapshots = 0;
        let handleSnapshots = 0;
        let opens = 0;
        let reads = 0;
        let closes = 0;
        let expectedBytes;
        let registrations;
        const ioError = (code) => Object.assign(new Error(`synthetic ${code}`), { code });
        function snapshot(metadata, options, phase) {
          assert.deepEqual(options, { bigint: true });
          metadata.dev = largeIdentity;
          metadata.ino = largeIdentity;
          metadata.mtimeNs = 1700000000000000000n;
          metadata.ctimeNs = 1700000000000000000n;
          if (scenario === `${phase}-missing`) throw ioError('ENOENT');
          if (scenario === `${phase}-link`) metadata.isSymbolicLink = () => true;
          for (const field of ['ino', 'dev', 'nlink', 'size', 'mode', 'mtimeNs', 'ctimeNs']) {
            const label = field === 'ino' ? 'inode' : field === 'dev' ? 'device' : field;
            if (scenario === `${phase}-${label}`) metadata[field] += 1n;
          }
          if (scenario === 'before-empty' && phase === 'before') metadata.size = 0n;
          if (scenario === 'before-oversize' && phase === 'before') metadata.size = 16n * 1024n * 1024n + 1n;
          return metadata;
        }
        const pathMock = boundary.mock.method(mutableFs, 'lstat', async (path, options) => {
          const metadata = await realLstat(path, options);
          return armed && path === target && options?.bigint
            ? snapshot(metadata, options, ++pathSnapshots === 1 ? 'before' : 'named')
            : metadata;
        });
        const openMock = boundary.mock.method(mutableFs, 'open', async (path, flags) => {
          if (!armed || path !== target) return realOpen(path, flags);
          opens++;
          assert.equal(flags, constants.O_RDONLY |
            (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
          if (scenario === 'open-access') throw ioError('EACCES');
          const handle = await realOpen(path, flags);
          return {
            async stat(options) {
              return snapshot(await handle.stat(options), options,
                ++handleSnapshots === 1 ? 'opened' : 'after');
            },
            async read(buffer, offset, length, position) {
              reads++;
              assert.ok(buffer.length <= 16 * 1024 * 1024);
              assert.ok(length <= 64 * 1024);
              if (scenario === 'read-access') throw ioError('EACCES');
              if (scenario === 'read-truncation' && reads === 1) {
                await truncate(target, expectedBytes.length - 1);
              }
              const value = await handle.read(buffer, offset, length, position);
              if (scenario === 'read-growth' && reads === 1) await appendFile(target, '\nforeign');
              return value;
            },
            async close() {
              closes++;
              await handle.close();
              if (scenario === 'close-failure') throw ioError('EIO');
            }
          };
        });
        syncBuiltinESMExports();
        let result;
        try {
          result = await checkMysqlV1CodeComplete({
            root,
            async runCommand(check) {
              const value = await successfulCommand(check);
              if (check.id === 'hypium-orcasql_core') {
                expectedBytes = await readFile(target);
                registrations = check.nativeRegistrations;
                armed = true;
              }
              return value;
            }
          });
        } finally {
          pathMock.mock.restore();
          openMock.mock.restore();
          syncBuiltinESMExports();
        }
        const core = result.checks.find((check) => check.id === 'hypium-orcasql_core');
        if (scenario === 'stable') {
          assert.equal(core.status, 'passed', core.violations.join('\n'));
          assert.deepEqual(await readFile(core.nativeEvidence.path), expectedBytes);
          assert.equal(core.nativeEvidence.sha256,
            createHash('sha256').update(expectedBytes).digest('hex'));
          assert.equal(core.nativeEvidence.tests,
            assessHypiumResult(expectedBytes.toString('utf8'), registrations).counts.tests);
          assert.equal(result.codeComplete, true);
        } else {
          assert.equal(core.status, 'failed', scenario);
          assert.equal(result.codeComplete, false);
          assert.equal(core.nativeEvidence, undefined);
          assert.match(core.violations.join('\n'), /fresh native test result is missing or invalid/);
          await assert.rejects(readFile(join(dirname(result.reportPath), 'hypium-orcasql_core.test-result.txt')),
            { code: 'ENOENT' });
        }
        assert.equal(opens, scenario.startsWith('before-') ? 0 : 1);
        assert.equal(closes, opens > 0 && scenario !== 'open-access' ? 1 : 0);
        if (scenario.startsWith('before-') || scenario.startsWith('opened-')) assert.equal(reads, 0);
      });
    }
  });

test('stale and partial native reports cannot replace a fresh complete execution', async (t) => {
  const root = await createRunnableFixture(t);
  const resultPath = join(root, 'orcasql_core', '.test', 'default', 'intermediates',
    'test', 'coverage_data', 'test_result.txt');
  await mkdir(dirname(resultPath), { recursive: true });
  await writeFile(resultPath, 'class=Fixture0\ntest=exercisesFixtureBehavior\nresult=Success\n' +
    'Tests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0\n');
  const stale = await checkMysqlV1CodeComplete({
    root,
    runCommand(check) {
      if (check.id === 'hypium-orcasql_core') {
        return { status: 0, stdout: 'PASSED orcasql_core\nAll ArkTS unit tests passed.\n', stderr: '' };
      }
      return successfulCommand(check);
    }
  });
  assert.match(stale.blockers.join('\n'), /fresh native test result is missing or invalid/);
  await assert.rejects(readFile(resultPath), { code: 'ENOENT' });

  const partial = await checkMysqlV1CodeComplete({
    root,
    async runCommand(check) {
      const value = await successfulCommand(check);
      if (check.id === 'hypium-orcasql_core') {
        await writeFile(check.resultPath, 'Tests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0\n');
      }
      return value;
    }
  });
  assert.match(partial.blockers.join('\n'), /records\/counts must be non-empty, complete/);
  assert.match(partial.blockers.join('\n'), /missing registered case/);
  assert.notEqual(stale.runId, partial.runId);
});

test('failed native result invalidation prevents invocation and cannot reuse the old path', async (t) => {
  const root = await createRunnableFixture(t);
  const resultPath = join(root, 'orcasql_core', '.test', 'default', 'intermediates',
    'test', 'coverage_data', 'test_result.txt');
  await mkdir(resultPath, { recursive: true });
  let invoked = false;
  const result = await checkMysqlV1CodeComplete({
    root,
    runCommand(check) {
      if (check.id === 'hypium-orcasql_core') invoked = true;
      return successfulCommand(check);
    }
  });
  assert.equal(invoked, false);
  assert.match(result.blockers.join('\n'), /regular file before invalidation/);
});

test('grouped native results reject missing, overlapping, and post-summary case records', async (t) => {
  const root = await createRunnableFixture(t);
  for (const content of [
    'test=orphan\nresult=Success\nTests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0\n',
    'class=Fixture0\ntest=missing\nclass=Fixture1\nTests run: 0, Failure: 0, Error: 0, Pass: 0, Ignore: 0\n',
    'class=Fixture0\ntest=first\ntest=second\nresult=Success\nTests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0\n',
    'class=Fixture0\ntest=first\nresult=Success\nTests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0\nclass=late\n'
  ]) {
    const result = await checkMysqlV1CodeComplete({
      root,
      async runCommand(check) {
        const value = await successfulCommand(check);
        if (check.id === 'hypium-orcasql_core') await writeFile(check.resultPath, content);
        return value;
      }
    });
    assert.equal(result.checks.find((check) => check.id === 'hypium-orcasql_core').status, 'failed');
    assert.match(result.blockers.join('\n'), /out-of-order|summary must be the final record/);
  }
});

test('grouped SDK report assessment rejects duplicate identities and wrong classes without granting freshness',
  () => {
    const registrations = [{ path: 'core/example.test.ets', suiteNames: ['Example'], cases: ['one', 'two'] }];
    const valid = 'class=Example\r\ntest=one\r\nresult=Success\r\ntest=two\r\nresult=Success\r\n' +
      'Tests run: 2, Failure: 0, Error: 0, Pass: 2, Ignore: 0\r\n';
    const assessment = assessHypiumResult(valid, registrations);
    assert.deepEqual(assessment, {
      counts: { tests: 2, passed: 2, failures: 0, errors: 0, ignored: 0 }, violations: []
    });
    assert.equal(Object.hasOwn(assessment, 'codeComplete'), false);
    assert.match(assessHypiumResult(valid.replace('test=two', 'test=one'), registrations)
      .violations.join('\n'), /duplicate case identities/);
    assert.match(assessHypiumResult(valid.replace('class=Example', 'class=Wrong'), registrations)
      .violations.join('\n'), /missing registered case/);
    assert.throws(() => assessHypiumResult(valid.split('Tests run:')[0], registrations),
      /summary is missing/);
    assert.match(assessHypiumResult(valid.replace('Ignore: 0', 'Ignore: 1'), registrations)
      .violations.join('\n'), /zero ignored tests/);
    assert.match(assessHypiumResult(valid.replace('result=Success', 'result=Failure'), registrations)
      .violations.join('\n'), /complete, passing/);
  });

test('skipped, todo, failed, and timed-out required Node checks never become passing evidence',
  async (t) => {
    const root = await createRunnableFixture(t);
    for (const failure of ['skipped', 'todo', 'fail', 'cancelled', 'timeout']) {
      const result = await checkMysqlV1CodeComplete({
        root,
        async runCommand(check) {
          const value = await successfulCommand(check);
          if (failure === 'timeout') return { ...value, status: null, error: new Error('fixture timeout') };
          value.stdout = value.stdout.replace(`# ${failure} 0`, `# ${failure} 1`)
            .replace('# pass 2', '# pass 1');
          return value;
        }
      });
      assert.equal(result.checks[0].status, 'failed');
      assert.equal(result.checks.filter((check) => check.native)
        .every((check) => check.status === 'not-run'), true);
      assert.match(result.blockers.join('\n'), /must not fail|could not complete/);
    }
  });

test('changing a tracked source while checks run invalidates their otherwise passing results',
  async (t) => {
    const root = await createRunnableFixture(t);
    let changed = false;
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      async runCommand(check) {
        if (!changed) {
          changed = true;
          await writeFixture(root, 'tools/evidence/audit-mysql-v1-logs.mjs',
            'export function implementation(value) { return value - 1; }\n');
        }
        return successfulCommand(check);
      }
    });
    assert.equal(result.codeComplete, false);
    assert.equal(result.cleanCheckoutReproduced, false);
    assert.match(result.blockers.join('\n'), /source identity changed during the assessment/);
  });

test('injected orchestration and FileSink-only coverage do not imply implemented release or log providers',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      async runCommand(check) {
        if (check.id === 'release-provider-bindings') {
          return {
            status: 0, stderr: '', stdout: JSON.stringify({
              schemaVersion: 1,
              operations: ['materialize-signing', 'run-fallback-signing', 'agc-publish'].map((operation) =>
                ({ operation, providerIds: [], implementationBlockers: ['RELEASE_PROVIDER_REQUIRED'] }))
            })
          };
        }
        if (check.id === 'logging-capture-coverage') {
          return {
            status: 0, stderr: '', stdout: JSON.stringify({
              requiredSources: ['main-file', 'engine-file', 'native-hilog'],
              supportedSources: ['main-file', 'engine-file'],
              unsupportedSources: ['native-hilog'],
              complete: false
            })
          };
        }
        return successfulCommand(check);
      }
    });
    assert.equal(result.codeComplete, false);
    assert.match(result.blockers.join('\n'), /materialize-signing.*RELEASE_PROVIDER_REQUIRED/);
    assert.match(result.blockers.join('\n'), /agc-publish.*default provider/);
    assert.match(result.blockers.join('\n'), /logging.*native-hilog/);
    assert.equal(result.checks.find((check) => check.id === 'logging-capture-coverage')?.status, 'failed');
  });

test('all fresh code obligations can pass without granting physical or delivery certification',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({ root, runCommand: successfulCommand });
    assert.equal(result.codeComplete, true, result.blockers.join('\n'));
    assert.equal(result.cleanCheckoutReproduced, true);
    assert.equal(result.checks.every((check) => check.status === 'passed'), true);
    assert.equal(result.externalRequirements.every((requirement) =>
      requirement.satisfied === false && requirement.evaluated === false), true);
    assert.equal((await releaseConfigurationReadiness(await createScaffold(t)))
      .capabilities.signingReady, false);
    assert.equal(result.source.commit, git(root, ['rev-parse', 'HEAD']));
    assert.equal(JSON.parse(await readFile(result.reportPath, 'utf8')).codeComplete, true);
  });

test('matching artifact hashes without the required package members are not native build proof',
  async (t) => {
    const root = await createRunnableFixture(t);
    const result = await checkMysqlV1CodeComplete({
      root,
      async runCommand(check) {
        const value = await successfulCommand(check);
        if (check.id === 'native-artifact-shapes') {
          const artifacts = JSON.parse(value.stdout);
          artifacts[0].members = [{ path: 'placeholder.txt', type: 'file', byteLength: 1 }];
          value.stdout = JSON.stringify(artifacts);
        }
        return value;
      }
    });
    assert.equal(result.codeComplete, false);
    assert.match(result.blockers.join('\n'), /build-core\.har:.*required package members/);
  });

test('ignored untracked implementation files cannot repair a missing committed source', async (t) => {
  const root = await createRunnableFixture(t);
  git(root, ['rm', '--cached', 'tools/evidence/audit-mysql-v1-logs.mjs']);
  await writeFixture(root, '.gitignore',
    '**/build\n**/.test\n/tools/evidence/audit-mysql-v1-logs.mjs\n');
  commitFixture(root);
  assert.equal(git(root, ['status', '--porcelain=v1']), '');
  const result = await checkMysqlV1CodeComplete({
    root, offlineOnly: true, runCommand: successfulCommand
  });
  assert.match(result.blockers.join('\n'), /audit-mysql-v1-logs\.mjs:.*must be tracked/);
  assert.equal(result.checks[0].status, 'not-run');
});

test('shared native suite capabilities count only toward the current scenario assertions', async (t) => {
  const root = await createRunnableFixture(t);
  const result = await checkMysqlV1CodeComplete({
    root,
    offlineOnly: true,
    async runCommand(check) {
      const value = await successfulCommand(check);
      if (check.id === 'campaign-scenarios') {
        const inventory = JSON.parse(value.stdout);
        const font = inventory.find((scenario) => scenario.scenarioId === 'editor-font-scaling');
        font.assertionIds.push('shared-native-observation');
        font.physicalOnlyAssertions.push('shared-native-observation');
        inventory.find((scenario) => scenario.scenarioId === 'worker-exit-recovery')
          .deterministicSupport[0].assertionIds.push('shared-native-observation');
        value.stdout = JSON.stringify(inventory);
      }
      return value;
    }
  });
  const check = result.checks.find((check) => check.id === 'campaign-scenarios');
  assert.equal(check.status, 'passed', result.blockers.join('\n'));
  assert.deepEqual(check.scenarioCoverage.find((scenario) =>
    scenario.scenarioId === 'worker-exit-recovery').deterministicAssertions, ['fixture-observation']);
});

test('ordinary behavioral execution is mandatory before the separate coverage pass', async (t) => {
  const root = await createRunnableFixture(t);
  const result = await checkMysqlV1CodeComplete({
    root, offlineOnly: true, runCommand: successfulCommand
  });
  const behavior = result.checks.find((check) => check.id === 'audit-mysql-v1-logs');
  const coverage = result.checks.find((check) => check.id === 'coverage-audit-mysql-v1-logs');
  assert.equal(behavior.status, 'passed');
  assert.equal(behavior.command.includes('--experimental-test-coverage'), false);
  assert.equal(coverage?.status, 'passed');
  assert.equal(coverage.command.includes('--experimental-test-coverage'), true);
  assert.equal(result.checks.indexOf(behavior) < result.checks.indexOf(coverage), true);
});

test('build and package implementations require separate executable coverage', async (t) => {
  const root = await createRunnableFixture(t);
  const commands = [];
  const result = await checkMysqlV1CodeComplete({
    root, offlineOnly: true,
    runCommand(check) {
      commands.push(check);
      return successfulCommand(check);
    }
  });
  for (const name of ['build-unsigned', 'toolchain-zip', 'build-app', 'app-release-artifact']) {
    const ordinary = commands.find((check) => check.id === name);
    const coverage = commands.find((check) => check.id === `coverage-${name}`);
    assert(ordinary && coverage);
    assert.deepEqual(ordinary.sources, []);
    assert.deepEqual(coverage.sources, [`tools/release/${name}.mjs`]);
    assert(coverage.args.includes('--experimental-test-coverage'));
    assert(commands.indexOf(ordinary) < commands.indexOf(coverage));
    assert.equal(result.checks.find((check) => check.id === `coverage-${name}`).status, 'passed');
  }
  const launcher = commands.find((check) => check.id === 'invoke-local-app-release');
  assert(launcher);
  assert.deepEqual(launcher.sources, []);
  assert.equal(commands.some((check) => check.id === 'coverage-invoke-local-app-release'), false);
});

test('HDC and version preparation deadlines cover slow fixtures without raising unrelated suites',
  async (t) => {
    const root = await createRunnableFixture(t);
    const commands = [];
    await checkMysqlV1CodeComplete({
      root, offlineOnly: true,
      runCommand(check) {
        commands.push(check);
        return successfulCommand(check);
      }
    });
    const ordinary = commands.find((check) => check.id === 'mysql-v1-hdc-install');
    const coverage = commands.find((check) => check.id === 'coverage-mysql-v1-hdc-install');
    for (const check of [ordinary, coverage]) {
      assert.ok(Number.isSafeInteger(check.timeout));
      assert.equal(check.timeout, 600_000, check.id);
      assert.ok(check.timeout > 370_156.5612, `${check.id}: ${check.timeout}ms deadline`);
    }
    assert.equal(ordinary.args.includes('--experimental-test-coverage'), false);
    assert.equal(coverage.args.includes('--experimental-test-coverage'), true);
    assert.deepEqual(ordinary.sources, []);
    assert.deepEqual(coverage.sources, ['tools/evidence/mysql-v1-hdc-install.mjs']);
    assert.ok(commands.indexOf(ordinary) < commands.indexOf(coverage));
    const version = commands.find((check) => check.id === 'prepare-release-version');
    const versionCoverage = commands.find((check) => check.id === 'coverage-prepare-release-version');
    for (const check of [version, versionCoverage]) {
      assert.equal(check.timeout, 900_000, check.id);
      assert.ok(check.timeout > 693_851.7892, `${check.id}: ${check.timeout}ms deadline`);
    }
    assert.deepEqual(version.sources, []);
    assert.deepEqual(versionCoverage.sources, ['tools/release/prepare-release-version.mjs']);
    assert.ok(commands.indexOf(version) < commands.indexOf(versionCoverage));
    const slow = new Set([ordinary.id, coverage.id, version.id, versionCoverage.id]);
    for (const check of commands.filter((check) =>
      check.kind === 'node-test' && !slow.has(check.id))) {
      assert.equal(check.timeout, 300_000, check.id);
    }
  });

test('suite-specific deadlines still record and halt on real timeouts, nonzero exits, and incomplete TAP',
  async (t) => {
    const root = await createRunnableFixture(t);
    for (const id of ['mysql-v1-hdc-install', 'coverage-mysql-v1-hdc-install',
      'prepare-release-version', 'coverage-prepare-release-version']) {
      for (const failure of ['timeout', 'nonzero', 'incomplete-tap']) {
        await t.test(`${id}: ${failure}`, async () => {
          const executed = [];
          let processResult;
          const result = await checkMysqlV1CodeComplete({
            root,
            async runCommand(check) {
              executed.push(check.id);
              const output = await successfulCommand(check);
              if (check.id !== id) return output;
              const stdout = failure === 'incomplete-tap'
                ? 'TAP version 13\nok 1 - unfinished report\n'
                : output.stdout;
              processResult = spawnSync(process.execPath, ['-e',
                `process.stdout.write(${JSON.stringify(stdout)});` +
                (failure === 'timeout' ? 'setInterval(() => {}, 1000);' :
                  failure === 'nonzero' ? 'process.exitCode = 7;' : '')
              ], { encoding: 'utf8', windowsHide: true, timeout: failure === 'timeout' ? 250 : 10_000 });
              return processResult;
            }
          });
          const failedIndex = result.checks.findIndex((check) => check.id === id);
          const failed = result.checks[failedIndex];
          assert.equal(failed.status, 'failed');
          assert.equal(failed.exitCode, failure === 'timeout' ? null : failure === 'nonzero' ? 7 : 0);
          assert.equal(result.codeComplete, false);
          assert.equal(executed.at(-1), id);
          assert.ok(result.checks.slice(failedIndex + 1).every((check) => check.status === 'not-run'));
          if (failure === 'timeout') assert.equal(processResult.error?.code, 'ETIMEDOUT');
          assert.match(failed.violations.join('\n'), failure === 'timeout' ? /could not complete.*ETIMEDOUT/ :
            failure === 'nonzero' ? /command failed \(exit 7/ : /missing an unambiguous tests count/);
          assert.equal(await readFile(failed.log.path, 'utf8'),
            `${processResult.stdout ?? ''}${processResult.stderr ?? ''}`);
          const persisted = JSON.parse(await readFile(result.reportPath, 'utf8'));
          assert.deepEqual(persisted.checks, result.checks);
          assert.equal(persisted.codeComplete, false);
        });
      }
    }
  });

test('HDC coverage still requires its source, 80% lines, 60% branches, and executed functions',
  async (t) => {
    const root = await createRunnableFixture(t);
    for (const [name, source, lines, branches, functions, expected] of [
      ['missing report', null, 100, 100, 2, /fresh coverage report is missing/],
      ['missing source', 'tools/not-the-install.mjs', 100, 100, 2, /required implementation was not covered/],
      ['line floor', 'tools/evidence/mysql-v1-hdc-install.mjs', 79, 100, 2, /below 80% lines \/ 60% branches/],
      ['branch floor', 'tools/evidence/mysql-v1-hdc-install.mjs', 100, 59, 2, /below 80% lines \/ 60% branches/],
      ['no functions', 'tools/evidence/mysql-v1-hdc-install.mjs', 100, 100, 0, /no functions executed/],
      ['exact floors', 'tools/evidence/mysql-v1-hdc-install.mjs', 80, 60, 1, null]
    ]) {
      await t.test(name, async () => {
        const result = await checkMysqlV1CodeComplete({
          root,
          async runCommand(check) {
            const output = await successfulCommand(check);
            if (check.id === 'coverage-mysql-v1-hdc-install') {
              if (source === null) {
                await rm(check.coveragePath);
              } else {
                await writeFile(check.coveragePath,
                  `SF:${source}\nFNF:2\nFNH:${functions}\nLF:100\nLH:${lines}\n` +
                  `BRF:100\nBRH:${branches}\nend_of_record\n`);
              }
            }
            return output;
          }
        });
        assert.equal(result.checks.find((check) => check.id === 'mysql-v1-hdc-install').status, 'passed');
        const index = result.checks.findIndex((check) => check.id === 'coverage-mysql-v1-hdc-install');
        const coverage = result.checks[index];
        assert.equal(coverage.status, expected === null ? 'passed' : 'failed');
        assert.equal(result.codeComplete, expected === null);
        if (expected !== null) {
          assert.match(coverage.violations.join('\n'), expected);
          assert.ok(result.checks.slice(index + 1).every((check) => check.status === 'not-run'));
        } else {
          assert.deepEqual(coverage.coverage, [{
            path: source, lines: 80, branches: 60, functionsHit: 1
          }]);
        }
      });
    }
  });

test('release policy is required implementation with its own behavioral coverage mapping', () => {
  assert.ok(CODE_COMPLETENESS_CONTRACT.implementations.includes('tools/release/release-policy.mjs'));
  assert.deepEqual(CODE_COMPLETENESS_CONTRACT.nodeSuites.find(
    (suite) => suite.path === 'tools/release/release-workflow.test.mjs').sources, ['tools/release/release-policy.mjs']);
});

test('missing or insufficient policy coverage cannot be replaced by passing ordinary tests', async (t) => {
  for (const kind of ['missing', 'below-floor']) {
    await t.test(kind, async (subtest) => {
      const root = await createRunnableFixture(subtest);
      let coverageRuns = 0;
      const result = await checkMysqlV1CodeComplete({
        root, offlineOnly: true,
        async runCommand(check) {
          const output = await successfulCommand(check);
          if (check.id === 'coverage-release-workflow') {
            coverageRuns++;
            await writeFile(check.coveragePath, kind === 'missing'
              ? 'SF:tools/not-the-policy.mjs\nFNF:2\nFNH:2\nLF:10\nLH:10\nBRF:2\nBRH:2\nend_of_record\n'
              : 'SF:tools/release/release-policy.mjs\nFNF:2\nFNH:1\nLF:10\nLH:7\nBRF:2\nBRH:1\nend_of_record\n');
          }
          return output;
        }
      });
      assert.equal(coverageRuns, 1);
      assert.equal(result.checks.find((check) => check.id === 'release-workflow').status, 'passed');
      assert.equal(result.checks.find((check) => check.id === 'coverage-release-workflow').status, 'failed');
      assert.equal(result.codeComplete, false);
      assert.match(result.blockers.join('\n'), kind === 'missing'
        ? /release-policy\.mjs: required implementation was not covered/
        : /release-policy\.mjs: required executable coverage is below 80% lines \/ 60% branches/);
    });
  }
});

test('missing public campaign test registration blocks execution even when its files exist',
  async (t) => {
    const root = await createRunnableFixture(t);
    const packagePath = join(root, 'package.json');
    const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
    delete manifest.scripts['test:mysql-v1-campaign'];
    await writeFile(packagePath, JSON.stringify(manifest));
    commitFixture(root);
    const result = await checkMysqlV1CodeComplete({
      root, offlineOnly: true, runCommand: successfulCommand
    });
    assert.equal(result.checks[0].status, 'not-run');
    assert.match(result.blockers.join('\n'), /package script test:mysql-v1-campaign must equal/);
  });

test('web checks preserve the canonical package working directory without rewriting generated assets',
  async (t) => {
    const root = await createRunnableFixture(t);
    const contexts = [];
    await checkMysqlV1CodeComplete({
      root,
      offlineOnly: true,
      runCommand(check) {
        if (['sql-editor-behavior', 'generated-editor-assets'].includes(check.id)) {
          contexts.push({ id: check.id, cwd: check.cwd, args: check.args });
        }
        return successfulCommand(check);
      }
    });
    assert.deepEqual(contexts, [
      {
        id: 'sql-editor-behavior',
        cwd: join(root, 'tools', 'sql-editor-web'),
        args: ['scripts/test.mjs']
      },
      {
        id: 'generated-editor-assets',
        cwd: join(root, 'tools', 'sql-editor-web'),
        args: ['scripts/check-generated.mjs']
      }
    ]);
  });

async function successfulCommand(check) {
  if (check.kind === 'native-artifacts') {
    const artifactRoot = check.args.at(-1);
    const artifacts = [];
    for (const path of ['build-core.har', 'build-entry.hap', 'build-target-tests.hap']) {
      const content = await readFile(join(artifactRoot, path));
      artifacts.push({
        path, format: path.endsWith('.har') ? 'tar.gz' : 'zip', byteLength: content.byteLength,
        sha256: createHash('sha256').update(content).digest('hex'),
        members: (path.endsWith('.har')
          ? ['package/Index.d.ets', 'package/oh-package.json5', 'package/ets/modules.abc',
            'package/src/main/module.json']
          : ['module.json', 'ets/modules.abc', 'resources.index', 'pack.info'])
          .map((path) => ({ path, type: 'file', byteLength: 1 }))
      });
    }
    return { status: 0, stderr: '', stdout: JSON.stringify(artifacts) };
  }
  if (check.kind === 'native-build') {
    const path = join(check.cwd, ...check.outputPath.split('/'));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fresh synthetic build artifact');
    return { status: 0, stdout: 'BUILD SUCCESSFUL\n', stderr: '' };
  }
  if (check.kind === 'native-unit') {
    const groups = check.nativeRegistrations.map((suite) =>
      `class=${suite.suiteNames[0]}\n` +
      suite.cases.map((name) => `test=${name}\nresult=Success\n`).join(''));
    const count = check.nativeRegistrations.reduce((total, suite) => total + suite.cases.length, 0);
    await mkdir(dirname(check.resultPath), { recursive: true });
    await writeFile(check.resultPath, groups.join('') +
      `Tests run: ${count}, Failure: 0, Error: 0, Pass: ${count}, Ignore: 0\n`);
    return { status: 0, stdout: `PASSED ${check.module}\nAll ArkTS unit tests passed.\n`, stderr: '' };
  }
  return successfulNodeCommand(check);
}

async function successfulNodeCommand(check) {
  const consistencyOutputs = new Map([
    ['repository-consistency', 'Repository consistency checks passed.'],
    ['mysql-evidence', 'MySQL v1 evidence passed.'],
    ['mysql-projections', 'MySQL v1 evidence projections are current.'],
    ['generated-editor-assets', 'Generated SQL editor assets are current.']
  ]);
  if (consistencyOutputs.has(check.id)) {
    return { status: 0, stderr: '', stdout: consistencyOutputs.get(check.id) + '\n' };
  }
  if (check.id === 'release-provider-bindings') {
    return {
      status: 0, stderr: '', stdout: JSON.stringify({
        schemaVersion: 1,
        operations: ['setup-harmonyos', 'build-unsigned', 'build-app', 'release-har', 'set-app-version',
          'materialize-signing', 'run-fallback-signing', 'agc-publish'].map((operation) =>
          ({ operation, providerIds: ['fixture-provider'], implementationBlockers: [] }))
      })
    };
  }
  if (check.id === 'logging-capture-coverage') {
    return {
      status: 0, stderr: '', stdout: JSON.stringify({
        requiredSources: ['main-file', 'engine-file', 'native-hilog'],
        supportedSources: ['main-file', 'engine-file', 'native-hilog'],
        unsupportedSources: [],
        complete: true
      })
    };
  }
  if (check.id === 'disabled-release-effects') {
    return {
      status: 0, stdout: 'Disabled release operations accessed no adapter or factory.\n', stderr: ''
    };
  }
  if (check.id === 'campaign-scenarios') {
    const acceptance = JSON.parse(await readFile(
      join(check.cwd, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
    const nativeFiles = new Map([
      ['worker-exit-recovery', 'CampaignRecoveryDevice.test.ets'],
      ['editor-retained-state', 'WorkspaceDevice.test.ets'],
      ['editor-mixed-profile', 'WorkspaceDevice.test.ets'],
      ['editor-large-grid', 'LargeGridDevice.test.ets'],
      ['editor-worker-web-recovery', 'CampaignRecoveryDevice.test.ets']
    ]);
    const inventory = Object.keys(acceptance.requiredRequirementsByScenario).map((scenarioId) => {
      const native = check.nativeRegistrations.find((suite) =>
        suite.path.endsWith(`/${nativeFiles.get(scenarioId)}`));
      return {
        scenarioId,
        assertionIds: ['fixture-observation'],
        observationKind: scenarioId.startsWith('connector-') ||
          scenarioId === 'table-metadata-compatibility' ? 'connector' :
          scenarioId === 'logging-pii-audit' ? 'logs' :
            scenarioId === 'backup-restore-migration' ? 'migration' : 'assertions',
        minimumRepetitions: scenarioId === 'editor-worker-web-recovery' ? 3 : 1,
        physicalExecutionRequired: true,
        defaultRunnerAvailable: true,
        implementationBlockers: [],
        deterministicSupport: native ? [{
          file: native.path,
          registry: native.registry,
          registration: native.registration,
          suite: native.suiteNames[0],
          cases: native.cases,
          assertionIds: ['fixture-observation']
        }] : [],
        physicalOnlyAssertions: native ? [] : ['fixture-observation']
      };
    });
    return { status: 0, stdout: JSON.stringify(inventory), stderr: '' };
  }
  if (check.sources.length > 0) {
    await writeFile(check.coveragePath, check.sources.map((path) =>
      `SF:${path}\nFNF:2\nFNH:2\nLF:10\nLH:10\nBRF:2\nBRH:2\nend_of_record\n`).join(''));
  }
  return {
    status: 0,
    stdout: 'TAP version 13\nok 1 - valid input\nok 2 - invalid input\n1..2\n' +
      '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
    stderr: ''
  };
}

async function createRunnableFixture(t) {
  const root = await createScaffold(t);
  await writeFixture(root, 'release/contracts/mysql-v1-acceptance.json',
    await readFile(join(repositoryRoot, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
  for (const path of CODE_COMPLETENESS_CONTRACT.implementations) {
    await writeFixture(root, path, `
export function implementation(value) {
  if (!value) throw new Error('fixture input is required');
  return value + 1;
}
`);
  }
  for (const suite of CODE_COMPLETENESS_CONTRACT.nodeSuites) {
    await writeFixture(root, suite.path, `
import assert from 'node:assert/strict';
import test from 'node:test';
test('accepts a valid fixture', () => assert.equal(1 + 1, 2));
test('rejects an invalid fixture', () => assert.throws(() => JSON.parse('{')));
`);
  }
  const registries = new Map();
  for (const [index, suite] of CODE_COMPLETENESS_CONTRACT.nativeSuites.entries()) {
    const cases = suite.cases.length > 0 ? suite.cases : ['exercisesFixtureBehavior'];
    await writeFixture(root, `${suite.root}/${suite.path}`, `
import { describe, it, expect } from '@ohos/hypium';
export default function suite${index}(): void {
  describe('Fixture${index}', () => {
    ${cases.map((name) => `
    it('${name}', 0, () => {
      expect(1).assertEqual(1);
    });`).join('\n')}
  });
}
`);
    const area = suite.path.split('/')[0];
    const registry = `${suite.root}/${area}/List.test.ets`;
    const entries = registries.get(registry) ?? [];
    entries.push([`suite${index}`, `./${suite.path.slice(area.length + 1, -4)}`]);
    registries.set(registry, entries);
  }
  const roots = new Map();
  for (const [path, entries] of registries) {
    await writeFixture(root, path, registrySource(entries));
    const parts = path.split('/');
    const area = parts.at(-2);
    const rootRegistry = [...parts.slice(0, -2), 'List.test.ets'].join('/');
    const rootEntries = roots.get(rootRegistry) ?? [];
    rootEntries.push([`area${rootEntries.length}`, `./${area}/List.test`]);
    roots.set(rootRegistry, rootEntries);
  }
  for (const [path, entries] of roots) {
    await writeFixture(root, path, registrySource(entries));
  }
  await writeFixture(root, 'package.json',
    JSON.stringify({ scripts: {
      ...CODE_COMPLETENESS_CONTRACT.packageScripts,
      'test:mysql-v1-campaign':
        'node --test --test-concurrency=1 tools/evidence/mysql-v1-campaign.test.mjs tools/evidence/mysql-v1-hdc-install.test.mjs'
    } }));
  commitFixture(root);
  return root;
}

function registrySource(entries) {
  return entries.map(([name, path]) => `import ${name} from '${path}';`).join('\n') +
    '\nexport default function testsuite(): void {\n' +
    entries.map(([name]) => `  ${name}();`).join('\n') + '\n}\n';
}

async function createScaffold(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-code-complete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of [
    'AppScope/app.json5',
    'build-profile.json5',
    'release/config/toolchain-evidence.json'
  ]) {
    await writeFixture(root, path, await readFile(join(repositoryRoot, path), 'utf8'));
  }
  const appProfile = JSON.parse(await readFile(join(root, 'AppScope', 'app.json5'), 'utf8'));
  appProfile.app.vendor = 'example';
  await writeFixture(root, 'AppScope/app.json5', JSON.stringify(appProfile));
  await writeFixture(root, 'release/config/release-prerequisites.json', JSON.stringify(blockedReleasePrerequisites()));
  await mkdir(join(root, '.github', 'workflows'), { recursive: true });
  await mkdir(join(root, 'tools'), { recursive: true });
  await writeFixture(root, '.gitignore', '**/build\n**/.test\n');
  git(root, ['init', '--quiet']);
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=Gate fixture', '-c', 'user.email=gate@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Create blocked gate fixture']);
  return root;
}

async function writeFixture(root, path, contents) {
  const destination = join(root, ...path.split('/'));
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, contents, 'utf8');
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function commitFixture(root) {
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=Gate fixture', '-c', 'user.email=gate@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Update executable gate fixtures']);
}
