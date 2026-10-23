import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeProductionSourceFingerprint,
  computeProductionSourceFingerprintAtCommit
} from './source-fingerprint.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const toolPath = join(repoRoot, 'tools', 'shared/source-fingerprint.mjs');

test('both fingerprints use the selected Git runner when Git is absent from PATH', async (t) => {
  const root = await createRepository(t, 'explicit-git', [
    ['entry/src/main/ets/App.ets', 'selected tool\n'],
    ['AppScope/app.json5', '{"app":{"bundleName":"dev.example.fixture"}}\n']
  ]);
  execFileSync('git', ['-c', 'user.name=Fingerprint Test', '-c', 'user.email=fingerprint@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'fixture'], { cwd: root });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const expected = computeProductionSourceFingerprint(root);
  const executableName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitPath = (process.env.PATH ?? '').split(delimiter)
    .map((directory) => resolve(directory, executableName)).find((path) => existsSync(path));
  assert(gitPath);
  const script = `
    import { execFileSync } from 'node:child_process';
    const api = await import(process.argv[1]);
    const [root, commit, executable] = process.argv.slice(2);
    const calls = [];
    const runGit = (args, options) => {
      calls.push(args[0]);
      return execFileSync(executable, args, { ...options, cwd: root, env: process.env });
    };
    const working = api.computeProductionSourceFingerprint(root, runGit);
    const committed = api.computeProductionSourceFingerprintAtCommit(root, commit, runGit);
    console.log(JSON.stringify({ working, committed, calls }));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script,
    pathToFileURL(toolPath).href, root, commit, gitPath], {
    cwd: root, encoding: 'utf8', timeout: 30_000, windowsHide: true,
    env: { PATH: '', SystemRoot: process.env.SystemRoot ?? '',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent.gitconfig') }
  });
  assert.equal(result.status, 0, result.stderr);
  const actual = JSON.parse(result.stdout);
  assert.equal(actual.working, expected);
  assert.equal(actual.committed, expected);
  assert.deepEqual([...new Set(actual.calls)].sort(), ['ls-files', 'ls-tree', 'rev-parse', 'show']);
});

test('fingerprint is independent of tracked-file insertion order', async (t) => {
  const first = await createRepository(t, 'order-first', [
    ['entry/src/main/ets/B.ets', 'beta\n'],
    ['entry/src/main/ets/A.ets', 'alpha\n']
  ]);
  const second = await createRepository(t, 'order-second', [
    ['entry/src/main/ets/A.ets', 'alpha\n'],
    ['entry/src/main/ets/B.ets', 'beta\n']
  ]);

  assert.equal(
    computeProductionSourceFingerprint(first),
    computeProductionSourceFingerprint(second)
  );
});

test('fingerprint changes for included byte changes, additions, and deletions', async (t) => {
  const root = await createRepository(t, 'included-changes', [
    ['entry/src/main/ets/App.ets', 'version one\n']
  ]);
  const original = computeProductionSourceFingerprint(root);

  await writeFile(join(root, 'entry', 'src', 'main', 'ets', 'App.ets'), 'version two\n');
  const changed = computeProductionSourceFingerprint(root);
  assert.notEqual(changed, original);

  await writeTrackedFile(root, 'orcasql_core/src/main/ets/mysql/New.ets', 'new file\n');
  const added = computeProductionSourceFingerprint(root);
  assert.notEqual(added, changed);

  execFileSync(
    'git',
    ['rm', '--force', '--quiet', 'orcasql_core/src/main/ets/mysql/New.ets'],
    { cwd: root, stdio: 'ignore' }
  );
  assert.equal(computeProductionSourceFingerprint(root), changed);
});

test('fingerprint ignores release-only and excluded files', async (t) => {
  const root = await createRepository(t, 'excluded-paths', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ['AppScope/app.json5',
      '{"app":{"bundleName":"dev.example.app","vendor":"example","versionCode":1,"versionName":"1.0.0"}}\n'],
    ['build-profile.json5',
      '{"app":{"signingConfigs":[],"products":[{"name":"default","targetSdkVersion":"24"}]}}\n'],
    ['orcasql_core/oh-package.json5', '{"version":"1.0.0"}\n'],
    ['docs/release/note.md', 'one\n'],
    ['tools/helper.mjs', 'export const value = 1;\n'],
    ['entry/src/test/App.test.ets', 'test source\n']
  ]);
  const original = computeProductionSourceFingerprint(root);

  for (const [relativePath, content] of [
    ['AppScope/app.json5',
      '{"app":{"bundleName":"dev.example.app","vendor":"approved","versionCode":2,"versionName":"2.0.0"}}\n'],
    ['build-profile.json5',
      '{"app":{"signingConfigs":[{"name":"release"}],"products":[{"name":"default","targetSdkVersion":"24"}]}}\n'],
    ['orcasql_core/oh-package.json5', '{"version":"2.0.0"}\n'],
    ['docs/release/note.md', 'two\n'],
    ['tools/helper.mjs', 'export const value = 2;\n'],
    ['entry/src/test/App.test.ets', 'changed test source\n']
  ]) {
    await writeFile(join(root, ...relativePath.split('/')), content);
  }

  assert.equal(computeProductionSourceFingerprint(root), original);
});

test('fingerprint covers the imported driver bytes and its dependency pin', async (t) => {
  const root = await createRepository(t, 'driver-dependency', [
    ['libs/arkdb-mysql-1.0.1.har', Buffer.from([0x1f, 0x8b, 0x00])],
    ['release/config/arkdb-driver.json', '{"version":"1.0.1"}\n']
  ]);
  const original = computeProductionSourceFingerprint(root);
  await writeFile(join(root, 'libs', 'arkdb-mysql-1.0.1.har'), Buffer.from([0x1f, 0x8b, 0x01]));
  const changed = computeProductionSourceFingerprint(root);
  assert.notEqual(changed, original);
  await writeFile(join(root, 'release', 'config', 'arkdb-driver.json'), '{"version":"1.0.2"}\n');
  assert.notEqual(computeProductionSourceFingerprint(root), changed);
});

test('fingerprint includes behavior-affecting root application and build configuration', async (t) => {
  const root = await createRepository(t, 'root-config', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ['AppScope/app.json5', `{
      // Version and vendor are release-only.
      "app": {
        "bundleName": "dev.example.app",
        "vendor": "example",
        "versionCode": 1,
        "versionName": "1.0.0",
        "icon": "$media:layered_image"
      }
    }\n`],
    ['build-profile.json5', `{
      "app": {
        "signingConfigs": [],
        "products": [{
          "name": "default",
          "targetSdkVersion": "24"
        }]
      },
      "modules": [{"name": "entry", "srcPath": "./entry"}]
    }\n`]
  ]);
  const original = computeProductionSourceFingerprint(root);

  await writeFile(join(root, 'AppScope', 'app.json5'), `{
    "app": {
      "bundleName": "dev.example.changed",
      "vendor": "example",
      "versionCode": 1,
      "versionName": "1.0.0",
      "icon": "$media:layered_image"
    }
  }\n`);
  assert.notEqual(computeProductionSourceFingerprint(root), original);

  await writeFile(join(root, 'AppScope', 'app.json5'), `{
    "app": {
      "bundleName": "dev.example.app",
      "vendor": "example",
      "versionCode": 1,
      "versionName": "1.0.0",
      "icon": "$media:layered_image"
    }
  }\n`);
  await writeFile(join(root, 'build-profile.json5'), `{
    "app": {
      "signingConfigs": [],
      "products": [{
        "name": "default",
        "targetSdkVersion": "25"
      }]
    },
    "modules": [{"name": "entry", "srcPath": "./entry"}]
  }\n`);
  assert.notEqual(computeProductionSourceFingerprint(root), original);
});

test('JSON5 canonicalization preserves a __proto__ data property', async (t) => {
  const root = await createRepository(t, 'proto-key', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ['AppScope/app.json5',
      '{"app":{"bundleName":"dev.example.app","__proto__":{"marker":"one"}}}\n']
  ]);
  const original = computeProductionSourceFingerprint(root);

  await writeFile(
    join(root, 'AppScope', 'app.json5'),
    '{"app":{"bundleName":"dev.example.app","__proto__":{"marker":"two"}}}\n'
  );
  assert.notEqual(computeProductionSourceFingerprint(root), original);
});

test('fingerprint includes AppScope resources and the core module descriptor', async (t) => {
  const root = await createRepository(t, 'remaining-production-inputs', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ['AppScope/app.json5',
      '{"app":{"bundleName":"dev.example.app","icon":"$media:layered_image"}}\n'],
    ['AppScope/resources/base/media/layered_image.json', '{"foreground":"one"}\n'],
    ['orcasql_core/src/main/module.json5', '{"module":{"name":"orcasql_core"}}\n'],
    ['orcasql_core/oh-package.json5',
      '{"name":"@arkdb/mysql","version":"1.0.0","main":"Index.ets"}\n']
  ]);
  const original = computeProductionSourceFingerprint(root);

  await writeFile(
    join(root, 'AppScope', 'resources', 'base', 'media', 'layered_image.json'),
    '{"foreground":"two"}\n'
  );
  assert.notEqual(computeProductionSourceFingerprint(root), original);

  await writeFile(
    join(root, 'AppScope', 'resources', 'base', 'media', 'layered_image.json'),
    '{"foreground":"one"}\n'
  );
  await writeFile(
    join(root, 'orcasql_core', 'src', 'main', 'module.json5'),
    '{"module":{"name":"orcasql_core_changed"}}\n'
  );
  assert.notEqual(computeProductionSourceFingerprint(root), original);

  await writeFile(
    join(root, 'orcasql_core', 'src', 'main', 'module.json5'),
    '{"module":{"name":"orcasql_core"}}\n'
  );
  await writeFile(
    join(root, 'orcasql_core', 'oh-package.json5'),
    '{"name":"@arkdb/mysql","version":"1.0.0","main":"Alternate.ets"}\n'
  );
  assert.notEqual(computeProductionSourceFingerprint(root), original);
});

test('fingerprint includes Hvigor definitions and referenced rule files', async (t) => {
  const buildInputs = [
    ['hvigor/hvigor-config.json5', '{"modelVersion":"6.1.1"}'],
    ['hvigorfile.ts', 'export default { root: 1 };'],
    ['entry/hvigorfile.ts', 'export default { entry: 1 };'],
    ['orcasql_core/hvigorfile.ts', 'export default { core: 1 };'],
    ['entry/obfuscation-rules.txt', '-keep entry'],
    ['orcasql_core/obfuscation-rules.txt', '-keep core'],
    ['orcasql_core/consumer-rules.txt', '-keep consumer']
  ];
  const root = await createRepository(t, 'build-definitions', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ...buildInputs
  ]);
  const original = computeProductionSourceFingerprint(root);

  for (const [relativePath, content] of buildInputs) {
    const path = join(root, ...relativePath.split('/'));
    await writeFile(path, `${content}\nchanged\n`);
    assert.notEqual(
      computeProductionSourceFingerprint(root),
      original,
      `${relativePath} must affect the fingerprint`
    );
    await writeFile(path, content);
  }
});

test('working-tree fingerprint rejects a linked production-path ancestor', async (t) => {
  const root = await createRepository(t, 'linked-ancestor', [
    ['entry/src/main/ets/App.ets', 'inside\n']
  ]);
  const outside = await mkdtemp(join(tmpdir(), 'orcasql-fingerprint-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'App.ets'), 'outside\n');
  const etsRoot = join(root, 'entry', 'src', 'main', 'ets');
  await rm(etsRoot, { recursive: true, force: true });
  try {
    await symlink(outside, etsRoot, 'junction');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) {
      t.skip(`junction creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  assert.throws(
    () => computeProductionSourceFingerprint(root),
    /production source path must not contain symbolic links or junctions/
  );
});

test('fingerprint includes every specified production path and rejects untracked production files',
  async (t) => {
  const root = await createRepository(t, 'included-paths', [
    ['entry/src/main/ets/App.ets', 'ets\n'],
    ['entry/src/main/resources/base/element/string.json', '{"string":[]}\n'],
    ['entry/src/main/module.json5', '{"module":{}}\n'],
    ['entry/build-profile.json5', '{"buildOption":{}}\n'],
    ['entry/oh-package.json5', '{"name":"entry"}\n'],
    ['orcasql_core/src/main/ets/mysql/Driver.ets', 'driver\n'],
    ['orcasql_core/Index.ets', 'export {}\n'],
    ['orcasql_core/build-profile.json5', '{"buildOption":{}}\n']
  ]);
  const original = computeProductionSourceFingerprint(root);

  const untrackedPath = join(root, 'entry', 'src', 'main', 'ets', 'Untracked.ets');
  await writeFile(untrackedPath, 'untracked\n');
  assert.throws(
    () => computeProductionSourceFingerprint(root),
    /untracked production source files are not allowed/
  );
  await rm(untrackedPath);

  const includedPaths = [
    'entry/src/main/ets/App.ets',
    'entry/src/main/resources/base/element/string.json',
    'entry/src/main/module.json5',
    'entry/build-profile.json5',
    'entry/oh-package.json5',
    'orcasql_core/src/main/ets/mysql/Driver.ets',
    'orcasql_core/Index.ets',
    'orcasql_core/build-profile.json5'
  ];
  for (const relativePath of includedPaths) {
    const path = join(root, ...relativePath.split('/'));
    const before = computeProductionSourceFingerprint(root);
    await writeFile(path, `${relativePath}\n`);
    assert.notEqual(
      computeProductionSourceFingerprint(root),
      before,
      `${relativePath} must affect the fingerprint`
    );
  }
});

test('JSON5 escape decoding cannot collide with literal escape text', async (t) => {
  const root = await createRepository(t, 'json5-escapes', [
    ['entry/src/main/ets/App.ets', 'stable\n'],
    ['AppScope/app.json5',
      String.raw`{"app":{"bundleName":"dev.example.app","label":"\u0061"}}` + '\n']
  ]);
  const unicodeEscape = computeProductionSourceFingerprint(root);

  await writeFile(
    join(root, 'AppScope', 'app.json5'),
    '{"app":{"bundleName":"dev.example.app","label":"u0061"}}\n'
  );
  assert.notEqual(computeProductionSourceFingerprint(root), unicodeEscape);

  await writeFile(
    join(root, 'AppScope', 'app.json5'),
    String.raw`{"app":{"bundleName":"dev.example.app","label":"\x61"}}` + '\n'
  );
  assert.equal(computeProductionSourceFingerprint(root), unicodeEscape);
});

test('fingerprint rejects JSON5 numeric values that JSON.stringify would collapse', async (t) => {
  for (const [name, value] of [
    ['nan', 'NaN'],
    ['positive-infinity', 'Infinity'],
    ['negative-infinity', '-Infinity'],
    ['negative-zero', '-0']
  ]) {
    const root = await createRepository(t, `special-number-${name}`, [
      ['entry/src/main/ets/App.ets', 'stable\n'],
      ['AppScope/app.json5',
        `{ "app": { "bundleName": "dev.example.app", "setting": ${value} } }\n`]
    ]);
    assert.throws(
      () => computeProductionSourceFingerprint(root),
      /fingerprint inputs must not contain NaN, Infinity, or negative zero/
    );
  }
});

test('fingerprint rejects invalid UTF-8 in text and canonicalized JSON5 inputs', async (t) => {
  for (const relativePath of [
    'entry/src/main/ets/App.ets',
    'AppScope/app.json5'
  ]) {
    const root = await createRepository(t, `invalid-utf8-${relativePath.replaceAll('/', '-')}`, [
      ['entry/src/main/ets/App.ets', 'stable\n'],
      ['AppScope/app.json5', '{"app":{"bundleName":"dev.example.app"}}\n']
    ]);
    await writeFile(
      join(root, ...relativePath.split('/')),
      Buffer.from([0xc3, 0x28])
    );
    assert.throws(
      () => computeProductionSourceFingerprint(root),
      new RegExp(`production text must contain valid UTF-8: ${relativePath.replaceAll('/', '\\/')}`)
    );
  }
});

test('cli prints one lowercase SHA-256 digest and is independent of cwd', () => {
  const result = spawnSync(process.execPath, [toolPath, '--root', repoRoot], {
    cwd: join(repoRoot, 'docs'),
    encoding: 'utf8'
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^[0-9a-f]{64}\r?\n$/);
});

test('fingerprints the production source of an exact commit', async (t) => {
  const root = await createRepository(t, 'commit-source', [
    ['entry/src/main/ets/App.ets', 'first version\n'],
    ['AppScope/app.json5', '{"app":{"versionName":"1.0.0"}}\n']
  ]);
  execFileSync('git', ['config', 'user.name', 'Fingerprint Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fingerprint@example.invalid'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'first'], { cwd: root });
  const firstCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  assert.equal(
    computeProductionSourceFingerprintAtCommit(root, firstCommit),
    computeProductionSourceFingerprint(root)
  );

  await writeTrackedFile(root, 'entry/src/main/ets/App.ets', 'second version\n');
  execFileSync('git', ['commit', '--quiet', '-m', 'second'], { cwd: root });
  const secondCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  assert.notEqual(
    computeProductionSourceFingerprintAtCommit(root, firstCommit),
    computeProductionSourceFingerprintAtCommit(root, secondCommit)
  );
});

test('fingerprint includes tracked Git modes and rejects production symlink entries', async (t) => {
  const root = await createRepository(t, 'git-modes', [
    ['entry/src/main/ets/App.ets', 'target.txt']
  ]);
  execFileSync('git', ['config', 'user.name', 'Fingerprint Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fingerprint@example.invalid'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'regular'], { cwd: root });
  const regularCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  const regularFingerprint =
    computeProductionSourceFingerprintAtCommit(root, regularCommit);

  execFileSync('git', ['update-index', '--chmod=+x', 'entry/src/main/ets/App.ets'], {
    cwd: root
  });
  execFileSync('git', ['commit', '--quiet', '-m', 'executable'], { cwd: root });
  const executableCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  assert.notEqual(
    computeProductionSourceFingerprintAtCommit(root, executableCommit),
    regularFingerprint
  );

  const symlinkBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: root,
    encoding: 'utf8',
    input: 'target.txt'
  }).trim();
  execFileSync(
    'git',
    ['update-index', '--add', '--cacheinfo', `120000,${symlinkBlob},entry/src/main/ets/App.ets`],
    { cwd: root }
  );
  execFileSync('git', ['commit', '--quiet', '-m', 'symlink'], { cwd: root });
  const symlinkCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  assert.throws(
    () => computeProductionSourceFingerprintAtCommit(root, symlinkCommit),
    /production source path must be a regular Git blob/
  );
});

test('working-tree and commit fingerprints normalize text line endings consistently', async (t) => {
  const root = await createRepository(t, 'line-endings', [
    ['entry/src/main/ets/App.ets', 'line one\nline two\n']
  ]);
  execFileSync('git', ['config', 'user.name', 'Fingerprint Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fingerprint@example.invalid'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'line endings'], { cwd: root });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  await writeFile(
    join(root, 'entry', 'src', 'main', 'ets', 'App.ets'),
    'line one\r\nline two\r\n'
  );

  assert.equal(
    computeProductionSourceFingerprint(root),
    computeProductionSourceFingerprintAtCommit(root, commit)
  );
});

test('exact-commit fingerprint rejects invalid UTF-8 and backslashes in Git paths', async (t) => {
  const invalidUtf8Root = await createRepository(t, 'invalid-git-utf8', []);
  const invalidUtf8Commit = createCommitWithRawEtsFile(
    invalidUtf8Root,
    Buffer.from([0x62, 0x61, 0x64, 0xff, 0x2e, 0x65, 0x74, 0x73])
  );
  assert.throws(
    () => computeProductionSourceFingerprintAtCommit(invalidUtf8Root, invalidUtf8Commit),
    /Git tree paths must contain valid UTF-8/
  );

  const backslashRoot = await createRepository(t, 'backslash-git-path', []);
  const backslashCommit = createCommitWithRawEtsFile(
    backslashRoot,
    Buffer.from('a\\b.ets', 'utf8')
  );
  assert.throws(
    () => computeProductionSourceFingerprintAtCommit(backslashRoot, backslashCommit),
    /Git repository paths must not contain backslashes/
  );
});

async function createRepository(t, name, files) {
  const root = await mkdtemp(join(tmpdir(), `orcasql-fingerprint-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root, stdio: 'ignore' });
  for (const [relativePath, content] of files) {
    await writeTrackedFile(root, relativePath, content);
  }
  return root;
}

async function writeTrackedFile(root, relativePath, content) {
  const path = join(root, ...relativePath.split('/'));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '--', relativePath], {
    cwd: root,
    stdio: 'ignore'
  });
}

function createCommitWithRawEtsFile(root, fileNameBytes) {
  execFileSync('git', ['config', 'user.name', 'Fingerprint Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fingerprint@example.invalid'], { cwd: root });
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: root,
    encoding: 'utf8',
    input: 'content\n'
  }).trim();
  const etsTree = writeRawTree(root, [
    rawTreeEntry('100644', 'blob', blob, fileNameBytes)
  ]);
  const mainTree = writeRawTree(root, [
    rawTreeEntry('040000', 'tree', etsTree, Buffer.from('ets'))
  ]);
  const srcTree = writeRawTree(root, [
    rawTreeEntry('040000', 'tree', mainTree, Buffer.from('main'))
  ]);
  const entryTree = writeRawTree(root, [
    rawTreeEntry('040000', 'tree', srcTree, Buffer.from('src'))
  ]);
  const rootTree = writeRawTree(root, [
    rawTreeEntry('040000', 'tree', entryTree, Buffer.from('entry'))
  ]);
  return execFileSync('git', ['commit-tree', rootTree, '-m', 'raw path'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
}

function rawTreeEntry(mode, type, sha, nameBytes) {
  return Buffer.concat([
    Buffer.from(`${mode} ${type} ${sha}\t`, 'ascii'),
    nameBytes,
    Buffer.from([0])
  ]);
}

function writeRawTree(root, entries) {
  const result = spawnSync('git', ['mktree', '-z'], {
    cwd: root,
    encoding: 'buffer',
    input: Buffer.concat(entries)
  });
  assert.equal(result.status, 0, result.stderr.toString('utf8'));
  return result.stdout.toString('ascii').trim();
}
