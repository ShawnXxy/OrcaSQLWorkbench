import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './agc-publish.mjs';
import { blockedReleasePrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const enabled = { RELEASE_AGC_ENABLED: 'true' };
const wallClockSetTimeout = setTimeout;

test('AppGallery rejects non-exact flags, cross-lane flags, and unapproved policy with zero adapter effects', async (t) => {
  const fixture = await publicationFixture(t);
  const adapter = new Proxy({}, { get() { assert.fail('disabled adapter access'); } });
  for (const value of [undefined, false, true, 'false', 'TRUE', ' true', 'true ', 1, null]) {
    const environment = new Proxy({ RELEASE_AGC_ENABLED: value }, {
      get(target, name) {
        assert.equal(name, 'RELEASE_AGC_ENABLED');
        return target[name];
      },
      ownKeys() { assert.fail('ambient environment enumeration'); }
    });
    await assert.rejects(run({ root: fixture.root, environment }, adapter), /must equal/);
  }
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
  const document = JSON.parse(await readFile(path, 'utf8'));
  document.appGallery.approved = false;
  await writeFile(path, JSON.stringify(document));
  await writeFile(join(fixture.root, 'AppScope', 'app.json5'), '{app:{vendor:"example"}}');
  await assert.rejects(run({ root: fixture.root, environment: enabled }, adapter), /appGalleryReady is required/);
});

test('AppGallery rejects linked approval records introduced after admission before credential or network work', async (t) => {
  for (const kind of ['leaf-link', 'ancestor-link', 'hard-link']) {
    await t.test(kind, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-agc-approval-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const record = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
      fixture.adapter.provider.resolveIdentity = () => assert.fail('linked approval must not start provider work');
      await assert.rejects(run({ root: fixture.root, environment: enabled }, async () => {
        if (kind === 'ancestor-link') {
          const directory = dirname(record);
          const external = join(outside, 'release');
          await rename(directory, external);
          await symlink(external, directory, 'junction');
        } else {
          const external = join(outside, 'release-prerequisites.json');
          await rename(record, external);
          if (kind === 'leaf-link') await symlink(external, record, 'file');
          else await link(external, record);
        }
        return fixture.adapter;
      }), (error) => {
        assert.equal(error.code, 'RELEASE_POLICY_CHANGED');
        assert.equal(error.message, 'Release approval policy changed after admission');
        assert.ok(!`${error.stack}\n${JSON.stringify(error)}`.includes(outside));
        return true;
      });
      assert.equal(fixture.credentialReads(), 0);
      assert.deepEqual(fixture.steps, []);
    });
  }
});

test('publication rejects an app profile changed after vendor admission before credentials', async (t) => {
  const fixture = await publicationFixture(t);
  const path = join(fixture.root, 'AppScope', 'app.json5');
  await assert.rejects(run({ root: fixture.root, environment: enabled }, async () => {
    await writeFile(path, '{app:{vendor:"unadmitted-owner"}}');
    return fixture.adapter;
  }), { code: 'RELEASE_POLICY_CHANGED' });
  assert.equal(fixture.credentialReads(), 0);
  assert.deepEqual(fixture.steps, []);
});

