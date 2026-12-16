import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJson5Document } from '../release/check-release-readiness.mjs';
import { checkSigningSecrets } from './check-signing-secrets.mjs';

const checker = fileURLToPath(new URL('./check-signing-secrets.mjs', import.meta.url));
const publicProfile = '{ app: { signingConfigs: [], products: [{ name: "default" }] }, modules: [] }\n';
const marker = 'fixture-only-password-do-not-log';

test('strict duplicate checking is opt-in and compares decoded JSON5 keys', () => {
  const content = String.raw`{value: 1, "val\u0075e": 2}`;
  assert.equal(parseJson5Document(content).value, 2);
  assert.throws(() => parseJson5Document(content, { rejectDuplicateKeys: true }),
    /^Error: duplicate JSON5 object key$/);
});

test('accepts a credential-free tracked build profile', async (t) => {
  const root = await repository(t);
  assert.deepEqual(await checkSigningSecrets({ root }), []);
  assert.deepEqual(await checkSigningSecrets({ root, staged: true }), []);
});

test('rejects signing fields without printing their values', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'),
    `{ app: { signingConfigs: [{ material: { storePassword: "${marker}" } }] } }`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /build-profile\.json5.*private signing fields/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker));
});

test('checks staged content rather than the unstaged replacement', async (t) => {
  const root = await repository(t);
  const file = join(root, 'build-profile.json5');
  await writeFile(file, `{ app: { signingConfigs: [{ material: { keyPassword: "${marker}" } }] } }`);
  assert.deepEqual(await checkSigningSecrets({ root, staged: true }), []);
  git(root, ['add', 'build-profile.json5']);
  await writeFile(file, publicProfile);
  assert.deepEqual(await checkSigningSecrets({ root }), []);
  assert.equal((await checkSigningSecrets({ root, staged: true })).length, 1);
  assert.doesNotMatch(JSON.stringify(await checkSigningSecrets({ root, staged: true })), new RegExp(marker));
});

test('rejects escaped credential fields even when duplicate objects hide them', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'),
    String.raw`{app: {signingConfigs: [{material: {"store\u0050assword": "hidden"}}],
      signingConfigs: []}}`);
  assert.equal((await checkSigningSecrets({ root })).length, 1);
  await writeFile(join(root, 'build-profile.json5'),
    String.raw`{app: {signingConfigs: [{material: {'key\x50assword': 'hidden'}}]}}`);
  assert.equal((await checkSigningSecrets({ root })).length, 1);
});

test('rejects commented credential keys hidden by a later duplicate object in the index', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'),
    `{app:{signingConfigs:[{material:{storePassword /* note */ : "${marker}"}}],signingConfigs:[]}}`);
  git(root, ['add', 'build-profile.json5']);
  const violations = await checkSigningSecrets({ root, staged: true });
  assert.equal(violations.length, 1);
  assert.doesNotMatch(violations[0], new RegExp(marker));
});

test('inspects decoded credential keys with comments and quoted line continuations', async (t) => {
  const root = await repository(t);
  for (const property of ['storePassword /* note */', '"key\\\nPassword"', '"key\\\r\nAlias"']) {
    await writeFile(join(root, 'build-profile.json5'),
      `{app:{signingConfigs:[],material:{${property}:"${marker}"}}}`);
    git(root, ['add', 'build-profile.json5']);
    const violations = await checkSigningSecrets({ root, staged: true });
    assert.equal(violations.length, 1);
    assert.doesNotMatch(violations[0], new RegExp(marker));
  }
});

test('does not confuse explanatory strings or comments with credential properties', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'),
    '{app:{signingConfigs:[]},note:"storePassword: belongs in private input" /* keyPassword: not a field */}');
  assert.deepEqual(await checkSigningSecrets({ root }), []);
});

test('does not accept workflow expressions as credentials in JSON5', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'),
    '{app: {signingConfigs: [{material: {storePassword: "${{ secrets.PASSWORD }}"}}]}}');
  assert.equal((await checkSigningSecrets({ root })).length, 1);
});

test('checks every private signing material field, including decoded profile keys', async (t) => {
  const root = await repository(t);
  for (const property of [
    'storeFile', 'storePassword', 'keyAlias', 'keyPassword', 'certpath', 'profile',
    '"pro\\u0066ile"', '"pro\\\nfile"', 'profile /* note */'
  ]) {
    await writeFile(join(root, 'build-profile.json5'),
      `{app:{signingConfigs:[]},material:{${property}:"${marker}"}}`);
    git(root, ['add', 'build-profile.json5']);
    for (const staged of [false, true]) {
      const violations = await checkSigningSecrets({ root, staged });
      assert.equal(violations.length, 1);
      assert.match(violations[0], /private signing fields/);
      assert.doesNotMatch(violations[0], new RegExp(marker));
    }
  }
});

