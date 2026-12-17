import assert from 'node:assert/strict';
import nativeChildProcess, { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { makeApp, manualAppPrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';
import { validateAppManifest } from './app-release-artifact.mjs';

const { run } = await import('./build-app.mjs').catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  assert.fail('Guarded local APP build is not implemented');
});

test('local APP build works while hosted acquisition is blocked and never forwards secrets', async (t) => {
  const fixture = await buildFixture(t);
  const result = await fixture.run();
  assert.equal(result.signed, false);
  assert.equal(result.published, false);
  assert.equal(result.artifact.role, 'app');
  const manifest = validateAppManifest(JSON.parse(await readFile(result.manifestPath)), { signed: false });
  assert.equal(manifest.application.versionCode, 1000001);
  assert.equal(manifest.identity.sourceCommit, fixture.git(['rev-parse', 'HEAD']));
  assert.equal(manifest.identity.tagObject, fixture.git(['rev-parse', 'v0.1.0^{tag}']));
  assert.equal(fixture.commands.length, 2);
  for (const call of fixture.commands) {
    assert.equal(call.options.env.HARMONYOS_STORE_PASSWORD, undefined);
    assert.equal(call.options.env.RELEASE_SIGNING_ENABLED, undefined);
    assert.equal(call.options.env.GITHUB_TOKEN, undefined);
    assert.equal(call.options.env.DEVECO_SDK_HOME, fixture.input.toolchain.sdk);
  }
  assert.deepEqual(fixture.commands[1].arguments, [
    '--mode', 'project', '-p', 'product=default', '-p', 'buildMode=release',
    'clean', 'assembleApp', '--no-daemon'
  ]);
});

test('all local APP fingerprint queries use the selected Git runner and sanitized environment', async (t) => {
  const fixture = await buildFixture(t);
  const result = await fixture.run();
  assert.equal(result.artifact.role, 'app');
  for (const command of ['ls-files', 'ls-tree', 'show']) {
    assert(fixture.gitCalls.some((call) => call.args.includes(command)), `${command} bypassed the selected runner`);
  }
  for (const call of fixture.gitCalls) {
    assert.equal(call.file, fixture.input.toolchain.git);
    assert.equal(call.options.cwd, fixture.root);
    assert.equal(call.options.timeout, 30_000);
    assert.equal(call.options.env.HARMONYOS_STORE_PASSWORD, undefined);
    assert.equal(call.options.env.RELEASE_SIGNING_ENABLED, undefined);
    assert.equal(call.options.env.GITHUB_TOKEN, undefined);
    assert.equal(call.options.env, fixture.gitCalls[0].options.env);
    assert.equal(call.options.env.DEVECO_SDK_HOME, fixture.input.toolchain.sdk);
    assert.equal(call.options.env.PATH, fixture.commands[0].options.env.PATH);
  }
});

test('local APP build accepts canonical hard-linked installed tools without changing either name', async (t) => {
  for (const key of ['git', 'hvigorw', 'node', 'ohpm', 'java', 'signTool']) {
    await t.test(key, async (subtest) => {
      const fixture = await buildFixture(subtest);
      const tool = fixture.input.toolchain[key];
      const alias = join(dirname(tool), `installed-alias-${key}`);
      await link(tool, alias);
      const before = await stat(tool);
      const bytes = await readFile(tool);
      assert.equal(before.nlink, 2);
      assert.equal((await stat(alias)).ino, before.ino);
      const result = await fixture.run();
      assert.equal(result.signed, false);
      assert.equal(result.published, false);
      assert.equal(result.artifact.role, 'app');
      assert.equal(fixture.commands.length, 2);
      for (const path of [tool, alias]) {
        const after = await stat(path);
        assert.equal(after.ino, before.ino);
        assert.equal(after.dev, before.dev);
        assert.equal(after.nlink, 2);
        assert.deepEqual(await readFile(path), bytes);
      }
    });
  }
});

