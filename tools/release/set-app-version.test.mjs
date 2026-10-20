import assert from 'node:assert/strict';
import { promises as mutableFs } from 'node:fs';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './set-app-version.mjs';
import { parseJson5Document } from './check-release-readiness.mjs';
import { releaseSourceViolation } from './release-policy.mjs';

test('approved preview version resolves without mutating the working tree', async () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const path = join(root, 'AppScope', 'app.json5');
  const before = await fs.readFile(path);
  const result = await run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v0.1.0', checkOnly: true }
  });
  assert.deepEqual(result, {
    tag: 'v0.1.0', versionName: '0.1.0', versionCode: 1000001, prerelease: false,
    corePackageVersion: null, changed: []
  });
  assert.deepEqual(await fs.readFile(path), before);
});

test('is canonical guarded source and rejects blocked runs before lazy factory access', async (t) => {
  const source = await fs.readFile(new URL('./set-app-version.mjs', import.meta.url), 'utf8');
  assert.equal(releaseSourceViolation(source, 'tagVersionReady'), null);
  const root = await fixture(t, { approved: false });
  let effects = 0;
  await assert.rejects(run({ root }, () => { effects += 1; }), /tagVersionReady is required/);
  assert.equal(effects, 0);
});

test('applies explicit captures to both manifests, preserves JSON5 text, and is idempotent', async (t) => {
  const root = await fixture(t);
  const app = "{\r\n // keep this exact comment\r\n app: {\r\n vendor:'example', versionName:'1.0.0',\r\n" +
    " versionCode:1/*keep*/, untouched: [{nested: 'versionName:fake'}],\r\n },\r\n}\r\n";
  await fs.writeFile(join(root, 'AppScope', 'app.json5'), app);
  const result = await run({ root }, async () => ({
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' }
  }));
  assert.deepEqual(result, { tag: 'v2.3.4-23', versionName: '2.3.4', versionCode: 23,
    prerelease: false, corePackageVersion: '2.3.4',
    changed: ['AppScope/app.json5', 'orcasql_core/oh-package.json5'] });
  const actual = await fs.readFile(join(root, 'AppScope', 'app.json5'), 'utf8');
  assert.equal(actual, app.replace("versionName:'1.0.0'", 'versionName:"2.3.4"')
    .replace('versionCode:1', 'versionCode:23'));
  assert.equal(parseJson5Document(await fs.readFile(join(root, 'orcasql_core', 'oh-package.json5'), 'utf8'))
    .version, '2.3.4');
  assert.deepEqual((await run({ root }, { root, input: { schemaVersion: 1, tag: 'v2.3.4-23' } })).changed, []);
  assert.equal((await fs.readdir(root)).some((name) => name.includes('release-version')), false);
});

test('versioning retains the app profile admitted before lazy adapter construction', async (t) => {
  for (const mutation of ['parent', 'same-byte-file', 'vendor']) {
    await t.test(mutation, async (subtest) => {
      const root = await fixture(subtest);
      const path = join(root, 'AppScope', 'app.json5');
      let inputReads = 0;
      let replacements = 0;
      let foreignBytes;
      await assert.rejects(run({ root }, async () => {
        if (mutation === 'parent') {
          await fs.rename(join(root, 'AppScope'), join(root, 'original-app'));
          await fs.cp(join(root, 'original-app'), join(root, 'AppScope'), { recursive: true });
        } else if (mutation === 'same-byte-file') {
          await fs.rename(path, join(root, 'original-app.json5'));
          await fs.copyFile(join(root, 'original-app.json5'), path);
        } else {
          const app = JSON.parse(await fs.readFile(path, 'utf8'));
          app.app.vendor = 'changed-after-admission';
          await fs.writeFile(path, JSON.stringify(app));
        }
        foreignBytes = await fs.readFile(path);
        return {
          root,
          get input() { inputReads++; return { schemaVersion: 1, tag: 'v2.3.4-23' }; },
          rename: async (...args) => { replacements++; return fs.rename(...args); }
        };
      }), { code: 'RELEASE_POLICY_CHANGED' });
      assert.equal(inputReads, 0);
      assert.equal(replacements, 0);
      assert.deepEqual(await fs.readFile(path), foreignBytes);
      await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
    });
  }
});

