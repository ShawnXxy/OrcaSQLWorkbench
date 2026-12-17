import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { run as primary } from './materialize-signing.mjs';
import { run as fallback } from './run-fallback-signing.mjs';
import { releaseConfigurationReadiness } from './check-release-readiness.mjs';
import { inspectBoundedProcess, ReleaseOperationError, withCredentialFiles } from './release-credentials.mjs';
import { blockedReleasePrerequisites, makeApp } from '../test-fixtures/toolchain-test-fixtures.mjs';
import {
  assertUnsignedZipLayout, createSdkSigningAdapter, inspectSdkSignature,
  SDK_MISSING_TRIGGER, SDK_SIGNING_PROVIDER_ID
} from './sdk-signing-provider.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const enabled = { RELEASE_SIGNING_ENABLED: 'true' };
const signerToolSha256 = 'a434b6747e6c5d0b14e73837a46b39f4816ab25b42d1833d6f767bf867cf616d';
const appApplication = {
  bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0',
  versionCode: 1000001, product: 'default', buildMode: 'release'
};
const unsignedStdout = [
  '12-17 09:45:26.684  INFO - Start verify-app',
  '12-17 09:45:26.719  INFO - verify-app failed'
].join('\r\n') + '\r\n';
const unsignedStderr = [
  '12-17 09:45:26.711  WARN - Missing parameter: outproof',
  '12-17 09:45:26.717  ERROR - Verify Hap failed, signature not found.',
  '12-17 09:45:26.718  ERROR - verify: No Hap Signing Block before ZIP Central Directory',
  '12-17 09:45:26.718  ERROR - Write certificate chain error'
].join('\r\n') + '\r\n';
const corruptStderr = [
  '12-17 09:45:27.199  WARN - Missing parameter: outproof',
  '12-17 09:45:27.203  ERROR - Verify Hap failed, unsupported format hap.',
  '12-17 09:45:27.203  ERROR - verify: {errorcode:20001,message:',
  'ERROR: 11017004 Zip format failed',
  'Error Message: ZIP End of Central Directory not found',
  '}',
  '12-17 09:45:27.204  ERROR - Write certificate chain error'
].join('\r\n') + '\r\n';

test('pinned SDK inspection verifies APP metadata as well as its signature state', async (t) => {
  const fixture = await sdkFixture(t);
  const input = fixture.adapter.input;
  const bytes = makeApp();
  const path = join(fixture.root, 'input.app');
  await fs.writeFile(path, bytes);
  const artifact = { role: 'app', path, fileName: 'input.app', byteLength: bytes.length, sha256: digest(bytes) };
  const application = {
    bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0',
    versionCode: 1000001, product: 'default', buildMode: 'release'
  };
  const inspect = (expected = application) => inspectSdkSignature({
    artifact, application: expected, sdk: input.sdk, binding: input.binding,
    temporaryDirectory: fixture.temporaryDirectory, limits: input.limits, effects: fixture.adapter.sdkEffects
  });
  assert.equal((await inspect()).state, 'unsigned');
  fixture.forceSigned = true;
  const verified = await inspect();
  assert.equal(verified.state, 'signed');
  assert.equal(verified.profileSha256, input.binding.expectedProfileSha256);
  await assert.rejects(inspect({ ...application, versionCode: 1000002 }));
  fixture.falseSuccess = true;
  await assert.rejects(inspect());
});

test('APP command preparation accepts the canonical Profile distribution field before signing', async (t) => {
  const fixture = await sdkFixture(t);
  const command = await prepareAppCommand(fixture);
  assert.equal(command.file, fixture.adapter.input.sdk.javaPath);
  assert.equal(command.args.length, 1);
  assert.ok(command.args[0].startsWith('@'));
  assert.equal(fixture.events.filter((event) => event === 'profile-verify').length, 1);
  assert.equal(fixture.events.filter((event) => event === 'sign').length, 0);
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
});

test('APP command preparation inspects renamed private staging rather than the original release file name', async (t) => {
  const fixture = await sdkFixture(t);
  fixture.appFileName = 'OrcaSQL-0.1.0-unsigned.app';
  fixture.requestPermissions = [{ name: 'ohos.permission.FILE_ACCESS_PERSIST' }];
  fixture.profileAllowedAcls = ['ohos.permission.FILE_ACCESS_PERSIST'];
  const command = await prepareAppCommand(fixture);
  assert.equal(command.file, fixture.adapter.input.sdk.javaPath);
  assert.equal(fixture.adapter.input.artifact.fileName, 'OrcaSQL-0.1.0-unsigned.app');
  assert.equal(fixture.events.filter((event) => event === 'profile-verify').length, 1);
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
});

