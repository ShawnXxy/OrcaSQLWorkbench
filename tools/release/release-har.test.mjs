import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import test from 'node:test';
import { run } from './release-har.mjs';
import { sha256 } from '../shared/release-io.mjs';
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

test('HAR requests contain throwing response status and body accessors', async (t) => {
  for (const property of ['status', 'body']) {
    for (const shape of ['getter', 'proxy']) {
      await t.test(`${property} ${shape}`, async (subtest) => {
        const fixture = await releaseFixture(subtest);
        const canary = 'SYNTHETIC_PRIVATE_HAR_RESPONSE';
        const raw = new Error(canary, { cause: new Error(`${canary}_CAUSE`) });
        raw.stack = `${canary}_STACK`;
        const response = shape === 'proxy'
          ? new Proxy(json({}), {
            get(target, key) {
              if (key === property) throw raw;
              return Reflect.get(target, key, target);
            }
          })
          : Object.defineProperty({ status: 200, body: json({}).body },
            property, { get() { throw raw; } });
        let attempts = 0;
        let signal;
        fixture.adapter.fetch = async (url, options) => {
          attempts += 1;
          assert.equal(options.method, 'GET');
          signal = options.signal;
          return response;
        };
        const failure = await fixture.run().then(() => undefined, (error) => error);

        assertHarResponseFailure(failure, 'GitHub transport failed; reconcile before any repeated write', canary);
        assert.equal(attempts, 1);
        assert.equal(signal.aborted, true);
        assert.deepEqual(fixture.state.releases, []);
      });
    }
  }
});

test('HAR requests project each native response field once without rebinding its stream', async (t) => {
  const fixture = await releaseFixture(t);
  const fetch = fixture.adapter.fetch;
  const observed = [];
  fixture.adapter.fetch = async (url, options) => {
    const response = await fetch(url, options);
    const reads = { status: 0, body: 0 };
    observed.push({ response, reads });
    return new Proxy(response, {
      get(target, key) {
        if (Object.hasOwn(reads, key) && ++reads[key] > 1) {
          throw new Error('synthetic repeated HAR response access');
        }
        return Reflect.get(target, key, target);
      }
    });
  };

  assert.equal((await fixture.run()).uploaded, true);
  assert.equal((await fixture.run()).uploaded, false);
  assert.ok(observed.length > 0);
  for (const { response, reads } of observed) {
    assert.deepEqual(reads, { status: 1, body: 1 });
    assert.equal(response.bodyUsed, true);
  }
  assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
});

test('HAR rejects malformed status without coercion or an eager body read', async (t) => {
  const canary = 'SYNTHETIC_UNUSED_HAR_BODY';
  for (const status of [undefined, null, '200', 200n, 200.5, NaN, Infinity, 99, 600,
    { [Symbol.toPrimitive]() { throw new Error(canary); } }]) {
    const fixture = await releaseFixture(t);
    let statusReads = 0;
    let bodyReads = 0;
    let signal;
    fixture.adapter.fetch = async (url, options) => {
      signal = options.signal;
      return {
        get status() { statusReads += 1; return status; },
        get body() { bodyReads += 1; throw new Error(canary); }
      };
    };
    const failure = await fixture.run().then(() => undefined, (error) => error);

    assertHarResponseFailure(failure, 'GitHub response is invalid', canary);
    assert.equal(statusReads, 1);
    assert.equal(bodyReads, 0);
    assert.equal(signal.aborted, true);
    assert.deepEqual(fixture.state.releases, []);
  }
});

test('HAR retries eligible GET statuses without reading their unused error bodies', async (t) => {
  for (const status of [429, 502, 503, 504]) {
    const fixture = await releaseFixture(t);
    const fetch = fixture.adapter.fetch;
    const delays = [];
    fixture.adapter.sleep = async (ms) => { delays.push(ms); };
    let injected = false;
    let statusReads = 0;
    let bodyReads = 0;
    let signal;
    fixture.adapter.fetch = async (url, options) => {
      if (!injected && url.includes('/releases?')) {
        injected = true;
        signal = options.signal;
        return {
          get status() { statusReads += 1; return status; },
          get body() { bodyReads += 1; throw new Error('SYNTHETIC_UNUSED_HTTP_ERROR_BODY'); }
        };
      }
      return fetch(url, options);
    };

    assert.equal((await fixture.run()).uploaded, true);
    assert.equal(statusReads, 1);
    assert.equal(bodyReads, 0);
    assert.equal(signal.aborted, true);
    assert.deepEqual(delays, [0]);
    assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
  }
});