test('local APP build rejects redirected and non-file tool paths before commands', async (t) => {
  for (const kind of ['linked-parent', 'directory', 'wrong-name']) {
    await t.test(kind, async (subtest) => {
      const fixture = await buildFixture(subtest);
      if (kind === 'linked-parent') {
        const parent = join(fixture.root, '.fixture-tools', 'redirected');
        await symlink(dirname(fixture.input.toolchain.git), parent,
          process.platform === 'win32' ? 'junction' : 'dir');
        fixture.input.toolchain.git = join(parent, 'git.exe');
      } else if (kind === 'directory') {
        await rm(fixture.input.toolchain.git);
        await mkdir(fixture.input.toolchain.git);
      } else {
        fixture.input.toolchain.git = fixture.input.toolchain.node;
      }
      await assert.rejects(fixture.run(), /Local APP git must be a canonical regular tool/);
      assert.equal(fixture.commands.length, 0);
      assert.equal(fixture.gitCalls.length, 0);
    });
  }
});

test('local APP build still rejects hard-linked SDK and application metadata before commands', async (t) => {
  for (const path of ['.fixture-tools/sdk/default/openharmony/toolchains/oh-uni-package.json',
    'AppScope/app.json5', 'build-profile.json5']) {
    await t.test(path, async (subtest) => {
      const fixture = await buildFixture(subtest);
      const source = join(fixture.root, ...path.split('/'));
      const alias = join(fixture.root, '.fixture-tools', 'metadata-alias');
      await link(source, alias);
      const bytes = await readFile(source);
      await assert.rejects(fixture.run(), /single-link/);
      assert.equal(fixture.commands.length, 0);
      assert.deepEqual(await readFile(source), bytes);
      assert.deepEqual(await readFile(alias), bytes);
    });
  }
});

test('local APP build still rejects hard-linked native APP output without removing either name', async (t) => {
  const fixture = await buildFixture(t);
  const alias = join(fixture.root, '.fixture-tools', 'native-app-alias.app');
  fixture.afterBuild = () => linkSync(fixture.nativeOutput, alias);
  await assert.rejects(fixture.run(), /Local APP native output must be a regular file/);
  await assert.rejects(stat(join(fixture.root, fixture.input.destination)), { code: 'ENOENT' });
  assert.equal((await stat(fixture.nativeOutput)).nlink, 2);
  assert.deepEqual(await readFile(fixture.nativeOutput), await readFile(alias));
});

test('local APP delivery remains outside the Hvigor clean tree across repeated builds', async (t) => {
  const fixture = await buildFixture(t);
  const first = await fixture.run();
  const retained = await readFile(first.artifact.path);
  fixture.commands.length = 0;
  fixture.input.destination = '.release-output/v0.1.0/second-unsigned';
  await fixture.run();
  assert.deepEqual(await readFile(first.artifact.path), retained);
  fixture.input.destination = 'build/manual-release/unsafe';
  fixture.commands.length = 0;
  await assert.rejects(fixture.run(), /destination/);
  assert.equal(fixture.commands.length, 0);
});

test('one release hashes its immutable Git commit once while retaining live source checks', async (t) => {
  const fixture = await buildFixture(t);
  const original = nativeChildProcess.execFileSync;
  let scans = 0;
  nativeChildProcess.execFileSync = (file, args, options) => {
    if (options?.cwd === fixture.root && args.includes('ls-tree')) scans++;
    return original(file, args, options);
  };
  syncBuiltinESMExports();
  try {
    const result = await fixture.run();
    assert.equal(result.artifact.role, 'app');
    assert.equal(scans, 1);
  } finally {
    nativeChildProcess.execFileSync = original;
    syncBuiltinESMExports();
  }
});

