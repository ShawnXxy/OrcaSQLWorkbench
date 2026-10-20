import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './run-fallback-signing.mjs';
import { blockedReleasePrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const enabled = { RELEASE_SIGNING_ENABLED: 'true' };

test('fallback exact flag and its independent approval reject before adapter access', async (t) => {
  const fixture = await fallbackFixture(t);
  const adapter = new Proxy({}, { get() { assert.fail('disabled adapter access'); } });
  for (const value of [undefined, false, true, 'false', 'TRUE', ' true', 'true ', 1, null]) {
    await assert.rejects(run({
      root: fixture.root, environment: { RELEASE_SIGNING_ENABLED: value, RELEASE_AGC_ENABLED: 'true' }
    }, adapter), /must equal the exact string "true"/);
  }
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.signing.approved = false;
  await writeFile(path, JSON.stringify(prerequisites));
  await assert.rejects(run({ root: fixture.root, environment: enabled }, adapter),
    /fallbackReady is required/);
});

test('fallback rejects post-admission linked approval records before confirmation or staging', async (t) => {
  for (const kind of ['leaf-link', 'ancestor-link', 'hard-link']) {
    await t.test(kind, async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-fallback-approval-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const record = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
      fixture.adapter.provider.resolveIdentity = () => assert.fail('linked approval must not start provider work');
      fixture.adapter.protectDirectory = () => assert.fail('linked approval must not start credential staging');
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
      assert.equal(fixture.confirmations(), 0);
      assert.equal(fixture.processes(), 0);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('fallback-only approval permits one synthetic fallback without activating primary signing', async (t) => {
  const fixture = await fallbackFixture(t);
  const result = await run({ root: fixture.root, environment: enabled }, async () => fixture.adapter);
  assert.equal(result.status, 'signed');
  assert.equal(result.mechanism, 'fixture-fallback');
  assert.equal(result.artifact.sha256, fixture.signedDigest);
  assert.equal(fixture.processes(), 1);
  assert.equal(fixture.confirmations(), 1);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
  const { run: primary } = await import('./materialize-signing.mjs');
  await assert.rejects(primary({ root: fixture.root, environment: enabled },
    () => assert.fail('primary must remain blocked')), /signingReady is required/);
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_OUTPUT_EXISTS' });
  assert.equal(fixture.processes(), 1);
});

test('fallback rejects oversized signing input before confirmation, reads, staging or execution', async (t) => {
  const fixture = await fallbackFixture(t);
  const fs = await import('node:fs/promises');
  const oversized = 512 * 1024 * 1024 + 1;
  fixture.adapter.input.artifact.byteLength = oversized;
  let opens = 0;
  fixture.adapter.fs = {
    ...fs,
    async lstat(path, options) {
      const metadata = await fs.lstat(path, options);
      if (path === fixture.adapter.input.artifact.path) metadata.size = BigInt(oversized);
      return metadata;
    },
    open() { opens++; throw new Error('oversized fallback input must not be opened'); },
    copyFile() { assert.fail('oversized fallback input must not be copied'); }
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
  assert.equal(fixture.confirmations(), 0);
  assert.equal(fixture.processes(), 0);
  assert.equal(opens, 0);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('fallback requires a callable independent trigger confirmation before signing', async (t) => {
  for (const [label, confirmation] of [
    ['missing', undefined], ['null', null], ['boolean', true], ['object', {}]
  ]) {
    await t.test(label, async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      fixture.adapter.provider.confirmFallbackTrigger = confirmation;
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_PROVIDER_REQUIRED' });
      assert.equal(fixture.processes(), 0);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('fallback rejects absent, denied or mismatched confirmation before provider work or staging', async (t) => {
  for (const [label, confirmation] of [
    ['absent', undefined],
    ['denied', { confirmed: false, trigger: 'fixture-pre-sign-unavailable' }],
    ['missing trigger', { confirmed: true }],
    ['wrong trigger', { confirmed: true, trigger: 'another-trigger' }]
  ]) {
    await t.test(label, async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      let confirmations = 0;
      fixture.adapter.provider.confirmFallbackTrigger = async ({ previous, approvedTrigger }) => {
        confirmations++;
        assert.equal(previous, fixture.adapter.input.primaryOutcome);
        assert.equal(approvedTrigger, 'fixture-pre-sign-unavailable');
        return confirmation;
      };
      fixture.adapter.provider.resolveIdentity = () => assert.fail('unconfirmed provider work');
      fixture.adapter.protectDirectory = () => assert.fail('unconfirmed credential staging');
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_FALLBACK_REFUSED' });
      assert.equal(confirmations, 1);
      assert.equal(fixture.processes(), 0);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('fallback confirmation errors stop signing and suppress private provider diagnostics', async (t) => {
  const fixture = await fallbackFixture(t);
  fixture.adapter.provider.confirmFallbackTrigger = async () => {
    throw new Error('private-fallback-diagnostic');
  };
  fixture.adapter.provider.resolveIdentity = () => assert.fail('unconfirmed provider work');
  fixture.adapter.protectDirectory = () => assert.fail('unconfirmed credential staging');
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
    assert.ok(!String(error.stack).includes('private-fallback-diagnostic'));
    return true;
  });
  assert.equal(fixture.processes(), 0);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('fallback confirmation DTO access cannot escape the provider error seam', async (t) => {
  for (const field of ['confirmed', 'trigger']) {
    await t.test(field, async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      fixture.adapter.provider.confirmFallbackTrigger = async function () {
        assert.equal(this, fixture.adapter.provider);
        const result = { confirmed: true, trigger: 'fixture-pre-sign-unavailable' };
        Object.defineProperty(result, field, {
          get() { throw new Error('synthetic-private-fallback-dto'); }
        });
        return result;
      };
      fixture.adapter.provider.resolveIdentity = () => assert.fail('unconfirmed provider work');
      fixture.adapter.protectDirectory = () => assert.fail('unconfirmed credential staging');
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-fallback-dto/);
        assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
        return true;
      });
      assert.equal(fixture.processes(), 0);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('mandatory fallback confirmation is invoked once and only its validated fields are read', async (t) => {
  const fixture = await fallbackFixture(t);
  let calls = 0;
  let confirmedReads = 0;
  let triggerReads = 0;
  fixture.adapter.provider.confirmFallbackTrigger = function ({ previous, approvedTrigger }) {
    assert.equal(this, fixture.adapter.provider);
    assert.equal(previous, fixture.adapter.input.primaryOutcome);
    calls++;
    return {
      get confirmed() { assert.equal(++confirmedReads, 1); return true; },
      get trigger() { assert.equal(++triggerReads, 1); return approvedTrigger; },
      get toJSON() { assert.fail('must not serialize confirmation DTOs'); },
      get cause() { assert.fail('must not retain provider metadata'); }
    };
  };
  assert.equal((await run({ root: fixture.root, environment: enabled }, fixture.adapter)).status, 'signed');
  assert.equal(calls, 1);
  assert.equal(fixture.processes(), 1);
});

test('fallback refuses completed, attempted, ambiguous, wrong-trigger and wrong-artifact primary outcomes', async (t) => {
  for (const patch of [
    { status: 'signed' }, { status: 'failed' }, { status: 'timeout' },
    { signingAttempted: true }, { signingAttempted: undefined },
    { trigger: 'unapproved' }, { artifactSha256: '9'.repeat(64) }
  ]) {
    await t.test(JSON.stringify(patch), async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      Object.assign(fixture.adapter.input.primaryOutcome, patch);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_FALLBACK_REFUSED' });
      assert.equal(fixture.processes(), 0);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('fallback rejects wrong release identity, mechanism and unapproved primary mechanism', async (t) => {
  for (const [change, code] of [
    [(fixture) => { fixture.adapter.input.primaryOutcome.identity.sourceCommit = '9'.repeat(40); },
      'RELEASE_IDENTITY_CHANGED'],
    [(fixture) => { fixture.adapter.input.binding.mechanism = 'another-signer'; }, 'RELEASE_CONTRACT_INVALID'],
    [async (fixture) => {
      const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
      const document = JSON.parse(await readFile(path, 'utf8'));
      Object.assign(document.signing, {
        primaryMechanism: 'approved-primary', configurationFields: ['fixture'], fileTypes: ['fixture'],
        secretNames: ['FIXTURE_MATERIAL'], encoding: 'base64', materializationProcedure: 'fixture',
        cleanupProcedure: 'fixture', verificationCommand: 'fixture'
      });
      await writeFile(path, JSON.stringify(document));
    }, 'RELEASE_FALLBACK_REFUSED']
  ]) {
    await t.test(code, async (subtest) => {
      const fixture = await fallbackFixture(subtest);
      await change(fixture);
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), { code });
      assert.equal(fixture.processes(), 0);
    });
  }
});

test('fallback does not swallow process failures, retry them or leave temporary material', async (t) => {
  const fixture = await fallbackFixture(t);
  let attempts = 0;
  fixture.adapter.spawnSync = () => {
    attempts++;
    return { status: null, signal: 'SIGKILL', error: { code: 'ETIMEDOUT' },
      stderr: Buffer.from('private-diagnostic') };
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_PROCESS_TIMEOUT');
    assert.ok(!String(error.stack).includes('private-diagnostic'));
    return true;
  });
  assert.equal(attempts, 1);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('concurrent output creation is never overwritten or deleted by fallback promotion', async (t) => {
  const fixture = await fallbackFixture(t);
  const process = fixture.adapter.spawnSync;
  fixture.adapter.spawnSync = (...args) => {
    const result = process(...args);
    writeFileSync(fixture.adapter.input.outputPath, 'concurrent-owner-file');
    return result;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_SIGNING_FAILED' });
  assert.equal(await readFile(fixture.adapter.input.outputPath, 'utf8'), 'concurrent-owner-file');
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

async function fallbackFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-fallback-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prerequisites = blockedReleasePrerequisites();
  Object.assign(prerequisites.signing, {
    approved: true, fallbackMechanism: 'fixture-fallback',
    fallbackTrigger: 'fixture-pre-sign-unavailable', references: ['offline-fixture-owner-contract']
  });
  for (const [path, content] of [
    ['release/config/release-prerequisites.json', JSON.stringify(prerequisites)],
    ['release/config/toolchain-evidence.json', '{"schemaVersion":1,"hostedConfigurationReady":false}'],
    ['AppScope/app.json5', '{app:{vendor:"example"}}'],
    ['build-profile.json5', '{app:{signingConfigs:[]}}']
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const unsigned = Buffer.from('fallback-synthetic-input');
  const signed = Buffer.from('fallback-synthetic-output');
  const unsignedDigest = createHash('sha256').update(unsigned).digest('hex');
  const signedDigest = createHash('sha256').update(signed).digest('hex');
  const inputPath = join(root, 'input.hap');
  const temporaryDirectory = join(root, 'temporary');
  await mkdir(temporaryDirectory);
  await writeFile(inputPath, unsigned);
  const identity = { releaseTag: 'fixture-v1', tagObject: 'a'.repeat(40),
    sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  let processes = 0;
  let confirmations = 0;
  const adapter = {
    root,
    input: {
      schemaVersion: 1, identity,
      artifact: { role: 'hap', path: inputPath, fileName: 'input.hap',
        byteLength: unsigned.length, sha256: unsignedDigest },
      binding: { reference: 'offline-fixture-owner-contract', mechanism: 'fixture-fallback',
        expectedSignerSha256: 'd'.repeat(64) },
      primaryOutcome: { status: 'not-started', signingAttempted: false,
        trigger: 'fixture-pre-sign-unavailable', mechanism: 'fixture-primary',
        identity: { ...identity }, artifactSha256: unsignedDigest },
      credentials: [], temporaryDirectory, outputPath: join(root, 'fallback.hap'),
      limits: { processTimeoutMs: 1000, maximumOutputBytes: 1024 }
    },
    platform: 'win32',
    protectDirectory: () => ({ restricted: true, verified: true }),
    provider: {
      confirmFallbackTrigger: ({ approvedTrigger }) => {
        confirmations++;
        return { confirmed: true, trigger: approvedTrigger };
      },
      resolveIdentity: (value) => value,
      inspectSignature: ({ artifact }) => artifact.sha256 === unsignedDigest
        ? { state: 'unsigned', sha256: unsignedDigest }
        : { state: 'signed', sha256: signedDigest, signerSha256: 'd'.repeat(64), verifier: 'fixture-verifier' },
      signCommand: ({ outputPath, directory, mechanism }) => {
        assert.equal(mechanism, 'fixture-fallback');
        return { file: process.execPath, args: [outputPath], cwd: directory, environment: [] };
      }
    },
    spawnSync(_file, args) {
      processes++;
      writeFileSync(args[0], signed);
      return { status: 0, signal: null };
    }
  };
  return {
    root, adapter, temporaryDirectory, signedDigest,
    processes: () => processes, confirmations: () => confirmations
  };
}