test('HAR preserves nonretryable and write failures without consuming unused response bodies', async (t) => {
  for (const stage of ['list', 'create', 'upload']) {
    const fixture = await releaseFixture(t);
    const fetch = fixture.adapter.fetch;
    const canary = 'SYNTHETIC_UNUSED_HTTP_ERROR_BODY';
    const discarded = [];
    let writes = 0;
    fixture.adapter.fetch = async (url, options) => {
      if (options.method === 'POST') writes += 1;
      if (stage === 'list' && url.includes('/releases?') ||
        stage === 'create' && options.method === 'POST' && url.endsWith('/releases') ||
        stage === 'upload' && url.startsWith('https://uploads.')) {
        const capture = { statusReads: 0, bodyReads: 0, signal: options.signal };
        discarded.push(capture);
        return {
          get status() { capture.statusReads += 1; return stage === 'list' ? 404 : stage === 'create' ? 422 : 502; },
          get body() { capture.bodyReads += 1; throw new Error(canary); }
        };
      }
      return fetch(url, options);
    };
    const failure = await fixture.run().then(() => undefined, (error) => error);

    assertHarResponseFailure(failure, stage === 'list' ? 'GitHub list response is invalid'
      : stage === 'create' ? 'draft creation failed (HTTP 422)' : 'HAR upload failed (HTTP 502)', canary);
    assert.equal(discarded.length, 1);
    assert.equal(discarded[0].statusReads, 1);
    assert.equal(discarded[0].bodyReads, 0);
    assert.equal(discarded[0].signal.aborted, true);
    assert.equal(writes, stage === 'list' ? 0 : stage === 'create' ? 1 : 2);
  }
});

test('HAR reconciles successful writes whose response accessors throw without repeating POSTs', async (t) => {
  const fixture = await releaseFixture(t);
  const fetch = fixture.adapter.fetch;
  const canary = new Error('SYNTHETIC_PRIVATE_WRITE_RESPONSE');
  const signals = [];
  fixture.adapter.fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (options.method === 'POST') {
      signals.push(options.signal);
      if (url.endsWith('/releases')) return { get status() { throw canary; } };
      return { status: 201, get body() { throw canary; } };
    }
    return response;
  };

  const result = await fixture.run();
  assert.equal(result.releaseId, 1);
  assert.equal(result.assetId, 11);
  assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
  assert.equal(fixture.state.releases.length, 1);
  assert.equal(fixture.state.assets.length, 1);
});

test('HAR sanitizes projected stream iterator and byte conversion failures', async (t) => {
  for (const stage of ['iterator-getter', 'iterator-call', 'iterator-next', 'chunk-size', 'chunk-conversion']) {
    const fixture = await releaseFixture(t);
    const canary = 'SYNTHETIC_PRIVATE_HAR_STREAM';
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
    fixture.adapter.fetch = async (url, options) => {
      signal = options.signal;
      return { status: 200, get body() { bodyReads += 1; return body; } };
    };
    const failure = await fixture.run().then(() => undefined, (error) => error);

    assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds', canary);
    assert.equal(bodyReads, 1);
    assert.equal(signal.aborted, true);
    assert.deepEqual(fixture.state.releases, []);
  }
});

test('HAR rejects convertible non-byte response chunks before their hooks can bypass the budget', async (t) => {
  const fixture = await releaseFixture(t);
  fixture.policy.githubRelease.provider.maximumResponseBytes = 1;
  await fixture.save();
  const fetch = fixture.adapter.fetch;
  let hooks = 0;
  let closed = 0;
  let signal;
  fixture.adapter.fetch = async (url, options) => {
    signal = options.signal;
    const response = await fetch(url, options);
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, body: {
      async *[Symbol.asyncIterator]() {
        try { yield { valueOf() { hooks += 1; return bytes; } }; }
        finally { closed += 1; }
      }
    } };
  };
  const failure = await fixture.run().then(() => undefined, (error) => error);

  assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds',
    'SYNTHETIC_UNUSED_CANARY');
  assert.equal(hooks, 0);
  assert.equal(closed, 1);
  assert.equal(signal.aborted, true);
  assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 0);
});