test('version admission owns the profile snapshot and replacement operation rather than caller hooks', async (t) => {
  const root = await fixture(t);
  const caller = {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    readAppProfile() { assert.fail('caller profile hook must not run'); },
    replaceVersionFiles() { assert.fail('caller replacement hook must not run'); }
  };
  const hooks = [caller.readAppProfile, caller.replaceVersionFiles];
  const result = await run({ root }, caller);
  assert.equal(result.versionCode, 23);
  assert.deepEqual([caller.readAppProfile, caller.replaceVersionFiles], hooks);
  assert.equal(Object.isFrozen(caller), false);
  assert.equal(parseJson5Document(await fs.readFile(join(root, 'AppScope', 'app.json5'), 'utf8'))
    .app.vendor, 'example');
});

test('resolves owner table mappings without writes or inferred arithmetic', async (t) => {
  const root = await fixture(t, { tagPattern: '^release-qa$',
    versionNameMapping: JSON.stringify({ values: { 'release-qa': '2.0.0-rc.1' } }),
    versionCodeMapping: JSON.stringify({ values: { 'release-qa': 7003 } }),
    preReleasePolicy: 'allow', updateCorePackageVersion: false });
  const before = await fs.readFile(join(root, 'AppScope', 'app.json5'));
  const result = await run({ root }, { root, input: { schemaVersion: 1, tag: 'release-qa', checkOnly: true } });
  assert.equal(result.versionCode, 7003);
  assert.equal(result.prerelease, true);
  assert.equal(result.corePackageVersion, null);
  assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), before);
  const written = await run({ root }, { root, input: { schemaVersion: 1, tag: 'release-qa' } });
  assert.deepEqual(written.changed, ['AppScope/app.json5']);
  assert.equal(JSON.parse(await fs.readFile(join(root, 'orcasql_core', 'oh-package.json5'), 'utf8')).version, '1.0.0');
});

test('rejects unsupported mapping/grammar/policy inputs before writes', async (t) => {
  const cases = [
    [{ versionNameMapping: 'strip-v' }, /owner-approved JSON/],
    [{ versionCodeMapping: '{"arithmetic":"major*1000000"}' }, /no arithmetic/],
    [{ versionCodeMapping: '{"capture":"code","unknown":1}' }, /unsupported/],
    [{ versionCodeMapping: '{"capture":"missing"}' }, /capture/],
    [{ versionCodeMapping: '{"values":{}}' }, /explicit value/],
    [{ versionCodeMapping: '{"values":[]}' }, /object/],
    [{ versionCodeMapping: '[]' }, /object/],
    [{ versionCodeMapping: '{"values":{"v2.3.4-23":"023"}}' }, /canonical/],
    [{ versionCodeMapping: '{"values":{"v2.3.4-23":1.2}}' }, /integer/],
    [{ maximumVersionCode: 20 }, /versionCode/],
    [{ versionNameMapping: '{"values":{"v2.3.4-23":"invalid"}}' }, /semantic version/],
    [{ versionNameMapping: '{"values":{"v2.3.4-23":"2.0.0-01"}}', preReleasePolicy: 'allow' }, /semantic version/],
    [{ versionNameMapping: '{"values":{"v2.3.4-23":"2.0.0-rc"}}' }, /rejects prerelease/],
    [{ tagPattern: '^not-this-tag$' }, /does not match/],
    [{ tagPattern: '^[$' }, /invalid approved tag grammar/],
    [{ tagPattern: 'v.*' }, /unsupported/],
    [{ preReleasePolicy: 'guess' }, /unsupported/]
  ];
  for (const [policy, message] of cases) {
    const root = await fixture(t, policy);
    const before = await fs.readFile(join(root, 'AppScope', 'app.json5'));
    await assert.rejects(run({ root }, { root, input: { schemaVersion: 1, tag: 'v2.3.4-23' } }), message);
    assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), before);
  }
});

