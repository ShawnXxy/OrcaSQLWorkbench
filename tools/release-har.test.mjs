import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run } from './release-har.mjs';
import { sha256 } from './release-io.mjs';
import { releaseSourceViolation } from './release-policy.mjs';

test('HAR source is canonical and an unapproved operation cannot access any adapter', async (t) => {
  assert.equal(releaseSourceViolation(await fs.readFile(new URL('./release-har.mjs', import.meta.url),
    'utf8'), 'harReleaseReady'), null);
  const fixture = await releaseFixture(t);
  fixture.policy.githubRelease.approved = false;
  await fixture.save();
  let effects = 0;
  await assert.rejects(run({ root: fixture.root }, () => { effects += 1; }), /harReleaseReady/);
  assert.equal(effects, 0);
});

test('creates only a draft bound to immutable source/artifact identities and resumes identically', async (t) => {
  const fixture = await releaseFixture(t);
  const first = await fixture.run();
  assert.equal(first.draft, true);
  assert.equal(first.uploaded, true);
  assert.equal(first.reusedRelease, false);
  assert.equal(first.identity.artifact.sha256, sha256(fixture.bytes));
  assert.equal(fixture.state.releases[0].name, fixture.input.tag);
  assert.equal(fixture.state.releases[0].target_commitish, fixture.input.commit);
  assert.equal(fixture.state.releases[0].draft, true);
  assert.equal(fixture.state.releases[0].make_latest, 'false');
  const second = await fixture.run();
  assert.equal(second.reusedRelease, true);
  assert.equal(second.uploaded, false);
  assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
  assert.equal(fixture.state.calls.some((call) => ['DELETE', 'PATCH'].includes(call.method)), false);
  for (const call of fixture.state.calls) {
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.Authorization, 'Bearer synthetic-token');
    assert.equal(call.options.headers['X-GitHub-Api-Version'], '2026-03-10');
  }
});

test('reuses pinned-tag drafts with alternate branch or SHA target metadata without another upload', async (t) => {
  // REST release creation documents target_commitish as unused when the tag already exists.
  for (const target of ['main', 'another-release-branch', 'd'.repeat(40)]) {
    const fixture = await releaseFixture(t);
    const first = await fixture.run();
    fixture.state.releases[0].target_commitish = target;
    const previousCalls = fixture.state.calls.length;

    const result = await fixture.run();
    assert.equal(result.reusedRelease, true);
    assert.equal(result.uploaded, false);
    assert.equal(result.releaseId, first.releaseId);
    assert.equal(result.assetId, first.assetId);
    assert.equal(result.identity.commit, fixture.input.commit);
    const calls = fixture.state.calls.slice(previousCalls);
    assert.equal(calls.some((call) => call.method === 'POST'), false);
    assert.ok(calls.some((call) => call.url.includes(`/git/ref/tags/${fixture.input.tag}`)));
    assert.ok(calls.some((call) => call.url.includes(`/git/tags/${fixture.input.tagObject}`)));
  }
});

test('matching draft target metadata cannot authorize upload after the pinned remote tag changes', async (t) => {
  const fixture = await releaseFixture(t);
  await fixture.run();
  fixture.state.releases[0].target_commitish = fixture.input.commit;
  fixture.state.assets.length = 0;
  fixture.state.remoteMoved = true;
  const previousCalls = fixture.state.calls.length;

  await assert.rejects(fixture.run(), /remote annotated tag must already match/);
  assert.equal(fixture.state.calls.slice(previousCalls).some((call) => call.method === 'POST'), false);
  assert.deepEqual(fixture.state.assets, []);
});

test('target metadata does not disambiguate multiple same-tag drafts or permit another upload', async (t) => {
  const fixture = await releaseFixture(t);
  await fixture.run();
  fixture.state.releases.push({
    ...fixture.state.releases[0], id: 2, target_commitish: 'another-release-branch'
  });
  fixture.state.assets.length = 0;
  const previousCalls = fixture.state.calls.length;

  await assert.rejects(fixture.run(), /multiple same-tag releases/);
  assert.equal(fixture.state.calls.slice(previousCalls).some((call) => call.method === 'POST'), false);
  assert.deepEqual(fixture.state.assets, []);
});