test('HAR rejects oversized native bytes without consulting shadowed size or conversion hooks', async (t) => {
  for (const kind of ['buffer', 'uint8']) {
    const fixture = await releaseFixture(t);
    fixture.policy.githubRelease.provider.maximumResponseBytes = 1;
    await fixture.save();
    const fetch = fixture.adapter.fetch;
    let hooks = 0;
    fixture.adapter.fetch = async (url, options) => {
      const response = await fetch(url, options);
      const bytes = Buffer.from(await response.arrayBuffer());
      const chunk = kind === 'buffer' ? Buffer.from(bytes) : new Uint8Array(bytes);
      Object.defineProperties(chunk, {
        byteLength: { get() { hooks += 1; return 0; } },
        length: { get() { hooks += 1; return 0; } },
        valueOf: { value() { hooks += 1; return bytes; } }
      });
      return { status: response.status, body: { async *[Symbol.asyncIterator]() { yield chunk; } } };
    };
    const failure = await fixture.run().then(() => undefined, (error) => error);

    assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds',
      'SYNTHETIC_UNUSED_CANARY');
    assert.equal(hooks, 0, kind);
    assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 0);
  }
});

test('HAR byte streams accept the exact response limit and reject the next byte without foreign hooks', async (t) => {
  for (const overflow of [false, true]) {
    const fixture = await releaseFixture(t);
    fixture.policy.githubRelease.provider.maximumResponseBytes = 4096;
    await fixture.save();
    const fetch = fixture.adapter.fetch;
    let padded = false;
    let hooks = 0;
    let firstClosed = 0;
    let firstSignal;
    fixture.adapter.fetch = async (url, options) => {
      const response = await fetch(url, options);
      const raw = Buffer.from(await response.arrayBuffer());
      const first = !padded;
      if (first) { padded = true; firstSignal = options.signal; }
      assert.ok(raw.length < 4096);
      const bytes = first ? Buffer.concat([raw, Buffer.alloc(4096 - raw.length + Number(overflow), 32)]) : raw;
      const middle = Math.floor(bytes.length / 2);
      const chunks = [Buffer.from(bytes.subarray(0, middle)), new Uint8Array(bytes.subarray(middle))];
      for (const chunk of chunks) {
        for (const property of ['byteLength', 'length', 'buffer', 'byteOffset', 'valueOf', Symbol.iterator]) {
          Object.defineProperty(chunk, property, { get() {
            hooks += 1;
            throw new Error('SYNTHETIC_PRIVATE_HAR_BYTE_HOOK');
          } });
        }
      }
      return { status: response.status, body: {
        async *[Symbol.asyncIterator]() {
          try {
            yield new Uint8Array(0);
            for (const chunk of chunks) {
              yield chunk;
              Uint8Array.prototype.fill.call(chunk, 0);
            }
          } finally { if (first) firstClosed += 1; }
        }
      } };
    };
    if (overflow) {
      const failure = await fixture.run().then(() => undefined, (error) => error);
      assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds',
        'SYNTHETIC_PRIVATE_HAR_BYTE_HOOK');
      assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 0);
    } else {
      assert.equal((await fixture.run()).uploaded, true);
      assert.equal(fixture.state.calls.filter((call) => call.method === 'POST').length, 2);
    }
    assert.equal(hooks, 0);
    assert.equal(firstClosed, 1);
    assert.equal(firstSignal.aborted, overflow);
  }
});

test('HAR rejects strings, array-like objects, proxies and other views as byte chunks', async (t) => {
  for (const kind of ['string', 'array', 'array-like', 'claimed-length', 'proxy', 'null',
    'data-view', 'uint16', 'clamped']) {
    const fixture = await releaseFixture(t);
    const canary = 'SYNTHETIC_PRIVATE_HAR_CHUNK';
    let foreignReads = 0;
    const chunk = kind === 'string' ? '{}'
      : kind === 'array' ? [123, 125]
        : kind === 'array-like' ? { 0: 123, 1: 125, length: 2 }
          : kind === 'null' ? null
            : kind === 'data-view' ? new DataView(new ArrayBuffer(4))
              : kind === 'uint16' ? new Uint16Array(4)
                : kind === 'clamped' ? new Uint8ClampedArray(4)
                  : kind === 'proxy' ? new Proxy(Buffer.from('{}'), {
                    get(target, key) {
                      if (key === 'then') return undefined;
                      foreignReads += 1;
                      throw new Error(canary);
                    }
                  }) : {
                    get byteLength() { foreignReads += 1; return 0; },
                    get length() { foreignReads += 1; throw new Error(canary); }
                  };
    let closed = 0;
    let signal;
    fixture.adapter.fetch = async (url, options) => {
      signal = options.signal;
      return { status: 200, body: {
        async *[Symbol.asyncIterator]() {
          try { yield chunk; } finally { closed += 1; }
        }
      } };
    };
    const failure = await fixture.run().then(() => undefined, (error) => error);

    assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds', canary);
    assert.equal(foreignReads, 0, kind);
    assert.equal(closed, 1, kind);
    assert.equal(signal.aborted, true);
    assert.deepEqual(fixture.state.releases, []);
  }
});