test('ignores private backups until they are force-added to Git', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, '.gitignore'), 'build-profile.private.json5\n');
  await writeFile(join(root, 'build-profile.private.json5'), marker);
  assert.deepEqual(await checkSigningSecrets({ root }), []);
  git(root, ['add', '-f', 'build-profile.private.json5']);
  const violations = await checkSigningSecrets({ root, staged: true });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /private signing file/);
  assert.doesNotMatch(violations[0], new RegExp(marker));
});

test('rejects tracked signing files case-insensitively without reading them', async (t) => {
  const root = await repository(t);
  for (const name of ['release.P12', 'profile.p7b', 'public.cer', 'request.csr']) {
    await writeFile(join(root, name), Buffer.from([0xff, 0, 0xff]));
    git(root, ['add', name]);
  }
  const violations = await checkSigningSecrets({ root, staged: true });
  assert.equal(violations.length, 4);
  assert(violations.every((value) => value.includes('private signing file')));
});

test('checks nested and untracked non-ignored build profiles', async (t) => {
  const root = await repository(t);
  await mkdir(join(root, 'entry'));
  await writeFile(join(root, 'entry', 'build-profile.json5'),
    `{app: {signingConfigs: [{material: {storeFile: "${marker}"}}]}}`);
  const violations = await checkSigningSecrets({ root });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /entry\/build-profile\.json5/);
});

test('rejects malformed UTF-8 Git paths before worktree or index inspection', async (t) => {
  const root = await repository(t);
  const oid = git(root, ['hash-object', '-w', '--stdin'], {
    input: `{app:{signingConfigs:[{material:{storePassword:"${marker}"}}]}}`
  }).trim();
  const rawPath = Buffer.concat([
    Buffer.from('invalid-'), Buffer.from([0xff]), Buffer.from('/build-profile.json5')
  ]);
  git(root, ['update-index', '-z', '--index-info'], {
    input: Buffer.concat([Buffer.from(`100644 ${oid}\t`), rawPath, Buffer.from([0])])
  });
  for (const staged of [false, true]) {
    await assert.rejects(checkSigningSecrets({ root, staged }), /Git paths must contain valid UTF-8/);
    const result = run(root, staged ? ['--staged'] : []);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Git paths must contain valid UTF-8/);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-only-password|invalid-/);
  }
});

test('preserves a leading byte-order-mark character in a Git pathname', async (t) => {
  const root = await repository(t);
  git(root, ['rm', '--cached', 'build-profile.json5']);
  await rm(join(root, 'build-profile.json5'));
  await rm(join(root, 'empty.gitconfig'));
  const directory = '\uFEFFprivate-build';
  await mkdir(join(root, directory));
  await writeFile(join(root, directory, 'build-profile.json5'),
    `{app:{signingConfigs:[{material:{storePassword:"${marker}"}}]}}`);
  git(root, ['add', `${directory}/build-profile.json5`]);
  for (const staged of [false, true]) {
    const violations = await checkSigningSecrets({ root, staged });
    assert.equal(violations.length, 1);
    assert(violations[0].includes(directory));
    assert.match(violations[0], /private signing fields/);
    assert.doesNotMatch(violations[0], new RegExp(marker));
  }
});

test('retains ordinary UTF-8 paths in working and staged diagnostics', async (t) => {
  const root = await repository(t);
  const directory = '\u6d4b\u8bd5';
  await mkdir(join(root, directory));
  await writeFile(join(root, directory, 'build-profile.json5'),
    `{app:{signingConfigs:[{material:{storePassword:"${marker}"}}]}}`);
  git(root, ['add', `${directory}/build-profile.json5`]);
  for (const staged of [false, true]) {
    const violations = await checkSigningSecrets({ root, staged });
    assert.equal(violations.length, 1);
    assert(violations[0].includes(directory));
    assert.doesNotMatch(violations[0], new RegExp(marker));
  }
});

test('fails closed on malformed JSON5 without echoing parser input', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'), `{app: ${marker}}`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid or unreadable build profile/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker));
});

test('refuses hard-linked working profiles and symbolic-link index entries', async (t) => {
  const root = await repository(t);
  await link(join(root, 'build-profile.json5'), join(root, 'profile-alias'));
  assert.equal((await checkSigningSecrets({ root })).length, 1);
  await rm(join(root, 'profile-alias'));
  const oid = git(root, ['hash-object', '-w', '--stdin'], { input: 'outside-profile' }).trim();
  git(root, ['update-index', '--add', '--cacheinfo', `120000,${oid},build-profile.json5`]);
  const violations = await checkSigningSecrets({ root, staged: true });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /regular file/);
});