test('approved JSON mapping strings cannot contain duplicate decoded fields', async (t) => {
  for (const mapping of ['{"capture":"ignored","capture":"version"}',
    '{"capture":"ignored","\\u0063apture":"version"}']) {
    const root = await fixture(t, { versionNameMapping: mapping });
    const before = await fs.readFile(join(root, 'AppScope', 'app.json5'));
    await assert.rejects(run({ root }, {
      root, input: { schemaVersion: 1, tag: 'v2.3.4-23' }
    }), /owner-approved JSON/);
    assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), before);
  }
});

test('bounds pathological owner regular expressions and rejects unsafe caller tags', async (t) => {
  const root = await fixture(t, { tagPattern: '^([a-z]+)+$' });
  await assert.rejects(run({ root }, { root, input: {
    schemaVersion: 1, tag: `${'a'.repeat(100)}B`, checkOnly: true
  } }), /time limit/);
  for (const input of [{ schemaVersion: 2, tag: 'v1' }, { schemaVersion: 1, tag: '../v1' },
    { schemaVersion: 1, tag: 'v..1' }, { schemaVersion: 1, tag: 'v1.lock' }, {}, null]) {
    await assert.rejects(run({ root }, { root, input }), /input/);
  }
});

test('rejects unsafe manifests and downgrades without partial mutations', async (t) => {
  for (const [manifest, pattern] of [
    ['{app:{vendor:"example",versionName:"1.0.0",versionName:"1.1.0",versionCode:1}}', /duplicate/],
    ['{app:{vendor:"example",versionCode:1}}', /downgrade/],
    ['{app:{vendor:"example",versionName:"8.0.0",versionCode:99}}', /downgrade/]
  ]) {
    const root = await fixture(t);
    await fs.writeFile(join(root, 'AppScope', 'app.json5'), manifest);
    await assert.rejects(run({ root }, { root, input: { schemaVersion: 1, tag: 'v2.3.4-23' } }), pattern);
    assert.equal(await fs.readFile(join(root, 'AppScope', 'app.json5'), 'utf8'), manifest);
  }
  const root = await fixture(t);
  await fs.writeFile(join(root, 'orcasql_core', 'oh-package.json5'), '{"name":"other","version":"1.0.0"}');
  await assert.rejects(run({ root }, { root, input: { schemaVersion: 1, tag: 'v2.3.4-23' } }), /core package/);
  await assert.rejects(run({ root }, { root, input: {
    schemaVersion: 1, tag: 'v2.3.4-23', checkOnly: 'true'
  } }), /checkOnly/);
});

test('restores both manifests when the second replacement fails', async (t) => {
  const root = await fixture(t);
  const app = await fs.readFile(join(root, 'AppScope', 'app.json5'));
  const core = await fs.readFile(join(root, 'orcasql_core', 'oh-package.json5'));
  let replacements = 0;
  await assert.rejects(run({ root }, { root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async (from, to) => {
      if (++replacements === 2) throw new Error('fixture rename failure');
      await fs.rename(from, to);
    }
  }), /fixture rename failure/);
  assert.deepEqual(await fs.readFile(join(root, 'AppScope', 'app.json5')), app);
  assert.deepEqual(await fs.readFile(join(root, 'orcasql_core', 'oh-package.json5')), core);
  assert.deepEqual((await fs.readdir(join(root, 'AppScope'))), ['app.json5']);
});