test('HAR rejects oversized or huge-claimed chunks before allocating a copy', async (t) => {
  for (const kind of ['native', 'claimed']) {
    await t.test(kind, async (subtest) => {
      const fixture = await releaseFixture(subtest);
      fixture.policy.githubRelease.provider.maximumResponseBytes = 1;
      await fixture.save();
      const chunk = kind === 'native' ? new Uint8Array(4096)
        : { byteLength: 0, length: Number.MAX_SAFE_INTEGER };
      const allocate = Buffer.alloc;
      const from = Buffer.from;
      let copies = 0;
      fixture.adapter.fetch = async () => {
        subtest.mock.method(Buffer, 'alloc', (length, ...args) => {
          copies += 1;
          return allocate(length, ...args);
        });
        subtest.mock.method(Buffer, 'from', (value, ...args) => {
          if (value === chunk) {
            copies += 1;
            throw new Error('SYNTHETIC_UNBOUNDED_HAR_COPY');
          }
          return from(value, ...args);
        });
        return { status: 200, body: { async *[Symbol.asyncIterator]() { yield chunk; } } };
      };
      const failure = await fixture.run().then(() => undefined, (error) => error);
      subtest.mock.restoreAll();

      assertHarResponseFailure(failure, 'GitHub response could not be read within its bounds',
        'SYNTHETIC_UNBOUNDED_HAR_COPY');
      assert.equal(copies, 0);
    });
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

test('HAR manifest decoding rejects malformed UTF-8 after admission before credential or network access', async (t) => {
  for (const path of ['AppScope/app.json5', 'orcasql_core/oh-package.json5']) {
    await t.test(path, async (subtest) => {
      const fixture = await releaseFixture(subtest);
      const file = join(fixture.root, ...path.split('/'));
      const document = JSON.parse(await fs.readFile(file, 'utf8'));
      document.note = 'fixture-utf8-marker';
      const [before, after] = JSON.stringify(document).split('fixture-utf8-marker');
      const bytes = Buffer.concat([Buffer.from(before), Buffer.from([0xc3, 0x28]), Buffer.from(after)]);
      let mutated = false;
      fixture.adapter.fingerprint.working = async () => {
        if (!mutated) {
          mutated = true;
          await fs.writeFile(file, bytes);
        }
        return fixture.input.sourceFingerprint;
      };
      let credentials = 0;
      Object.defineProperty(fixture.adapter.environment, 'SYNTHETIC_GITHUB_TOKEN', {
        get() { credentials++; return 'synthetic-token'; }
      });
      await assert.rejects(fixture.run(), {
        code: path === 'AppScope/app.json5' ? 'RELEASE_POLICY_CHANGED' : 'ERR_ENCODING_INVALID_ENCODED_DATA'
      });
      assert.equal(mutated, true);
      assert.equal(credentials, 0);
      assert.deepEqual(fixture.state.calls, []);
    });
  }
});

test('HAR repository and packaged manifests continue to support valid Unicode text', async (t) => {
  const fixture = await releaseFixture(t, {
    name: '@arkdb/mysql', version: '2.3.4', main: 'Index.ets', description: '\u6d4b\u8bd5 \u03c0'
  });
  for (const path of ['AppScope/app.json5', 'orcasql_core/oh-package.json5']) {
    const file = join(fixture.root, ...path.split('/'));
    const document = JSON.parse(await fs.readFile(file, 'utf8'));
    document.note = '\u6d4b\u8bd5 \u03c0';
    await fs.writeFile(file, JSON.stringify(document));
  }
  const result = await fixture.run();
  assert.equal(result.identity.packageVersion, '2.3.4');
  assert.equal(fixture.state.assets.length, 1);
});

async function releaseFixture(t, manifest = { name: '@arkdb/mysql', version: '2.3.4', main: 'Index.ets' }) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-har-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const path of ['release/config', 'AppScope', 'orcasql_core', 'tools', '.github/workflows']) {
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
  const save = () => fs.writeFile(join(root, 'release', 'config', 'release-prerequisites.json'),
    JSON.stringify(policy));
  await save();
  await fs.writeFile(join(root, 'release', 'config', 'toolchain-evidence.json'),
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

function assertHarResponseFailure(error, message, canary) {
  assert.ok(error instanceof Error);
  assert.equal(inspect(error, { depth: 10, customInspect: false }).includes(canary), false);
  assert.equal(error.message, message);
  assert.equal(error.cause, undefined);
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