test('local APP build rejects dirty source, lightweight tags and manifest-only version changes before commands', async (t) => {
  for (const kind of ['dirty', 'version', 'vendor', 'lightweight', 'tag-mismatch', 'old-sdk', 'unknown-input']) {
    await t.test(kind, async (subtest) => {
      const fixture = await buildFixture(subtest);
      if (kind === 'dirty') await writeFile(join(fixture.root, 'entry', 'src', 'main', 'ets', 'App.ets'), 'changed');
      if (kind === 'version' || kind === 'vendor') {
        const path = join(fixture.root, 'AppScope', 'app.json5');
        const app = JSON.parse(await readFile(path));
        app.app[kind === 'version' ? 'versionCode' : 'vendor'] = kind === 'version' ? 1000002 : 'Other';
        await writeFile(path, JSON.stringify(app));
      }
      if (kind === 'lightweight') {
        fixture.git(['tag', '-d', 'v0.1.0']);
        fixture.git(['tag', 'v0.1.0']);
      }
      if (kind === 'tag-mismatch') fixture.input.tag = 'v0.2.0';
      if (kind === 'old-sdk') {
        await writeFile(join(fixture.root, '.fixture-tools', 'sdk', 'default', 'openharmony', 'toolchains',
          'oh-uni-package.json'), '{"apiVersion":"24","version":"6.1.1.125","releaseType":"Release"}');
      }
      if (kind === 'unknown-input') fixture.input.skipValidation = true;
      await assert.rejects(fixture.run());
      assert.equal(fixture.commands.length, 0);
    });
  }
});

test('local APP build refuses stale, missing, ambiguous and invalid outputs', async (t) => {
  for (const kind of ['stale', 'missing', 'ambiguous', 'invalid', 'wrong-version']) {
    await t.test(kind, async (subtest) => {
      const fixture = await buildFixture(subtest);
      fixture.outputKind = kind;
      if (kind === 'stale') {
        await mkdir(dirname(fixture.nativeOutput), { recursive: true });
        await writeFile(fixture.nativeOutput, makeApp());
      }
      await assert.rejects(fixture.run());
      await assert.rejects(stat(join(fixture.root, fixture.input.destination)), { code: 'ENOENT' });
    });
  }
});

test('invalid APP ZIP diagnostics do not misidentify the input as a HAP', async (t) => {
  const fixture = await buildFixture(t);
  fixture.outputKind = 'invalid';
  await assert.rejects(fixture.run(), (error) => {
    assert.equal(error.code, 'RELEASE_UNSIGNED_LAYOUT_INVALID');
    assert.match(error.message, /ZIP/);
    assert.doesNotMatch(error.message, /\bHAPs?\b/i);
    return true;
  });
});

test('local APP build rejects source changes during compilation and preserves preexisting output', async (t) => {
  const fixture = await buildFixture(t);
  fixture.afterBuild = () => {
    writeFileSync(join(fixture.root, 'entry', 'src', 'main', 'ets', 'App.ets'), 'changed during build');
  };
  await assert.rejects(fixture.run(), /changed|clean/);
  await assert.rejects(stat(join(fixture.root, fixture.input.destination)), { code: 'ENOENT' });
  const other = await buildFixture(t);
  await mkdir(join(other.root, other.input.destination), { recursive: true });
  await writeFile(join(other.root, other.input.destination, 'keep'), 'foreign');
  await assert.rejects(other.run());
  assert.equal(await readFile(join(other.root, other.input.destination, 'keep'), 'utf8'), 'foreign');
  assert.equal(other.commands.length, 0);
});

test('local APP build reports restore and compiler failures without a success artifact', async (t) => {
  for (const phase of [1, 2]) {
    const fixture = await buildFixture(t);
    fixture.failPhase = phase;
    await assert.rejects(fixture.run(), /Local APP .* failed/);
    await assert.rejects(stat(join(fixture.root, fixture.input.destination)), { code: 'ENOENT' });
  }
});

