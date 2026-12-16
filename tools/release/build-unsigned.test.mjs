import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import nativeFs, { linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './build-unsigned.mjs';
import { isGuardedUnsignedWorkflow, releaseSourceViolation } from './release-policy.mjs';
import { sha256 } from '../shared/release-io.mjs';
import { makeZip } from '../test-fixtures/toolchain-test-fixtures.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const workflowPath = new URL('../../.github/workflows/build.yml', import.meta.url);

test('unsigned build remains blocked before reading any adapter while acquisition is unapproved', async () => {
  let effects = 0;
  await assert.rejects(run({ root, environment: {} }, () => {
    effects++;
    throw new Error('must not access private or unapproved inputs');
  }), /hostedCiReady is required/);
  assert.equal(effects, 0);
});

test('manual unsigned build uses a fixed master-only preflight without signing or deployment access', async () => {
  const source = await readFile(workflowPath, 'utf8');
  assert.equal(isGuardedUnsignedWorkflow(source), true);
  assert.doesNotMatch(source, /secrets\.|release-signing|RELEASE_SIGNING_ENABLED|RELEASE_AGC_ENABLED/);
  assert.equal(releaseSourceViolation(await readFile(new URL('./build-unsigned.mjs', import.meta.url), 'utf8'),
    'hostedCiReady'), null);
});

test('unapproved unsigned workflow cannot add authority or skip its admission step', async () => {
  const original = JSON.parse(await readFile(workflowPath, 'utf8'));
  for (const change of [
    (w) => { w.permissions.contents = 'write'; },
    (w) => { w.jobs['unsigned-build'].environment = 'release-signing'; },
    (w) => { w.on.push = null; },
    (w) => { delete w.jobs['unsigned-build'].if; },
    (w) => { w.jobs['unsigned-build'].steps.splice(2, 1); },
    (w) => { w.jobs['unsigned-build'].steps[2]['continue-on-error'] = true; },
    (w) => { w.jobs['unsigned-build'].steps[5].if = 'always()'; },
    (w) => { w.jobs['unsigned-build'].steps[5].run = 'npm run release:sign'; },
    (w) => { w.jobs['unsigned-build'].steps[6].with.path = '.'; },
    (w) => { w.jobs['unsigned-build'].steps[0].with.ref = 'untrusted'; }
  ]) {
    const workflow = structuredClone(original);
    change(workflow);
    assert.equal(isGuardedUnsignedWorkflow(JSON.stringify(workflow, null, 2)), false);
  }
  assert.equal(isGuardedUnsignedWorkflow('on: workflow_dispatch'), false);
  for (const value of [null, false, 1, 'workflow', []]) {
    assert.equal(isGuardedUnsignedWorkflow(JSON.stringify(value, null, 2)), false);
  }
});

test('unsigned build input supplies bounded tasks and no local machine paths or credentials', async () => {
  const input = JSON.parse(await readFile(new URL('../../release/config/hosted-build-input.json', import.meta.url), 'utf8'));
  assert.deepEqual(input, {
    schemaVersion: 1,
    downloadPath: 'build/harmonyos-toolchain.zip',
    destination: 'build/harmonyos-toolchain',
    commandTimeoutMs: 1200000,
    maximumOutputBytes: 16777216
  });
});

test('approved unsigned orchestration produces only verified artifacts without forwarding secrets', async (t) => {
  const fixture = await buildFixture(t);
  const report = await fixture.run();
  assert.equal(report.signed, false);
  assert.equal(report.published, false);
  assert.deepEqual(report.artifacts.map((artifact) => artifact.fileName),
    ['arkdb-mysql-1.1.0.har', 'entry-default-unsigned.hap']);
  assert.equal(fixture.calls.length, 2);
  assert.deepEqual(await readFile(join(fixture.root, 'build', 'ci-unsigned', 'arkdb-mysql-1.1.0.har')),
    await readFile(join(root, 'libs', 'arkdb-mysql-1.1.0.har')));
  for (const call of fixture.calls) {
    assert.equal(call.options.env.GITHUB_TOKEN, undefined);
    assert.equal(call.options.env.RELEASE_SECRET, undefined);
    assert.equal(call.options.env.RELEASE_SIGNING_ENABLED, undefined);
    assert.equal(call.options.env.JAVA_HOME, fixture.environment.JAVA_HOME);
  }
  for (const call of fixture.calls.slice(1)) {
    const args = call.options.shell
      ? call.args.map((_, index) => call.options.env[`ORCASQL_HVIGOR_ARG_${index}`])
      : call.args;
    assert(args.includes('clean'));
  }
  assert.deepEqual(JSON.parse(await readFile(join(fixture.root, 'build', 'ci-unsigned', 'manifest.json'), 'utf8')),
    report);
  const profile = JSON.parse(await readFile(join(fixture.root, 'build-profile.json5'), 'utf8'));
  assert.deepEqual(profile.app.signingConfigs, []);
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('successful builds release the toolchain for another run while retaining prior artifacts', async (t) => {
  const fixture = await buildFixture(t);
  const first = await fixture.run();
  const previousOutput = join(fixture.root, 'build', 'previous-unsigned');
  await rename(join(fixture.root, 'build', 'ci-unsigned'), previousOutput);
  fixture.calls.length = 0;
  const second = await fixture.run();
  assert.deepEqual(second, first);
  assert.deepEqual(JSON.parse(await readFile(join(previousOutput, 'manifest.json'), 'utf8')), first);
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('successful-build cleanup errors are not duplicated and invalidate owned output', async (t) => {
  for (const changedOutput of [false, true]) {
    await t.test(changedOutput ? 'changed-output' : 'unchanged-output', async (subtest) => {
      const fixture = await buildFixture(subtest);
      const tool = join(fixture.root, 'installed', 'tool', 'hvigorw.bat');
      const output = join(fixture.root, 'build', 'ci-unsigned');
      const unlink = nativeFs.promises.unlink;
      const failure = new Error('synthetic successful-build cleanup failure');
      let attempts = 0;
      nativeFs.promises.unlink = async (path, ...args) => {
        if (path === tool) {
          attempts++;
          if (changedOutput) await writeFile(join(output, 'manifest.json'), 'foreign output');
          throw failure;
        }
        return unlink(path, ...args);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(fixture.run(), (error) => {
          if (changedOutput) {
            assert(error instanceof AggregateError);
            assert.equal(error.errors.length, 2);
            assert.equal(error.errors[0], failure);
            assert.match(error.errors[1].message, /refusing use or cleanup/);
          } else {
            assert.equal(error, failure);
          }
          return true;
        });
        assert.equal(attempts, 1);
      } finally {
        nativeFs.promises.unlink = unlink;
        syncBuiltinESMExports();
      }
      assert.equal(await readFile(tool, 'utf8'), 'fixture');
      if (changedOutput) {
        assert.equal(await readFile(join(output, 'manifest.json'), 'utf8'), 'foreign output');
      } else {
        await assert.rejects(stat(output), { code: 'ENOENT' });
      }
    });
  }
});

test('dirty production sources fail before toolchain extraction or native commands', async (t) => {
  const fixture = await buildFixture(t);
  await writeFile(join(fixture.root, 'entry', 'src', 'main', 'ets', 'App.ets'), 'changed source');
  await assert.rejects(fixture.run(), /production sources to match/);
  assert.equal(fixture.calls.length, 0);
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('native diagnostic failures cannot create an unsigned-success manifest', async (t) => {
  const fixture = await buildFixture(t);
  await assert.rejects(fixture.run(() => ({
    status: 0, stdout: 'hvigor ERROR: synthetic failure', stderr: ''
  })), /Unsigned dependency restore failed/);
  await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned')), { code: 'ENOENT' });
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('restore and compilation failures remove the owned toolchain and permit retry', async (t) => {
  for (const failedTask of [1, 2]) {
    const fixture = await buildFixture(t);
    await assert.rejects(fixture.run((task) => task === failedTask
      ? { status: 1, stdout: '', stderr: 'synthetic native failure' } : undefined), /Unsigned .* failed/);
    await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned')), { code: 'ENOENT' });
    fixture.calls.length = 0;
    const report = await fixture.run();
    assert.equal(report.signed, false);
  }
});

test('invalid built artifacts remove owned output and toolchain directories', async (t) => {
  const fixture = await buildFixture(t);
  fixture.afterBuild = () => {
    writeFileSync(join(fixture.root, 'entry', 'build', 'default', 'outputs', 'default',
      'entry-default-unsigned.hap'), 'invalid package');
  };
  await assert.rejects(fixture.run());
  await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned')), { code: 'ENOENT' });
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('failed artifact staging preserves an existing output directory but removes its own toolchain', async (t) => {
  const fixture = await buildFixture(t);
  const output = join(fixture.root, 'build', 'ci-unsigned');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'keep'), 'user-owned');
  await assert.rejects(fixture.run());
  assert.equal(await readFile(join(output, 'keep'), 'utf8'), 'user-owned');
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('failed validation preserves a modified toolchain for inspection', async (t) => {
  const fixture = await buildFixture(t);
  fixture.afterBuild = () => {
    writeFileSync(join(fixture.root, 'installed', 'tool', 'node.exe'), 'foreign contents');
  };
  await assert.rejects(fixture.run(), /cleanup/);
  assert.equal(await readFile(join(fixture.root, 'installed', 'tool', 'node.exe'), 'utf8'), 'foreign contents');
});

test('rejects an aliased imported HAR before copying it to the output directory', async (t) => {
  const fixture = await buildFixture(t);
  fixture.afterBuild = () => {
    linkSync(join(fixture.root, 'libs', 'arkdb-mysql-1.1.0.har'),
      join(fixture.root, 'artifact-alias.har'));
  };
  await assert.rejects(fixture.run(), /single-link file/);
  await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned', 'arkdb-mysql-1.1.0.har')), { code: 'ENOENT' });
  await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned', 'manifest.json')), { code: 'ENOENT' });
});

test('refuses a success manifest when production sources change during the build', async (t) => {
  const fixture = await buildFixture(t);
  fixture.afterBuild = () => {
    writeFileSync(join(fixture.root, 'entry', 'src', 'main', 'ets', 'App.ets'), 'changed during build');
  };
  await assert.rejects(fixture.run(), /Production sources changed/);
  await assert.rejects(stat(join(fixture.root, 'build', 'ci-unsigned')), { code: 'ENOENT' });
});

async function buildFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-unsigned-build-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const files = {
    'build-profile.json5': JSON.stringify({
      app: { signingConfigs: [] }, modules: [{ name: 'entry', srcPath: './entry' }]
    }),
    'entry/oh-package.json5': await readFile(new URL('../../entry/oh-package.json5', import.meta.url), 'utf8'),
    'release/config/arkdb-driver.json':
      await readFile(new URL('../../release/config/arkdb-driver.json', import.meta.url), 'utf8'),
    'libs/arkdb-mysql-1.1.0.har':
      await readFile(new URL('../../libs/arkdb-mysql-1.1.0.har', import.meta.url)),
    'release/config/arkdb-postgres-driver.json':
      await readFile(new URL('../../release/config/arkdb-postgres-driver.json', import.meta.url), 'utf8'),
    'libs/arkdb-postgres-1.0.0-local.har':
      await readFile(new URL('../../libs/arkdb-postgres-1.0.0-local.har', import.meta.url)),
    'AppScope/app.json5': JSON.stringify({ app: { vendor: 'example', bundleName: 'dev.example.fixture' } }),
    'entry/src/main/ets/App.ets': 'synthetic source',
    'release/config/release-prerequisites.json': JSON.stringify({
      schemaVersion: 1, enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
        appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
      tagVersionPolicy: { approved: false }, githubRelease: { approved: false },
      signing: { approved: false }, appGallery: { approved: false }
    })
  };
  const bytes = makeZip([
    { name: 'tool/hvigorw.bat', mode: 0o100700 },
    { name: 'tool/node.exe', mode: 0o100700 },
    { name: 'tool/ohpm.bat', mode: 0o100700 },
    { name: 'sdk/default/file' }
  ], true);
  files['release/config/toolchain-evidence.json'] = JSON.stringify({
    schemaVersion: 1, hostedConfigurationReady: true, hostedSetup: {
      schemaVersion: 1,
      access: { mode: 'preprovisioned-local', redistributionApproved: true,
        approvalReference: 'synthetic fixture approval', forkPolicy: 'isolated tests only' },
      runner: { platform: process.platform, arch: process.arch, label: 'fixture',
        approvalReference: 'synthetic runner' },
      layout: { hvigorw: 'tool/hvigorw.bat', node: 'tool/node.exe', ohpm: 'tool/ohpm.bat', sdk: 'sdk' },
      archive: { storage: 'file-backed-zip-v1', format: 'zip', sha256: sha256(bytes),
        maximumBytes: bytes.length, maximumEntries: 20, maximumExpandedBytes: 65536, maximumEntryBytes: 4096 }
    }
  });
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, ...path.split('/'));
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  await writeFile(join(root, 'archive.zip'), bytes);
  const git = (args) => execFileSync('git', args, {
    cwd: root, stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty.gitconfig') }
  });
  git(['init', '--quiet']);
  git(['config', 'user.name', 'Unsigned fixture']);
  git(['config', 'user.email', 'unsigned-fixture@example.invalid']);
  git(['config', 'commit.gpgSign', 'false']);
  git(['add', '.']);
  git(['commit', '-qm', 'synthetic unsigned source']);
  const input = { schemaVersion: 1, archivePath: 'archive.zip', destination: 'installed',
    commandTimeoutMs: 5000, maximumOutputBytes: 65536 };
  const environment = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    JAVA_HOME: join(root, 'fixture-java'), GITHUB_TOKEN: 'synthetic-unused-token',
    RELEASE_SECRET: 'synthetic-unused-secret', RELEASE_SIGNING_ENABLED: 'true' };
  const calls = [];
  const fixture = { root, environment, calls };
  fixture.run = (failure) => run({ root, environment }, () => ({
    root, input, environment,
    spawnSync(file, args, options) {
      calls.push({ file, args, options });
      const failed = failure?.(calls.length);
      if (failed !== undefined) return failed;
      if (calls.length === 2) {
        const artifact = join(root, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-unsigned.hap');
        mkdirSync(dirname(artifact), { recursive: true });
        writeFileSync(artifact, makeZip(['module.json', 'ets/modules.abc', 'resources.index', 'pack.info']
          .map((name) => ({ name, data: 'fixture' }))));
        fixture.afterBuild?.();
      }
      return { status: 0, stdout: 'BUILD SUCCESSFUL', stderr: '' };
    }
  }));
  return fixture;
}