test('approved synthetic publication validates signed evidence, uploads exact bytes, polls and independently verifies success', async (t) => {
  const fixture = await publicationFixture(t);
  const result = await run({ root: fixture.root, environment: enabled }, async () => fixture.adapter);
  assert.deepEqual(result, {
    status: 'published', identity: fixture.adapter.input.identity,
    applicationId: 'fixture-app', destination: 'fixture-track',
    signedArtifactSha256: fixture.adapter.input.artifact.sha256,
    idempotencyKey: fixture.key, resultIdentifier: 'publication-1', resultStatus: 'published'
  });
  assert.deepEqual(fixture.steps, ['evidence', 'authenticate', 'lookup', 'createUpload',
    'upload', 'publish', 'status', 'verifyPublication']);
  assert.deepEqual(fixture.delays, [10]);
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('duplicate default campaign status cannot authorize publication or reach its validator', async (t) => {
  const fixture = await publicationFixture(t);
  const campaign = fixture.adapter.readCampaign();
  delete fixture.adapter.readCampaign;
  let validations = 0;
  fixture.adapter.validateCampaign = () => { validations++; return []; };
  const path = join(fixture.root, 'release', 'evidence', 'mysql-v1', 'campaign.json');
  await mkdir(dirname(path), { recursive: true });
  const original = JSON.stringify(campaign);
  assert.ok(original.includes('"status":"executed"'));
  for (const replacement of ['"status":"frozen","status":"executed"',
    '"status":"frozen","\\u0073tatus":"executed"']) {
    await writeFile(path, original.replace('"status":"executed"', replacement));
    await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
      { code: 'RELEASE_EVIDENCE_REQUIRED' });
  }
  assert.equal(validations, 0);
  assert.equal(fixture.credentialReads(), 0);
  assert.ok(!fixture.steps.includes('authenticate'));
});

test('approved upload origins use the same canonical host and default-port representation throughout publication', async (t) => {
  for (const origin of ['https://PUBLISHER.INVALID', 'https://publisher.invalid:443', 'HTTPS://PUBLISHER.INVALID:443/']) {
    await t.test(origin, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.input.binding.uploadOrigins = [origin];
      fixture.adapter.provider.createUpload = () => response({
        uploadIdentifier: 'upload-1', url: 'https://PUBLISHER.INVALID:443/upload'
      });
      const upload = fixture.adapter.provider.upload;
      fixture.adapter.provider.upload = function (request) {
        assert.equal(request.uploadUrl, 'https://publisher.invalid/upload');
        return upload.call(this, request);
      };
      const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
      assert.equal(result.status, 'published');
      assert.equal(result.signedArtifactSha256, fixture.adapter.input.artifact.sha256);
      assert.ok(fixture.steps.includes('upload'));
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('upload origin configuration rejects unapproved authorities and non-origin URL components before provider effects', async (t) => {
  for (const [origin, code] of [
    ['https://foreign.invalid', 'RELEASE_CONTRACT_INVALID'],
    ['https://publisher.invalid:8443', 'RELEASE_CONTRACT_INVALID'],
    ['http://publisher.invalid', 'RELEASE_ENDPOINT_INVALID'],
    ['https://fixture:credential@publisher.invalid', 'RELEASE_ENDPOINT_INVALID'],
    ['https://publisher.invalid/upload', 'RELEASE_CONTRACT_INVALID'],
    ['https://publisher.invalid/.', 'RELEASE_CONTRACT_INVALID'],
    ['https://publisher.invalid?part=1', 'RELEASE_CONTRACT_INVALID'],
    ['https://publisher.invalid?', 'RELEASE_CONTRACT_INVALID'],
    ['https://publisher.invalid#fragment', 'RELEASE_ENDPOINT_INVALID']
  ]) {
    await t.test(origin, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.input.binding.uploadOrigins = [origin];
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.equal(fixture.credentialReads(), 0);
      assert.deepEqual(fixture.steps, []);
    });
  }
});

test('negotiated upload destinations cannot bypass the captured HTTPS authority allowlist or follow redirects', async (t) => {
  for (const [url, code] of [
    ['http://publisher.invalid/upload', 'RELEASE_ENDPOINT_INVALID'],
    ['https://fixture:credential@publisher.invalid/upload', 'RELEASE_ENDPOINT_INVALID'],
    ['https://publisher.invalid/upload#fragment', 'RELEASE_ENDPOINT_INVALID'],
    ['https://foreign.invalid/upload', 'RELEASE_UPLOAD_ORIGIN'],
    ['https://publisher.invalid:8443/upload', 'RELEASE_UPLOAD_ORIGIN'],
    ['https://publisher.invalid.foreign.invalid/upload', 'RELEASE_UPLOAD_ORIGIN'],
    ['redirect', 'RELEASE_REQUEST_FAILED']
  ]) {
    await t.test(url, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.input.binding.uploadOrigins = ['HTTPS://PUBLISHER.INVALID:443/'];
      fixture.adapter.provider.createUpload = () => url === 'redirect'
        ? { httpStatus: 302, value: { uploadIdentifier: 'upload-1', url: 'https://foreign.invalid/upload' } }
        : response({ uploadIdentifier: 'upload-1', url });
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.ok(!fixture.steps.includes('upload'));
      assert.ok(!fixture.steps.includes('publish'));
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('negotiated upload paths and queries stay intact inside an approved canonical origin', async (t) => {
  const fixture = await publicationFixture(t);
  fixture.adapter.input.binding.uploadOrigins = ['https://PUBLISHER.INVALID:443'];
  fixture.adapter.provider.createUpload = () => response({
    uploadIdentifier: 'upload-1', url: 'https://PUBLISHER.INVALID:443/upload/file?part=1'
  });
  const upload = fixture.adapter.provider.upload;
  fixture.adapter.provider.upload = function (request) {
    assert.equal(request.uploadUrl, 'https://publisher.invalid/upload/file?part=1');
    return upload.call(this, request);
  };
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'published');
});

test('publication captures upload origins once and does not expand them after provider mutation', async (t) => {
  for (const outcome of ['retain approved origin', 'deny added origin']) {
    await t.test(outcome, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      await patchContract(fixture, { endpoints: ['https://publisher.invalid/api', 'https://secondary.invalid/api'] });
      const origins = ['HTTPS://PUBLISHER.INVALID:443/'];
      let reads = 0;
      Object.defineProperty(fixture.adapter.input.binding, 'uploadOrigins', {
        get() { assert.equal(++reads, 1, 'origin configuration must be read only during admission'); return origins; }
      });
      fixture.adapter.provider.createUpload = () => {
        origins.splice(0, origins.length, 'https://secondary.invalid');
        return response({
          uploadIdentifier: 'upload-1',
          url: outcome === 'retain approved origin' ? 'https://publisher.invalid/upload' : 'https://secondary.invalid/upload'
        });
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (outcome === 'retain approved origin') assert.equal((await operation).status, 'published');
      else {
        await assert.rejects(operation, { code: 'RELEASE_UPLOAD_ORIGIN' });
        assert.ok(!fixture.steps.includes('upload'));
      }
      assert.equal(reads, 1);
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('publication rejects a real hard-linked signed artifact before credentials or network work', async (t) => {
  const fixture = await publicationFixture(t);
  await link(fixture.adapter.input.artifact.path, join(fixture.root, 'foreign-signed-alias.hap'));
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_INVALID' });
  assert.equal(fixture.credentialReads(), 0);
  assert.deepEqual(fixture.steps, []);
});

test('default campaign reads reject linked, oversized or malformed records before credentials or network work', async (t) => {
  for (const kind of ['leaf-link', 'ancestor-link', 'hard-link', 'oversized', 'malformed', 'invalid-utf8']) {
    await t.test(kind, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const document = JSON.stringify(fixture.adapter.readCampaign());
      delete fixture.adapter.readCampaign;
      const directory = join(fixture.root, 'release', 'evidence', 'mysql-v1');
      const record = join(directory, 'campaign.json');
      await mkdir(directory, { recursive: true });
      await writeFile(record, document);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-campaign-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      if (kind === 'ancestor-link') {
        const external = join(outside, 'evidence');
        await rename(directory, external);
        await symlink(external, directory, 'junction');
      } else if (kind === 'leaf-link' || kind === 'hard-link') {
        const external = join(outside, 'campaign.json');
        await rename(record, external);
        if (kind === 'leaf-link') await symlink(external, record, 'file');
        else await link(external, record);
      } else if (kind === 'oversized') {
        await writeFile(record, document.padEnd(4 * 1024 * 1024 + 1, ' '));
      } else if (kind === 'malformed') {
        await writeFile(record, '{"synthetic-private-campaign-value":');
      } else {
        await writeFile(record, Buffer.concat([
          Buffer.from(document.slice(0, -1) + ',"note":"'), Buffer.from([0xff]), Buffer.from('"}')
        ]));
      }
      let validations = 0;
      const validate = fixture.adapter.validateCampaign;
      fixture.adapter.validateCampaign = (...args) => {
        validations++;
        return validate(...args);
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_EVIDENCE_REQUIRED');
        assert.equal(error.message, 'Executed campaign and matching signed-smoke evidence are required before publication');
        assert.ok(!`${error.stack}\n${JSON.stringify(error)}`.includes(outside));
        assert.ok(!`${error.stack}\n${JSON.stringify(error)}`.includes(fixture.root));
        assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-campaign-value/);
        return true;
      });
      assert.equal(validations, 0);
      assert.equal(fixture.credentialReads(), 0);
      assert.deepEqual(fixture.steps, []);
    });
  }
});

test('default campaign reads retain the established 4 MiB campaign limit and the validation hook', async (t) => {
  for (const byteLength of [1024 * 1024 + 1, 4 * 1024 * 1024]) {
    await t.test(String(byteLength), async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const campaign = fixture.adapter.readCampaign();
      delete fixture.adapter.readCampaign;
      const directory = join(fixture.root, 'release', 'evidence', 'mysql-v1');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'campaign.json'), JSON.stringify(campaign).padEnd(byteLength, ' '));
      const validate = fixture.adapter.validateCampaign;
      let validations = 0;
      fixture.adapter.validateCampaign = (document, root, requirements) => {
        validations++;
        assert.deepEqual(document, campaign);
        assert.equal(root, directory);
        return validate(document, root, requirements);
      };
      const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
      assert.equal(result.status, 'published');
      assert.equal(validations, 1);
      assert.equal(fixture.steps[0], 'evidence');
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('an explicitly injected campaign reader remains independent from the default campaign file', async (t) => {
  const fixture = await publicationFixture(t);
  const directory = join(fixture.root, 'release', 'evidence', 'mysql-v1');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'campaign.json'), 'not the explicitly injected campaign');
  const readCampaign = fixture.adapter.readCampaign;
  let reads = 0;
  fixture.adapter.readCampaign = function () {
    assert.equal(this.root, fixture.root);
    reads++;
    return readCampaign();
  };
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'published');
  assert.equal(reads, 1);
  assert.equal(fixture.steps[0], 'evidence');
});

test('publication transport and nested DTO getters are validated inside the provider error seam', async (t) => {
  for (const [step, scope, field] of [
    ['authenticate', 'transport', 'httpStatus'],
    ['authenticate', 'transport', 'value'],
    ['authenticate', 'value', 'expiresAtMs'],
    ['lookup', 'value', 'resultStatus'],
    ['createUpload', 'value', 'url'],
    ['upload', 'value', 'artifactSha256'],
    ['publish', 'value', 'resultIdentifier'],
    ['status', 'value', 'resultStatus'],
    ['verifyPublication', 'value', 'resultIdentifier']
  ]) {
    await t.test(`${step}.${scope}.${field}`, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const original = fixture.adapter.provider[step];
      let calls = 0;
      fixture.adapter.provider[step] = async function (request) {
        assert.equal(this, fixture.adapter.provider);
        calls++;
        const returned = step === 'lookup' ? response(fixture.publication('published'))
          : await original.call(this, request);
        Object.defineProperty(scope === 'transport' ? returned : returned.value, field, {
          get() { throw new Error('synthetic-private-publication-dto'); }
        });
        return returned;
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-publication-dto/);
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        return true;
      });
      assert.equal(calls, 1, 'an ambiguous result must not cause a mutation retry');
      assert.deepEqual(fixture.ownedBuffers[0], Buffer.alloc(fixture.ownedBuffers[0].length));
    });
  }
});

test('publication retry metadata access cannot leak or schedule another request', async (t) => {
  const fixture = await publicationFixture(t);
  let calls = 0;
  fixture.adapter.provider.lookup = () => {
    calls++;
    return {
      httpStatus: 503,
      get retryAfterMs() { throw new Error('synthetic-private-retry-dto'); }
    };
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-retry-dto/);
    assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
    return true;
  });
  assert.equal(calls, 1);
  assert.deepEqual(fixture.delays, []);
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('publication identity and signature observations are protected at every actual consumer stage', async (t) => {
  for (const stage of [1, 2, 3, 'signature']) {
    await t.test(String(stage), async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const foreign = () => new Proxy({}, {
        get(_target, key) {
          if (key === 'then') return undefined;
          throw new Error('synthetic-private-publication-observation');
        }
      });
      let calls = 0;
      if (stage === 'signature') {
        fixture.adapter.provider.inspectSignature = function () {
          assert.equal(this, fixture.adapter.provider);
          return foreign();
        };
      } else {
        fixture.adapter.provider.resolveIdentity = function (identity) {
          assert.equal(this, fixture.adapter.provider);
          return ++calls === stage ? foreign() : identity;
        };
      }
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-publication-observation/);
        return true;
      });
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('every publication DTO is consumed once and copied without serialization or foreign metadata', async (t) => {
  const fixture = await publicationFixture(t);
  const oneRead = (fields) => {
    const value = {};
    for (const [name, field] of Object.entries(fields)) {
      let read = false;
      Object.defineProperty(value, name, {
        get() {
          assert.equal(read, false, `foreign ${name} must not be reread by a consumer`);
          read = true;
          return field;
        }
      });
    }
    Object.defineProperty(value, 'toJSON', { get() { assert.fail('must not serialize provider DTOs'); } });
    Object.defineProperty(value, 'cause', { get() { assert.fail('must not retain provider metadata'); } });
    return value;
  };
  for (const step of ['authenticate', 'lookup', 'createUpload', 'upload', 'publish', 'status', 'verifyPublication']) {
    const original = fixture.adapter.provider[step];
    fixture.adapter.provider[step] = async function (request) {
      assert.equal(this, fixture.adapter.provider);
      const returned = await original.call(this, request);
      return oneRead({
        httpStatus: returned.httpStatus,
        value: returned.value === null ? null : oneRead(returned.value)
      });
    };
  }
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'published');
  assert.equal(result.resultIdentifier, 'publication-1');
  assert.equal(Object.hasOwn(result, 'cause'), false);
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('idempotent rerun verifies the same completed publication without upload or resubmission', async (t) => {
  const fixture = await publicationFixture(t);
  fixture.adapter.provider.lookup = () => {
    fixture.steps.push('lookup');
    return response(fixture.publication('published'));
  };
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'already-published');
  assert.deepEqual(fixture.steps, ['evidence', 'authenticate', 'lookup', 'verifyPublication']);
});

test('idempotent pending publication resumes status polling without duplicate signing/upload/publish', async (t) => {
  const fixture = await publicationFixture(t);
  fixture.adapter.provider.lookup = () => response(fixture.publication('processing'));
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status,
    'already-published');
  assert.ok(!fixture.steps.includes('upload'));
  assert.ok(!fixture.steps.includes('publish'));
  assert.ok(fixture.steps.includes('status'));
});

test('same application/destination/tag with a different signed artifact is an idempotency conflict', async (t) => {
  const fixture = await publicationFixture(t);
  fixture.adapter.provider.lookup = () => response({
    ...fixture.publication('published'), artifactSha256: '9'.repeat(64)
  });
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_PUBLICATION_CONFLICT' });
  assert.ok(!fixture.steps.includes('upload'));
  assert.ok(!fixture.steps.includes('publish'));
});

test('callers cannot opt mutation steps into automatic replay through retrySafeSteps', async (t) => {
  for (const step of ['authenticate', 'createUpload', 'upload', 'publish']) {
    await t.test(step, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.input.binding.retrySafeSteps = ['lookup', 'status', 'verifyPublication', step];
      const operation = fixture.adapter.provider[step];
      let attempts = 0;
      fixture.adapter.provider[step] = function (request) {
        assert.equal(this, fixture.adapter.provider);
        if (++attempts === 1) return { httpStatus: 429 };
        return operation.call(this, request);
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_CONTRACT_INVALID' });
      assert.equal(attempts, 0);
      assert.equal(fixture.credentialReads(), 0);
      assert.deepEqual(fixture.steps, []);
      assert.deepEqual(fixture.delays, []);
    });
  }
});

test('only approved safe retry steps/statuses retry with bounded exponential and provider-directed delays', async (t) => {
  const fixture = await publicationFixture(t);
  let calls = 0;
  const lookup = fixture.adapter.provider.lookup;
  fixture.adapter.provider.lookup = function (request) {
    assert.equal(request.idempotencyKey, fixture.key);
    calls++;
    if (calls === 1) return { httpStatus: 503 };
    if (calls === 2) return { httpStatus: 429, retryAfterMs: 30 };
    return lookup.call(this, request);
  };
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'published');
  assert.equal(calls, 3);
  assert.deepEqual(fixture.delays, [10, 30, 10]);
});

test('readback HTTP failures honor the approved status/count and caller retry subset', async (t) => {
  for (const [statuses, safe, expectedCalls] of [
    [[503], true, 3], [[500], true, 1], [[503], false, 1], [[401], true, 1]
  ]) {
    await t.test(`${statuses[0]}-${safe}`, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      if (!safe) fixture.adapter.input.binding.retrySafeSteps = [];
      let calls = 0;
      fixture.adapter.provider.lookup = () => { calls++; return { httpStatus: statuses[0] }; };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_REQUEST_FAILED' });
      assert.equal(calls, expectedCalls);
      assert.ok(!fixture.steps.includes('verifyPublication'));
    });
  }
});

test('authentication, upload negotiation, upload and publication are never automatically replayed after HTTP failure', async (t) => {
  for (const step of ['authenticate', 'createUpload', 'upload', 'publish']) {
    for (const httpStatus of [429, 500, 503]) {
      await t.test(`${step} ${httpStatus}`, async (subtest) => {
        const fixture = await publicationFixture(subtest);
        let attempts = 0;
        fixture.adapter.provider[step] = (request) => {
          attempts++;
          if (step === 'authenticate') {
            fixture.ownedBuffers.push(request.credentials.get('FIXTURE_AGC_CREDENTIAL'));
          } else {
            fixture.ownedBuffers.push(request.accessToken);
            assert.equal(request.idempotencyKey, fixture.key);
          }
          return { httpStatus };
        };
        await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
          { code: 'RELEASE_REQUEST_FAILED' });
        assert.equal(attempts, 1);
        assert.deepEqual(fixture.delays, []);
        assert.ok(!fixture.steps.includes('verifyPublication'));
        for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
      });
    }
  }
});

test('each supported readback can retry an approved status with the same release identity', async (t) => {
  for (const step of ['lookup', 'status', 'verifyPublication']) {
    await t.test(step, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.input.binding.retrySafeSteps = [step];
      const original = fixture.adapter.provider[step];
      const keys = [];
      fixture.adapter.provider[step] = function (request) {
        assert.equal(this, fixture.adapter.provider);
        keys.push(request.idempotencyKey);
        return keys.length === 1 ? { httpStatus: 429, retryAfterMs: 12 } : original.call(this, request);
      };
      assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'published');
      assert.deepEqual(keys, [fixture.key, fixture.key]);
      assert.deepEqual(fixture.delays, step === 'lookup' ? [12, 10] : [10, 12]);
      assert.equal(fixture.steps.filter((value) => value === 'upload').length, 1);
      assert.equal(fixture.steps.filter((value) => value === 'publish').length, 1);
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('retry selection is captured once and later provider mutation cannot enable additional replay', async (t) => {
  for (const scenario of ['retain readback', 'enable omitted readback', 'enable mutation']) {
    await t.test(scenario, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const selected = scenario === 'retain readback' ? ['lookup'] : [];
      let reads = 0;
      Object.defineProperty(fixture.adapter.input.binding, 'retrySafeSteps', {
        get() { assert.equal(++reads, 1); return selected; }
      });
      const step = scenario === 'enable mutation' ? 'upload' : 'lookup';
      const original = fixture.adapter.provider[step];
      let attempts = 0;
      fixture.adapter.provider[step] = function (request) {
        attempts++;
        if (attempts === 1) {
          selected.splice(0, selected.length, step === 'lookup' && scenario === 'retain readback' ? 'publish' : step);
          return { httpStatus: 429 };
        }
        return original.call(this, request);
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (scenario === 'retain readback') {
        assert.equal((await operation).status, 'published');
        assert.equal(attempts, 2);
      } else {
        await assert.rejects(operation, { code: 'RELEASE_REQUEST_FAILED' });
        assert.equal(attempts, 1);
        assert.deepEqual(fixture.delays, []);
      }
      assert.equal(reads, 1);
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('publication validates contract, source, artifact and executed signed evidence before credentials/network', async (t) => {
  for (const [name, change, code] of [
    ['missing provider', (f) => { delete f.adapter.provider; }, 'RELEASE_PROVIDER_REQUIRED'],
    ['wrong destination', (f) => { f.adapter.input.binding.destination = 'another-track'; }, 'RELEASE_CONTRACT_INVALID'],
    ['unsafe idempotency', (f) => { f.adapter.input.binding.atomicIdempotency = false; }, 'RELEASE_CONTRACT_INVALID'],
    ['retry count bound', async (f) => { await patchContract(f, { maximumRetries: 11 }); }, 'RELEASE_INPUT_INVALID'],
    ['unsupported retry code', async (f) => { await patchContract(f, { retryableStatuses: [401] }); }, 'RELEASE_CONTRACT_INVALID'],
    ['state overlap', (f) => { f.adapter.input.binding.pendingStatuses = ['published']; }, 'RELEASE_CONTRACT_INVALID'],
    ['HTTP endpoint', async (f) => { await patchContract(f, { endpoints: ['http://publisher.invalid'] }); }, 'RELEASE_ENDPOINT_INVALID'],
    ['malformed endpoint', async (f) => { await patchContract(f, { endpoints: ['not-a-url'] }); }, 'RELEASE_ENDPOINT_INVALID'],
    ['foreign origin mapping', (f) => { f.adapter.input.binding.uploadOrigins = ['https://foreign.invalid']; }, 'RELEASE_CONTRACT_INVALID'],
    ['oversize', async (f) => { await patchContract(f, { artifactSizeLimitBytes: 1 }); }, 'RELEASE_ARTIFACT_TOO_LARGE'],
    ['digest mismatch', (f) => { f.adapter.input.artifact.sha256 = '9'.repeat(64); }, 'RELEASE_ARTIFACT_CHANGED'],
    ['tag moved', (f) => {
      f.adapter.provider.resolveIdentity = (identity) => ({ ...identity, tagObject: '9'.repeat(40) });
    }, 'RELEASE_IDENTITY_CHANGED'],
    ['unsigned', (f) => {
      f.adapter.provider.inspectSignature = ({ artifact }) => ({ state: 'unsigned', sha256: artifact.sha256 });
    }, 'RELEASE_SIGNATURE_INVALID'],
    ['failed evidence', (f) => { f.adapter.validateCampaign = () => ['fixture blocker']; }, 'RELEASE_EVIDENCE_REQUIRED'],
    ['unexecuted campaign', (f) => {
      const read = f.adapter.readCampaign;
      f.adapter.readCampaign = () => ({ ...read(), status: 'frozen' });
    }, 'RELEASE_EVIDENCE_REQUIRED']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      await change(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.ok(!fixture.steps.includes('authenticate'));
      assert.equal(fixture.credentialReads(), 0);
    });
  }
});

test('authentication, upload and publication responses are strictly validated and never leak provider diagnostics', async (t) => {
  for (const [name, method, replacement, code] of [
    ['expired token', 'authenticate', () => response({ accessToken: Buffer.from('fixture-token'), expiresAtMs: 0 }),
      'RELEASE_AUTH_INVALID'],
    ['unowned token', 'authenticate', () => response({ accessToken: 'not-a-buffer', expiresAtMs: 9999999 }),
      'RELEASE_AUTH_INVALID'],
    ['malformed transport', 'lookup', () => ({ httpStatus: '200', value: null }), 'RELEASE_RESPONSE_INVALID'],
    ['ambiguous lookup', 'lookup', () => response(undefined), 'RELEASE_RESPONSE_INVALID'],
    ['raw provider exception', 'lookup', () => { throw new Error('do-not-leak-secret'); }, 'RELEASE_PROVIDER_FAILED'],
    ['missing upload ID', 'createUpload', () => response({ url: 'https://publisher.invalid/upload' }),
      'RELEASE_RESPONSE_INVALID'],
    ['foreign upload', 'createUpload', () => response({ uploadIdentifier: 'u', url: 'https://foreign.invalid/upload' }),
      'RELEASE_UPLOAD_ORIGIN'],
    ['userinfo URL', 'createUpload', () => response({ uploadIdentifier: 'u', url: 'https://private:secret@publisher.invalid/upload' }),
      'RELEASE_ENDPOINT_INVALID'],
    ['wrong uploaded bytes', 'upload', () => response({ artifactIdentifier: 'a', byteLength: 7, artifactSha256: '9'.repeat(64) }),
      'RELEASE_UPLOAD_MISMATCH'],
    ['wrong publication identity', 'publish', (f) => response({ ...f.publication('processing'), destination: 'wrong' }),
      'RELEASE_PUBLICATION_CONFLICT'],
    ['terminal failure', 'publish', (f) => response(f.publication('failed')), 'RELEASE_PUBLICATION_FAILED'],
    ['unknown status', 'publish', (f) => response(f.publication('undocumented')), 'RELEASE_RESPONSE_INVALID'],
    ['wrong result ID', 'status', (f) => response({ ...f.publication('published'), resultIdentifier: 'another-id' }),
      'RELEASE_PUBLICATION_CONFLICT'],
    ['verification not success', 'verifyPublication', (f) => response(f.publication('processing')),
      'RELEASE_PUBLICATION_UNVERIFIED']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.provider[method] = () => replacement(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, code);
        assert.ok(!String(error.stack).includes('do-not-leak-secret'));
        assert.ok(!String(error.stack).includes('private:secret'));
        return true;
      });
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('poll count, retry delay, deadline, token expiry and request timeout are bounded', async (t) => {
  for (const [name, setup, code] of [
    ['poll bound', (f) => {
      f.adapter.input.limits.maximumPolls = 2;
      f.adapter.provider.status = () => response(f.publication('processing'));
    }, 'RELEASE_POLL_LIMIT'],
    ['retry delay', (f) => {
      f.adapter.provider.lookup = () => ({ httpStatus: 503, retryAfterMs: 999999 });
    }, 'RELEASE_INPUT_INVALID'],
    ['deadline', (f) => {
      const deadline = f.monotonicNow() + f.adapter.input.limits.maximumElapsedMs;
      let clock = f.monotonicNow();
      f.adapter.monotonicNow = () => clock;
      let identities = 0;
      f.adapter.provider.resolveIdentity = (identity) => {
        if (++identities === 2) clock = deadline - 2 * f.adapter.input.limits.delayMs;
        return identity;
      };
      f.adapter.provider.publish = () => {
        f.steps.push('publish');
        // Finish within this request, then reach the exact poll-delay boundary.
        clock = deadline - f.adapter.input.limits.delayMs;
        return response(f.publication('processing'));
      };
    }, 'RELEASE_DEADLINE'],
    ['expired during poll', (f) => {
      f.adapter.provider.authenticate = () => response({
        accessToken: Buffer.from('synthetic-access-token'), expiresAtMs: f.now() + 1
      });
    }, 'RELEASE_AUTH_EXPIRED'],
    ['ambiguous timeout', (f) => {
      f.adapter.input.limits.requestTimeoutMs = 5;
      f.adapter.provider.publish = ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          f.steps.push('aborted');
          reject(new Error('private-timeout-diagnostic'));
        }, { once: true });
      });
    }, 'RELEASE_REQUEST_TIMEOUT']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await publicationFixture(subtest, { realTimers: name === 'ambiguous timeout' });
      setup(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.ok(!fixture.steps.includes('verifyPublication'));
      if (name === 'deadline') {
        assert.ok(fixture.steps.includes('publish'));
        assert.ok(!fixture.steps.includes('status'));
        assert.deepEqual(fixture.delays, []);
        assert.equal(fixture.adapter.monotonicNow() + fixture.adapter.input.limits.delayMs,
          fixture.monotonicNow() + fixture.adapter.input.limits.maximumElapsedMs);
      }
      if (name === 'ambiguous timeout') assert.ok(fixture.steps.includes('aborted'));
    });
  }
});

test('publication elapsed budget is independent of backward and forward wall-clock jumps', async (t) => {
  for (const jump of ['backward', 'forward']) {
    await t.test(jump, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      let wallTime = 1000;
      let monotonicTime = 250;
      fixture.adapter.now = () => wallTime;
      fixture.adapter.monotonicNow = () => monotonicTime;
      const duration = fixture.adapter.input.limits.maximumElapsedMs;
      const lookup = fixture.adapter.provider.lookup;
      fixture.adapter.provider.lookup = function (request) {
        lookup.call(this, request);
        wallTime += jump === 'backward' ? -2 * duration : 2 * duration;
        monotonicTime += jump === 'backward' ? duration : 1;
        return response(fixture.publication('processing'));
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (jump === 'backward') {
        await assert.rejects(operation, { code: 'RELEASE_REQUEST_TIMEOUT' });
        assert.deepEqual(fixture.delays, []);
        assert.ok(!fixture.steps.includes('status'));
        assert.ok(!fixture.steps.includes('verifyPublication'));
      } else {
        assert.equal((await operation).status, 'already-published');
        assert.ok(fixture.steps.includes('status'));
        assert.ok(fixture.steps.includes('verifyPublication'));
      }
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('request timeout uses monotonic remaining time after a wall-clock rollback', async (t) => {
  const fixture = await publicationFixture(t);
  let wallTime = 1000;
  let monotonicTime = 250;
  fixture.adapter.now = () => wallTime;
  fixture.adapter.monotonicNow = () => monotonicTime;
  let inspected = false;
  fixture.adapter.provider.resolveIdentity = (identity) => {
    if (!inspected) {
      inspected = true;
      wallTime -= 60_000;
      monotonicTime += fixture.adapter.input.limits.maximumElapsedMs - 7;
    }
    return identity;
  };
  let entered;
  const requested = new Promise((resolve) => { entered = resolve; });
  fixture.adapter.provider.createUpload = ({ signal }) => {
    fixture.steps.push('createUpload');
    signal.addEventListener('abort', () => fixture.steps.push('aborted'), { once: true });
    entered();
    return new Promise(() => {});
  };
  let outcome;
  const complete = run({ root: fixture.root, environment: enabled }, fixture.adapter).then(
    (value) => { outcome = { value }; },
    (error) => { outcome = { error }; }
  );
  await requested;
  monotonicTime += 6;
  t.mock.timers.tick(6);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outcome, undefined);
  monotonicTime++;
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outcome?.error?.code, 'RELEASE_REQUEST_TIMEOUT');
  await complete;
  assert.ok(fixture.steps.includes('aborted'));
  assert.ok(!fixture.steps.includes('upload'));
  assert.deepEqual(fixture.delays, []);
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('completed provider responses at the monotonic request deadline are rejected before any timer callback runs', async (t) => {
  for (const step of ['authenticate', 'lookup', 'createUpload', 'upload', 'publish', 'status', 'verifyPublication']) {
    await t.test(step, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      let monotonicTime = fixture.monotonicNow();
      fixture.adapter.monotonicNow = () => monotonicTime;
      const original = fixture.adapter.provider[step];
      let calls = 0;
      let requestSignal;
      fixture.adapter.provider[step] = function (request) {
        assert.equal(this, fixture.adapter.provider);
        calls++;
        requestSignal = request.signal;
        const result = original.call(this, request);
        monotonicTime += fixture.adapter.input.limits.requestTimeoutMs;
        return result;
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_REQUEST_TIMEOUT');
        assert.equal(error.message, 'AppGallery request timed out; ambiguous mutations are not blindly retried');
        return true;
      });
      assert.equal(calls, 1);
      assert.equal(requestSignal.aborted, true);
      assert.equal(fixture.steps.at(-1), step);
      if (step === 'authenticate') assert.ok(!fixture.steps.includes('lookup'));
      if (step === 'lookup') assert.ok(!fixture.steps.includes('createUpload'));
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('completed readbacks accept only just-inside request and operation deadlines and clear every timer', async (t) => {
  for (const budget of ['request', 'operation']) {
    for (const step of ['lookup', 'verifyPublication']) {
      for (const offset of [-1, 0, 1]) {
        await t.test(`${budget} ${step} ${offset}`, async (subtest) => {
          const fixture = await publicationFixture(subtest);
          const scheduled = subtest.mock.method(globalThis, 'setTimeout');
          const cleared = subtest.mock.method(globalThis, 'clearTimeout');
          let monotonicTime = fixture.monotonicNow();
          fixture.adapter.monotonicNow = () => monotonicTime;
          if (budget === 'operation') {
            let inspected = false;
            fixture.adapter.provider.resolveIdentity = (identity) => {
              if (!inspected) {
                inspected = true;
                monotonicTime += fixture.adapter.input.limits.maximumElapsedMs - 7;
              }
              return identity;
            };
          }
          const lookup = fixture.adapter.provider.lookup;
          fixture.adapter.provider.lookup = function (request) {
            lookup.call(this, request);
            return response(fixture.publication('published'));
          };
          const original = fixture.adapter.provider[step];
          let signal;
          let attempts = 0;
          fixture.adapter.provider[step] = function (request) {
            signal = request.signal;
            attempts++;
            const result = original.call(this, request);
            monotonicTime += (budget === 'operation' ? 7 : fixture.adapter.input.limits.requestTimeoutMs) + offset;
            return result;
          };
          const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
          if (offset < 0) {
            assert.equal((await operation).status, 'already-published');
            assert.equal(signal.aborted, false);
          } else {
            await assert.rejects(operation, { code: 'RELEASE_REQUEST_TIMEOUT' });
            assert.equal(signal.aborted, true);
            assert.equal(fixture.steps.at(-1), step);
          }
          assert.equal(attempts, 1);
          assert.deepEqual(fixture.delays, []);
          for (const timer of scheduled.mock.calls) {
            assert.equal(cleared.mock.calls.filter((call) => call.arguments[0] === timer.result).length, 1);
          }
          const settledSteps = [...fixture.steps];
          subtest.mock.timers.runAll();
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepEqual(fixture.steps, settledSteps);
          for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
        });
      }
    }
  }
});

test('response validation time counts toward the final publication request deadline', async (t) => {
  const fixture = await publicationFixture(t);
  let monotonicTime = fixture.monotonicNow();
  fixture.adapter.monotonicNow = () => monotonicTime;
  const verify = fixture.adapter.provider.verifyPublication;
  let signal;
  fixture.adapter.provider.verifyPublication = function (request) {
    signal = request.signal;
    const result = verify.call(this, request);
    Object.defineProperty(result.value, 'resultStatus', {
      get() {
        monotonicTime += fixture.adapter.input.limits.requestTimeoutMs;
        return 'published';
      }
    });
    return result;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_REQUEST_TIMEOUT' });
  assert.equal(signal.aborted, true);
  assert.equal(fixture.steps.filter((step) => step === 'verifyPublication').length, 1);
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('completed HTTP error responses honor the deadline before status and retry selection', async (t) => {
  for (const [step, httpStatus, selected, approved] of [
    ['lookup', 429, true, true],
    ['lookup', 429, false, true],
    ['lookup', 500, true, false],
    ['lookup', 500, true, true],
    ['publish', 429, false, true],
    ['publish', 500, false, true]
  ]) {
    for (const expired of [false, true]) {
      await t.test(`${step} ${httpStatus} ${selected} ${approved} expired=${expired}`, async (subtest) => {
        const fixture = await publicationFixture(subtest);
        fixture.adapter.input.binding.retrySafeSteps = selected ? ['lookup'] : [];
        if (httpStatus === 500 && approved) await patchContract(fixture, { retryableStatuses: [429, 500, 503] });
        let monotonicTime = fixture.monotonicNow();
        fixture.adapter.monotonicNow = () => monotonicTime;
        const original = fixture.adapter.provider[step];
        let attempts = 0;
        let firstSignal;
        fixture.adapter.provider[step] = function (request) {
          assert.equal(request.idempotencyKey, fixture.key);
          if (++attempts === 1) {
            firstSignal = request.signal;
            monotonicTime += fixture.adapter.input.limits.requestTimeoutMs - (expired ? 0 : 1);
            return { httpStatus };
          }
          return original.call(this, request);
        };
        const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
        if (expired) {
          await assert.rejects(operation, { code: 'RELEASE_REQUEST_TIMEOUT' });
          assert.equal(firstSignal.aborted, true);
          assert.equal(attempts, 1);
          assert.deepEqual(fixture.delays, []);
        } else if (selected && approved) {
          assert.equal((await operation).status, 'published');
          assert.equal(firstSignal.aborted, false);
          assert.equal(attempts, 2);
          assert.deepEqual(fixture.delays, [10, 10]);
        } else {
          await assert.rejects(operation, { code: 'RELEASE_REQUEST_FAILED' });
          assert.equal(firstSignal.aborted, false);
          assert.equal(attempts, 1);
          assert.deepEqual(fixture.delays, []);
        }
        for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
      });
    }
  }
});

test('over-budget completed authentication erases both raw and projected token buffers', async (t) => {
  const fixture = await publicationFixture(t);
  let monotonicTime = fixture.monotonicNow();
  fixture.adapter.monotonicNow = () => monotonicTime;
  const allocate = Buffer.alloc;
  const copiedTokens = [];
  let capture = false;
  t.mock.method(Buffer, 'alloc', function (size, ...args) {
    const bytes = allocate(size, ...args);
    if (capture && size === Buffer.byteLength('synthetic-access-token')) copiedTokens.push(bytes);
    return bytes;
  });
  const authenticate = fixture.adapter.provider.authenticate;
  fixture.adapter.provider.authenticate = function (request) {
    const result = authenticate.call(this, request);
    capture = true;
    monotonicTime += fixture.adapter.input.limits.requestTimeoutMs;
    return result;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_REQUEST_TIMEOUT' });
  capture = false;
  assert.equal(copiedTokens.length, 1);
  for (const bytes of [...fixture.ownedBuffers, ...copiedTokens]) assert.ok(bytes.every((value) => value === 0));
  assert.deepEqual(fixture.steps, ['evidence', 'authenticate']);
  assert.deepEqual(fixture.delays, []);
});

test('late provider settlement cannot resume or leak from an expired publication request', async (t) => {
  for (const settlement of ['resolve', 'reject']) {
    await t.test(settlement, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const scheduled = subtest.mock.method(globalThis, 'setTimeout');
      const cleared = subtest.mock.method(globalThis, 'clearTimeout');
      let monotonicTime = fixture.monotonicNow();
      fixture.adapter.monotonicNow = () => monotonicTime;
      let entered;
      const requested = new Promise((resolve) => { entered = resolve; });
      let settle;
      let signal;
      let attempts = 0;
      fixture.adapter.provider.publish = (request) => {
        attempts++;
        signal = request.signal;
        fixture.steps.push('publish');
        assert.equal(request.idempotencyKey, fixture.key);
        entered();
        return new Promise((resolve, reject) => { settle = settlement === 'resolve' ? resolve : reject; });
      };
      let outcome;
      const complete = run({ root: fixture.root, environment: enabled }, fixture.adapter).then(
        (value) => { outcome = { value }; },
        (error) => { outcome = { error }; }
      );
      await requested;
      monotonicTime += fixture.adapter.input.limits.requestTimeoutMs;
      subtest.mock.timers.tick(fixture.adapter.input.limits.requestTimeoutMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(outcome?.error?.code, 'RELEASE_REQUEST_TIMEOUT');
      await complete;
      assert.equal(signal.aborted, true);
      const expired = outcome;
      const stoppedSteps = [...fixture.steps];
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
      settle(settlement === 'resolve' ? response(fixture.publication('processing'))
        : new Error('synthetic-private-late-request-diagnostic'));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(outcome, expired);
      assert.equal(attempts, 1);
      assert.deepEqual(fixture.steps, stoppedSteps);
      assert.doesNotMatch(`${outcome.error.stack}\n${JSON.stringify(outcome.error)}`,
        /synthetic-private-late-request-diagnostic/);
      assert.ok(!fixture.steps.includes('status'));
      assert.ok(!fixture.steps.includes('verifyPublication'));
      assert.deepEqual(fixture.delays, []);
      for (const timer of scheduled.mock.calls) {
        assert.equal(cleared.mock.calls.filter((call) => call.arguments[0] === timer.result).length, 1);
      }
    });
  }
});

test('the default monotonic clock tolerates wall-clock jumps without changing token expiry semantics', async (t) => {
  const fixture = await publicationFixture(t);
  delete fixture.adapter.monotonicNow;
  let wallTime = 1000;
  fixture.adapter.now = () => wallTime;
  const lookup = fixture.adapter.provider.lookup;
  fixture.adapter.provider.lookup = function (request) {
    lookup.call(this, request);
    wallTime += 2 * fixture.adapter.input.limits.maximumElapsedMs;
    return response(fixture.publication('published'));
  };
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'already-published');
  assert.ok(fixture.steps.includes('verifyPublication'));
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('token expiration still uses wall time when the independent monotonic budget has time remaining', async (t) => {
  const fixture = await publicationFixture(t);
  let wallTime = 1000;
  fixture.adapter.now = () => wallTime;
  fixture.adapter.monotonicNow = () => 500_000;
  fixture.adapter.provider.authenticate = () => {
    fixture.steps.push('authenticate');
    const accessToken = Buffer.from('synthetic-access-token');
    fixture.ownedBuffers.push(accessToken);
    return response({ accessToken, expiresAtMs: wallTime + 1 });
  };
  const lookup = fixture.adapter.provider.lookup;
  fixture.adapter.provider.lookup = function (request) {
    lookup.call(this, request);
    wallTime++;
    return response(fixture.publication('processing'));
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_AUTH_EXPIRED' });
  assert.deepEqual(fixture.delays, [fixture.adapter.input.limits.delayMs]);
  assert.ok(!fixture.steps.includes('status'));
  assert.ok(!fixture.steps.includes('verifyPublication'));
  for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('invalid or backward injected monotonic clocks fail closed without extending publication', async (t) => {
  for (const value of [undefined, NaN, Infinity, -Infinity, -1, Number.MAX_VALUE, '250']) {
    await t.test(`initial ${String(value)}`, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      fixture.adapter.monotonicNow = () => value;
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_INPUT_INVALID' });
      assert.equal(fixture.credentialReads(), 0);
      assert.deepEqual(fixture.steps, []);
    });
  }
  for (const value of [249, NaN, Infinity]) {
    await t.test(`after lookup ${String(value)}`, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      let monotonicTime = 250;
      fixture.adapter.monotonicNow = () => monotonicTime;
      const lookup = fixture.adapter.provider.lookup;
      fixture.adapter.provider.lookup = function (request) {
        lookup.call(this, request);
        monotonicTime = value;
        return response(fixture.publication('processing'));
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_INPUT_INVALID' });
      assert.deepEqual(fixture.delays, []);
      assert.ok(!fixture.steps.includes('status'));
      assert.ok(!fixture.steps.includes('verifyPublication'));
      for (const bytes of fixture.ownedBuffers) assert.deepEqual(bytes, Buffer.alloc(bytes.length));
    });
  }
});

test('a never-settling publication delay expires at the remaining operation deadline', async (t) => {
  for (const phase of ['poll', 'retry', 'verification retry']) {
    await t.test(phase, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const start = fixture.monotonicNow();
      let clock = start;
      fixture.adapter.monotonicNow = () => clock;
      const deadline = start + fixture.adapter.input.limits.maximumElapsedMs;
      let inspected = false;
      fixture.adapter.provider.resolveIdentity = (identity) => {
        if (!inspected) {
          inspected = true;
          clock += 250;
        }
        return identity;
      };
      const method = phase === 'poll' ? 'publish' : phase === 'retry' ? 'lookup' : 'verifyPublication';
      if (phase === 'verification retry') {
        fixture.adapter.provider.publish = () => {
          fixture.steps.push('publish');
          return response(fixture.publication('published'));
        };
      }
      const original = fixture.adapter.provider[method];
      fixture.adapter.provider[method] = function (request) {
        const result = original.call(this, request);
        return phase === 'poll' ? result : { httpStatus: 503 };
      };
      let enteredDelay;
      const delaying = new Promise((resolve) => { enteredDelay = resolve; });
      fixture.adapter.sleep = (milliseconds) => {
        fixture.delays.push(milliseconds);
        enteredDelay();
        return new Promise(() => {});
      };
      let outcome;
      const completed = run({ root: fixture.root, environment: enabled }, fixture.adapter).then(
        (value) => { outcome = { value }; },
        (error) => { outcome = { error }; }
      );
      await delaying;
      const stepsBeforeExpiry = [...fixture.steps];
      assert.deepEqual(fixture.delays, [fixture.adapter.input.limits.delayMs]);
      const remaining = deadline - clock;
      clock = deadline - 1;
      subtest.mock.timers.tick(remaining - 1);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(outcome, undefined, 'the delay must not expire before its remaining deadline');
      clock = deadline;
      subtest.mock.timers.tick(1);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(outcome?.error?.code, 'RELEASE_DEADLINE',
        'the public operation must settle even when injected sleep never does');
      assert.equal(outcome.error.message, 'Publication exceeded its duration bound');
      await completed;
      assert.deepEqual(fixture.steps, stepsBeforeExpiry);
      assert.ok(!fixture.steps.includes('status'));
      assert.equal(fixture.steps.filter((step) => step === 'verifyPublication').length,
        phase === 'verification retry' ? 1 : 0);
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('publication delay timers are cleared after success and sanitized sleep failures', async (t) => {
  for (const outcome of ['resolve', 'throw', 'reject']) {
    await t.test(outcome, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const scheduled = subtest.mock.method(globalThis, 'setTimeout');
      const cleared = subtest.mock.method(globalThis, 'clearTimeout');
      const normalSleep = fixture.adapter.sleep;
      fixture.adapter.sleep = (milliseconds) => {
        if (outcome === 'resolve') return Promise.resolve().then(() => normalSleep(milliseconds));
        fixture.delays.push(milliseconds);
        const error = new Error('synthetic-private-sleep-diagnostic');
        if (outcome === 'throw') throw error;
        return Promise.reject(error);
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (outcome === 'resolve') {
        assert.equal((await operation).status, 'published');
        assert.ok(fixture.steps.includes('status'));
        assert.ok(fixture.steps.includes('verifyPublication'));
      } else {
        await assert.rejects(operation, (error) => {
          assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
          assert.equal(error.message, 'Release provider operation failed; untrusted diagnostics are suppressed');
          assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-sleep-diagnostic/);
          return true;
        });
        assert.ok(!fixture.steps.includes('status'));
        assert.ok(!fixture.steps.includes('verifyPublication'));
      }
      assert.deepEqual(fixture.delays, [fixture.adapter.input.limits.delayMs]);
      const deadlines = scheduled.mock.calls.filter(
        (call) => call.arguments[1] === fixture.adapter.input.limits.maximumElapsedMs);
      assert.equal(deadlines.length, 1);
      assert.equal(cleared.mock.calls.filter((call) => call.arguments[0] === deadlines[0].result).length, 1);
      const stepsAfterSettlement = [...fixture.steps];
      subtest.mock.timers.runAll();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(fixture.steps, stepsAfterSettlement);
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
    });
  }
});

test('late sleep resolution or rejection cannot restart a deadline-expired publication', async (t) => {
  for (const lateOutcome of ['resolve', 'reject']) {
    await t.test(lateOutcome, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      const scheduled = subtest.mock.method(globalThis, 'setTimeout');
      const cleared = subtest.mock.method(globalThis, 'clearTimeout');
      let clock = fixture.monotonicNow();
      fixture.adapter.monotonicNow = () => clock;
      const deadline = clock + fixture.adapter.input.limits.maximumElapsedMs;
      let enteredDelay;
      const delaying = new Promise((resolve) => { enteredDelay = resolve; });
      let settleSleep;
      let sleepSettled = false;
      fixture.adapter.sleep = (milliseconds) => {
        fixture.delays.push(milliseconds);
        const sleep = new Promise((resolve, reject) => { settleSleep = lateOutcome === 'resolve' ? resolve : reject; });
        enteredDelay();
        return sleep.then(
          (value) => { sleepSettled = true; return value; },
          (error) => { sleepSettled = true; throw error; }
        );
      };
      let outcome;
      const completed = run({ root: fixture.root, environment: enabled }, fixture.adapter).then(
        (value) => { outcome = { value }; },
        (error) => { outcome = { error }; }
      );
      await delaying;
      clock = deadline;
      subtest.mock.timers.tick(fixture.adapter.input.limits.maximumElapsedMs);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(outcome?.error?.code, 'RELEASE_DEADLINE');
      assert.equal(outcome.error.message, 'Publication exceeded its duration bound');
      await completed;
      assert.equal(sleepSettled, false, 'expiring the await does not cancel injected sleep');
      const deadlines = scheduled.mock.calls.filter(
        (call) => call.arguments[1] === fixture.adapter.input.limits.maximumElapsedMs);
      assert.equal(deadlines.length, 1);
      assert.equal(cleared.mock.calls.filter((call) => call.arguments[0] === deadlines[0].result).length, 1);
      const settledOutcome = outcome;
      const stepsAfterExpiry = [...fixture.steps];
      for (const value of fixture.ownedBuffers) assert.deepEqual(value, Buffer.alloc(value.length));
      settleSleep(lateOutcome === 'resolve' ? undefined : new Error('synthetic-private-late-sleep-diagnostic'));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(sleepSettled, true);
      assert.equal(outcome, settledOutcome);
      assert.doesNotMatch(`${outcome.error.stack}\n${JSON.stringify(outcome.error)}`,
        /synthetic-private-late-sleep-diagnostic/);
      assert.deepEqual(fixture.steps, stepsAfterExpiry);
      assert.ok(!fixture.steps.includes('status'));
      assert.ok(!fixture.steps.includes('verifyPublication'));
      assert.deepEqual(fixture.delays, [fixture.adapter.input.limits.delayMs]);
    });
  }
});

test('post-upload artifact changes and late tag drift fail before success is reported', async (t) => {
  for (const name of ['artifact', 'tag']) {
    await t.test(name, async (subtest) => {
      const fixture = await publicationFixture(subtest);
      let uploadFinished = Promise.resolve();
      if (name === 'artifact') {
        const upload = fixture.adapter.provider.upload;
        let completeUpload;
        uploadFinished = new Promise((resolve) => { completeUpload = resolve; });
        fixture.adapter.provider.upload = async (request) => {
          try {
            const uploaded = await upload(request);
            // Host IO may exceed the request duration while the scenario's virtual clock stays fixed.
            await new Promise((resolve) => wallClockSetTimeout(resolve,
              fixture.adapter.input.limits.requestTimeoutMs * 2));
            await writeFile(fixture.adapter.input.artifact.path, 'changed');
            return uploaded;
          } finally {
            completeUpload();
          }
        };
      } else {
        let reads = 0;
        fixture.adapter.provider.resolveIdentity = (identity) =>
          ++reads < 3 ? identity : { ...identity, tagObject: '9'.repeat(40) };
      }
      try {
        await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
          { code: name === 'artifact' ? 'RELEASE_ARTIFACT_CHANGED' : 'RELEASE_IDENTITY_CHANGED' });
      } finally {
        await uploadFinished;
      }
    });
  }
});

test('timed-out authentication erases a late token without retrying an ambiguous request', async (t) => {
  const fixture = await publicationFixture(t, { realTimers: true });
  let complete;
  let calls = 0;
  fixture.adapter.input.limits.requestTimeoutMs = 5;
  fixture.adapter.provider.authenticate = () => {
    calls++;
    return new Promise((resolve) => { complete = resolve; });
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_REQUEST_TIMEOUT' });
  const token = Buffer.from('synthetic-late-token');
  complete(response({ accessToken: token, expiresAtMs: 999999 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(token, Buffer.alloc(token.length));
  assert.equal(calls, 1);
  assert.ok(!fixture.steps.includes('lookup'));
});

test('late authentication DTO validation failures retain timeout semantics and erase acquired token bytes', async (t) => {
  const fixture = await publicationFixture(t, { realTimers: true });
  let complete;
  let calls = 0;
  fixture.adapter.input.limits.requestTimeoutMs = 5;
  fixture.adapter.provider.authenticate = () => {
    calls++;
    return new Promise((resolve) => { complete = resolve; });
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_REQUEST_TIMEOUT' });
  const token = Buffer.from('synthetic-late-authentication-bytes');
  complete(response({
    accessToken: token,
    get expiresAtMs() { throw new Error('synthetic-private-late-authentication-dto'); }
  }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(token, Buffer.alloc(token.length));
  assert.equal(calls, 1);
  assert.ok(!fixture.steps.includes('lookup'));
});

test('default clock and bounded sleep work without injected timers', async (t) => {
  const fixture = await publicationFixture(t, { realTimers: true });
  delete fixture.adapter.now;
  delete fixture.adapter.monotonicNow;
  delete fixture.adapter.sleep;
  fixture.adapter.input.limits.delayMs = 1;
  fixture.adapter.provider.authenticate = () => response({
    accessToken: Buffer.from('synthetic-access-token'), expiresAtMs: Date.now() + 60_000
  });
  fixture.adapter.provider.upload = ({ artifactPath, artifactSha256 }) => {
    fixture.steps.push('upload');
    assert.equal(artifactPath, fixture.adapter.input.artifact.path);
    assert.equal(artifactSha256, fixture.adapter.input.artifact.sha256);
    const bytes = readFileSync(artifactPath);
    assert.equal(bytes.length, fixture.adapter.input.artifact.byteLength);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifactSha256);
    return response({ artifactIdentifier: 'artifact-1', artifactSha256, byteLength: bytes.length });
  };
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'published');
});

async function publicationFixture(t, { realTimers = false } = {}) {
  if (!realTimers) t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = await mkdtemp(join(tmpdir(), 'orcasql-publication-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prerequisites = blockedReleasePrerequisites();
  const contract = {
    approved: true, applicationId: 'fixture-app', vendor: 'fixture-owner', destination: 'fixture-track',
    acceptedArtifactType: 'hap', secretNames: ['FIXTURE_AGC_CREDENTIAL'], clientIdentity: 'fixture-client',
    authenticationProcedure: 'fixture-auth', endpoints: ['https://publisher.invalid/api'],
    artifactSizeLimitBytes: 1024, retryableStatuses: [429, 503], maximumRetries: 2,
    idempotencyRule: 'fixture-atomic-application-track-tag', successStatus: 'published',
    successVerification: 'fixture-independent-readback', references: ['offline-fixture-owner-contract']
  };
  prerequisites.appGallery = contract;
  for (const [path, content] of [
    ['release/config/release-prerequisites.json', JSON.stringify(prerequisites)],
    ['release/config/toolchain-evidence.json', '{"schemaVersion":1,"hostedConfigurationReady":false}'],
    ['AppScope/app.json5', '{app:{vendor:"fixture-owner"}}'],
    ['build-profile.json5', '{app:{signingConfigs:[]}}']
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const bytes = Buffer.from('synthetic-signed-publication-HAP');
  const path = join(root, 'signed.hap');
  await writeFile(path, bytes);
  const identity = { releaseTag: 'fixture-v1', tagObject: 'a'.repeat(40),
    sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  const artifact = { role: 'hap', path, fileName: 'signed.hap',
    byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const key = createHash('sha256').update(JSON.stringify([
    contract.applicationId, contract.destination, identity.releaseTag
  ])).digest('hex');
  const steps = [];
  const delays = [];
  const ownedBuffers = [];
  let clock = 1000;
  let monotonicClock = 250;
  let credentialReads = 0;
  const publication = (status) => ({
    applicationId: contract.applicationId, destination: contract.destination,
    releaseTag: identity.releaseTag, sourceCommit: identity.sourceCommit,
    sourceFingerprint: identity.sourceFingerprint, artifactSha256: artifact.sha256,
    byteLength: artifact.byteLength, idempotencyKey: key,
    resultIdentifier: 'publication-1', resultStatus: status
  });
  const adapter = {
    root, input: {
      schemaVersion: 1, identity, artifact,
      binding: {
        reference: 'offline-fixture-owner-contract', applicationId: contract.applicationId,
        destination: contract.destination, clientIdentity: contract.clientIdentity,
        authenticationProcedure: contract.authenticationProcedure,
        successVerification: contract.successVerification, idempotencyRule: contract.idempotencyRule,
        idempotencyScope: 'application-destination-tag', atomicIdempotency: true,
        retrySafeSteps: ['lookup', 'status', 'verifyPublication'],
        pendingStatuses: ['processing'], failureStatuses: ['failed'],
        uploadOrigins: ['https://publisher.invalid'], expectedSignerSha256: 'd'.repeat(64)
      },
      limits: { requestTimeoutMs: 100, maximumElapsedMs: 10000, maximumPolls: 3,
        delayMs: 10, maximumDelayMs: 100 }
    },
    now: () => clock,
    monotonicNow: () => monotonicClock,
    sleep(milliseconds) {
      delays.push(milliseconds);
      clock += milliseconds;
      monotonicClock += milliseconds;
    },
    readSecret(name) {
      assert.equal(name, 'FIXTURE_AGC_CREDENTIAL');
      credentialReads++;
      const value = Buffer.from('synthetic-auth-material');
      ownedBuffers.push(value);
      return value;
    },
    readCampaign: () => ({
      status: 'executed', gitCommit: identity.sourceCommit, sourceFingerprint: identity.sourceFingerprint,
      signedRuns: [{ signedArtifact: { ...artifact, releaseTag: identity.releaseTag, sourceCommit: identity.sourceCommit } }]
    }),
    validateCampaign(_campaign, _root, requirements) {
      steps.push('evidence');
      assert.equal(requirements.requireExecuted, true);
      assert.equal(requirements.requireSignedSmoke, true);
      assert.equal(requirements.requireAppGalleryPublication, false);
      return [];
    },
    provider: {
      resolveIdentity: (value) => value,
      inspectSignature: () => ({ state: 'signed', sha256: artifact.sha256,
        signerSha256: 'd'.repeat(64), verifier: 'fixture-verifier' }),
      authenticate({ credentials }) {
        steps.push('authenticate');
        assert.equal(credentials.get('FIXTURE_AGC_CREDENTIAL').toString(), 'synthetic-auth-material');
        const accessToken = Buffer.from('synthetic-access-token');
        ownedBuffers.push(accessToken);
        return response({ accessToken, expiresAtMs: 999999 });
      },
      lookup({ accessToken, idempotencyKey }) {
        steps.push('lookup');
        assert.equal(idempotencyKey, key);
        assert.equal(accessToken.toString(), 'synthetic-access-token');
        ownedBuffers.push(accessToken);
        return response(null);
      },
      createUpload() {
        steps.push('createUpload');
        return response({ uploadIdentifier: 'upload-1', url: 'https://publisher.invalid/upload' });
      },
      async upload({ artifactPath, artifactSha256 }) {
        steps.push('upload');
        assert.deepEqual(await readFile(artifactPath), bytes);
        assert.equal(artifactSha256, artifact.sha256);
        return response({ artifactIdentifier: 'artifact-1', artifactSha256, byteLength: artifact.byteLength });
      },
      publish() { steps.push('publish'); return response(publication('processing')); },
      status() { steps.push('status'); return response(publication('published')); },
      verifyPublication() { steps.push('verifyPublication'); return response(publication('published')); }
    }
  };
  return { root, adapter, key, publication, steps, delays, ownedBuffers,
    credentialReads: () => credentialReads, now: () => clock, monotonicNow: () => monotonicClock };
}

async function patchContract(fixture, patch) {
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
  const document = JSON.parse(await readFile(path, 'utf8'));
  Object.assign(document.appGallery, patch);
  await writeFile(path, JSON.stringify(document));
}

function response(value) {
  return { httpStatus: 200, value };
}