test('reconciles an ambiguous create/upload exactly once instead of repeating POSTs', async (t) => {
  const fixture = await releaseFixture(t);
  const fetch = fixture.adapter.fetch;
  let failedCreate = false;
  let failedUpload = false;
  fixture.adapter.fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (options.method === 'POST' && url.endsWith('/releases') && !failedCreate) {
      failedCreate = true;
      throw new Error('synthetic-token: response lost after create');
    }
    if (options.method === 'POST' && url.startsWith('https://uploads.') && !failedUpload) {
      failedUpload = true;
      throw new Error('synthetic-token: response lost after upload');
    }
    return response;
  };
  const result = await fixture.run();
  assert.equal(result.assetId, 11);
  assert.equal(fixture.state.releases.length, 1);
  assert.equal(fixture.state.assets.length, 1);
  assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
});

test('refuses published/different drafts and duplicate or conflicting assets without overwrites', async (t) => {
  for (const change of [
    (f) => { f.state.releases[0].draft = false; },
    (f) => { f.state.releases[0].body = 'different source identity'; },
    (f) => { f.state.releases[0].prerelease = true; },
    (f) => { f.state.releases.push({ ...f.state.releases[0], id: 2 }); },
    (f) => { f.state.assets[0].digest = null; },
    (f) => { f.state.assets[0].digest = `sha256:${'0'.repeat(64)}`; },
    (f) => { f.state.assets[0].state = 'starter'; },
    (f) => { f.state.assets[0].size += 1; },
    (f) => { f.state.assets.push({ ...f.state.assets[0], id: 12 }); }
  ]) {
    const fixture = await releaseFixture(t);
    await fixture.run();
    const writes = fixture.state.calls.filter((call) => call.method === 'POST').length;
    change(fixture);
    await assert.rejects(fixture.run(), /draft|asset|multiple/);
    assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, writes);
    assert.equal(fixture.state.calls.some((call) => call.method === 'DELETE'), false);
  }
});

test('identical-draft reuse rejects changed or missing titles before any upload', async (t) => {
  for (const title of ['A different release title', '', null, undefined]) {
    const fixture = await releaseFixture(t);
    await fixture.run();
    fixture.state.releases[0].name = title;
    fixture.state.assets.length = 0;
    const previousCalls = fixture.state.calls.length;
    await assert.rejects(fixture.run(), /not an identical draft/);
    assert.equal(fixture.state.calls.slice(previousCalls).some(
      (call) => ['POST', 'PATCH', 'DELETE'].includes(call.method)), false);
    assert.deepEqual(fixture.state.assets, []);
  }
});

test('validates local identities/layout/version before credentials or requests', async (t) => {
  const changes = [
    (f) => { f.input.schemaVersion = 2; },
    (f) => { f.input.artifactSha256 = '0'.repeat(64); },
    (f) => { f.input.artifactPath = '../outside.har'; },
    (f) => { f.input.artifactPath = 'archive.tar'; },
    (f) => { f.adapter.git = () => 'wrong'; },
    (f) => { f.adapter.fingerprint.working = () => 'wrong'; },
    (f) => { f.adapter.fingerprint.commit = () => 'wrong'; },
    (f) => { f.policy.githubRelease.idempotencyRule = 'overwrite'; },
    (f) => { f.policy.githubRelease.provider.apiVersion = 'unverified'; },
    (f) => { f.policy.githubRelease.har.manifestPath = 'missing.json'; },
    (f) => { f.policy.githubRelease.har.entryPointPath = 'package/missing.ets'; },
    (f) => { f.policy.githubRelease.provider.maximumRetries = 50; },
    async (f) => fs.writeFile(join(f.root, 'AppScope', 'app.json5'),
      '{"app":{"vendor":"example","versionName":"1.0.0","versionCode":1}}')
  ];
  for (const change of changes) {
    const fixture = await releaseFixture(t);
    await change(fixture);
    await fixture.save();
    let credentials = 0;
    fixture.adapter.environment = {
      get SYNTHETIC_GITHUB_TOKEN() { credentials += 1; return 'synthetic-token'; }
    };
    await assert.rejects(fixture.run());
    assert.equal(credentials, 0);
    assert.equal(fixture.state.calls.length, 0);
  }
});