test('APP Profile missing the required marketplace ACL is rejected before signing', async (t) => {
  for (const [name, grants] of [
    ['missing ACL list', undefined],
    ['empty ACL list', []],
    ['string instead of ACL list', 'ohos.permission.FILE_ACCESS_PERSIST'],
    ['different permission', ['ohos.permission.INTERNET']],
    ['permission substring', ['ohos.permission.FILE_ACCESS_PERSIST_EXTRA']]
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      fixture.requestPermissions = [{ name: 'ohos.permission.FILE_ACCESS_PERSIST' }];
      fixture.profileAllowedAcls = grants;
      await assert.rejects(prepareAppCommand(fixture), { code: 'RELEASE_PROFILE_PERMISSION_MISSING' });
      assert.equal(fixture.events.filter((event) => event === 'profile-verify').length, 1);
      assert.equal(fixture.events.filter((event) => event === 'sign').length, 0);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('APP Profile accepts an ACL superset without requiring ordinary INTERNET permission in the Profile', async (t) => {
  for (const permissions of [
    ['ohos.permission.INTERNET'],
    ['ohos.permission.INTERNET', 'ohos.permission.FILE_ACCESS_PERSIST']
  ]) {
    await t.test(permissions.join(', '), async (subtest) => {
      const fixture = await sdkFixture(subtest);
      fixture.requestPermissions = permissions.map((name) => ({ name }));
      fixture.profileAllowedAcls = permissions.includes('ohos.permission.FILE_ACCESS_PERSIST')
        ? ['ohos.permission.FILE_ACCESS_PERSIST', 'ohos.permission.READ_IMAGEVIDEO'] : [];
      const command = await prepareAppCommand(fixture);
      assert.equal(command.file, fixture.adapter.input.sdk.javaPath);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('signed APP Profile permissions are checked again against the actual packaged declaration', async (t) => {
  const fixture = await sdkFixture(t);
  const input = fixture.adapter.input;
  const bytes = makeApp({ requestPermissions: [{ name: 'ohos.permission.FILE_ACCESS_PERSIST' }] });
  const path = join(fixture.root, 'input.app');
  await fs.writeFile(path, bytes);
  fixture.forceSigned = true;
  fixture.profileAllowedAcls = [];
  const inspect = () => inspectSdkSignature({
    artifact: { role: 'app', path, fileName: 'input.app', byteLength: bytes.length, sha256: digest(bytes) },
    application: appApplication, sdk: input.sdk, binding: input.binding,
    temporaryDirectory: fixture.temporaryDirectory, limits: input.limits, effects: fixture.adapter.sdkEffects
  });
  await assert.rejects(inspect(), { code: 'RELEASE_PROFILE_PERMISSION_MISSING' });
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
  fixture.profileAllowedAcls = ['ohos.permission.FILE_ACCESS_PERSIST'];
  assert.equal((await inspect()).state, 'signed');
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
});

test('APP Profile distribution checks reject missing canonical fields and non-AppGallery channels before signing', async (t) => {
  for (const [name, change] of [
    ['legacy-only field', (fixture) => { fixture.profileDistributionField = 'distribution-type'; }],
    ['missing field', (fixture) => { fixture.profileDistributionField = 'unknown-channel'; }],
    ['enterprise channel', (fixture) => { fixture.profileDistributionType = 'enterprise'; }],
    ['non-string channel', (fixture) => { fixture.profileDistributionType = 1; }],
    ['misleading legacy field', (fixture) => {
      fixture.profileDistributionType = 'enterprise';
      fixture.legacyDistributionType = 'app_gallery';
    }]
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      change(fixture);
      await assert.rejects(prepareAppCommand(fixture), { code: 'RELEASE_SIGNATURE_INVALID' });
      assert.equal(fixture.events.filter((event) => event === 'profile-verify').length, 1);
      assert.equal(fixture.events.filter((event) => event === 'sign').length, 0);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('APP signature verification rejects a validly signed Profile for another bundle', async (t) => {
  const fixture = await sdkFixture(t);
  const input = fixture.adapter.input;
  const bytes = makeApp();
  const path = join(fixture.root, 'input.app');
  await fs.writeFile(path, bytes);
  fixture.forceSigned = true;
  fixture.profileBundle = 'dev.example.other';
  await assert.rejects(inspectSdkSignature({
    artifact: { role: 'app', path, fileName: 'input.app', byteLength: bytes.length, sha256: digest(bytes) },
    application: { bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0',
      versionCode: 1000001, product: 'default', buildMode: 'release' },
    sdk: input.sdk, binding: input.binding, temporaryDirectory: fixture.temporaryDirectory,
    limits: input.limits, effects: fixture.adapter.sdkEffects
  }), { code: 'RELEASE_SIGNATURE_INVALID' });
});

test('default SDK composition is lazy and cannot inspect input or secrets before the operation guard', async () => {
  const adapter = new Proxy({}, { get() { assert.fail('disabled SDK construction'); } });
  await assert.rejects(primary({ root: 'nonexistent', environment: {} }, adapter), /must equal/);
  await assert.rejects(fallback({ root: 'nonexistent', environment: {} }, adapter), /must equal/);
});

test('SDK composition preserves the admitted root checkpoint without executing or weakening it', async (t) => {
  const fixture = await sdkFixture(t);
  let checks = 0;
  const verifyRoot = async () => { checks++; };
  Object.defineProperty(fixture.adapter, 'verifyRoot', { value: verifyRoot });
  const operations = createSdkSigningAdapter(fixture.adapter);
  assert.deepEqual(Object.getOwnPropertyDescriptor(operations, 'verifyRoot'), {
    value: verifyRoot, enumerable: false, writable: false, configurable: false
  });
  assert.equal(checks, 0);
  await operations.verifyRoot();
  assert.equal(checks, 1);
  assert.deepEqual(fixture.events, []);
  assert.deepEqual(fixture.secretReads, []);
});

test('SDK fingerprint subprocess receives the explicitly selected Git executable', async (t) => {
  const fixture = await sdkFixture(t);
  const original = fixture.adapter.sdkEffects.spawnSync;
  let fingerprintCalls = 0;
  fixture.adapter.sdkEffects.spawnSync = (file, args, options) => {
    if (file === process.execPath) {
      fingerprintCalls++;
      assert.equal(args.at(-1), fixture.adapter.input.gitPath);
      assert.equal(options.env.PATH, dirname(fixture.adapter.input.gitPath));
    }
    return original(file, args, options);
  };
  const adapter = createSdkSigningAdapter(fixture.adapter);
  assert.deepEqual(await adapter.provider.resolveIdentity(fixture.adapter.input.identity),
    fixture.adapter.input.identity);
  assert.equal(fingerprintCalls, 1);
  assert.equal(fixture.secretReads.length, 0);
});

test('default SDK binding drives actual command builders, identity resolution, result parsing and cleanup with low-level offline effects', async (t) => {
  const fixture = await sdkFixture(t);
  assert.equal(fixture.adapter.provider, undefined);
  const result = await primary({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(result.status, 'signed');
  assert.equal(result.artifact.sha256, digest(fixture.signedBytes));
  assert.equal(result.signature.signerSha256, fixture.adapter.input.binding.expectedSignerSha256);
  assert.equal(result.signature.verifier, 'harmonyos-hap-sign-tool-26.0.0.105');
  assert.equal(fixture.events.filter((event) => event === 'sign').length, 1);
  assert.equal(fixture.events.filter((event) => event === 'verify').length, 2);
  assert.equal(fixture.events.filter((event) => event === 'fingerprint').length, 1);
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
  assert.equal(fixture.secretReads.length, 5);
  assert.ok(fixture.secretReads.every((name) => Object.values(fixture.credentialNames).includes(name)));
});

test('actual default SDK primary and fallback reject oversized input before SDK inspection, secrets or processes', async (t) => {
  for (const lane of ['primary', 'fallback']) {
    for (const declared of [false, true]) {
      await t.test(`${lane} ${declared ? 'declared' : 'observed'}`, async (subtest) => {
        const fixture = await sdkFixture(subtest);
        if (lane === 'fallback') configureSdkFallback(fixture);
        if (declared) fixture.adapter.input.artifact.byteLength = 536_870_913;
        let opens = 0;
        fixture.adapter.sdkEffects.fs = {
          ...fs,
          async lstat(path, options) {
            const metadata = await fs.lstat(path, options);
            if (path === fixture.adapter.input.artifact.path) metadata.size = 536_870_913n;
            return metadata;
          },
          open() { opens++; throw new Error('oversized SDK input must not be opened'); },
          copyFile() { assert.fail('oversized SDK input must not be copied'); }
        };
        assert.equal(fixture.adapter.provider, undefined);
        await assert.rejects((lane === 'primary' ? primary : fallback)(
          { root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
        assert.equal(opens, 0);
        assert.deepEqual(fixture.secretReads, []);
        assert.deepEqual(fixture.events, []);
        assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
      });
    }
  }
});

test('default SDK fallback rejects oversized signer output before invoking signed-output verification', async (t) => {
  const fixture = await sdkFixture(t);
  configureSdkFallback(fixture);
  let signedReads = 0;
  fixture.adapter.sdkEffects.fs = {
    ...fs,
    async lstat(path, options) {
      const metadata = await fs.lstat(path, options);
      if (basename(path) === 'signed.hap') metadata.size = 536_870_913n;
      return metadata;
    },
    open(path, ...args) {
      if (basename(path) === 'signed.hap') {
        signedReads++;
        throw new Error('oversized SDK output must not be opened');
      }
      return fs.open(path, ...args);
    }
  };
  await assert.rejects(fallback({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
  assert.equal(fixture.events.filter((value) => value === 'sign').length, 1);
  assert.equal(fixture.events.filter((value) => value === 'verify').length, 1);
  assert.equal(signedReads, 0);
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
  await assert.rejects(fs.readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
});

test('missing primary SDK emits a concrete observation and an alternative SDK fallback rechecks it before one signing attempt', async (t) => {
  const first = await sdkFixture(t);
  await fs.unlink(first.adapter.input.sdk.javaPath);
  const previous = await primary({ root: first.root, environment: enabled }, first.adapter);
  assert.equal(previous.status, 'not-started');
  assert.equal(previous.signingAttempted, false);
  assert.equal(previous.trigger, SDK_MISSING_TRIGGER);
  assert.deepEqual(previous.observation, { kind: 'missing-file', path: first.adapter.input.sdk.javaPath });
  assert.deepEqual(first.secretReads, []);
  const next = await sdkFixture(t);
  next.adapter.input.binding.mechanism = 'fixture-fallback';
  next.adapter.input.binding.primaryToolPath = first.adapter.input.sdk.javaPath;
  next.adapter.input.primaryOutcome = previous;
  assert.equal((await fallback({ root: next.root, environment: enabled }, next.adapter)).status, 'signed');
  assert.equal(next.events.filter((event) => event === 'sign').length, 1);
  await fs.writeFile(first.adapter.input.sdk.javaPath, 'restored-primary-tool');
  await assert.rejects(fallback({ root: next.root, environment: enabled }, next.adapter),
    { code: 'RELEASE_FALLBACK_REFUSED' });
  assert.equal(next.events.filter((event) => event === 'sign').length, 1);
});

test('default SDK fallback rejects fallback-only approval before any credential or provider effects', async (t) => {
  const fixture = await sdkFixture(t);
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
  const document = JSON.parse(await fs.readFile(path, 'utf8'));
  const blocked = blockedReleasePrerequisites().signing;
  document.signing = {
    ...blocked, approved: true, fallbackMechanism: 'fixture-fallback',
    fallbackTrigger: SDK_MISSING_TRIGGER, references: ['offline-fixture-owner-contract']
  };
  await fs.writeFile(path, JSON.stringify(document));
  const readiness = await releaseConfigurationReadiness(fixture.root);
  assert.deepEqual(readiness.violations, []);
  assert.equal(readiness.capabilities.fallbackReady, true);
  assert.equal(readiness.capabilities.signingReady, false);
  configureSdkFallback(fixture);
  fixture.adapter.sdkEffects.fs = {
    ...fs,
    lstat(...args) {
      fixture.events.push('provider-file-inspection');
      return fs.lstat(...args);
    }
  };
  assert.equal(fixture.adapter.provider, undefined, 'exercise default SDK composition, not an injected provider');
  await assert.rejects(fallback({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_CONTRACT_INVALID' });
  assert.deepEqual(fixture.events, []);
  assert.deepEqual(fixture.secretReads, []);
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
});

test('default SDK fallback blocks missing or unapproved credential mappings before effects', async (t) => {
  for (const [name, change] of [
    ['no descriptors', (f) => { f.adapter.input.credentials = []; }],
    ['missing profile descriptor', (f) => {
      f.adapter.input.credentials = f.adapter.input.credentials.filter(
        (file) => file.secretName !== f.credentialNames.profile);
    }],
    ['missing SDK mapping', (f) => { delete f.adapter.input.sdk.credentialNames.keyPassword; }],
    ['duplicate SDK mapping', (f) => {
      f.adapter.input.sdk.credentialNames.keyPassword = f.credentialNames.storePassword;
    }],
    ['unapproved mapped secret', async (f) => {
      const path = join(f.root, 'release', 'config', 'release-prerequisites.json');
      const document = JSON.parse(await fs.readFile(path, 'utf8'));
      document.signing.secretNames = document.signing.secretNames.filter((value) => value !== f.credentialNames.profile);
      await fs.writeFile(path, JSON.stringify(document));
    }],
    ['invalid descriptor', (f) => { f.adapter.input.credentials[0].fileName = '..\\outside'; }]
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      configureSdkFallback(fixture);
      await change(fixture);
      const readiness = await releaseConfigurationReadiness(fixture.root);
      assert.equal(readiness.capabilities.fallbackReady, true);
      assert.equal(readiness.capabilities.signingReady, true);
      assert.deepEqual(readiness.violations, []);
      fixture.adapter.sdkEffects.fs = {
        ...fs,
        lstat(...args) {
          fixture.events.push('provider-file-inspection');
          return fs.lstat(...args);
        }
      };
      await assert.rejects(fallback({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_CREDENTIAL_INVALID' });
      assert.deepEqual(fixture.events, []);
      assert.deepEqual(fixture.secretReads, []);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('combined signing approval does not bypass SDK fallback confirmation or source identity', async (t) => {
  for (const outcome of ['primary restored', 'source changed', 'confirmed']) {
    await t.test(outcome, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      const missingPrimary = configureSdkFallback(fixture);
      if (outcome === 'primary restored') await fs.writeFile(missingPrimary, 'synthetic-restored-tool');
      if (outcome === 'source changed') fixture.tagObject = '9'.repeat(40);
      let confirmations = 0;
      fixture.adapter.sdkEffects.fs = {
        ...fs,
        lstat(path, options) {
          if (path === missingPrimary) confirmations++;
          return fs.lstat(path, options);
        }
      };
      if (outcome === 'confirmed') {
        const result = await fallback({ root: fixture.root, environment: enabled }, fixture.adapter);
        assert.equal(result.status, 'signed');
        assert.equal(result.mechanism, 'fixture-fallback');
        assert.equal(result.artifact.sha256, digest(fixture.signedBytes));
        assert.equal(fixture.events.filter((value) => value === 'sign').length, 1);
        assert.equal(fixture.events.filter((value) => value === 'verify').length, 2);
        assert.equal(fixture.secretReads.length, 5);
      } else {
        await assert.rejects(fallback({ root: fixture.root, environment: enabled }, fixture.adapter),
          { code: outcome === 'primary restored' ? 'RELEASE_FALLBACK_REFUSED' : 'RELEASE_IDENTITY_CHANGED' });
        assert.deepEqual(fixture.secretReads, []);
        assert.ok(!fixture.events.includes('sign'));
      }
      assert.equal(confirmations, 1);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('default SDK rejects unsupported identities, access errors, Java versions and unrelated fallback conditions', async (t) => {
  for (const [name, change, code] of [
    ['unverified jar', (f) => { f.adapter.input.sdk.signToolSha256 = '9'.repeat(64); }, 'RELEASE_SDK_UNSUPPORTED'],
    ['tool hash changed', (f) => {
      f.adapter.sdkEffects.hashTool = async (_path, expected) => ({ ...expected, sha256: '9'.repeat(64) });
    }, 'RELEASE_SDK_UNSUPPORTED'],
    ['wrong Java', (f) => { f.javaVersion = 'openjdk 21.0.8 2025-07-15'; }, 'RELEASE_SDK_UNSUPPORTED'],
    ['access error', (f) => {
      f.adapter.sdkEffects.fs = { ...fs, lstat: async (path, options) => {
        if (path === f.adapter.input.sdk.javaPath) throw Object.assign(new Error('private-path'), { code: 'EACCES' });
        return fs.lstat(path, options);
      } };
    }, 'RELEASE_SDK_UNSUPPORTED'],
    ['tag moved', (f) => { f.tagObject = '9'.repeat(40); }, 'RELEASE_IDENTITY_CHANGED'],
    ['invalid Git output', (f) => { f.tagObject = 'not-an-immutable-object'; }, 'RELEASE_IDENTITY_INVALID'],
    ['tool verification failed', (f) => { f.verifierFailure = true; }, 'RELEASE_SIGNATURE_INVALID']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      change(fixture);
      await assert.rejects(primary({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.deepEqual(fixture.secretReads, []);
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
  const fixture = await sdkFixture(t);
  const operations = createSdkSigningAdapter(fixture.adapter);
  await assert.rejects(operations.provider.confirmFallbackTrigger({
    previous: { observation: { kind: 'missing-file', path: join(fixture.root, 'missing') } },
    approvedTrigger: 'process-timeout'
  }), { code: 'RELEASE_FALLBACK_REFUSED' });
});

test('SDK provider boundaries sanitize exported errors and do not evaluate error-code accessors', async (t) => {
  for (const kind of ['known code', 'unknown code', 'throwing code accessor']) {
    await t.test(kind, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      const marker = 'synthetic-private-sdk-error';
      let getterCalls = 0;
      const failure = new ReleaseOperationError(kind === 'known code' ? 'RELEASE_PROCESS_TIMEOUT' : marker, marker);
      failure.cause = { credential: marker };
      failure.details = marker;
      if (kind === 'throwing code accessor') {
        Object.defineProperty(failure, 'code', {
          get() { getterCalls++; throw new ReleaseOperationError('RELEASE_SIGNATURE_INVALID', marker); }
        });
      }
      fixture.adapter.sdkEffects.fs = {
        ...fs,
        lstat(path, options) {
          if (path === fixture.adapter.input.sdk.javaPath) throw failure;
          return fs.lstat(path, options);
        }
      };
      await assert.rejects(primary({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, kind === 'known code' ? 'RELEASE_PROCESS_TIMEOUT' : 'RELEASE_SDK_UNSUPPORTED');
        assert.equal(error.message, kind === 'known code' ? 'Signing process exceeded its time bound'
          : 'Configured SDK tools do not match the supported signing contract');
        assert.equal(error.cause, undefined);
        assert.equal(Object.hasOwn(error, 'details'), false);
        assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-sdk-error/);
        return true;
      });
      assert.equal(getterCalls, 0);
      assert.deepEqual(fixture.secretReads, []);
    });
  }
});

test('SDK certificate-provider errors remain redacted while retaining signature failure and cleanup', async (t) => {
  const fixture = await sdkFixture(t);
  fixture.forceSigned = true;
  fixture.adapter.sdkEffects.parseCertificate = () => {
    const error = new ReleaseOperationError('RELEASE_SIGNATURE_INVALID', 'synthetic-private-certificate-error');
    error.stack = 'synthetic-private-certificate-stack';
    error.cause = { certificateMaterial: 'synthetic-private-certificate-cause' };
    throw error;
  };
  await assert.rejects(inspectSdkSignature({
    artifact: fixture.adapter.input.artifact, sdk: fixture.adapter.input.sdk,
    binding: fixture.adapter.input.binding, temporaryDirectory: fixture.temporaryDirectory,
    limits: fixture.adapter.input.limits, effects: fixture.adapter.sdkEffects
  }), (error) => {
    assert.equal(error.code, 'RELEASE_SIGNATURE_INVALID');
    assert.equal(error.message, 'Signature verification did not match the artifact and approved signer');
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-certificate-/);
    return true;
  });
  assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
});

test('SDK signature classification rejects generic failures, damaged signing-block gaps and success without verified outputs', async (t) => {
  for (const [name, change, code] of [
    ['malformed failure', (f) => { f.verifierFailure = true; }, 'RELEASE_SIGNATURE_INVALID'],
    ['unexplained signing bytes', async (f) => {
      const bytes = zipFixture({ gap: 48 });
      await fs.writeFile(f.adapter.input.artifact.path, bytes);
      Object.assign(f.adapter.input.artifact, { sha256: digest(bytes), byteLength: bytes.length });
    }, 'RELEASE_UNSIGNED_LAYOUT_INVALID'],
    ['partial outputs on failure', (f) => { f.partialOutput = true; }, 'RELEASE_OUTPUT_EXISTS'],
    ['false successful exit', (f) => { f.falseSuccess = true; }, 'RELEASE_SIGNING_FAILED'],
    ['invalid certificate', (f) => {
      f.forceSigned = true;
      delete f.adapter.sdkEffects.parseCertificate;
    }, 'RELEASE_SIGNATURE_INVALID'],
    ['wrong signer', (f) => { f.forceSigned = true; f.adapter.input.binding.expectedSignerSha256 = '9'.repeat(64); },
      'RELEASE_SIGNATURE_INVALID'],
    ['wrong profile', (f) => { f.forceSigned = true; f.adapter.input.binding.expectedProfileSha256 = '9'.repeat(64); },
      'RELEASE_SIGNATURE_INVALID'],
    ['expired signer', (f) => { f.forceSigned = true; f.adapter.sdkEffects.now = () => Date.UTC(2040, 0, 1); },
      'RELEASE_SIGNATURE_INVALID'],
    ['CA is not signer', (f) => {
      f.forceSigned = true;
      const parse = f.adapter.sdkEffects.parseCertificate;
      f.adapter.sdkEffects.parseCertificate = (pem) => ({ ...parse(pem), ca: true });
    }, 'RELEASE_SIGNATURE_INVALID']
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await sdkFixture(subtest);
      await change(fixture);
      await assert.rejects(inspectSdkSignature({
        artifact: fixture.adapter.input.artifact, sdk: fixture.adapter.input.sdk,
        binding: fixture.adapter.input.binding, temporaryDirectory: fixture.temporaryDirectory,
        limits: fixture.adapter.input.limits, effects: fixture.adapter.sdkEffects
      }), { code });
      assert.deepEqual(await fs.readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('unsigned layout accepts bounded store/deflate envelopes and both standard descriptor layouts', async (t) => {
  const root = await temporaryRoot(t);
  for (const options of [{}, { deflate: true }, { descriptor: true }, { descriptor: 'without-signature' }]) {
    const path = join(root, 'unsigned.hap');
    await fs.writeFile(path, zipFixture(options));
    await assertUnsignedZipLayout(path);
  }
});

test('unsigned layout refuses corrupt ZIP records, overlapping extents and ambiguous appended signing bytes', async (t) => {
  const root = await temporaryRoot(t);
  for (const mutate of [
    (bytes) => bytes.subarray(0, 18),
    (bytes) => { bytes.writeUInt32LE(0, bytes.length - 22); return bytes; },
    (bytes) => { bytes.writeUInt16LE(1, bytes.length - 18); return bytes; },
    (bytes) => { bytes.writeUInt32LE(0xffffffff, bytes.length - 6); return bytes; },
    (bytes) => { bytes.writeUInt32LE(0, bytes.readUInt32LE(bytes.length - 6)); return bytes; },
    (bytes) => { bytes.writeUInt16LE(1, bytes.readUInt32LE(bytes.length - 6) + 8); return bytes; },
    (bytes) => { bytes.writeUInt16LE(99, 8); return bytes; },
    (bytes) => { bytes.writeUInt32LE(10, 18); return bytes; },
    () => zipFixture({ gap: 16 })
  ]) {
    const path = join(root, 'invalid.hap');
    await fs.writeFile(path, mutate(zipFixture()));
    await assert.rejects(assertUnsignedZipLayout(path), { code: 'RELEASE_UNSIGNED_LAYOUT_INVALID' });
  }
});

test('bounded output inspection returns only parsed results and wipes raw buffers on parsing failures', () => {
  const stdout = Buffer.from('private-diagnostic');
  const stderr = Buffer.from('private-error');
  assert.throws(() => inspectBoundedProcess({
    file: process.execPath, args: [], cwd: process.cwd(), environment: []
  }, { processTimeoutMs: 1000, maximumOutputBytes: 1024 }, () => {
    throw new Error('private-diagnostic');
  }, () => ({ status: 0, signal: null, stdout, stderr })), (error) => {
    assert.equal(error.code, 'RELEASE_PROCESS_FAILED');
    assert.ok(!String(error.stack).includes('private-diagnostic'));
    return true;
  });
  assert.deepEqual(stdout, Buffer.alloc(stdout.length));
  assert.deepEqual(stderr, Buffer.alloc(stderr.length));
});

async function sdkFixture(t) {
  const root = await temporaryRoot(t);
  const prerequisites = blockedReleasePrerequisites();
  const credentialNames = {
    storeFile: 'FIXTURE_STORE', storePassword: 'FIXTURE_STORE_PASSWORD', keyPassword: 'FIXTURE_KEY_PASSWORD',
    certpath: 'FIXTURE_CERTIFICATE', profile: 'FIXTURE_PROFILE'
  };
  prerequisites.signing = {
    approved: true, configurationFields: ['fixture'], fileTypes: ['fixture'],
    secretNames: Object.values(credentialNames), encoding: 'per-file',
    materializationProcedure: 'fixture-only', cleanupProcedure: 'fixture-only',
    verificationCommand: 'fixture-verifier', primaryMechanism: 'fixture-primary',
    fallbackMechanism: 'fixture-fallback', fallbackTrigger: SDK_MISSING_TRIGGER,
    references: ['offline-fixture-owner-contract']
  };
  for (const [path, content] of [
    ['release/config/release-prerequisites.json', JSON.stringify(prerequisites)],
    ['release/config/toolchain-evidence.json', '{"schemaVersion":1,"hostedConfigurationReady":false}'],
    ['AppScope/app.json5', '{app:{vendor:"example"}}'],
    ['build-profile.json5', '{app:{signingConfigs:[]}}']
  ]) {
    await fs.mkdir(dirname(join(root, path)), { recursive: true });
    await fs.writeFile(join(root, path), content);
  }
  const unsigned = zipFixture();
  const signedBytes = Buffer.from('synthetic-signed-output-no-real-signature');
  const fakeCertificate = Buffer.from('synthetic-DER-identity-not-a-real-certificate');
  const profile = Buffer.from('synthetic-profile-not-a-provisioning-profile');
  const java = Buffer.from('synthetic-Java-executable-never-executed');
  const signer = Buffer.from('synthetic-JAR-never-executed');
  const temporaryDirectory = join(root, 'temporary');
  await fs.mkdir(temporaryDirectory);
  const javaPath = join(root, process.platform === 'win32' ? 'java.exe' : 'java');
  const signToolPath = join(root, 'hap-sign-tool.jar');
  const artifactPath = join(root, 'input.hap');
  await fs.writeFile(javaPath, java);
  await fs.writeFile(signToolPath, signer);
  await fs.writeFile(artifactPath, unsigned);
  const identity = { releaseTag: 'fixture-v1', tagObject: 'a'.repeat(40),
    sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  const secretReads = [];
  const values = {};
  for (const name of Object.values(credentialNames)) values[name] =
    name.endsWith('PASSWORD') ? 'fixture @ # & | $ ; * "quoted" \\slash' :
      Buffer.from(name === 'FIXTURE_PROFILE' ? profile : 'synthetic-credential').toString('base64');
  const fixture = {
    root, temporaryDirectory, credentialNames, secretReads, signedBytes, events: [],
    javaVersion: 'openjdk 25.0.2 2026-01-20', tagObject: identity.tagObject
  };
  const adapter = {
    root,
    environment: new Proxy(values, {
      get(target, name) {
        if (Object.values(credentialNames).includes(name)) secretReads.push(name);
        return target[name];
      },
      ownKeys() { assert.fail('must never enumerate credential environment'); }
    }),
    input: {
      schemaVersion: 1, identity, gitPath: join(root, process.platform === 'win32' ? 'git.exe' : 'git'),
      artifact: { role: 'hap', path: artifactPath, fileName: 'input.hap',
        byteLength: unsigned.length, sha256: digest(unsigned) },
      binding: { providerId: SDK_SIGNING_PROVIDER_ID, reference: 'offline-fixture-owner-contract',
        mechanism: 'fixture-primary', expectedSignerSha256: digest(fakeCertificate), expectedProfileSha256: digest(profile) },
      sdk: { toolchainVersion: '26.0.0.105', apiLevel: 26, compatibleVersion: 24, keyAlias: 'fixture-key',
        javaPath, javaByteLength: java.length, javaSha256: digest(java),
        signToolPath, signToolByteLength: signer.length, signToolSha256: signerToolSha256, credentialNames },
      temporaryDirectory, outputPath: join(root, 'output.hap'),
      credentials: Object.values(credentialNames).map((name) => ({
        secretName: name, fileName: `${name}.fixture`, encoding: name.endsWith('PASSWORD') ? 'utf8' : 'base64',
        maximumBytes: 1024
      })),
      limits: { processTimeoutMs: 1000, maximumOutputBytes: 16384 }
    },
    sdkEffects: {
      platform: 'win32', protectDirectory: () => ({ restricted: true, verified: true }),
      hashTool: async (_path, expected) => ({ ...expected }),
      now: () => Date.UTC(2026, 8, 20),
      parseCertificate: () => ({ ca: false, raw: fakeCertificate,
        validFrom: '2025-01-01T00:00:00Z', validTo: '2030-01-01T00:00:00Z' }),
      spawnSync(file, args, options) {
        assert.equal(options.shell, false);
        assert.ok(!JSON.stringify(args).includes('fixture @ #'));
        const output = (text, status = 0, stderr = '') =>
          ({ status, signal: null, stdout: Buffer.from(text), stderr: Buffer.from(stderr) });
        if (file === adapter.input.gitPath) {
          fixture.events.push('git');
          return output(args[args.length - 1].endsWith('^{tag}') ? fixture.tagObject : identity.sourceCommit);
        }
        if (file === process.execPath) {
          fixture.events.push('fingerprint');
          return output(identity.sourceFingerprint);
        }
        if (args[0] === '--version') return output(fixture.javaVersion);
        if (args[0].startsWith('@')) {
          fixture.events.push('sign');
          const argumentsFile = readFileSync(args[0].slice(1), 'utf8');
          const decoded = argumentsFile.trim().split('\n').map((line) => JSON.parse(line));
          assert.equal(decoded[0], '--disable-@files');
          assert.equal(decoded[decoded.indexOf('-keyPwd') + 1], values.FIXTURE_KEY_PASSWORD);
          writeFileSync(decoded[decoded.indexOf('-outFile') + 1], signedBytes);
          return output('fixture signing success');
        }
        if (args[2] === 'verify-profile') {
          fixture.events.push('profile-verify');
          writeFileSync(args[args.indexOf('-outFile') + 1], JSON.stringify({
            verifiedPassed: true, message: 'OK', content: {
              type: 'release',
              [fixture.profileDistributionField ?? 'app-distribution-type']:
                fixture.profileDistributionType ?? 'app_gallery',
              ...(fixture.legacyDistributionType === undefined ? {} :
                { 'distribution-type': fixture.legacyDistributionType }),
              acls: fixture.profileAllowedAcls === undefined ? {} :
                { 'allowed-acls': fixture.profileAllowedAcls },
              validity: { 'not-before': 1700000000, 'not-after': 2100000000 },
              'bundle-info': {
                'bundle-name': fixture.profileBundle ?? 'dev.orcas.orcasql',
                'distribution-certificate': '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n'
              }
            }
          }));
          return output('fixture Profile verification');
        }
        assert.equal(args[2], 'verify-app');
        fixture.events.push('verify');
        const path = args[args.indexOf('-inFile') + 1];
        const certificatePath = args[args.indexOf('-outCertChain') + 1];
        const profilePath = args[args.indexOf('-outProfile') + 1];
        if (fixture.falseSuccess) return output('');
        if (fixture.verifierFailure) return output(unsignedStdout, 1, corruptStderr);
        if (fixture.partialOutput) writeFileSync(certificatePath, 'partial');
        if (!fixture.forceSigned && !readFileSync(path).equals(signedBytes)) {
          return output(unsignedStdout, 1, unsignedStderr);
        }
        writeFileSync(certificatePath, 'CN=Offline fixture\n-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n');
        writeFileSync(profilePath, profile);
        return output('fixture successful verification');
      }
    }
  };
  fixture.adapter = adapter;
  return fixture;
}

async function prepareAppCommand(fixture) {
  const { input, sdkEffects } = fixture.adapter;
  const bytes = makeApp({ requestPermissions: fixture.requestPermissions });
  const fileName = fixture.appFileName ?? 'input.app';
  const path = join(fixture.root, fileName);
  await fs.writeFile(path, bytes);
  input.artifact = { role: 'app', path, fileName,
    byteLength: bytes.length, sha256: digest(bytes) };
  const adapter = createSdkSigningAdapter(fixture.adapter);
  return withCredentialFiles({
    temporaryDirectory: fixture.temporaryDirectory,
    files: input.credentials,
    approvedNames: Object.values(fixture.credentialNames),
    readSecret: adapter.readSecret,
    platform: sdkEffects.platform,
    protectDirectory: sdkEffects.protectDirectory
  }, async (staging) => {
    const inputPath = await staging.writePrivateFile('OrcaSQL-0.1.0.temp.app', bytes);
    return adapter.provider.signCommand({
      ...staging, inputPath, outputPath: join(staging.directory, 'OrcaSQL-0.1.0.app'), application: appApplication
    });
  });
}

function configureSdkFallback(fixture) {
  const { input } = fixture.adapter;
  const missingPrimary = join(fixture.root, 'missing-primary-java.exe');
  input.binding.mechanism = 'fixture-fallback';
  input.binding.primaryToolPath = missingPrimary;
  input.primaryOutcome = {
    status: 'not-started', signingAttempted: false, trigger: SDK_MISSING_TRIGGER,
    mechanism: 'fixture-primary', identity: { ...input.identity },
    artifactSha256: input.artifact.sha256, observation: { kind: 'missing-file', path: missingPrimary }
  };
  return missingPrimary;
}

function zipFixture({ deflate = false, descriptor = false, gap = 0 } = {}) {
  const name = Buffer.from('module.json');
  const content = Buffer.from('{"synthetic":true,"notInstallable":true}');
  const data = deflate ? deflateRawSync(content) : content;
  let crc = 0xffffffff;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(descriptor ? 8 : 0, 6);
  local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(descriptor ? 0 : crc, 14);
  local.writeUInt32LE(descriptor ? 0 : data.length, 18);
  local.writeUInt32LE(descriptor ? 0 : content.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  const trailer = Buffer.alloc(descriptor ? descriptor === 'without-signature' ? 12 : 16 : 0);
  if (descriptor) {
    const prefix = trailer.length === 16 ? 4 : 0;
    if (prefix) trailer.writeUInt32LE(0x08074b50, 0);
    trailer.writeUInt32LE(crc, prefix);
    trailer.writeUInt32LE(data.length, prefix + 4);
    trailer.writeUInt32LE(content.length, prefix + 8);
  }
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(descriptor ? 8 : 0, 8);
  central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  name.copy(central, 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + data.length + trailer.length + gap, 16);
  return Buffer.concat([local, data, trailer, Buffer.alloc(gap), central, end]);
}

async function temporaryRoot(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-sdk-provider-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
