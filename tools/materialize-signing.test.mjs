import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from './materialize-signing.mjs';
import { ReleaseOperationError, signVerifiedArtifact } from './release-credentials.mjs';
import { releaseSourceViolation } from './release-policy.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const enabled = { RELEASE_SIGNING_ENABLED: 'true' };
const signer = 'e'.repeat(64);
const signedBytes = Buffer.from('synthetic-signed-artifact-not-a-real-HAP');

test('signing rejects every non-exact flag before adapter getters or policy reads', async () => {
  const adapter = new Proxy({}, { get() { assert.fail('disabled adapter access'); } });
  for (const flag of [undefined, false, true, 'false', 'True', 'TRUE', ' true', 'true ', '1', 1, null]) {
    const reads = [];
    const environment = new Proxy({}, {
      get(_, name) {
        reads.push(name);
        assert.equal(name, 'RELEASE_SIGNING_ENABLED');
        return flag;
      },
      ownKeys() { assert.fail('environment enumeration'); }
    });
    await assert.rejects(run({ root: 'nonexistent-policy-root', environment }, adapter),
      /must equal the exact string "true"/);
    assert.deepEqual(reads, ['RELEASE_SIGNING_ENABLED']);
  }
});

test('signing rejects unapproved and malformed policy before lazy adapter construction', async (t) => {
  const fixture = await signingFixture(t);
  const path = join(fixture.root, 'docs', 'release', 'release-prerequisites.json');
  const document = JSON.parse(await readFile(path, 'utf8'));
  for (const change of [
    () => { document.signing.approved = false; },
    () => { document.signing.approved = true; document.signing.secretNames = []; }
  ]) {
    change();
    await writeFile(path, JSON.stringify(document));
    await assert.rejects(run({ root: fixture.root, environment: enabled },
      () => assert.fail('blocked lazy factory access')), /signingReady|secretNames/);
  }
});