test('rejects mismatched packaged identity and missing secret without network effects', async (t) => {
  for (const manifest of [
    { name: '@other/package', version: '2.3.4', main: 'Index.ets' },
    { name: '@arkdb/mysql', version: '9.0.0', main: 'Index.ets' },
    { name: '@arkdb/mysql', version: '2.3.4', main: '../escape' },
    { name: '@arkdb/mysql', version: '2.3.4', main: 'other.ets' }
  ]) {
    const fixture = await releaseFixture(t, manifest);
    await assert.rejects(fixture.run(), /identity|relative path/);
    assert.equal(fixture.state.calls.length, 0);
  }
  const fixture = await releaseFixture(t);
  fixture.adapter.environment = {};
  await assert.rejects(fixture.run(), /credential is unavailable/);
  assert.equal(fixture.state.calls.length, 0);
});

test('rejects missing/moved/lightweight remote tags and hostile upload destinations', async (t) => {
  for (const kind of ['missing', 'moved', 'lightweight', 'foreign-upload']) {
    const fixture = await releaseFixture(t);
    const fetch = fixture.adapter.fetch;
    fixture.adapter.fetch = async (url, options) => {
      if (url.includes('/git/ref/') && kind !== 'foreign-upload') {
        return kind === 'missing' ? json({}, 404) : json({
          ref: `refs/tags/${fixture.input.tag}`,
          object: { type: kind === 'lightweight' ? 'commit' : 'tag', sha: '0'.repeat(40) }
        });
      }
      const response = await fetch(url, options);
      if (options.method === 'POST' && url.endsWith('/releases') && kind === 'foreign-upload') {
        fixture.state.releases[0].upload_url = 'https://untrusted.example.test/upload';
        return json(fixture.state.releases[0], 201);
      }
      return response;
    };
    await assert.rejects(fixture.run(), /annotated tag|upload_url/);
    assert.equal(fixture.state.calls.some((call) => call.url.startsWith('https://uploads.')), false);
    assert.equal(fixture.state.calls.some((call) => call.url.includes('untrusted.')), false);
  }
});

test('bounds GET retries, total requests, pagination, and response bodies', async (t) => {
  const fixture = await releaseFixture(t);
  let failures = 0;
  const fetch = fixture.adapter.fetch;
  const delays = [];
  fixture.adapter.sleep = async (ms) => { delays.push(ms); };
  fixture.adapter.fetch = async (url, options) => {
    if (url.includes('/releases?') && failures++ === 0) return json({}, 503);
    return fetch(url, options);
  };
  await fixture.run();
  assert.deepEqual(delays, [0]);
  for (const kind of ['requests', 'pages', 'retry-exhausted', 'response-size', 'invalid-json', 'bad-list']) {
    const fixture = await releaseFixture(t);
    if (kind === 'requests') fixture.policy.githubRelease.provider.maximumRequests = 1;
    if (kind === 'response-size') fixture.policy.githubRelease.provider.maximumResponseBytes = 1;
    await fixture.save();
    const fetch = fixture.adapter.fetch;
    fixture.adapter.fetch = async (url, options) => {
      if (kind === 'invalid-json') return new Response('{');
      if (url.includes('/releases?')) {
        if (kind === 'pages') return json(Array.from({ length: 100 }, (_, i) => ({ tag_name: `other-${i}` })));
        if (kind === 'retry-exhausted') return json({}, 503);
        if (kind === 'bad-list') return json({});
      }
      return fetch(url, options);
    };
    await assert.rejects(fixture.run(), /budget|page bound|list response|bounds|JSON/);
    assert.equal(fixture.state.calls.some((call) => call.method === 'POST'), false);
  }
});

