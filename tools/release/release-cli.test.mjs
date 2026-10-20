import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectReleaseImplementation, main, runReleaseCli } from './release-cli.mjs';
import * as releaseCli from './release-cli.mjs';
import { ReleaseOperationError } from './release-credentials.mjs';
import { run as setAppVersion } from './set-app-version.mjs';

const tools = fileURLToPath(new URL('..', import.meta.url));
const releaseOperations = [
  'setup-harmonyos', 'build-unsigned', 'build-app', 'set-app-version', 'release-har',
  'materialize-signing', 'run-fallback-signing', 'agc-publish'
];

test('CLI cleanup status survives aggregated errors without requiring raw diagnostic parsing', () => {
  const cleanup = new ReleaseOperationError('RELEASE_CLEANUP_FAILED', 'Private workspace cleanup failed');
  const failure = new AggregateError([new Error('Signing failed'), cleanup], 'APP signing failed');
  assert.match(releaseCli.formatReleaseFailure(failure), /^ORCASQL_RELEASE_CLEANUP_REQUIRED\n/);
  assert.match(releaseCli.formatReleaseFailure(cleanup), /^ORCASQL_RELEASE_CLEANUP_REQUIRED\n/);
  assert.doesNotMatch(releaseCli.formatReleaseFailure(new Error('Ordinary failure')), /ORCASQL_RELEASE_CLEANUP_REQUIRED/);
});

test('CLI missing Profile permission status survives aggregated failures and cleanup markers', () => {
  const permission = new ReleaseOperationError('RELEASE_PROFILE_PERMISSION_MISSING', 'Missing marketplace ACL');
  const cleanup = new ReleaseOperationError('RELEASE_CLEANUP_FAILED', 'Private workspace cleanup failed');
  const failure = new AggregateError([permission, cleanup], 'APP signing failed');
  const formatted = releaseCli.formatReleaseFailure(failure);
  assert.match(formatted, /^ORCASQL_RELEASE_CLEANUP_REQUIRED\n/);
  assert.match(formatted, /\nORCASQL_RELEASE_PROFILE_PERMISSION_MISSING\n/);
  assert.match(releaseCli.formatReleaseFailure(permission), /^ORCASQL_RELEASE_PROFILE_PERMISSION_MISSING\n/);
  assert.doesNotMatch(releaseCli.formatReleaseFailure(new Error('Ordinary failure')),
    /ORCASQL_RELEASE_PROFILE_PERMISSION_MISSING/);
});