test('primary contract reads reject linked approval records introduced after admission before provider work', async (t) => {
  for (const kind of ['leaf-link', 'ancestor-link', 'hard-link']) {
    await t.test(kind, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-approval-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const record = join(fixture.root, 'docs', 'release', 'release-prerequisites.json');
      let constructed = 0;
      await assert.rejects(run({ root: fixture.root, environment: enabled }, async () => {
        constructed++;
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
        assert.equal(error.code, 'RELEASE_CONTRACT_INVALID');
        assert.equal(error.message, 'Cannot read the approved release contract');
        assert.ok(!`${error.stack}\n${JSON.stringify(error)}`.includes(outside));
        return true;
      });
      assert.equal(constructed, 1);
      assert.deepEqual(fixture.effects, []);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('actual signing entry source is guarded and all signing/publication imports are inert', async () => {
  for (const [name, capability] of [
    ['materialize-signing', 'signingReady'], ['run-fallback-signing', 'fallbackReady'],
    ['agc-publish', 'appGalleryReady']
  ]) {
    assert.equal(releaseSourceViolation(await readFile(
      join(repoRoot, 'tools', `${name}.mjs`), 'utf8'), capability), null);
  }
  const script = `
    import assert from 'node:assert/strict';
    import childProcess from 'node:child_process';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const originalEnvironment = process.env;
    const calls = [];
    for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
      childProcess[name] = () => { calls.push(name); throw new Error('import process'); };
    }
    for (const name of ['readFile', 'writeFile', 'mkdtemp', 'mkdir', 'rm', 'chmod']) {
      fs[name] = () => { calls.push(name); throw new Error('import filesystem'); };
    }
    globalThis.fetch = () => { calls.push('fetch'); throw new Error('import network'); };
    process.env = new Proxy(originalEnvironment, {
      ownKeys() { throw new Error('ambient environment enumeration'); },
      get(target, key) {
        if (key === 'RELEASE_SIGNING_ENABLED' || key === 'RELEASE_AGC_ENABLED' || key === 'SystemRoot') {
          throw new Error('import environment access');
        }
        return Reflect.get(target, key);
      }
    });
    syncBuiltinESMExports();
    for (const url of process.argv.slice(1)) await import(url);
    process.env = originalEnvironment;
    assert.deepEqual(calls, []);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script,
    ...['materialize-signing', 'run-fallback-signing', 'agc-publish', 'release-credentials', 'sdk-signing-provider']
      .map((name) => pathToFileURL(join(repoRoot, 'tools', `${name}.mjs`)).href)
  ], { env: {}, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
});

test('approved synthetic signing stages secrets, verifies identity/signature, and cleans all private files', async (t) => {
  const fixture = await signingFixture(t);
  let constructed = 0;
  const result = await run({ root: fixture.root, environment: enabled }, () => {
    constructed++;
    return fixture.adapter;
  });
  assert.equal(constructed, 1);
  assert.deepEqual(result, {
    status: 'signed', mechanism: 'fixture-primary', identity: fixture.adapter.input.identity,
    artifact: {
      role: 'hap', path: fixture.adapter.input.outputPath, fileName: 'result.hap',
      byteLength: signedBytes.length, sha256: digest(signedBytes)
    },
    signature: { state: 'signed', sha256: digest(signedBytes), signerSha256: signer, verifier: 'fixture-verifier' }
  });
  assert.equal(await readFile(result.artifact.path, 'utf8'), signedBytes.toString());
  assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
  assert.equal(fixture.effects.filter((entry) => entry === 'process').length, 1);
  assert.equal(fixture.effects.filter((entry) => entry === 'identity').length, 3);
  assert.ok(fixture.effects.indexOf('acl') < fixture.effects.indexOf('secret'));
});

test('primary signing rejects a real hard-linked input before credential staging or signing', async (t) => {
  const fixture = await signingFixture(t);
  await link(fixture.adapter.input.artifact.path, join(fixture.root, 'foreign-input-alias.hap'));
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_INVALID' });
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
});

test('owned no-clobber promotion finishes single-linked and refuses a late foreign alias without deleting it', async (t) => {
  for (const aliased of [false, true]) {
    await t.test(aliased ? 'late alias' : 'owned promotion', async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const foreign = join(fixture.root, 'foreign-output-alias.hap');
      let ownedLinks;
      fixture.adapter.fs = {
        ...fs,
        async link(source, destination) {
          await fs.link(source, destination);
          ownedLinks = (await fs.lstat(source, { bigint: true })).nlink;
          if (aliased) await fs.link(destination, foreign);
        }
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (aliased) {
        await assert.rejects(operation, { code: 'RELEASE_ARTIFACT_INVALID' });
        assert.deepEqual(await readFile(foreign), signedBytes);
        assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
        assert.equal((await fs.lstat(fixture.adapter.input.outputPath, { bigint: true })).nlink, 2n);
      } else {
        const result = await operation;
        assert.equal(result.status, 'signed');
        assert.equal((await fs.lstat(result.artifact.path, { bigint: true })).nlink, 1n);
      }
      assert.equal(ownedLinks, 2n, 'the two verified owned names must remain legal during no-clobber promotion');
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('a foreign link created during signature verification prevents output promotion', async (t) => {
  const fixture = await signingFixture(t);
  const inspect = fixture.adapter.provider.inspectSignature;
  const foreign = join(fixture.root, 'foreign-stage-alias.hap');
  fixture.adapter.provider.inspectSignature = async function (request) {
    const result = inspect(request);
    if (result.state === 'signed') await link(request.artifact.path, foreign);
    return result;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_INVALID' });
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
  assert.deepEqual(await readFile(foreign), signedBytes);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('promotion and cleanup failures never report a single-link signed receipt or remove uncertain output', async (t) => {
  for (const phase of ['cross-device', 'cleanup']) {
    await t.test(phase, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      fixture.adapter.fs = phase === 'cross-device' ? {
        ...fs,
        link() { throw Object.assign(new Error('synthetic-private-cross-device'), { code: 'EXDEV' }); }
      } : {
        ...fs,
        rm() { throw new Error('synthetic-private-cleanup'); }
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, phase === 'cross-device' ? 'RELEASE_SIGNING_FAILED' : 'RELEASE_CLEANUP_FAILED');
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-/);
        return true;
      });
      assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
      if (phase === 'cross-device') {
        await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
        assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
      } else {
        assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
        assert.equal((await fs.lstat(fixture.adapter.input.outputPath, { bigint: true })).nlink, 2n);
        assert.equal((await readdir(fixture.temporaryDirectory)).length, 1);
      }
    });
  }
});

test('signing root checkpoints stop staging, execution or output promotion while retaining cleanup', async (t) => {
  for (const phase of ['staging', 'process', 'output']) {
    await t.test(phase, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const contract = JSON.parse(await readFile(
        join(fixture.root, 'docs', 'release', 'release-prerequisites.json'), 'utf8')).signing;
      let rootChanged = false;
      let checks = 0;
      fixture.adapter.verifyRoot = async () => {
        checks++;
        if (rootChanged) {
          throw Object.assign(new Error('Release adapter root must match the admitted repository'),
            { code: 'RELEASE_ROOT_MISMATCH' });
        }
      };
      const inspect = fixture.adapter.provider.inspectSignature;
      fixture.adapter.provider.inspectSignature = (request) => {
        const result = inspect(request);
        if ((phase === 'staging' && result.state === 'unsigned') ||
          (phase === 'output' && result.state === 'signed')) rootChanged = true;
        return result;
      };
      const prepare = fixture.adapter.provider.signCommand;
      fixture.adapter.provider.signCommand = async (request) => {
        const command = await prepare(request);
        if (phase === 'process') rootChanged = true;
        return command;
      };
      await assert.rejects(signVerifiedArtifact(fixture.adapter, contract, contract.primaryMechanism), (error) => {
        assert.equal(error.code, 'RELEASE_ROOT_MISMATCH');
        assert.equal(error.message, 'Release adapter root must match the admitted repository');
        return true;
      });
      assert.ok(checks > 0);
      assert.equal(fixture.effects.filter((value) => value === 'process').length, phase === 'output' ? 1 : 0);
      if (phase === 'staging') assert.ok(!fixture.effects.includes('secret'));
      else assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
      await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
    });
  }
});

test('primary unavailable returns only an approved pre-signing outcome without reading secrets', async (t) => {
  const fixture = await signingFixture(t);
  fixture.adapter.provider.checkAvailability = () => ({ available: false, trigger: 'fixture-pre-sign-unavailable' });
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.deepEqual(result, {
    status: 'not-started', signingAttempted: false, trigger: 'fixture-pre-sign-unavailable',
    mechanism: 'fixture-primary', identity: fixture.adapter.input.identity,
    artifactSha256: fixture.adapter.input.artifact.sha256
  });
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('primary availability DTO getters cannot leak diagnostics after the provider promise resolves', async (t) => {
  const fixture = await signingFixture(t);
  fixture.adapter.provider.checkAvailability = async function () {
    assert.equal(this, fixture.adapter.provider);
    return {
      get available() { throw new Error('synthetic-private-availability-dto'); }
    };
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-availability-dto/);
    assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
    return true;
  });
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
});

test('identity and nested availability observations are read once without retaining foreign metadata', async (t) => {
  const oneRead = (fields) => {
    const value = {};
    for (const [name, field] of Object.entries(fields)) {
      let read = false;
      Object.defineProperty(value, name, {
        get() {
          assert.equal(read, false, `foreign ${name} must only be read during projection`);
          read = true;
          return field;
        }
      });
    }
    Object.defineProperty(value, 'toJSON', { get() { assert.fail('must not serialize provider DTOs'); } });
    Object.defineProperty(value, 'cause', { get() { assert.fail('must not inspect foreign metadata'); } });
    return value;
  };
  for (const available of [true, false]) {
    await t.test(String(available), async (subtest) => {
      const fixture = await signingFixture(subtest);
      let identities = 0;
      fixture.adapter.provider.resolveIdentity = function (identity) {
        assert.equal(this, fixture.adapter.provider);
        identities++;
        return oneRead(identity);
      };
      fixture.adapter.provider.checkAvailability = function () {
        assert.equal(this, fixture.adapter.provider);
        return oneRead(available ? { available } : {
          available, trigger: 'fixture-pre-sign-unavailable',
          observation: oneRead({ kind: 'missing-file', path: fixture.adapter.input.artifact.path })
        });
      };
      const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
      assert.equal(result.status, available ? 'signed' : 'not-started');
      assert.equal(identities, available ? 3 : 1);
      if (!available) assert.deepEqual(result.observation,
        { kind: 'missing-file', path: fixture.adapter.input.artifact.path });
      assert.equal(Object.hasOwn(result, 'cause'), false);
    });
  }
});

test('signing identity and unsigned-signature DTO access stays inside the provider error seam', async (t) => {
  for (const method of ['resolveIdentity', 'inspectSignature']) {
    await t.test(method, async (subtest) => {
      const fixture = await signingFixture(subtest);
      fixture.adapter.provider[method] = async function () {
        assert.equal(this, fixture.adapter.provider);
        return new Proxy({}, {
          get(_target, key) {
            if (key === 'then') return undefined;
            throw new Error('synthetic-private-signing-dto');
          }
        });
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-signing-dto/);
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        return true;
      });
      assert.ok(!fixture.effects.includes('secret'));
      assert.ok(!fixture.effects.includes('process'));
    });
  }
});

test('every later signing identity recheck sanitizes its DTO before use and completes cleanup', async (t) => {
  for (const failAt of [2, 3]) {
    await t.test(String(failAt), async (subtest) => {
      const fixture = await signingFixture(subtest);
      let calls = 0;
      fixture.adapter.provider.resolveIdentity = function (identity) {
        assert.equal(this, fixture.adapter.provider);
        if (++calls !== failAt) return identity;
        return {
          get releaseTag() { throw new Error('synthetic-private-identity-recheck'); }
        };
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-identity-recheck/);
        return true;
      });
      assert.equal(calls, failAt);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
      await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
    });
  }
});

test('successful signature DTO fields are captured once and only validated data reaches the signed receipt', async (t) => {
  const fixture = await signingFixture(t);
  const inspect = fixture.adapter.provider.inspectSignature;
  fixture.adapter.provider.inspectSignature = function (request) {
    assert.equal(this, fixture.adapter.provider);
    const result = inspect(request);
    const foreign = {};
    for (const [field, value] of Object.entries(result)) {
      let read = false;
      Object.defineProperty(foreign, field, {
        get() {
          assert.equal(read, false, `foreign ${field} must not be reread after validation`);
          read = true;
          return value;
        }
      });
    }
    Object.defineProperty(foreign, 'toJSON', { get() { assert.fail('must not serialize provider DTOs'); } });
    return foreign;
  };
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'signed');
  assert.deepEqual(result.signature, {
    state: 'signed', sha256: digest(signedBytes), signerSha256: signer, verifier: 'fixture-verifier'
  });
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('signing command DTOs and nested environment fields are copied before any process consumes them', async (t) => {
  const fixture = await signingFixture(t);
  const prepare = fixture.adapter.provider.signCommand;
  const once = (value) => {
    let read = false;
    return () => {
      assert.equal(read, false, 'provider command fields must not be reread after validation');
      read = true;
      return value;
    };
  };
  fixture.adapter.provider.signCommand = async function (request) {
    assert.equal(this, fixture.adapter.provider);
    const command = await prepare(request);
    const environment = {};
    Object.defineProperty(environment, 'name', { get: once('LANG') });
    Object.defineProperty(environment, 'value', { get: once('C') });
    const foreign = {};
    for (const [key, value] of Object.entries({ ...command, environment: [environment] })) {
      Object.defineProperty(foreign, key, { get: once(value) });
    }
    Object.defineProperty(foreign, 'toJSON', { get() { assert.fail('must not serialize command DTOs'); } });
    return foreign;
  };
  const invoke = fixture.adapter.spawnSync;
  fixture.adapter.spawnSync = (file, args, options) => {
    assert.deepEqual({ ...options.env }, { LANG: 'C' });
    return invoke(file, args, { ...options, env: {} });
  };
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'signed');
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('private ACL and nested command DTO getter failures stay in the provider seam and clean staging', async (t) => {
  for (const target of ['acl', 'command-environment']) {
    await t.test(target, async (subtest) => {
      const fixture = await signingFixture(subtest);
      if (target === 'acl') {
        fixture.adapter.protectDirectory = () => ({
          get restricted() { throw new Error('synthetic-private-staging-dto'); }
        });
      } else {
        const prepare = fixture.adapter.provider.signCommand;
        fixture.adapter.provider.signCommand = async function (request) {
          const command = await prepare(request);
          return {
            ...command, environment: [{
              name: 'LANG',
              get value() { throw new Error('synthetic-private-staging-dto'); }
            }]
          };
        };
      }
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-staging-dto/);
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        return true;
      });
      assert.ok(!fixture.effects.includes('process'));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('credential Buffer transfer preserves bytes without retaining provider-owned cleanup methods', async (t) => {
  const fixture = await signingFixture(t);
  Object.defineProperty(fixture.secret, 'fill', {
    get() { throw new Error('synthetic-private-buffer-cleanup'); }
  });
  const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'signed');
  assert.ok(fixture.secret.every((byte) => byte === 0));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('unrelated primary failure, missing provider, unknown trigger and invalid availability never permit fallback', async (t) => {
  for (const [name, setup, code] of [
    ['missing provider', (f) => { delete f.adapter.provider; }, 'RELEASE_PROVIDER_REQUIRED'],
    ['wrong mechanism', (f) => { f.adapter.input.binding.mechanism = 'not-approved'; }, 'RELEASE_CONTRACT_INVALID'],
    ['unknown trigger', (f) => {
      f.adapter.provider.checkAvailability = () => ({ available: false, trigger: 'unapproved' });
    }, 'RELEASE_PRIMARY_UNAVAILABLE'],
    ['untyped availability', (f) => {
      f.adapter.provider.checkAvailability = () => ({ available: 'false' });
    }, 'RELEASE_PROVIDER_INVALID'],
    ['unrelated failure', (f) => {
      f.adapter.provider.checkAvailability = () => { throw new Error('sensitive-provider-diagnostic'); };
    }, 'RELEASE_PROVIDER_FAILED']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await signingFixture(subtest);
      setup(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, code);
        assert.ok(!String(error.stack).includes('sensitive-provider-diagnostic'));
        return true;
      });
      assert.ok(!fixture.effects.includes('secret'));
      assert.ok(!fixture.effects.includes('process'));
    });
  }
});

test('guarded signing redacts provider-created release errors without losing the stable code', async (t) => {
  const fixture = await signingFixture(t);
  const failure = new ReleaseOperationError('RELEASE_SIGNATURE_INVALID', 'synthetic-private-provider-payload');
  failure.stack = 'synthetic-private-provider-stack';
  failure.cause = new Error('synthetic-private-provider-cause');
  failure.details = { credential: 'synthetic-private-provider-metadata' };
  fixture.adapter.provider.checkAvailability = () => { throw failure; };

  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_SIGNATURE_INVALID');
    assert.equal(error.message, 'Signature verification did not match the artifact and approved signer');
    assert.notEqual(error, failure);
    assert.equal(error.cause, undefined);
    assert.equal(Object.hasOwn(error, 'details'), false);
    assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-provider-/);
    return true;
  });
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
});

test('guarded signing sanitizes failures while looking up a provider method', async (t) => {
  const fixture = await signingFixture(t);
  Object.defineProperty(fixture.adapter.provider, 'checkAvailability', {
    get() { throw new ReleaseOperationError('RELEASE_PROCESS_TIMEOUT', 'synthetic-private-getter-payload'); }
  });
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_PROCESS_TIMEOUT');
    assert.equal(error.message, 'Signing process exceeded its time bound');
    assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-getter-/);
    return true;
  });
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
});

test('guarded signing sanitizes process-provider failures and still completes private cleanup', async (t) => {
  const fixture = await signingFixture(t);
  fixture.adapter.spawnSync = () => {
    const error = new ReleaseOperationError('RELEASE_PROCESS_TIMEOUT', 'synthetic-private-process-payload');
    error.cause = { credential: 'synthetic-private-process-cause' };
    throw error;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_PROCESS_TIMEOUT');
    assert.equal(error.message, 'Signing process exceeded its time bound');
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-process-/);
    return true;
  });
  assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
});

test('signing fails closed on digest, signature, tag, process, and credential errors with cleanup', async (t) => {
  for (const [name, setup, code] of [
    ['wrong digest', (f) => { f.adapter.input.artifact.sha256 = '9'.repeat(64); }, 'RELEASE_ARTIFACT_CHANGED'],
    ['already signed', (f) => {
      f.adapter.provider.inspectSignature = ({ artifact }) =>
        ({ state: 'signed', sha256: artifact.sha256, signerSha256: signer, verifier: 'fixture-verifier' });
    }, 'RELEASE_SIGNATURE_INVALID'],
    ['process failure', (f) => {
      f.adapter.spawnSync = () => ({ status: 7, signal: null, stderr: Buffer.from('sensitive-provider-diagnostic') });
    }, 'RELEASE_PROCESS_FAILED'],
    ['signature mismatch', (f) => {
      const inspect = f.adapter.provider.inspectSignature;
      f.adapter.provider.inspectSignature = (request) => {
        const value = inspect(request);
        return value.state === 'signed' ? { ...value, signerSha256: '8'.repeat(64) } : value;
      };
    }, 'RELEASE_SIGNATURE_INVALID'],
    ['tag moved during signing', (f) => {
      let calls = 0;
      f.adapter.provider.resolveIdentity = (identity) =>
        ++calls < 3 ? identity : { ...identity, tagObject: '8'.repeat(40) };
    }, 'RELEASE_IDENTITY_CHANGED'],
    ['credential read failure', (f) => {
      f.adapter.readSecret = () => { throw new Error('sensitive-provider-diagnostic'); };
    }, 'RELEASE_PROVIDER_FAILED'],
    ['invalid base64', (f) => { f.secret.fill(33); }, 'RELEASE_CREDENTIAL_INVALID']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await signingFixture(subtest);
      setup(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, code);
        assert.ok(!String(error.stack).includes('sensitive-provider-diagnostic'));
        return true;
      });
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
      await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
    });
  }
});

test('existing output is preserved without credential reads or double signing', async (t) => {
  const fixture = await signingFixture(t);
  await writeFile(fixture.adapter.input.outputPath, 'existing-owner-artifact');
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_OUTPUT_EXISTS' });
  assert.equal(await readFile(fixture.adapter.input.outputPath, 'utf8'), 'existing-owner-artifact');
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
});

async function signingFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-signing-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prerequisites = JSON.parse(await readFile(
    join(repoRoot, 'docs', 'release', 'release-prerequisites.json'), 'utf8'));
  prerequisites.signing = {
    approved: true, configurationFields: ['fixture'], fileTypes: ['fixture'],
    secretNames: ['FIXTURE_SIGNING_MATERIAL'], encoding: 'base64',
    materializationProcedure: 'fixture-only', cleanupProcedure: 'fixture-only',
    verificationCommand: 'fixture-verifier', primaryMechanism: 'fixture-primary',
    fallbackMechanism: 'fixture-fallback', fallbackTrigger: 'fixture-pre-sign-unavailable',
    references: ['offline-fixture-owner-contract']
  };
  for (const [path, content] of [
    ['docs/release/release-prerequisites.json', JSON.stringify(prerequisites)],
    ['docs/release/toolchain-evidence.json', JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false })],
    ['AppScope/app.json5', '{app:{vendor:"example"}}'],
    ['build-profile.json5', '{app:{signingConfigs:[]}}']
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const temporaryDirectory = join(root, 'temporary');
  await mkdir(temporaryDirectory);
  const unsigned = Buffer.from('synthetic-unsigned-artifact-not-a-real-HAP');
  const inputPath = join(root, 'input.hap');
  await writeFile(inputPath, unsigned);
  const secret = Buffer.from(Buffer.from('synthetic-material-not-a-keystore').toString('base64'));
  const effects = [];
  const adapter = {
    root,
    input: {
      schemaVersion: 1,
      identity: { releaseTag: 'fixture-v1', tagObject: 'a'.repeat(40),
        sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) },
      artifact: { path: inputPath, fileName: 'input.hap', role: 'hap',
        sha256: digest(unsigned), byteLength: unsigned.length },
      binding: { reference: 'offline-fixture-owner-contract', mechanism: 'fixture-primary',
        expectedSignerSha256: signer },
      temporaryDirectory, outputPath: join(root, 'result.hap'),
      credentials: [{ secretName: 'FIXTURE_SIGNING_MATERIAL', fileName: 'material.fixture',
        encoding: 'base64', maximumBytes: 1024 }],
      limits: { processTimeoutMs: 1000, maximumOutputBytes: 1024 }
    },
    platform: 'win32',
    protectDirectory() { effects.push('acl'); return { restricted: true, verified: true }; },
    readSecret(name) {
      assert.equal(name, 'FIXTURE_SIGNING_MATERIAL');
      effects.push('secret');
      return secret;
    },
    spawnSync(file, args, options) {
      effects.push('process');
      assert.equal(file, process.execPath);
      assert.equal(options.shell, false);
      assert.deepEqual(Object.keys(options.env), []);
      assert.equal(options.timeout, 1000);
      writeFileSync(args[0], signedBytes);
      return { status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    },
    provider: {
      resolveIdentity(identity) { effects.push('identity'); return identity; },
      checkAvailability() { return { available: true }; },
      inspectSignature({ artifact }) {
        return artifact.sha256 === digest(unsigned)
          ? { state: 'unsigned', sha256: artifact.sha256 }
          : { state: 'signed', sha256: artifact.sha256, signerSha256: signer, verifier: 'fixture-verifier' };
      },
      async signCommand({ outputPath, directory, credentialFiles, writePrivateFile }) {
        assert.equal(await readFile(credentialFiles.get('FIXTURE_SIGNING_MATERIAL'), 'utf8'),
          'synthetic-material-not-a-keystore');
        await writePrivateFile('signing-config.fixture', Buffer.from('synthetic-config'));
        return { file: process.execPath, args: [outputPath], cwd: directory, environment: [] };
      }
    }
  };
  return { root, adapter, effects, secret, temporaryDirectory };
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