test('initial manifest parent custody survives later manifest reads before the transaction begins', async (t) => {
  const root = await fixture(t);
  const appDirectory = join(root, 'AppScope');
  const app = await fs.readFile(join(appDirectory, 'app.json5'));
  const corePath = join(root, 'orcasql_core', 'oh-package.json5');
  const core = await fs.readFile(corePath);
  const originalOpen = mutableFs.open;
  let replaced = false;
  t.mock.method(mutableFs, 'open', async (path, ...args) => {
    const handle = await originalOpen(path, ...args);
    if (path !== corePath || replaced) return handle;
    return {
      stat: (options) => handle.stat(options),
      read: (...parameters) => handle.read(...parameters),
      async close() {
        await handle.close();
        if (!replaced) {
          replaced = true;
          const saved = join(root, 'original-app');
          await fs.rename(appDirectory, saved);
          await fs.cp(saved, appDirectory, { recursive: true });
          await fs.writeFile(join(appDirectory, 'foreign'), 'foreign data');
        }
      }
    };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  let renames = 0;
  await assert.rejects(run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async (...args) => { renames++; return fs.rename(...args); }
  }), { code: 'RELEASE_POLICY_CHANGED' });
  assert.equal(replaced, true);
  assert.equal(renames, 0);
  assert.deepEqual(await fs.readFile(join(appDirectory, 'app.json5')), app);
  assert.deepEqual(await fs.readFile(corePath), core);
  assert.equal(await fs.readFile(join(appDirectory, 'foreign'), 'utf8'), 'foreign data');
  assert.deepEqual((await fs.readdir(appDirectory)).sort(), ['app.json5', 'foreign']);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('initial manifest inode survives later reads even when replacement bytes are identical', async (t) => {
  const root = await fixture(t);
  const appPath = join(root, 'AppScope', 'app.json5');
  const originalApp = await fs.readFile(appPath);
  const originalIdentity = await fs.lstat(appPath, { bigint: true });
  const corePath = join(root, 'orcasql_core', 'oh-package.json5');
  const open = mutableFs.open;
  let replaced = false;
  t.mock.method(mutableFs, 'open', async (path, ...args) => {
    const handle = await open(path, ...args);
    if (path !== corePath || replaced) return handle;
    return {
      stat: (options) => handle.stat(options),
      read: (...parameters) => handle.read(...parameters),
      async close() {
        await handle.close();
        if (!replaced) {
          replaced = true;
          const saved = join(root, 'original-app.json5');
          await fs.rename(appPath, saved);
          await fs.copyFile(saved, appPath);
        }
      }
    };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  let renames = 0;
  await assert.rejects(run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async (...args) => { renames++; return fs.rename(...args); }
  }));
  assert.equal(renames, 0);
  assert.notEqual((await fs.lstat(appPath, { bigint: true })).ino, originalIdentity.ino);
  assert.deepEqual(await fs.readFile(appPath), originalApp);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('same-byte manifest substitution after staging cannot be committed or rolled back as owned', async (t) => {
  for (const phase of ['commit', 'rollback']) {
    await t.test(phase, async (subtest) => {
      const root = await fixture(subtest);
      const appPath = join(root, 'AppScope', 'app.json5');
      const corePath = join(root, 'orcasql_core', 'oh-package.json5');
      const originalApp = await fs.readFile(appPath);
      const originalCore = await fs.readFile(corePath);
      let foreignBytes;
      let calls = 0;
      await assert.rejects(run({ root }, {
        root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
        rename: async (from, to) => {
          calls++;
          if (phase === 'commit' && calls > 1) return fs.rename(from, to);
          if (calls === 1) {
            await fs.rename(from, to);
            if (phase === 'rollback') return;
          }
          const target = phase === 'commit' ? corePath : appPath;
          const saved = `${target}.original`;
          await fs.rename(target, saved);
          await fs.copyFile(saved, target);
          foreignBytes = await fs.readFile(target);
          if (phase === 'rollback') throw new Error('synthetic second replacement failure');
        }
      }));
      assert.equal(calls, phase === 'commit' ? 1 : 2);
      assert.deepEqual(await fs.readFile(corePath), originalCore);
      assert.deepEqual(await fs.readFile(appPath), phase === 'commit' ? originalApp : foreignBytes);
      if (phase === 'rollback') assert.equal(parseJson5Document(foreignBytes.toString()).app.versionCode, 23);
      await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
    });
  }
});

test('foreign copies of staging files are never committed or removed as transaction-owned files', async (t) => {
  for (const phase of ['commit', 'cleanup']) {
    await t.test(phase, async (subtest) => {
      const root = await fixture(subtest);
      const appPath = join(root, 'AppScope', 'app.json5');
      const app = await fs.readFile(appPath);
      const corePath = join(root, 'orcasql_core', 'oh-package.json5');
      const core = await fs.readFile(corePath);
      let foreignPath;
      let foreignBytes;
      let calls = 0;
      await assert.rejects(run({ root }, {
        root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
        rename: async (from, to) => {
          calls++;
          if (calls > 1) return fs.rename(from, to);
          if (phase === 'commit') await fs.rename(from, to);
          foreignPath = phase === 'cleanup' ? from : join(root, 'orcasql_core',
            (await fs.readdir(join(root, 'orcasql_core'))).find((name) => name.includes('.release-')));
          foreignBytes = await fs.readFile(foreignPath);
          await fs.rename(foreignPath, `${foreignPath}.original`);
          await fs.writeFile(foreignPath, foreignBytes, { flag: 'wx' });
          if (phase === 'cleanup') throw new Error('synthetic failed rename');
        }
      }));
      assert.equal(calls, 1);
      assert.deepEqual(await fs.readFile(foreignPath), foreignBytes);
      assert.deepEqual(await fs.readFile(appPath), app);
      assert.deepEqual(await fs.readFile(corePath), core);
      await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
    });
  }
});

test('version transactions reject a same-content replacement parent before the next rename', async (t) => {
  const root = await fixture(t);
  const appPath = join(root, 'AppScope', 'app.json5');
  const coreDirectory = join(root, 'orcasql_core');
  const corePath = join(coreDirectory, 'oh-package.json5');
  const app = await fs.readFile(appPath);
  const core = await fs.readFile(corePath);
  let renames = 0;
  await assert.rejects(run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async (from, to) => {
      renames++;
      await fs.rename(from, to);
      if (renames === 1) {
        const saved = join(root, 'original-core');
        await fs.rename(coreDirectory, saved);
        await fs.cp(saved, coreDirectory, { recursive: true });
        await fs.writeFile(join(coreDirectory, 'foreign.txt'), 'foreign data');
      }
    }
  }));
  assert.equal(renames, 1);
  assert.deepEqual(await fs.readFile(appPath), app, 'unchanged parent permits the owned rollback');
  assert.deepEqual(await fs.readFile(corePath), core);
  assert.equal(await fs.readFile(join(coreDirectory, 'foreign.txt'), 'utf8'), 'foreign data');
  assert.ok((await fs.readdir(coreDirectory)).some((name) => name.includes('.release-')),
    'copied staging files belong to the replacement tree, not this transaction');
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('version rollback never rewrites a same-content replacement parent', async (t) => {
  const root = await fixture(t);
  const appDirectory = join(root, 'AppScope');
  const appPath = join(appDirectory, 'app.json5');
  const corePath = join(root, 'orcasql_core', 'oh-package.json5');
  const core = await fs.readFile(corePath);
  let renames = 0;
  let foreignApp;
  await assert.rejects(run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async (from, to) => {
      if (++renames === 1) return fs.rename(from, to);
      const saved = join(root, 'original-app');
      await fs.rename(appDirectory, saved);
      await fs.cp(saved, appDirectory, { recursive: true });
      foreignApp = await fs.readFile(appPath);
      throw new Error('synthetic second replacement failure');
    }
  }));
  assert.equal(renames, 2);
  assert.equal(parseJson5Document(foreignApp.toString('utf8')).app.versionCode, 23);
  assert.deepEqual(await fs.readFile(appPath), foreignApp, 'foreign post-image must not be rolled back');
  assert.deepEqual(await fs.readFile(corePath), core);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('version failure cleanup preserves copied staging data under a replaced parent', async (t) => {
  const root = await fixture(t);
  const appDirectory = join(root, 'AppScope');
  const app = await fs.readFile(join(appDirectory, 'app.json5'));
  let foreignEntries;
  await assert.rejects(run({ root }, {
    root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
    rename: async () => {
      const saved = join(root, 'original-app');
      await fs.rename(appDirectory, saved);
      await fs.cp(saved, appDirectory, { recursive: true });
      foreignEntries = (await fs.readdir(appDirectory)).sort();
      throw new Error('synthetic first replacement failure');
    }
  }));
  assert.ok(foreignEntries.some((name) => name.includes('.release-')));
  assert.deepEqual((await fs.readdir(appDirectory)).sort(), foreignEntries);
  assert.deepEqual(await fs.readFile(join(appDirectory, 'app.json5')), app);
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('version transactions preserve a replacement lock and stop further mutations', async (t) => {
  for (const callerFails of [false, true]) {
    const root = await fixture(t);
    const lockPath = join(root, '.release-version.lock');
    const corePath = join(root, 'orcasql_core', 'oh-package.json5');
    const originalCore = await fs.readFile(corePath);
    const callerFailure = new Error('synthetic caller rename failure');
    let renames = 0;
    const failure = await run({ root }, {
      root, input: { schemaVersion: 1, tag: 'v2.3.4-23' },
      rename: async (from, to) => {
        if (++renames === 1) {
          await fs.rename(lockPath, join(root, '.original-version.lock'));
          await fs.writeFile(lockPath, 'foreign transaction', { flag: 'wx' });
          if (callerFails) throw callerFailure;
        }
        await fs.rename(from, to);
      }
    }).then(() => undefined, (error) => error);

    assert.equal(await fs.readFile(lockPath, 'utf8'), 'foreign transaction');
    assert.ok(failure instanceof Error);
    assert.equal(renames, 1);
    assert.deepEqual(await fs.readFile(corePath), originalCore);
    if (callerFails) assert.ok(containsError(failure, callerFailure));
    await assert.rejects(run({ root }, {
      root, input: { schemaVersion: 1, tag: 'v2.3.4-23' }
    }), { code: 'EEXIST' });
    assert.equal(await fs.readFile(lockPath, 'utf8'), 'foreign transaction');
  }

  function containsError(error, expected) {
    return error === expected || error instanceof AggregateError &&
      error.errors.some((nested) => containsError(nested, expected));
  }
});

async function fixture(t, overrides = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-version-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const path of ['release/config', 'AppScope', 'orcasql_core', 'tools', '.github/workflows']) {
    await fs.mkdir(join(root, ...path.split('/')), { recursive: true });
  }
  const policy = {
    approved: true, tagPattern: '^v(?<version>[0-9]+\\.[0-9]+\\.[0-9]+)-(?<code>[1-9][0-9]*)$',
    versionNameMapping: JSON.stringify({ capture: 'version' }),
    versionCodeMapping: JSON.stringify({ capture: 'code' }),
    maximumVersionCode: 100000, preReleasePolicy: 'reject', updateCorePackageVersion: true,
    references: ['synthetic owner contract'], ...overrides
  };
  await fs.writeFile(join(root, 'release', 'config', 'release-prerequisites.json'), JSON.stringify({
    schemaVersion: 1, enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
      appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
    tagVersionPolicy: policy, githubRelease: { approved: false }, signing: { approved: false },
    appGallery: { approved: false }
  }));
  await fs.writeFile(join(root, 'release', 'config', 'toolchain-evidence.json'),
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false }));
  await fs.writeFile(join(root, 'AppScope', 'app.json5'),
    '{"app":{"vendor":"example","versionName":"1.0.0","versionCode":1}}\n');
  await fs.writeFile(join(root, 'build-profile.json5'), '{"app":{"signingConfigs":[]}}');
  await fs.writeFile(join(root, 'orcasql_core', 'oh-package.json5'),
    '{"name":"@arkdb/mysql","version":"1.0.0"}\n');
  return root;
}