test('sanitizes transport errors and handles timeout and unsuccessful writes without retrying blindly', async (t) => {
  for (const kind of ['transport', 'timeout', 'create-failed', 'upload-failed', 'verify-failed']) {
    const fixture = await releaseFixture(t);
    fixture.policy.githubRelease.provider.requestTimeoutMs = kind === 'timeout' ? 10 : 1000;
    await fixture.save();
    const fetch = fixture.adapter.fetch;
    let writes = 0;
    fixture.adapter.fetch = async (url, options) => {
      if (kind === 'transport') throw new Error('synthetic-token sensitive transport error');
      if (kind === 'timeout') return new Promise(() => {});
      if (options.method === 'POST') writes += 1;
      if (kind === 'create-failed' && options.method === 'POST') return json({}, 422);
      if (kind === 'upload-failed' && url.startsWith('https://uploads.')) return json({}, 502);
      if (kind === 'verify-failed' && options.method === 'GET' && url.endsWith('/releases/1')) return json({}, 404);
      return fetch(url, options);
    };
    await assert.rejects(fixture.run(), (error) => {
      assert.doesNotMatch(error.message, /synthetic-token/);
      assert.match(error.message, /transport|timed out|creation failed|upload failed|verify/);
      return true;
    });
    assert.ok(writes <= 2);
  }
});

test('detects tag and asset changes during final verification rather than claiming completion', async (t) => {
  for (const kind of ['local', 'remote', 'asset']) {
    const fixture = await releaseFixture(t);
    const fetch = fixture.adapter.fetch;
    fixture.adapter.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (options.method === 'GET' && url.endsWith('/releases/1') && fixture.state.assets.length > 0) {
        if (kind === 'local') fixture.adapter.git = () => 'moved';
        if (kind === 'remote') fixture.state.remoteMoved = true;
        if (kind === 'asset') fixture.state.assets[0].id = 20;
      }
      return response;
    };
    if (kind === 'local') {
      const originalGit = fixture.adapter.git;
      fixture.adapter.git = (...args) => fixture.state.localMoved ? 'moved' : originalGit(...args);
      const fetchAgain = fixture.adapter.fetch;
      fixture.adapter.fetch = async (url, options) => {
        const result = await fetchAgain(url, options);
        if (options.method === 'GET' && url.endsWith('/releases/1') && fixture.state.assets.length > 0) {
          fixture.state.localMoved = true;
        }
        return result;
      };
    }
    await assert.rejects(fixture.run(), /identity changed|annotated tag/);
  }
});