async function buildFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-local-app-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const save = async (path, content) => {
    const absolute = join(root, ...path.split('/'));
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  };
  await save('.gitignore', 'build/\n.fixture-tools/\n.release-output/\n');
  await save('build-profile.json5', '{"app":{"signingConfigs":[]}}');
  await save('AppScope/app.json5', JSON.stringify({ app: {
    bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0', versionCode: 1000001
  } }));
  await save('entry/src/main/ets/App.ets', 'synthetic source');
  await save('release/config/release-prerequisites.json', JSON.stringify(manualAppPrerequisites()));
  await save('release/config/toolchain-evidence.json', '{"schemaVersion":1,"hostedConfigurationReady":false}');
  await save('.fixture-tools/sdk/default/openharmony/toolchains/oh-uni-package.json',
    '{"apiVersion":"26","version":"26.0.0.105","releaseType":"Release"}');
  const toolchain = {};
  for (const [key, path] of Object.entries({
    hvigorw: 'hvigorw.bat', node: 'node.exe', ohpm: 'ohpm.bat', java: 'jbr/bin/java.exe',
    signTool: 'hap-sign-tool.jar', git: 'git.exe'
  })) {
    await save(`.fixture-tools/${path}`, 'synthetic tool; never executed');
    toolchain[key] = join(root, '.fixture-tools', ...path.split('/'));
  }
  toolchain.sdk = join(root, '.fixture-tools', 'sdk');
  const gitEnvironment = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty.gitconfig') };
  const git = (args) => execFileSync('git', args, { cwd: root, env: gitEnvironment, stdio: 'pipe' }).toString().trim();
  git(['init', '--quiet']);
  git(['config', 'user.name', 'Local APP fixture']);
  git(['config', 'user.email', 'local-app@example.invalid']);
  git(['config', 'commit.gpgSign', 'false']);
  git(['config', 'tag.gpgSign', 'false']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture']);
  git(['tag', '-a', 'v0.1.0', '-m', 'synthetic fixture']);
  const input = { schemaVersion: 1, tag: 'v0.1.0', toolchain,
    destination: '.release-output/v0.1.0/unsigned', commandTimeoutMs: 5000, maximumOutputBytes: 65536 };
  const fixture = { root, input, git, commands: [], gitCalls: [], outputKind: 'valid',
    nativeOutput: join(root, 'build', 'outputs', 'default', 'OrcaSQL-default-unsigned.app') };
  fixture.run = () => run({ root, environment: {} }, () => ({
    root, input, platform: 'win32',
    environment: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HARMONYOS_STORE_PASSWORD: 'synthetic-private', RELEASE_SIGNING_ENABLED: 'true', GITHUB_TOKEN: 'synthetic' },
    execFileSync(file, args, options) {
      fixture.gitCalls.push({ file, args, options });
      return execFileSync('git', args, { ...options, env: gitEnvironment });
    },
    spawnSync(file, args, options) {
      const actual = options.shell ? args.map((_, index) => options.env[`ORCASQL_HVIGOR_ARG_${index}`]) : args;
      fixture.commands.push({ file, arguments: actual, options });
      if (fixture.failPhase === fixture.commands.length) return { status: 1, stdout: 'synthetic failure' };
      if (fixture.commands.length === 2) {
        if (!['stale', 'missing'].includes(fixture.outputKind)) {
          rmSync(join(root, 'build'), { recursive: true, force: true });
          mkdirSync(dirname(fixture.nativeOutput), { recursive: true });
          writeFileSync(fixture.nativeOutput, fixture.outputKind === 'invalid' ? Buffer.from('invalid') :
            makeApp(fixture.outputKind === 'wrong-version' ? { moduleApp: { versionCode: 1000002 } } : {}));
        }
        if (fixture.outputKind === 'ambiguous') {
          writeFileSync(join(dirname(fixture.nativeOutput), 'other.app'), makeApp());
        }
        fixture.afterBuild?.();
      }
      return { status: 0, stdout: 'BUILD SUCCESSFUL', stderr: '' };
    }
  }));
  return fixture;
}