test('importing the CLI, IO helper and all operations does not read secrets, access files, spawn, or fetch', () => {
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const base = process.argv[1];
    process.argv = [process.execPath, 'not-the-release-cli'];
    let effects = 0;
    const forbidden = () => { effects++; throw new Error('unexpected import effect'); };
    for (const name of ['open', 'readFile', 'writeFile', 'mkdir', 'rm', 'rename']) fs.promises[name] = forbidden;
    cp.spawnSync = forbidden;
    cp.execFileSync = forbidden;
    globalThis.fetch = forbidden;
    process.env = new Proxy(process.env, {
      ownKeys() { return forbidden(); },
      get(target, key) {
        if (['SYNTHETIC_GITHUB_TOKEN', 'RELEASE_SIGNING_ENABLED', 'RELEASE_AGC_ENABLED', 'MYSQL_V1_TAG'].includes(key))
          return forbidden();
        return Reflect.get(target, key);
      }
    });
    syncBuiltinESMExports();
    for (const name of ['shared/release-io', 'release/release-cli',
      ...${JSON.stringify(releaseOperations.map(name => `release/${name}`))}])
      await import(new URL(name + '.mjs', base));
    assert.equal(effects, 0);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script,
    pathToFileURL(tools).href + '/'], { encoding: 'utf8', env: {}, timeout: 30_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('blocked CLI calls do not construct adapters or read input documents', async (t) => {
  const root = await fixture(t, false);
  let effects = 0;
  for (const operation of ['setup-harmonyos', 'build-unsigned', 'build-app', 'set-app-version', 'release-har']) {
    await assert.rejects(runReleaseCli({ root, argv: [operation, '--input', '../secret.json'] },
      () => { effects += 1; }), /is required for release activation/);
  }
  await assert.rejects(runReleaseCli({ root, argv: ['set-app-version', '--input', 'does-not-exist.json'] }),
    /tagVersionReady/);
  assert.equal(effects, 0);
});

test('the default CLI reads bounded nonsecret JSON only after preflight and returns mapped output', async (t) => {
  const root = await fixture(t, true);
  await fs.writeFile(join(root, 'request.json'), JSON.stringify({
    schemaVersion: 1, tag: 'release-test', checkOnly: true
  }));
  const result = await runReleaseCli({ argv: [
    'set-app-version', '--root', root, '--input', 'request.json'
  ] });
  assert.equal(result.versionName, '1.0.1');
  assert.equal(result.versionCode, 2);
  assert.deepEqual(result.changed, []);
  await assert.rejects(runReleaseCli({ root, argv: ['set-app-version'] }), /version input/);
  await assert.rejects(runReleaseCli({ root, argv: ['set-app-version', '--input', '../escape.json'] }),
    /safe portable/);
  await fs.writeFile(join(root, 'request.json'), '[]');
  await assert.rejects(runReleaseCli({ root, argv: ['set-app-version', '--input', 'request.json'] }), /object/);
});

test('injected factory receives the same root/environment and is invoked after successful policy', async (t) => {
  const root = await fixture(t, true);
  const environment = { RELEASE_SIGNING_ENABLED: 'false' };
  const argv = ['set-app-version', '--input', 'not-read-by-custom-factory.json'];
  let calls = 0;
  const result = await runReleaseCli({ root, environment, argv }, async (operation, context) => {
    calls += 1;
    assert.equal(operation, 'set-app-version');
    assert.equal(context.root, root);
    assert.equal(context.environment, environment);
    assert.deepEqual(context.argv, argv.slice(1));
    return { root, input: { schemaVersion: 1, tag: 'release-test', checkOnly: true } };
  });
  assert.equal(result.versionCode, 2);
  assert.equal(calls, 1);
});

test('CLI and direct operations reject a different repository before version mutation', async (t) => {
  const root = await fixture(t, true);
  const foreignRoot = await fixture(t, true);
  await fs.writeFile(join(foreignRoot, 'release', 'config', 'toolchain-evidence.json'), '{invalid');
  const manifest = join(foreignRoot, 'AppScope', 'app.json5');
  const original = await fs.readFile(manifest);
  for (const invoke of [
    (adapter) => runReleaseCli({ root, argv: ['set-app-version'] }, () => adapter),
    (adapter) => setAppVersion({ root }, adapter),
    (adapter) => setAppVersion({ root }, async () => adapter)
  ]) {
    await assert.rejects(invoke({
      root: foreignRoot, input: { schemaVersion: 1, tag: 'release-test' }
    }), { code: 'RELEASE_ROOT_MISMATCH' });
    assert.deepEqual(await fs.readFile(manifest), original);
  }
});

test('release admission rejects aliases at or above the root before constructing adapters', async (t) => {
  for (const kind of ['root', 'ancestor']) {
    await t.test(kind, async (subtest) => {
      const root = await fixture(subtest, true);
      const container = await fs.mkdtemp(join(tmpdir(), 'orcasql-root-alias-'));
      subtest.after(() => fs.rm(container, { recursive: true, force: true }));
      let alias;
      if (kind === 'root') {
        alias = join(container, 'linked');
        await fs.symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      } else {
        await fs.mkdir(join(container, 'real'));
        await fs.rename(root, join(container, 'real', 'repo'));
        await fs.symlink(join(container, 'real'), join(container, 'linked'),
          process.platform === 'win32' ? 'junction' : 'dir');
        alias = join(container, 'linked', 'repo');
      }
      let factories = 0;
      await assert.rejects(runReleaseCli({ root: alias, argv: ['set-app-version'] }, () => {
        factories++;
        return { root: alias, input: { schemaVersion: 1, tag: 'release-test' } };
      }), { code: 'RELEASE_ROOT_MISMATCH' });
      assert.equal(factories, 0);
    });
  }
});

test('root identity survives lazy construction even when the same pathname is reused', async (t) => {
  const root = await fixture(t, true);
  const foreign = await fixture(t, true);
  const moved = `${root}-admitted`;
  t.after(() => fs.rm(moved, { recursive: true, force: true }));
  const before = await fs.readFile(join(foreign, 'AppScope', 'app.json5'));
  let inputReads = 0;
  await assert.rejects(runReleaseCli({ root, argv: ['set-app-version'] }, async () => {
    await fs.rename(root, moved);
    await fs.rename(foreign, root);
    return {
      root,
      get input() { inputReads++; return { schemaVersion: 1, tag: 'release-test' }; }
    };
  }), { code: 'RELEASE_ROOT_MISMATCH' });
  assert.equal(inputReads, 0);
  assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), before);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('version mutation rechecks admitted root after a late adapter lookup replaces it', async (t) => {
  const root = await fixture(t, true);
  const foreign = await fixture(t, true);
  const moved = `${root}-admitted`;
  t.after(() => fs.rm(moved, { recursive: true, force: true }));
  const before = await fs.readFile(join(foreign, 'AppScope', 'app.json5'));
  let lookups = 0;
  await assert.rejects(setAppVersion({ root }, {
    root, input: { schemaVersion: 1, tag: 'release-test' },
    get rename() {
      lookups++;
      renameSync(root, moved);
      renameSync(foreign, root);
      return fs.rename;
    }
  }), { code: 'RELEASE_ROOT_MISMATCH' });
  assert.equal(lookups, 1);
  assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), before);
  assert.deepEqual(await fs.readFile(join(moved, 'AppScope', 'app.json5')), before);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('rejects ambiguous CLI arguments rather than guessing flags, shells, or adapters', async (t) => {
  const root = await fixture(t, false);
  for (const argv of [
    [], ['unknown'], ['set-app-version', '--bad'], ['set-app-version', '--input'],
    ['set-app-version', '--input', 'a', '--input', 'b'],
    ['set-app-version', '--'], ['set-app-version', '--', 'assembleHar'],
    ['setup-harmonyos', '--'], ['set-app-version', '--root', ''],
    ['set-app-version', '--adapter', 'arbitrary.mjs'], ['set-app-version', '--input', '--bad'],
    [1], 'set-app-version'
  ]) await assert.rejects(runReleaseCli({ root, argv }), /unknown|arguments|usage|root/);
});

test('setup command forwarding is lazy and cannot duplicate input-file arguments', async (t) => {
  const root = await fixture(t, true);
  await fs.writeFile(join(root, 'release', 'config', 'toolchain-evidence.json'),
    '{"schemaVersion":1,"hostedConfigurationReady":true}');
  let calls = 0;
  await assert.rejects(runReleaseCli({ root, argv: ['setup-harmonyos', '--', '--mode', 'module'] },
    (operation, context) => {
      calls += 1;
      assert.equal(operation, 'setup-harmonyos');
      assert.deepEqual(context.argv, ['--', '--mode', 'module']);
      throw new Error('synthetic factory boundary');
    }), /synthetic factory boundary/);
  assert.equal(calls, 1);
  await fs.writeFile(join(root, 'setup.json'), '{"schemaVersion":1,"hvigorArgs":["one"]}');
  await assert.rejects(runReleaseCli({ root, argv: [
    'setup-harmonyos', '--input', 'setup.json', '--', 'two'
  ] }), /supplied twice/);
  await fs.writeFile(join(root, 'setup.json'), '{"schemaVersion":1}');
  await assert.rejects(runReleaseCli({ root, argv: [
    'setup-harmonyos', '--input', 'setup.json', '--', 'assembleHar'
  ] }), /hostedSetup/);
});

test('read-only code inspection reports missing bindings independently of owner approval', async () => {
  const inspection = await inspectReleaseImplementation();
  assert.equal(inspection.schemaVersion, 1);
  assert.equal(inspection.operations.length, 8);
  assert.deepEqual(inspection.operations.map((operation) => operation.operation), releaseOperations);
  for (const operation of inspection.operations) {
    assert.equal(operation.module, `tools/release/${operation.operation}.mjs`);
    assert.ok(Array.isArray(operation.providerIds));
    assert.ok(Array.isArray(operation.implementationBlockers));
    assert.equal(Object.hasOwn(operation, 'approved'), false);
    assert.equal(Object.hasOwn(operation, 'ready'), false);
    if (operation.providerIds.length === 0) assert.ok(operation.implementationBlockers.length > 0);
  }
  assert.deepEqual(inspection.operations.find((entry) => entry.operation === 'release-har').providerIds,
    ['github-rest-draft-har-v1']);
  assert.deepEqual(await runReleaseCli({ argv: ['--inspect-code'] }), inspection);
});

test('main emits bounded operation results or explicit errors with accurate exit status', async (t) => {
  const root = await fixture(t, true);
  await fs.writeFile(join(root, 'request.json'), '{"schemaVersion":1,"tag":"release-test","checkOnly":true}');
  let out = '';
  let err = '';
  const stdout = { write(value) { out += value; } };
  const stderr = { write(value) { err += value; } };
  assert.equal(await main(['set-app-version', '--root', root, '--input', 'request.json'],
    {}, stdout, stderr), 0);
  assert.equal(JSON.parse(out).versionCode, 2);
  assert.equal(err, '');
  out = '';
  assert.equal(await main(['unknown'], {}, stdout, stderr), 1);
  assert.equal(out, '');
  assert.match(err, /unknown release operation/);
  const result = spawnSync(process.execPath, [join(tools, 'release/release-cli.mjs'),
    'set-app-version', '--root', root, '--input', 'request.json'],
  { encoding: 'utf8', env: {}, timeout: 30_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).versionName, '1.0.1');
});

async function fixture(t, approved) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const path of ['release/config', 'AppScope', 'tools', '.github/workflows']) {
    await fs.mkdir(join(root, ...path.split('/')), { recursive: true });
  }
  await fs.writeFile(join(root, 'release', 'config', 'release-prerequisites.json'), JSON.stringify({
    schemaVersion: 1, enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
      appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
    tagVersionPolicy: { approved, tagPattern: '^release-test$',
      versionNameMapping: '{"values":{"release-test":"1.0.1"}}',
      versionCodeMapping: '{"values":{"release-test":2}}',
      maximumVersionCode: 100, preReleasePolicy: 'reject',
      updateCorePackageVersion: false, references: ['synthetic owner mapping'] },
    githubRelease: { approved: false }, signing: { approved: false }, appGallery: { approved: false }
  }));
  await fs.writeFile(join(root, 'release', 'config', 'toolchain-evidence.json'),
    '{"schemaVersion":1,"hostedConfigurationReady":false}');
  await fs.writeFile(join(root, 'AppScope', 'app.json5'),
    '{"app":{"vendor":"example","versionName":"1.0.0","versionCode":1}}');
  await fs.writeFile(join(root, 'build-profile.json5'), '{"app":{"signingConfigs":[]}}');
  return root;
}
