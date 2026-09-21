import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from './materialize-signing.mjs';
import { ReleaseOperationError } from './release-credentials.mjs';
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
