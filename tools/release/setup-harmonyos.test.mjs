import assert from 'node:assert/strict';
import nativeFs from 'node:fs';
import { linkSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync,
  writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { run } from './setup-harmonyos.mjs';
import { sha256 } from '../shared/release-io.mjs';
import { makeZip } from '../test-fixtures/toolchain-test-fixtures.mjs';
import { isDormantReleaseWorkflow, isGuardedUnsignedWorkflow, releaseSourceViolation } from './release-policy.mjs';

test('keeps unsigned build preflight guarded and publishing dormant', async () => {
  const build = await fs.readFile(new URL('../../.github/workflows/build.yml', import.meta.url), 'utf8');
  assert.equal(isGuardedUnsignedWorkflow(build), true);
  const release = await fs.readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.equal(isDormantReleaseWorkflow(release), true);
  assert.doesNotMatch(build + release, /\$\{\{|"secrets"|"environment"/);
  assert.equal(releaseSourceViolation(await fs.readFile(new URL('./setup-harmonyos.mjs', import.meta.url),
    'utf8'), 'hostedCiReady'), null);
  const action = JSON.parse(await fs.readFile(new URL('../../.github/actions/setup-harmonyos/action.yml', import.meta.url), 'utf8'));
  assert.equal(action.runs.using, 'composite');
  assert.match(action.runs.steps[0].run, /release-cli\.mjs setup-harmonyos --input/);
});

test('blocked configuration cannot construct an adapter or acquire an archive', async (t) => {
  const fixture = await setupFixture(t);
  fixture.record.hostedConfigurationReady = false;
  await fixture.save();
  let effects = 0;
  await assert.rejects(run({ root: fixture.root }, () => { effects += 1; }),
    /hostedCiReady is required/);
  assert.equal(effects, 0);
});

test('duplicate toolchain approval fields introduced after preflight fail before extraction', async (t) => {
  for (const duplicate of ['"redistributionApproved":false,"redistributionApproved":true',
    '"redistributionApproved":false,"\\u0072edistributionApproved":true']) {
    const fixture = await setupFixture(t);
    const path = join(fixture.root, 'release', 'config', 'toolchain-evidence.json');
    const original = await fs.readFile(path, 'utf8');
    assert.ok(original.includes('"redistributionApproved":true'));
    await assert.rejects(run({ root: fixture.root }, async () => {
      await fs.writeFile(path, original.replace('"redistributionApproved":true', duplicate));
      return { root: fixture.root, input: fixture.input };
    }), { code: 'RELEASE_POLICY_CHANGED' });
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('setup rejects signing profile changes after admission before extraction or build', async (t) => {
  for (const mutation of ['contents', 'same-byte-file']) {
    await t.test(mutation, async (subtest) => {
      const fixture = await setupFixture(subtest);
      const path = join(fixture.root, 'build-profile.json5');
      let builds = 0;
      await assert.rejects(run({ root: fixture.root }, async () => {
        if (mutation === 'same-byte-file') {
          const original = join(fixture.root, 'original-build-profile.json5');
          await fs.rename(path, original);
          await fs.copyFile(original, path);
        } else {
          await fs.writeFile(path, '{"app":{"signingConfigs":[{"name":"unadmitted"}]}}');
        }
        return {
          root: fixture.root, input: {
            ...fixture.input, hvigorArgs: ['assembleHar'], commandTimeoutMs: 5000, maximumOutputBytes: 65536
          },
          spawnSync() { builds++; return { status: 0, stdout: '', stderr: '' }; }
        };
      }), { code: 'RELEASE_POLICY_CHANGED' });
      assert.equal(builds, 0);
      await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    });
  }
});

test('verifies and installs an approved preprovisioned archive without executing commands', async (t) => {
  const fixture = await setupFixture(t);
  const result = await fixture.run({ get spawnSync() { throw new Error('unexpected command lookup'); } });
  assert.equal(result.archiveSha256, sha256(fixture.bytes));
  assert.equal(result.destination, join(fixture.root, 'installed'));
  assert.equal(result.hvigorw, join(fixture.root, 'installed', 'tool', 'hvigorw.bat'));
  assert.equal(result.build, null);
  assert.equal(await fs.readFile(result.node, 'utf8'), 'synthetic-node');
  await assert.rejects(fixture.run(), { code: 'EEXIST' });
  assert.equal(await fs.readFile(result.node, 'utf8'), 'synthetic-node');
});

test('file-backed public ZIP64 setup installs tools and removes its owned download', async (t) => {
  const fixture = await fileBackedPublicFixture(t);
  const result = await fixture.run({ fetch: async () => new Response(fixture.bytes) });
  assert.equal(result.archiveSha256, sha256(fixture.bytes));
  assert.equal(await fs.readFile(result.node, 'utf8'), 'synthetic-node');
  assert.equal(typeof result.verifyToolchain, 'function');
  assert.equal(Object.keys(result).includes('verifyToolchain'), false);
  await result.verifyToolchain();
  await assert.rejects(fs.stat(join(fixture.root, 'download.zip')), { code: 'ENOENT' });
});

test('failed download-staging cleanup removes an already-extracted toolchain', async (t) => {
  const fixture = await fileBackedPublicFixture(t);
  const download = join(fixture.root, 'download.zip');
  const unlink = nativeFs.promises.unlink;
  const stagingFailure = new Error('synthetic staging cleanup failure');
  nativeFs.promises.unlink = async (path) => {
    if (path === download) throw stagingFailure;
    return unlink(path);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }),
      (error) => error === stagingFailure);
  } finally {
    nativeFs.promises.unlink = unlink;
    syncBuiltinESMExports();
  }
  await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(download), fixture.bytes);
});

test('post-extraction staging inspection failures remove only the owned extraction', async (t) => {
  for (const kind of ['stat-error', 'replacement']) {
    await t.test(kind, async (subtest) => {
      const fixture = await fileBackedPublicFixture(subtest);
      const download = join(fixture.root, 'download.zip');
      const moved = join(fixture.root, 'retained-download.zip');
      const openSync = nativeFs.openSync;
      const close = nativeFs.close;
      const lstat = nativeFs.promises.lstat;
      let descriptor;
      let closed = false;
      let injected = false;
      nativeFs.openSync = (...args) => {
        const fd = openSync(...args);
        if (args[0] === download) descriptor = fd;
        return fd;
      };
      nativeFs.close = (fd, callback) => close(fd, (error) => {
        if (!error && fd === descriptor) closed = true;
        callback(error);
      });
      nativeFs.promises.lstat = async (path, ...args) => {
        if (path === download && closed && !injected) {
          injected = true;
          if (kind === 'stat-error') throw new Error('synthetic staging inspection failure');
          await fs.rename(download, moved);
          await fs.writeFile(download, 'foreign download');
        }
        return lstat(path, ...args);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }),
          kind === 'stat-error' ? /staging inspection failure/ : /identity or contents changed/);
        assert.equal(injected, true);
      } finally {
        nativeFs.openSync = openSync;
        nativeFs.close = close;
        nativeFs.promises.lstat = lstat;
        syncBuiltinESMExports();
      }
      await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
      if (kind === 'replacement') {
        assert.equal(await fs.readFile(download, 'utf8'), 'foreign download');
        assert.deepEqual(await fs.readFile(moved), fixture.bytes);
      } else {
        assert.deepEqual(await fs.readFile(download), fixture.bytes);
      }
    });
  }
});