test('bounds profile reads and rejects unresolved Git merges', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'build-profile.json5'), ' '.repeat(1024 * 1024 + 1));
  assert.equal((await checkSigningSecrets({ root })).length, 1);
  const oid = git(root, ['hash-object', '-w', '--stdin'], { input: publicProfile }).trim();
  git(root, ['update-index', '--index-info'], {
    input: `0 ${'0'.repeat(40)}\tbuild-profile.json5\n100644 ${oid} 2\tbuild-profile.json5\n`
  });
  await assert.rejects(checkSigningSecrets({ root, staged: true }), /unresolved merge/);
});

test('installs an idempotent hook without overwriting an existing hook', async (t) => {
  const root = await repository(t);
  const result = run(root, ['--install-hook']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /hook installed/);
  const repeated = run(root, ['--install-hook']);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.match(repeated.stdout, /hook unchanged/);
  const hook = join(root, '.git', 'hooks', 'pre-commit');
  assert.match(await readFile(hook, 'utf8'), /--staged/);
  await writeFile(hook, '#!/bin/sh\nexit 7\n');
  const existing = run(root, ['--install-hook']);
  assert.equal(existing.status, 1);
  assert.match(existing.stderr, /existing pre-commit hook/);
  assert.equal(await readFile(hook, 'utf8'), '#!/bin/sh\nexit 7\n');
});

test('does not replace a configured custom hooks directory', async (t) => {
  const root = await repository(t);
  git(root, ['config', 'core.hooksPath', '.custom-hooks']);
  const result = run(root, ['--install-hook']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /core\.hooksPath/);
});

test('hook fixtures remain isolated from a developer global hooks configuration', async (t) => {
  const root = await repository(t);
  const globalConfig = join(root, 'developer.gitconfig');
  await writeFile(globalConfig, '[core]\n\thooksPath = developer-hooks\n');
  const previous = process.env.GIT_CONFIG_GLOBAL;
  try {
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    const result = run(root, ['--install-hook']);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previous;
  }
});

test('installed hook remains executable and stops a commit despite a restrictive umask', async (t) => {
  const root = await repository(t);
  await mkdir(join(root, 'tools', 'checks'), { recursive: true });
  await writeFile(join(root, 'tools', 'checks/check-signing-secrets.mjs'),
    "if (process.argv[2] !== '--staged') process.exit(8);\nprocess.exit(1);\n");
  const previousMask = process.umask(0o111);
  let installed;
  try {
    installed = run(root, ['--install-hook']);
  } finally {
    process.umask(previousMask);
  }
  assert.equal(installed.status, 0, installed.stderr);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(root, '.git', 'hooks', 'pre-commit'))).mode & 0o777, 0o755);
  }
  const result = spawnSync('git', ['commit', '-qm', 'fixture commit'], {
    cwd: root, env: environment(root), encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
  assert.notEqual(spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: root, env: environment(root), encoding: 'utf8'
  }).status, 0);
});

test('local and unfiltered CI gates include signing checks without release credentials', async () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const scripts = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['check:signing-secrets'], 'node tools/checks/check-signing-secrets.mjs');
  assert.match(scripts['check:sql-editor'], /npm run test:signing-secrets && npm run check:signing-secrets/);
  const workflow = await readFile(join(root, '.github', 'workflows', 'signing-secrets.yml'), 'utf8');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /push:/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /npm run check:signing-secrets/);
  assert.doesNotMatch(workflow, /paths:|environment:|secrets\.|id-token:|pull_request_target:/);
  const ignore = await readFile(join(root, '.gitignore'), 'utf8');
  assert.match(ignore, /^build-profile\.private\.json5$/m);
});

function run(root, args = []) {
  return spawnSync(process.execPath, [checker, '--root', root, ...args], {
    cwd: root, env: environment(root), encoding: 'utf8'
  });
}

function git(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root, env: environment(root), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options
  });
}

function environment(root) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty.gitconfig') };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  return env;
}

async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-signing-check-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  await writeFile(join(root, 'empty.gitconfig'), '');
  git(root, ['init', '--quiet']);
  git(root, ['config', 'user.name', 'Signing fixture']);
  git(root, ['config', 'user.email', 'signing-fixture@example.invalid']);
  git(root, ['config', 'commit.gpgSign', 'false']);
  await writeFile(join(root, 'build-profile.json5'), publicProfile);
  git(root, ['add', 'build-profile.json5']);
  return root;
}