async function releaseFixture(t, manifest = { name: '@arkdb/mysql', version: '2.3.4', main: 'Index.ets' }) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-har-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const path of ['docs/release', 'AppScope', 'orcasql_core', 'tools', '.github/workflows']) {
    await fs.mkdir(join(root, ...path.split('/')), { recursive: true });
  }
  const bytes = tar([['package/oh-package.json5', JSON.stringify(manifest)],
    ['package/Index.ets', 'export const fixture = true;']]);
  const input = { schemaVersion: 1, tag: 'v2.3.4-23', tagObject: 'a'.repeat(40),
    commit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64),
    artifactPath: 'orcasql_core.har', artifactSha256: sha256(bytes) };
  const policy = {
    schemaVersion: 1, enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
      appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
    tagVersionPolicy: { approved: true,
      tagPattern: '^v(?<version>[0-9]+\\.[0-9]+\\.[0-9]+)-(?<code>[1-9][0-9]*)$',
      versionNameMapping: '{"capture":"version"}', versionCodeMapping: '{"capture":"code"}',
      maximumVersionCode: 100000, preReleasePolicy: 'reject', updateCorePackageVersion: true,
      references: ['synthetic mapping contract'] },
    githubRelease: { approved: true, idempotencyRule: 'reuse-identical-draft-v1',
      references: ['synthetic provider contract'],
      provider: { id: 'github-rest-v1', apiVersion: '2026-03-10', repository: 'fixture/repository',
        tokenVariable: 'SYNTHETIC_GITHUB_TOKEN', maximumPages: 2, maximumRequests: 100,
        maximumRetries: 1, retryDelayMs: 0, requestTimeoutMs: 1000, maximumResponseBytes: 65536 },
      har: { format: 'tar', manifestPath: 'package/oh-package.json5', entryPointPath: 'package/Index.ets',
        maximumBytes: 65536, maximumEntries: 20, maximumEntryBytes: 8192, maximumExpandedBytes: 65536 }
    }, signing: { approved: false }, appGallery: { approved: false }
  };
  const save = () => fs.writeFile(join(root, 'docs', 'release', 'release-prerequisites.json'),
    JSON.stringify(policy));
  await save();
  await fs.writeFile(join(root, 'docs', 'release', 'toolchain-evidence.json'),
    '{"schemaVersion":1,"hostedConfigurationReady":true}');
  await fs.writeFile(join(root, 'AppScope', 'app.json5'),
    '{"app":{"vendor":"example","versionName":"2.3.4","versionCode":23}}');
  await fs.writeFile(join(root, 'orcasql_core', 'oh-package.json5'),
    '{"name":"@arkdb/mysql","version":"2.3.4"}');
  await fs.writeFile(join(root, 'build-profile.json5'), '{"app":{"signingConfigs":[]}}');
  await fs.writeFile(join(root, input.artifactPath), bytes);
  const state = { releases: [], assets: [], calls: [] };
  const adapter = { root, input, environment: { SYNTHETIC_GITHUB_TOKEN: 'synthetic-token' },
    git: (args) => args[2] === `refs/tags/${input.tag}^{tag}` ? input.tagObject : input.commit,
    fingerprint: { working: () => input.sourceFingerprint, commit: () => input.sourceFingerprint },
    sleep: async () => {},
    fetch: async (url, options) => {
      state.calls.push({ url, method: options.method, options });
      if (url.includes('/git/ref/')) return json({ ref: `refs/tags/${input.tag}`,
        object: { type: 'tag', sha: state.remoteMoved ? '0'.repeat(40) : input.tagObject } });
      if (url.includes('/git/tags/')) return json({ sha: input.tagObject, tag: input.tag,
        object: { type: 'commit', sha: input.commit } });
      if (options.method === 'GET' && url.includes('/releases?')) return json(state.releases);
      if (options.method === 'POST' && url.endsWith('/releases')) {
        const release = { ...JSON.parse(options.body), id: 1,
          upload_url: 'https://uploads.github.com/repos/fixture/repository/releases/1/assets{?name,label}' };
        state.releases.push(release);
        return json(release, 201);
      }
      if (options.method === 'GET' && url.includes('/releases/1/assets?')) return json(state.assets);
      if (options.method === 'POST' && url.startsWith('https://uploads.')) {
        assert.ok(Buffer.isBuffer(options.body));
        assert.equal(sha256(options.body), input.artifactSha256);
        const asset = { id: 11, name: 'orcasql_core.har', state: 'uploaded',
          size: bytes.length, digest: `sha256:${input.artifactSha256}` };
        state.assets.push(asset);
        return json(asset, 201);
      }
      if (options.method === 'GET' && url.endsWith('/releases/1')) return json(state.releases[0]);
      throw new Error(`unexpected synthetic route: ${options.method}`);
    }
  };
  return { root, input, policy, bytes, adapter, state, save,
    run: () => run({ root }, () => adapter) };
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function tar(members) {
  const chunks = [];
  for (const [name, text] of members) {
    const bytes = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write('0000600', 100);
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