test('staging and extraction cleanup failures are both reported without deleting changed files', async (t) => {
  const fixture = await fileBackedPublicFixture(t);
  const download = join(fixture.root, 'download.zip');
  const installedNode = join(fixture.root, 'installed', 'tool', 'node.exe');
  const unlink = nativeFs.promises.unlink;
  const stagingFailure = new Error('synthetic staging cleanup failure');
  nativeFs.promises.unlink = async (path) => {
    if (path === download) {
      await fs.writeFile(installedNode, 'foreign contents');
      throw stagingFailure;
    }
    return unlink(path);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }), (error) => {
      assert(error instanceof AggregateError);
      assert.equal(error.errors[0], stagingFailure);
      assert.match(error.errors[1].message, /contents changed/);
      return true;
    });
  } finally {
    nativeFs.promises.unlink = unlink;
    syncBuiltinESMExports();
  }
  assert.equal(await fs.readFile(installedNode, 'utf8'), 'foreign contents');
  assert.deepEqual(await fs.readFile(download), fixture.bytes);
});

test('staging cleanup failure cannot hide the original ZIP extraction failure', async (t) => {
  const fixture = await fileBackedPublicFixture(t);
  fixture.bytes = Buffer.from('invalid synthetic ZIP');
  fixture.record.hostedSetup.archive.sha256 = sha256(fixture.bytes);
  fixture.record.hostedSetup.archive.maximumBytes = fixture.bytes.length;
  await fixture.save();
  const download = join(fixture.root, 'download.zip');
  const unlink = nativeFs.promises.unlink;
  const stagingFailure = new Error('synthetic staging cleanup failure');
  nativeFs.promises.unlink = async (path) => {
    if (path === download) throw stagingFailure;
    return unlink(path);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }), (error) => {
      assert(error instanceof AggregateError);
      assert.match(error.errors[0].message, /Toolchain ZIP failed/);
      assert.equal(error.errors[1], stagingFailure);
      return true;
    });
  } finally {
    nativeFs.promises.unlink = unlink;
    syncBuiltinESMExports();
  }
  await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(download), fixture.bytes);
});

test('download handoff never adopts a replacement inserted while the created handle closes', async (t) => {
  for (const replacementBytes of ['different', 'identical']) {
    await t.test(replacementBytes, async (subtest) => {
      const fixture = await fileBackedPublicFixture(subtest);
      const download = join(fixture.root, 'download.zip');
      const retained = join(fixture.root, 'retained-download.zip');
      const replacement = replacementBytes === 'identical' ? fixture.bytes : Buffer.from('foreign download');
      const open = nativeFs.promises.open;
      let replaced = false;
      nativeFs.promises.open = async (...args) => {
        const handle = await open(...args);
        if (args[0] === download && args[1] === 'wx') {
          const close = handle.close.bind(handle);
          handle.close = async () => {
            await close();
            await fs.rename(download, retained);
            await fs.writeFile(download, replacement);
            replaced = true;
          };
        }
        return handle;
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }));
        assert.equal(replaced, true);
      } finally {
        nativeFs.promises.open = open;
        syncBuiltinESMExports();
      }
      assert.deepEqual(await fs.readFile(download), replacement);
      assert.deepEqual(await fs.readFile(retained), fixture.bytes);
      await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    });
  }
});

test('failed post-download verification still cleans the file owned by the downloader', async (t) => {
  const fixture = await fileBackedPublicFixture(t);
  const download = join(fixture.root, 'download.zip');
  const open = nativeFs.promises.open;
  const lstat = nativeFs.promises.lstat;
  let closed = false;
  let failed = false;
  nativeFs.promises.open = async (...args) => {
    const handle = await open(...args);
    if (args[0] === download && args[1] === 'wx') {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        closed = true;
      };
    }
    return handle;
  };
  nativeFs.promises.lstat = async (path, ...args) => {
    if (path === download && closed && !failed) {
      failed = true;
      throw new Error('synthetic post-download stat failure');
    }
    return lstat(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.run({ fetch: async () => new Response(fixture.bytes) }));
    assert.equal(failed, true);
  } finally {
    nativeFs.promises.open = open;
    nativeFs.promises.lstat = lstat;
    syncBuiltinESMExports();
  }
  await assert.rejects(fs.stat(download), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('installs and resolves the approved toolchain under missing nested destination parents', async (t) => {
  const fixture = await setupFixture(t);
  fixture.input.destination = 'nested/cache/installed';

  const result = await fixture.run({
    get spawnSync() { throw new Error('unexpected native command lookup'); }
  });
  assert.equal(result.destination, join(fixture.root, 'nested', 'cache', 'installed'));
  assert.equal(result.hvigorw, join(result.destination, 'tool', 'hvigorw.bat'));
  assert.equal(await fs.readFile(result.node, 'utf8'), 'synthetic-node');
  assert.equal(result.build, null);
});

test('extraction rechecks the admitted repository after a late destination lookup replaces it', async (t) => {
  const fixture = await setupFixture(t);
  const foreign = await setupFixture(t);
  const moved = `${fixture.root}-admitted`;
  t.after(() => fs.rm(moved, { recursive: true, force: true }));
  let reads = 0;
  Object.defineProperty(fixture.input, 'destination', {
    get() {
      if (++reads === 2) {
        renameSync(fixture.root, moved);
        renameSync(foreign.root, fixture.root);
      }
      return 'installed';
    }
  });
  await assert.rejects(fixture.run(), { code: 'RELEASE_ROOT_MISMATCH' });
  assert.equal(reads, 2);
  await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(join(moved, 'installed')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(join(fixture.root, 'archive.tgz')), foreign.bytes);
});

test('forwards exact build arguments through the existing bounded Hvigor wrapper', async (t) => {
  const fixture = await setupFixture(t);
  fixture.input.hvigorArgs = ['--mode', 'module', '-p', 'literal=$HOME & ; value', 'assembleHar'];
  fixture.input.commandTimeoutMs = 5000;
  fixture.input.maximumOutputBytes = 65536;
  const calls = [];
  const result = await fixture.run({
    environment: new Proxy({ PATH: 'synthetic-path', RELEASE_SECRET: 'not-forwarded' }, {
      ownKeys() { throw new Error('must not enumerate ambient environment'); }
    }),
    spawnSync(file, args, options) {
      calls.push({ file, args, options });
      return { status: 0, stdout: '\u001b[32mBUILD SUCCESSFUL\u001b[0m\r\n', stderr: '' };
    }
  });
  assert.deepEqual(result.build, { exitCode: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.cwd, fixture.root);
  assert.equal(calls[0].options.timeout, 5000);
  assert.equal(calls[0].options.maxBuffer, 65536);
  assert.equal(calls[0].options.env.RELEASE_SECRET, undefined);
  assert.equal(calls[0].options.env.HARMONYOS_HVIGORW, result.hvigorw);
  if (process.platform === 'win32') {
    assert.equal(calls[0].options.env.ORCASQL_HVIGOR_ARG_3, 'literal=$HOME & ; value');
    assert.equal(calls[0].options.shell, true);
  } else {
    assert.deepEqual(calls[0].args, fixture.input.hvigorArgs);
    assert.equal(calls[0].options.shell, false);
  }
});

test('fails before extraction on invalid approvals, digest, layout, runner, or path', async (t) => {
  const cases = [
    (f) => { f.record.hostedSetup.access.redistributionApproved = false; },
    (f) => { f.record.hostedSetup.access.mode = 'guess-access'; },
    (f) => { f.record.hostedSetup.runner.platform = 'not-the-runner'; },
    (f) => { f.record.hostedSetup.runner.arch = 'unknown'; },
    (f) => { f.record.hostedSetup.archive.sha256 = 'bad'; },
    (f) => { f.record.hostedSetup.archive.sha256 = '0'.repeat(64); },
    (f) => { f.record.hostedSetup.archive.maximumBytes = 1; },
    (f) => { f.record.hostedSetup.archive.format = '7z'; },
    (f) => { f.record.hostedSetup.layout.hvigorw = 'missing'; },
    (f) => { f.record.hostedSetup.layout.sdk = 'missing-sdk'; },
    (f) => { f.input.archivePath = '../toolchain.tgz'; },
    (f) => { f.input.destination = '/outside'; },
    (f) => { f.input.schemaVersion = 2; },
    (f) => { f.input.hvigorArgs = []; },
    (f) => { f.input.hvigorArgs = ['a\nb']; },
    (f) => { f.input.hvigorArgs = ['assembleHar']; f.input.commandTimeoutMs = 0; }
  ];
  for (const change of cases) {
    const fixture = await setupFixture(t);
    change(fixture);
    await fixture.save();
    await assert.rejects(fixture.run());
    await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('required tool roles reject duplicate paths before extraction or execution', async (t) => {
  for (const roles of [
    ['hvigorw', 'node'], ['node', 'ohpm'], ['hvigorw', 'ohpm'], ['hvigorw', 'node', 'ohpm']
  ]) {
    await t.test(roles.join('+'), async (subtest) => {
      const fixture = await setupFixture(subtest);
      const path = fixture.record.hostedSetup.layout[roles[0]];
      for (const role of roles) fixture.record.hostedSetup.layout[role] = path;
      await fixture.save();
      let launches = 0;
      await assert.rejects(fixture.run({ get spawnSync() { launches++; return () => {}; } }),
        /required tool paths must be distinct/);
      assert.equal(launches, 0);
      await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    });
  }
});

test('duplicate tool roles and case aliases fail before local or public archive acquisition', async (t) => {
  for (const mode of ['preprovisioned-local', 'approved-public-url']) {
    for (const caseAlias of [false, true]) {
      const fixture = await setupFixture(t);
      const contract = fixture.record.hostedSetup;
      contract.access.mode = mode;
      contract.access.url = 'https://archive.invalid/approved.tgz';
      contract.layout.node = caseAlias ? contract.layout.hvigorw.toUpperCase() : contract.layout.hvigorw;
      await fixture.save();
      await fs.unlink(join(fixture.root, 'archive.tgz'));
      let acquisitions = 0;
      await assert.rejects(fixture.run({
        get fetch() { acquisitions++; throw new Error('unexpected acquisition'); }
      }), /required tool paths must be distinct/);
      assert.equal(acquisitions, 0);
      await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    }
  }
});

test('POSIX tool roles require executable archive entries before extraction or launch', async (t) => {
  for (const platform of ['linux', 'darwin']) {
    for (const role of ['hvigorw', 'node', 'ohpm']) {
      for (const build of [false, true]) {
        await t.test(`${platform}:${role}:build=${build}`, async (subtest) => {
          const fixture = await setupFixture(subtest, { modes: { [role]: 0o600 } });
          fixture.record.hostedSetup.runner.platform = platform;
          await fixture.save();
          if (build) Object.assign(fixture.input, {
            hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
          });
          let launches = 0;
          await assert.rejects(fixture.run({
            runtime: { platform, arch: process.arch },
            spawnSync() { launches++; return { status: 0, stdout: '', stderr: '' }; }
          }), new RegExp(`${role}.*executable`));
          assert.equal(launches, 0);
          await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
        });
      }
    }
  }
});

test('executable POSIX tools and Windows tool entries retain supported setup behavior', async (t) => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const mode = platform === 'win32' ? 0o600 : 0o700;
    const fixture = await setupFixture(t, { modes: { hvigorw: mode, node: mode, ohpm: mode } });
    fixture.record.hostedSetup.runner.platform = platform;
    await fixture.save();
    const result = await fixture.run({
      runtime: { platform, arch: process.arch },
      get spawnSync() { throw new Error('unexpected launch'); }
    });
    assert.equal(result.build, null);
    assert.equal(await fs.readFile(result.node, 'utf8'), 'synthetic-node');
  }
});

test('failed builds remove only the newly installed toolchain and redact build output', async (t) => {
  for (const response of [
    { status: 1, stdout: 'do-not-expose-build-output', stderr: '' },
    { status: 0, stdout: 'hvigor ERROR: do-not-expose-build-output', stderr: '' },
    { status: null, error: new Error('synthetic command launch failure') }
  ]) {
    const fixture = await setupFixture(t);
    Object.assign(fixture.input, { hvigorArgs: ['assembleHar'],
      commandTimeoutMs: 1000, maximumOutputBytes: 1024 });
    await assert.rejects(fixture.run({ spawnSync: () => response }), (error) => {
      assert.doesNotMatch(error.message, /do-not-expose-build-output/);
      return true;
    });
    await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(join(fixture.root, 'archive.tgz')), fixture.bytes);
  }
});

test('launch, path, and result failures expose only a controlled diagnostic before cleanup', async (t) => {
  for (const scenario of ['launch-result', 'launch-throws', 'status-getter', 'status-coercion',
    'output-getter', 'lookup-throws', 'path-diagnostic']) {
    await t.test(scenario, async (subtest) => {
      const fixture = await setupFixture(subtest);
      Object.assign(fixture.input, {
        hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
      });
      const privateText = 'SYNTHETIC_PRIVATE_LAUNCH_DETAIL';
      const privatePath = join(fixture.root, 'installed', 'tool', 'hvigorw.bat');
      const raw = new Error(`${privateText}: ${privatePath}`, { cause: new Error(privateText) });
      const existsSync = nativeFs.existsSync;
      subtest.after(() => {
        subtest.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const failure = await fixture.run({
        get spawnSync() {
          if (scenario === 'lookup-throws') throw raw;
          if (scenario === 'path-diagnostic') {
            subtest.mock.method(nativeFs, 'existsSync', (path) => path === privatePath ? false : existsSync(path));
            syncBuiltinESMExports();
          }
          return () => {
            if (scenario === 'launch-result') return { error: raw, status: null };
            if (scenario === 'launch-throws') throw raw;
            if (scenario === 'status-getter') return { get status() { throw raw; }, stdout: '', stderr: '' };
            if (scenario === 'status-coercion') {
              return { status: { [Symbol.toPrimitive]() { throw raw; } }, stdout: '', stderr: '' };
            }
            if (scenario === 'output-getter') return { status: 1, get stdout() { throw raw; }, stderr: '' };
            return { status: 0, stdout: '', stderr: '' };
          };
        }
      }).then(() => undefined, (error) => error);

      assertControlledBuildFailure(failure, [privateText, privatePath, fixture.root], 'unavailable');
      await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
    });
  }
});

test('controlled build failures preserve observed nonzero status without retaining output or stack paths', async (t) => {
  for (const status of [-7, 1, 73, 255, 0]) {
    const fixture = await setupFixture(t);
    Object.assign(fixture.input, {
      hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
    });
    const privateText = 'SYNTHETIC_PRIVATE_BUILD_OUTPUT';
    const failure = await fixture.run({
      spawnSync: () => ({ status,
        stdout: `${status === 0 ? 'hvigor ERROR:' : ''}${privateText}`, stderr: privateText })
    }).then(() => undefined, (error) => error);

    assertControlledBuildFailure(failure, [privateText, fixture.root], String(status));
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('sanitized launch failures still report an independently refused cleanup', async (t) => {
  const fixture = await setupFixture(t);
  Object.assign(fixture.input, {
    hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
  });
  const privateText = 'SYNTHETIC_PRIVATE_LAUNCH_DETAIL';
  const foreign = join(fixture.root, 'installed', 'foreign');
  const failure = await fixture.run({
    spawnSync() {
      writeFileSync(foreign, 'foreign data');
      throw new Error(`${privateText}: ${fixture.root}`);
    }
  }).then(() => undefined, (error) => error);

  assert.ok(failure instanceof AggregateError);
  assert.match(failure.message, /toolchain setup and cleanup failed/);
  assertControlledBuildFailure(failure.errors[0], [privateText, fixture.root], 'unavailable');
  assert.match(failure.errors[1].message, /could not be verified/);
  assert.equal(inspect(failure, { depth: 10 }).includes(privateText), false);
  assert.equal(await fs.readFile(foreign, 'utf8'), 'foreign data');
});

test('failed nested builds preserve preexisting parent contents', async (t) => {
  const fixture = await setupFixture(t);
  await fs.mkdir(join(fixture.root, 'existing'));
  await fs.writeFile(join(fixture.root, 'existing', 'keep'), 'existing parent content');
  Object.assign(fixture.input, {
    destination: 'existing/new/cache/installed', hvigorArgs: ['assembleHar'],
    commandTimeoutMs: 1000, maximumOutputBytes: 1024
  });

  await assert.rejects(fixture.run({ spawnSync: () => ({ status: 1, stdout: '', stderr: '' }) }),
    /Hvigor command failed/);
  assert.deepEqual(await fs.readdir(join(fixture.root, 'existing')), ['keep']);
  assert.equal(await fs.readFile(join(fixture.root, 'existing', 'keep'), 'utf8'), 'existing parent content');
});

test('setup cleanup refuses a foreign leaf after post-extraction validation fails', async (t) => {
  const fixture = await setupFixture(t);
  const target = join(fixture.root, 'installed');
  const moved = join(fixture.root, 'original-installation');
  const failure = new Error('synthetic environment validation failure');
  const result = await fixture.run({ environment: {
    get PATH() {
      renameSync(target, moved);
      mkdirSync(target);
      writeFileSync(join(target, 'foreign'), 'unrelated replacement');
      throw failure;
    }
  } }).then(() => assert.fail('setup must fail'), (error) => error);

  assert.equal(await fs.readFile(join(target, 'foreign'), 'utf8'), 'unrelated replacement');
  assert.equal(await fs.readFile(join(moved, 'tool', 'node.exe'), 'utf8'), 'synthetic-node');
  assert.ok(result instanceof AggregateError);
  assert.equal(result.errors[0], failure);
  assert.match(result.errors[1].message, /directory identity changed/);
});

test('setup cleanup refuses replaced ancestors and junctions after a failed build', async (t) => {
  for (const replacement of ['directory', 'junction']) {
    const fixture = await setupFixture(t);
    const parent = join(fixture.root, 'cache');
    const moved = join(fixture.root, 'original-parent');
    const foreignRoot = join(fixture.root, 'foreign-root');
    await fs.mkdir(join(foreignRoot, 'installed'), { recursive: true });
    await fs.writeFile(join(foreignRoot, 'installed', 'foreign'), 'unrelated replacement');
    Object.assign(fixture.input, {
      destination: 'cache/installed', hvigorArgs: ['assembleHar'],
      commandTimeoutMs: 1000, maximumOutputBytes: 1024
    });
    const result = await fixture.run({
      spawnSync() {
        renameSync(parent, moved);
        if (replacement === 'junction') {
          symlinkSync(foreignRoot, parent, 'junction');
        } else {
          mkdirSync(join(parent, 'installed'), { recursive: true });
          writeFileSync(join(parent, 'installed', 'foreign'), 'unrelated replacement');
        }
        return { status: 1, stdout: '', stderr: '' };
      }
    }).then(() => assert.fail('setup must fail'), (error) => error);

    assert.equal(await fs.readFile(join(parent, 'installed', 'foreign'), 'utf8'), 'unrelated replacement');
    assert.equal(await fs.readFile(join(moved, 'installed', 'tool', 'node.exe'), 'utf8'), 'synthetic-node');
    assert.ok(result instanceof AggregateError);
    assert.match(result.errors[0].message, /Hvigor command failed/);
    assert.match(result.errors[1].message, /directory identity changed|link or non-directory/);
  }
});

test('setup rejects altered extracted files and dependencies before launching the build', async (t) => {
  for (const change of ['missing', 'replaced', 'wrapper-content', 'node-content', 'dependency-content',
    'hardlink', 'junction', 'foreign']) {
    const fixture = await setupFixture(t);
    const target = join(fixture.root, 'installed');
    await fs.writeFile(join(fixture.root, 'foreign-file'), 'foreign file data');
    await fs.mkdir(join(fixture.root, 'foreign-sdk', 'default'), { recursive: true });
    await fs.writeFile(join(fixture.root, 'foreign-sdk', 'default', 'file'), 'foreign dependency');
    Object.assign(fixture.input, {
      hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
    });
    let launches = 0;
    const failure = await fixture.run({
      get spawnSync() {
        const wrapper = join(target, 'tool', 'hvigorw.bat');
        const node = join(target, 'tool', 'node.exe');
        const dependency = join(target, 'sdk', 'default', 'file');
        if (change === 'missing') unlinkSync(dependency);
        else if (change === 'replaced') {
          const bytes = readFileSync(wrapper);
          const mode = statSync(wrapper).mode & 0o777;
          renameSync(wrapper, join(fixture.root, 'original-wrapper'));
          writeFileSync(wrapper, bytes, { mode });
        } else if (change.endsWith('-content')) {
          const path = change === 'wrapper-content' ? wrapper : change === 'node-content' ? node : dependency;
          writeFileSync(path, Buffer.alloc(readFileSync(path).length, 88));
        } else if (change === 'hardlink') {
          unlinkSync(node);
          linkSync(join(fixture.root, 'foreign-file'), node);
        } else if (change === 'junction') {
          renameSync(join(target, 'sdk'), join(fixture.root, 'original-sdk'));
          symlinkSync(join(fixture.root, 'foreign-sdk'), join(target, 'sdk'), 'junction');
        } else {
          writeFileSync(join(target, 'foreign'), 'foreign child');
        }
        return () => {
          launches += 1;
          return { status: 0, stdout: '', stderr: '' };
        };
      }
    }).then(() => undefined, (error) => error);

    assert.equal(launches, 0, change);
    assert.ok(failure instanceof Error, change);
    assert.equal((await fs.lstat(target)).isDirectory(), true, 'non-pristine tree must be preserved');
    if (change === 'foreign') assert.equal(await fs.readFile(join(target, 'foreign'), 'utf8'), 'foreign child');
    if (change === 'hardlink') {
      assert.equal(await fs.readFile(join(fixture.root, 'foreign-file'), 'utf8'), 'foreign file data');
    }
  }
});

test('setup validates the extracted tree before returning without a build', async (t) => {
  const fixture = await setupFixture(t);
  const dependency = join(fixture.root, 'installed', 'sdk', 'default', 'file');
  const failure = await fixture.run({
    environment: {
      get PATH() {
        writeFileSync(dependency, Buffer.alloc(readFileSync(dependency).length, 88));
        return 'synthetic-path';
      }
    }
  }).then(() => undefined, (error) => error);

  assert.ok(failure instanceof Error);
  assert.equal((await fs.readFile(dependency)).every((byte) => byte === 88), true);
});

test('failed-build cleanup preserves a foreign child inserted into the still-owned extraction directory', async (t) => {
  const fixture = await setupFixture(t);
  Object.assign(fixture.input, {
    hvigorArgs: ['assembleHar'], commandTimeoutMs: 1000, maximumOutputBytes: 1024
  });
  const foreign = join(fixture.root, 'installed', 'foreign');
  const failure = await fixture.run({
    spawnSync() {
      writeFileSync(foreign, 'foreign child data');
      return { status: 1, stdout: '', stderr: '' };
    }
  }).then(() => undefined, (error) => error);

  assert.equal(await fs.readFile(foreign, 'utf8'), 'foreign child data');
  assert.ok(failure instanceof AggregateError);
  assert.equal(await fs.readFile(join(fixture.root, 'installed', 'tool', 'node.exe'), 'utf8'), 'synthetic-node');
});

test('acquires only the approved public URL with bounded GET and no credential bindings', async (t) => {
  const fixture = await publicFixture(t);
  let requests = 0;
  const result = await fixture.run({
    fetch: async (url, options) => {
      requests += 1;
      assert.equal(url, 'https://downloads.example.test/toolchain.tgz');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(fixture.bytes);
    }
  });
  assert.equal(requests, 1);
  assert.equal(result.archiveSha256, sha256(fixture.bytes));
});

test('public acquisition contains throwing response status and body accessors', async (t) => {
  for (const property of ['status', 'body']) {
    for (const shape of ['getter', 'proxy']) {
      await t.test(`${property} ${shape}`, async (subtest) => {
        const fixture = await publicFixture(subtest);
        const canary = 'SYNTHETIC_PRIVATE_ARCHIVE_RESPONSE';
        const raw = new Error(canary, { cause: new Error(`${canary}_CAUSE`) });
        raw.stack = `${canary}_STACK`;
        const response = shape === 'proxy'
          ? new Proxy(new Response(fixture.bytes), {
            get(target, key) {
              if (key === property) throw raw;
              return Reflect.get(target, key, target);
            }
          })
          : Object.defineProperty({ status: 200, body: new Response(fixture.bytes).body },
            property, { get() { throw raw; } });
        let signal;
        const failure = await fixture.run({
          fetch: async (url, options) => {
            signal = options.signal;
            return response;
          }
        }).then(() => undefined, (error) => error);

        assertArchiveFailure(failure, 'approved public archive acquisition failed', canary);
        assert.equal(signal.aborted, true);
        await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
      });
    }
  }
});

test('public acquisition reads each native response field once and streams the original body', async (t) => {
  const fixture = await publicFixture(t);
  const response = new Response(fixture.bytes);
  const reads = { status: 0, body: 0 };
  const projected = new Proxy(response, {
    get(target, key) {
      if (Object.hasOwn(reads, key) && ++reads[key] > 1) {
        throw new Error('synthetic repeated response access');
      }
      return Reflect.get(target, key, target);
    }
  });

  const result = await fixture.run({ fetch: async () => projected });
  assert.deepEqual(reads, { status: 1, body: 1 });
  assert.equal(response.bodyUsed, true);
  assert.equal(result.archiveSha256, sha256(fixture.bytes));
});

test('public acquisition does not read bodies for rejected or malformed statuses', async (t) => {
  const canary = 'SYNTHETIC_UNUSED_ARCHIVE_BODY';
  for (const status of [undefined, null, '200', 200n, 200.5, NaN, Infinity, 199, 201,
    302, 404, 503, 600, { [Symbol.toPrimitive]() { throw new Error(canary); } }]) {
    const fixture = await publicFixture(t);
    let statusReads = 0;
    let bodyReads = 0;
    let signal;
    const failure = await fixture.run({ fetch: async (url, options) => {
      signal = options.signal;
      return {
        get status() { statusReads += 1; return status; },
        get body() { bodyReads += 1; throw new Error(canary); }
      };
    } }).then(() => undefined, (error) => error);

    assertArchiveFailure(failure, 'approved public archive returned an unexpected response', canary);
    assert.equal(statusReads, 1);
    assert.equal(bodyReads, 0);
    assert.equal(signal.aborted, true);
  }
});

test('public acquisition sanitizes projected body iteration and byte conversion failures', async (t) => {
  for (const stage of ['iterator-getter', 'iterator-call', 'iterator-next', 'chunk-size', 'chunk-conversion']) {
    const fixture = await publicFixture(t);
    const canary = 'SYNTHETIC_PRIVATE_ARCHIVE_STREAM';
    const raw = new Error(canary, { cause: new Error(`${canary}_CAUSE`) });
    raw.stack = `${canary}_STACK`;
    const body = {
      [Symbol.asyncIterator]() {
        assert.equal(this, body);
        if (stage === 'iterator-call') throw raw;
        return {
          async next() {
            if (stage === 'iterator-next') throw raw;
            const chunk = stage === 'chunk-size'
              ? { get byteLength() { throw raw; } }
              : { byteLength: 1, get length() { throw raw; } };
            return { done: false, value: chunk };
          }
        };
      }
    };
    if (stage === 'iterator-getter') {
      Object.defineProperty(body, Symbol.asyncIterator, { get() { throw raw; } });
    }
    let bodyReads = 0;
    let signal;
    const failure = await fixture.run({ fetch: async (url, options) => {
      signal = options.signal;
      return { status: 200, get body() { bodyReads += 1; return body; } };
    } }).then(() => undefined, (error) => error);

    assertArchiveFailure(failure, 'approved archive could not be read within its size/time bounds', canary);
    assert.equal(bodyReads, 1);
    assert.equal(signal.aborted, true);
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('public acquisition rejects non-byte chunks before conversion or claimed-length access', async (t) => {
  for (const kind of ['valueOf', 'array-like', 'string', 'array', 'claimed-length', 'proxy',
    'data-view', 'uint16', 'clamped']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.maximumBytes = fixture.bytes.length - 1;
    await fixture.save();
    const canary = 'SYNTHETIC_PRIVATE_ARCHIVE_CHUNK';
    let foreignReads = 0;
    const chunk = kind === 'string' ? 'oversized non-byte payload'
      : kind === 'array' ? Array.from(fixture.bytes)
        : kind === 'array-like' ? { ...fixture.bytes, length: fixture.bytes.length }
          : kind === 'data-view' ? new DataView(new ArrayBuffer(4))
            : kind === 'uint16' ? new Uint16Array(4)
              : kind === 'clamped' ? new Uint8ClampedArray(4)
                : kind === 'proxy' ? new Proxy(fixture.bytes, {
                  get(target, key) {
                    if (key === 'then') return undefined;
                    foreignReads += 1;
                    throw new Error(canary);
                  }
                })
                  : kind === 'claimed-length' ? {
                    get byteLength() { foreignReads += 1; return 0; },
                    get length() { foreignReads += 1; throw new Error(canary); }
                  } : {
                    valueOf() { foreignReads += 1; return fixture.bytes; }
                  };
    let closed = 0;
    let signal;
    const failure = await fixture.run({ fetch: async (url, options) => {
      signal = options.signal;
      return { status: 200, body: {
        async *[Symbol.asyncIterator]() {
          try { yield chunk; } finally { closed += 1; }
        }
      } };
    } }).then(() => undefined, (error) => error);

    assertArchiveFailure(failure, 'approved archive could not be read within its size/time bounds', canary);
    assert.equal(foreignReads, 0, kind);
    assert.equal(closed, 1, kind);
    assert.equal(signal.aborted, true);
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('public acquisition enforces intrinsic byte lengths rather than byte-array properties', async (t) => {
  for (const kind of ['buffer', 'uint8']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.maximumBytes = fixture.bytes.length - 1;
    await fixture.save();
    const chunk = kind === 'buffer' ? Buffer.from(fixture.bytes) : new Uint8Array(fixture.bytes);
    let hooks = 0;
    Object.defineProperties(chunk, {
      byteLength: { get() { hooks += 1; return 0; } },
      length: { get() { hooks += 1; return 0; } },
      valueOf: { value() { hooks += 1; return fixture.bytes; } }
    });
    const failure = await fixture.run({ fetch: async () => ({
      status: 200, body: { async *[Symbol.asyncIterator]() { yield chunk; } }
    }) }).then(() => undefined, (error) => error);

    assertArchiveFailure(failure, 'approved archive could not be read within its size/time bounds',
      'SYNTHETIC_UNUSED_CANARY');
    assert.equal(hooks, 0, kind);
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('public acquisition copies actual byte chunks at the exact limit without foreign hooks', async (t) => {
  const fixture = await publicFixture(t);
  fixture.record.hostedSetup.archive.maximumBytes = fixture.bytes.length;
  await fixture.save();
  const middle = Math.floor(fixture.bytes.length / 2);
  const chunks = [Buffer.from(fixture.bytes.subarray(0, middle)),
    new Uint8Array(fixture.bytes.subarray(middle))];
  let hooks = 0;
  for (const chunk of chunks) {
    for (const property of ['byteLength', 'length', 'buffer', 'byteOffset', 'valueOf', Symbol.iterator]) {
      Object.defineProperty(chunk, property, { get() {
        hooks += 1;
        throw new Error('SYNTHETIC_PRIVATE_BYTE_HOOK');
      } });
    }
  }
  let closed = 0;
  let signal;
  const result = await fixture.run({ fetch: async (url, options) => {
    signal = options.signal;
    return { status: 200, body: {
      async *[Symbol.asyncIterator]() {
        try {
          yield new Uint8Array(0);
          for (const chunk of chunks) {
            yield chunk;
            Uint8Array.prototype.fill.call(chunk, 0);
          }
        } finally { closed += 1; }
      }
    } };
  } });

  assert.equal(result.archiveSha256, sha256(fixture.bytes));
  assert.equal(hooks, 0);
  assert.equal(closed, 1);
  assert.equal(signal.aborted, false);
});

test('public acquisition rejects a one-byte overflow and closes the byte stream', async (t) => {
  for (const kind of ['buffer', 'uint8', 'native-response']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.maximumBytes = fixture.bytes.length;
    await fixture.save();
    let closed = 0;
    let signal;
    let body;
    const failure = await fixture.run({ fetch: async (url, options) => {
      signal = options.signal;
      if (kind === 'native-response') {
        const response = new Response(Buffer.concat([fixture.bytes, Buffer.from([0])]));
        body = response.body;
        return response;
      }
      return { status: 200, body: {
        async *[Symbol.asyncIterator]() {
          try {
            yield kind === 'buffer' ? Buffer.from(fixture.bytes) : new Uint8Array(fixture.bytes);
            yield Uint8Array.of(0);
            assert.fail('overflow must stop the stream');
          } finally { closed += 1; }
        }
      } };
    } }).then(() => undefined, (error) => error);

    assertArchiveFailure(failure, 'approved archive could not be read within its size/time bounds',
      'SYNTHETIC_UNUSED_CANARY');
    assert.equal(signal.aborted, true);
    if (kind === 'native-response') assert.equal(body.locked, false);
    else assert.equal(closed, 1);
    await assert.rejects(fs.lstat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('public acquisition rejects oversized or huge-claimed chunks before allocating a copy', async (t) => {
  for (const kind of ['native', 'claimed']) {
    await t.test(kind, async (subtest) => {
      const fixture = await publicFixture(subtest);
      fixture.record.hostedSetup.archive.maximumBytes = 1;
      await fixture.save();
      const chunk = kind === 'native' ? new Uint8Array(4096)
        : { byteLength: 0, length: Number.MAX_SAFE_INTEGER };
      const allocate = Buffer.alloc;
      const from = Buffer.from;
      let copies = 0;
      const failure = await fixture.run({ fetch: async () => {
        subtest.mock.method(Buffer, 'alloc', (length, ...args) => {
          copies += 1;
          return allocate(length, ...args);
        });
        subtest.mock.method(Buffer, 'from', (value, ...args) => {
          if (value === chunk) {
            copies += 1;
            throw new Error('SYNTHETIC_UNBOUNDED_COPY');
          }
          return from(value, ...args);
        });
        return { status: 200, body: { async *[Symbol.asyncIterator]() { yield chunk; } } };
      } }).then(() => undefined, (error) => error);
      subtest.mock.restoreAll();

      assertArchiveFailure(failure, 'approved archive could not be read within its size/time bounds',
        'SYNTHETIC_UNBOUNDED_COPY');
      assert.equal(copies, 0);
    });
  }
});

test('public acquisition rejects localhost aliases and trailing DNS dots before fetch', async (t) => {
  assert.equal(new URL('https://LoCaLhOsT./toolchain.tgz').hostname, 'localhost.');
  for (const host of [
    'localhost.', 'localhost..', 'foo.localhost.', 'foo.localhost', 'LOCALHOST',
    'FoO.LoCaLhOsT..', 'a.b.localhost.', '%6cocalhost.', 'localhost\u3002',
    'downloads.example.test.', 'downloads.example.test..'
  ]) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.downloadUrl = `https://${host}/toolchain.tgz`;
    await fixture.save();
    let requests = 0;
    await assert.rejects(fixture.run({ fetch: async () => {
      requests += 1;
      return new Response(fixture.bytes);
    } }), /public HTTPS/);
    assert.equal(requests, 0, host);
  }
});

test('public acquisition accepts non-local dotted hostnames without changing the request contract', async (t) => {
  for (const host of ['downloads.example.com', 'DOWNLOADS.EXAMPLE.COM', 'localhost.example.com',
    'downloads.localhost.example.com', 'not-localhost.example.com']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.downloadUrl = `https://${host}/toolchain.tgz`;
    await fixture.save();
    let requests = 0;
    await fixture.run({ fetch: async (url, options) => {
      requests += 1;
      assert.equal(new URL(url).hostname, host.toLowerCase());
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      return new Response(fixture.bytes);
    } });
    assert.equal(requests, 1);
  }
});

test('public acquisition rejects credentials, redirects, oversized data, failures, and timeouts', async (t) => {
  for (const url of ['http://downloads.example.test/file', 'https://user:pass@example.test/file',
    'https://example.test/file?token=secret', 'https://example.test/file#fragment',
    'https://localhost/file', 'https://127.0.0.1/file', 'https://[::1]/file']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.downloadUrl = url;
    await fixture.save();
    await assert.rejects(fixture.run({ fetch() { throw new Error('unexpected fetch'); } }), /public HTTPS/);
  }
  for (const kind of ['status', 'oversized', 'stream', 'network', 'timeout', 'digest']) {
    const fixture = await publicFixture(t);
    fixture.record.hostedSetup.archive.requestTimeoutMs = kind === 'timeout' ? 10 : 1000;
    await fixture.save();
    await assert.rejects(fixture.run({
      fetch: async () => {
        if (kind === 'status') return new Response('', { status: 302 });
        if (kind === 'oversized') return new Response(Buffer.alloc(65537));
        if (kind === 'stream') return new Response(new ReadableStream({
          start(controller) { controller.error(new Error('private response contents')); }
        }));
        if (kind === 'network') throw new Error('private credentials');
        if (kind === 'timeout') return new Promise(() => {});
        return new Response(Buffer.from('wrong digest'));
      }
    }), (error) => {
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
    await assert.rejects(fs.stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

async function publicFixture(t) {
  const fixture = await setupFixture(t);
  delete fixture.input.archivePath;
  fixture.record.hostedSetup.access.mode = 'approved-public-url';
  Object.assign(fixture.record.hostedSetup.archive, {
    downloadUrl: 'https://downloads.example.test/toolchain.tgz', requestTimeoutMs: 1000
  });
  await fixture.save();
  return fixture;
}

function assertArchiveFailure(error, message, canary) {
  assert.ok(error instanceof Error);
  assert.equal(inspect(error, { depth: 10, customInspect: false }).includes(canary), false);
  assert.equal(error.message, message);
  assert.equal(error.cause, undefined);
}

function assertControlledBuildFailure(error, forbidden, status) {
  assert.ok(error instanceof Error);
  const diagnostic = inspect(error, { depth: 10, customInspect: false });
  for (const value of forbidden) assert.equal(diagnostic.includes(value), false);
  assert.equal(error.message,
    `Hvigor command failed (exit ${status}); inspect protected runner diagnostics`);
  assert.equal(error.cause, undefined);
  assert.equal(error.stack, `Error: ${error.message}`);
}

async function fileBackedPublicFixture(t) {
  const fixture = await setupFixture(t);
  fixture.bytes = makeZip([
    { name: 'tool/hvigorw.bat', data: 'synthetic-hvigor', mode: 0o100700 },
    { name: 'tool/node.exe', data: 'synthetic-node', mode: 0o100700 },
    { name: 'tool/ohpm.bat', data: 'synthetic-ohpm', mode: 0o100700 },
    { name: 'sdk/default/file', data: 'synthetic-sdk' }
  ], true);
  fixture.record.hostedSetup.access.mode = 'approved-public-url';
  fixture.record.hostedSetup.archive = {
    storage: 'file-backed-zip-v1', format: 'zip', sha256: sha256(fixture.bytes),
    maximumBytes: fixture.bytes.length, maximumEntries: 20, maximumExpandedBytes: 65536, maximumEntryBytes: 4096,
    downloadUrl: 'https://download.invalid/toolchain.zip', requestTimeoutMs: 1000
  };
  delete fixture.input.archivePath;
  fixture.input.downloadPath = 'download.zip';
  await fixture.save();
  return fixture;
}

async function setupFixture(t, { modes = {} } = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-setup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const path of ['release/config', 'AppScope', 'tools', '.github/workflows']) {
    await fs.mkdir(join(root, ...path.split('/')), { recursive: true });
  }
  const bytes = gzipSync(tar([
    ['tool/hvigorw.bat', 'synthetic-hvigor', modes.hvigorw],
    ['tool/node.exe', 'synthetic-node', modes.node],
    ['tool/ohpm.bat', 'synthetic-ohpm', modes.ohpm], ['sdk/default/file', 'synthetic-sdk']
  ]));
  const record = { schemaVersion: 1, hostedConfigurationReady: true, hostedSetup: {
    schemaVersion: 1,
    access: { mode: 'preprovisioned-local', redistributionApproved: true,
      approvalReference: 'synthetic approval', forkPolicy: 'synthetic isolated fixture only' },
    runner: { platform: process.platform, arch: process.arch, label: 'synthetic-runner',
      approvalReference: 'synthetic owner contract' },
    layout: { hvigorw: 'tool/hvigorw.bat', node: 'tool/node.exe', ohpm: 'tool/ohpm.bat', sdk: 'sdk' },
    archive: { sha256: sha256(bytes), format: 'tar.gz', maximumBytes: 65536,
      maximumEntries: 20, maximumEntryBytes: 4096, maximumExpandedBytes: 65536 }
  } };
  const input = { schemaVersion: 1, archivePath: 'archive.tgz', destination: 'installed' };
  const save = () => fs.writeFile(join(root, 'release', 'config', 'toolchain-evidence.json'),
    JSON.stringify(record));
  await save();
  await fs.writeFile(join(root, 'archive.tgz'), bytes);
  await fs.writeFile(join(root, 'release', 'config', 'release-prerequisites.json'), JSON.stringify({
    schemaVersion: 1, enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
      appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
    tagVersionPolicy: { approved: false }, githubRelease: { approved: false },
    signing: { approved: false }, appGallery: { approved: false }
  }));
  await fs.writeFile(join(root, 'AppScope', 'app.json5'), '{"app":{"vendor":"example"}}');
  await fs.writeFile(join(root, 'build-profile.json5'), '{"app":{"signingConfigs":[]}}');
  return { root, record, input, bytes, save,
    run: (overrides = {}) => run({ root },
      Object.defineProperties({ root, input }, Object.getOwnPropertyDescriptors(overrides))) };
}

function tar(members) {
  const chunks = [];
  for (const [name, text, mode = 0o700] of members) {
    const bytes = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write(mode.toString(8).padStart(7, '0'), 100);
    header.write(bytes.length.toString(8).padStart(11, '0'), 124);
    header.fill(32, 148, 156);
    header.write('0', 156);
    header.write('ustar', 257);
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0'), 148);
    header[154] = 0;
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}
