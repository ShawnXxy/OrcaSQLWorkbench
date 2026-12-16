import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import nativeFs, { constants, writeFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from './materialize-signing.mjs';
import { ReleaseOperationError, signVerifiedArtifact } from './release-credentials.mjs';
import { releaseSourceViolation } from './release-policy.mjs';
import { blockedReleasePrerequisites, makeApp, manualAppPrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';
import { createAppManifest, validateAppManifest } from './app-release-artifact.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const enabled = { RELEASE_SIGNING_ENABLED: 'true' };
const signer = 'e'.repeat(64);
const signedBytes = Buffer.from('synthetic-signed-artifact-not-a-real-HAP');

test('shared signer delivers an APP and a matching manifest without changing HAP receipts', async (t) => {
  const fixture = await appSigningFixture(t);
  const receipt = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.equal(receipt.status, 'signed');
  assert.equal(receipt.artifact.role, 'app');
  const bytes = await readFile(receipt.artifact.path);
  assert.deepEqual(bytes, fixture.signedApp);
  const manifestBytes = await readFile(join(dirname(receipt.artifact.path), 'manifest.json'));
  const manifest = validateAppManifest(JSON.parse(manifestBytes), { signed: true });
  assert.equal(manifest.artifact.sha256, digest(bytes));
  assert.equal(manifest.application.versionCode, 1000001);
  assert.equal(manifest.signature.profileSha256, 'f'.repeat(64));
  assert.equal(manifest.published, false);
  assert.equal(receipt.manifest.sha256, digest(manifestBytes));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('shared APP staging names follow the published filename without changing unsigned bytes', async (t) => {
  for (const fileName of ['OrcaSQL-0.1.0.app', 'OrcaSQL-0.1.0-preview.app']) {
    await t.test(fileName, async (subtest) => {
      const fixture = await appSigningFixture(subtest);
      const { adapter } = fixture;
      adapter.input.outputPath = join(dirname(adapter.input.outputPath), fileName);
      const original = adapter.provider.signCommand;
      const unsigned = await readFile(adapter.input.artifact.path);
      let stagedNames;
      let stagedBytes;
      adapter.provider.signCommand = async (staging) => {
        stagedNames = { input: basename(staging.inputPath), output: basename(staging.outputPath) };
        stagedBytes = await readFile(staging.inputPath);
        return original(staging);
      };
      const receipt = await run({ root: fixture.root, environment: enabled }, adapter);
      assert.deepEqual(stagedNames, {
        input: `${basename(fileName, '.app')}.temp.app`, output: fileName
      });
      assert.deepEqual(stagedBytes, unsigned);
      assert.deepEqual(await readFile(adapter.input.artifact.path), unsigned);
      assert.equal(adapter.input.artifact.fileName, 'OrcaSQL-0.1.0-unsigned.app');
      assert.equal(receipt.artifact.fileName, fileName);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('HAP staging retains its existing names and receipt shape', async (t) => {
  const fixture = await signingFixture(t);
  const original = fixture.adapter.provider.signCommand;
  let stagedNames;
  fixture.adapter.provider.signCommand = async (staging) => {
    stagedNames = { input: basename(staging.inputPath), output: basename(staging.outputPath) };
    return original(staging);
  };
  const receipt = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
  assert.deepEqual(stagedNames, { input: 'input.hap', output: 'signed.hap' });
  assert.equal(receipt.artifact.fileName, 'result.hap');
  assert.equal(receipt.manifest, undefined);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('APP signing rejects missing or inconsistent build identity before secret access', async (t) => {
  for (const kind of ['missing', 'identity', 'version', 'artifact', 'unapproved']) {
    await t.test(kind, async (subtest) => {
      const fixture = await appSigningFixture(subtest);
      const manifestPath = join(fixture.root, 'build-manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (kind === 'missing') delete fixture.adapter.input.appRelease;
      if (kind === 'identity') manifest.identity.sourceCommit = '9'.repeat(40);
      if (kind === 'version') manifest.application.versionCode = 1000002;
      if (kind === 'artifact') manifest.artifact.sha256 = '9'.repeat(64);
      if (kind === 'unapproved') {
        const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
        const contract = JSON.parse(await readFile(path, 'utf8'));
        contract.localAppBuild.approved = false;
        await writeFile(path, JSON.stringify(contract));
      }
      await writeFile(manifestPath, JSON.stringify(manifest));
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter));
      assert.ok(!fixture.effects.includes('secret'));
      assert.ok(!fixture.effects.includes('process'));
    });
  }
});

test('APP signing refuses changed module metadata after an exit-zero signing process', async (t) => {
  const fixture = await appSigningFixture(t);
  fixture.adapter.spawnSync = (_file, args) => {
    writeFileSync(args[0], makeApp({ moduleApp: { versionCode: 1000002 } }));
    return { status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter));
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('APP delivery preserves an existing destination and returns no success', async (t) => {
  const fixture = await appSigningFixture(t);
  const destination = dirname(fixture.adapter.input.outputPath);
  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, 'keep'), 'foreign');
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter));
  assert.equal(await readFile(join(destination, 'keep'), 'utf8'), 'foreign');
  assert.ok(!fixture.effects.includes('secret'));
});

test('direct APP signing rejects destinations outside retained release output before credentials', async (t) => {
  for (const destination of ['build', 'entry/src/main/ets', 'signed', '.release-output-copy']) {
    await t.test(destination, async (subtest) => {
      const fixture = await appSigningFixture(subtest);
      fixture.adapter.input.outputPath = join(fixture.root, ...destination.split('/'), 'OrcaSQL.app');
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_INPUT_INVALID' });
      assert.ok(!fixture.effects.includes('secret'));
      assert.ok(!fixture.effects.includes('process'));
      await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
    });
  }
});

test('APP destination checks use the output path captured before later input reads', async (t) => {
  const fixture = await appSigningFixture(t);
  const permitted = fixture.adapter.input.outputPath;
  let reads = 0;
  Object.defineProperty(fixture.adapter.input, 'outputPath', {
    get: () => ++reads === 1 ? join(fixture.root, 'build', 'OrcaSQL.app') : permitted
  });
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_INPUT_INVALID' });
  assert.equal(reads, 1);
  assert.ok(!fixture.effects.includes('secret'));
  assert.ok(!fixture.effects.includes('process'));
});

test('APP signing refuses a same-byte replacement of the original build artifact', async (t) => {
  const fixture = await appSigningFixture(t);
  const original = fixture.adapter.provider.signCommand;
  fixture.adapter.provider.signCommand = async (input) => {
    const result = await original(input);
    const path = fixture.adapter.input.artifact.path;
    const bytes = await readFile(path);
    await rename(path, join(fixture.root, 'retained.app'));
    await writeFile(path, bytes);
    return result;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter));
  assert.ok(!fixture.effects.includes('process'));
  assert.deepEqual(await readFile(fixture.adapter.input.artifact.path), makeApp());
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('APP manifest write failure removes only the owned output', async (t) => {
  const fixture = await appSigningFixture(t);
  const path = join(dirname(fixture.adapter.input.outputPath), 'manifest.json');
  const open = nativeFs.promises.open;
  let attempted = false;
  nativeFs.promises.open = async (...args) => {
    if (args[0] === path) {
      attempted = true;
      throw new Error('synthetic manifest write failure');
    }
    return open(...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter));
    assert.equal(attempted, true);
  } finally {
    nativeFs.promises.open = open;
    syncBuiltinESMExports();
  }
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('APP cleanup preserves a replaced output directory after the final identity check', async (t) => {
  const fixture = await appSigningFixture(t);
  const directory = dirname(fixture.adapter.input.outputPath);
  let checks = 0;
  fixture.adapter.provider.resolveIdentity = async (identity) => {
    if (++checks === 4) {
      await rename(directory, join(fixture.root, 'retained-output'));
      await mkdir(directory);
      await writeFile(join(directory, 'keep'), 'foreign');
    }
    return identity;
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), /cleanup/);
  assert.equal(await readFile(join(directory, 'keep'), 'utf8'), 'foreign');
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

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
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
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

test('duplicate approval fields introduced after preflight cannot authorize signing', async (t) => {
  for (const duplicate of ['"approved":false,"approved":true', '"approved":false,"\\u0061pproved":true']) {
    const fixture = await signingFixture(t);
    const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
    const original = await readFile(path, 'utf8');
    assert.ok(original.includes('"approved":true'));
    await assert.rejects(run({ root: fixture.root, environment: enabled }, async () => {
      await writeFile(path, original.replace('"approved":true', duplicate));
      return fixture.adapter;
    }), { code: 'RELEASE_POLICY_CHANGED' });
    assert.deepEqual(fixture.effects, []);
  }
});

test('primary rejects linked approval records introduced after admission before provider work', async (t) => {
  for (const kind of ['leaf-link', 'ancestor-link', 'hard-link']) {
    await t.test(kind, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-approval-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const record = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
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
        assert.equal(error.code, 'RELEASE_POLICY_CHANGED');
        assert.equal(error.message, 'Release approval policy changed after admission');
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
      join(repoRoot, 'tools', 'release', `${name}.mjs`), 'utf8'), capability), null);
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
      .map((name) => pathToFileURL(join(repoRoot, 'tools', 'release', `${name}.mjs`)).href)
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

test('primary rejects signing inputs above the local 512 MiB ceiling before opening or staging bytes', async (t) => {
  for (const declaredOversize of [false, true]) {
    await t.test(declaredOversize ? 'declared size' : 'observed size', async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const maximumBytes = 512 * 1024 * 1024;
      if (declaredOversize) fixture.adapter.input.artifact.byteLength = maximumBytes + 1;
      let opens = 0;
      let copies = 0;
      fixture.adapter.fs = {
        ...fs,
        async lstat(path, options) {
          const metadata = await fs.lstat(path, options);
          if (path === fixture.adapter.input.artifact.path) metadata.size = BigInt(maximumBytes + 1);
          return metadata;
        },
        open() { opens++; throw new Error('oversized input must not be opened'); },
        copyFile() { copies++; throw new Error('oversized input must not be copied'); }
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
      assert.equal(opens, 0);
      assert.equal(copies, 0);
      assert.deepEqual(fixture.effects, []);
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('oversized signed output is rejected before it is opened, verified or promoted', async (t) => {
  const fixture = await signingFixture(t);
  const fs = await import('node:fs/promises');
  let signedReads = 0;
  let signatureChecks = 0;
  let promotions = 0;
  const inspect = fixture.adapter.provider.inspectSignature;
  fixture.adapter.provider.inspectSignature = (request) => {
    signatureChecks++;
    return inspect(request);
  };
  fixture.adapter.fs = {
    ...fs,
    async lstat(path, options) {
      const metadata = await fs.lstat(path, options);
      if (basename(path) === 'signed.hap') {
        metadata.size = 536_870_913n;
      }
      return metadata;
    },
    open(path, ...args) {
      assert.ok(!fixture.effects.includes('process'),
        'an oversized signer output must be detected before reopening any artifact');
      if (basename(path) === 'signed.hap') {
        signedReads++;
        throw new Error('oversized signed output must not be opened');
      }
      return fs.open(path, ...args);
    },
    link() { promotions++; assert.fail('oversized signed output must not be promoted'); }
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
  assert.equal(fixture.effects.filter((value) => value === 'process').length, 1);
  assert.equal(signatureChecks, 1, 'only unsigned-input verification may have run');
  assert.equal(signedReads, 0);
  assert.equal(promotions, 0);
  assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
  await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
});

test('signing copies fixed-size chunks and rejects growth, truncation or incomplete writes without a bulk copy', async (t) => {
  for (const scenario of ['stable', 'before copy growth', 'during copy growth', 'staged growth', 'truncated',
    'oversized read result', 'zero write']) {
    await t.test(scenario, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const source = fixture.adapter.input.artifact.path;
      const bytes = Buffer.alloc(128 * 1024 + 11, 37);
      await writeFile(source, bytes);
      fixture.adapter.input.artifact.byteLength = bytes.length;
      fixture.adapter.input.artifact.sha256 = digest(bytes);
      const inspect = fixture.adapter.provider.inspectSignature;
      fixture.adapter.provider.inspectSignature = (request) => request.artifact.sha256 === digest(bytes)
        ? { state: 'unsigned', sha256: request.artifact.sha256 } : inspect(request);
      let copied = 0;
      let largestRead = 0;
      let largestWrite = 0;
      let sourceOpens = 0;
      let grew = false;
      let stagePath;
      const readSecret = fixture.adapter.readSecret;
      fixture.adapter.readSecret = (name) => {
        const value = readSecret(name);
        if (scenario === 'before copy growth') grew = true;
        return value;
      };
      fixture.adapter.fs = {
        ...fs,
        copyFile() { assert.fail('signing must not issue an unbounded bulk copy'); },
        async lstat(path, options) {
          const metadata = await fs.lstat(path, options);
          if ((scenario === 'before copy growth' && grew && path === source) ||
            (scenario === 'staged growth' && path === stagePath)) metadata.size = 536_870_913n;
          return metadata;
        },
        async open(path, flags, mode) {
          const handle = await fs.open(path, flags, mode);
          if (path !== source && basename(path) === 'input.hap' && (flags & constants.O_WRONLY) !== 0) {
            stagePath = path;
            return {
              stat: (options) => handle.stat(options),
              async write(buffer, offset, length, position) {
                largestWrite = Math.max(largestWrite, buffer.length);
                assert.ok(length <= 64 * 1024);
                assert.ok(position + length <= bytes.length);
                if (scenario === 'zero write') return { bytesWritten: 0 };
                const result = await handle.write(buffer, offset, Math.min(length, 8192), position);
                copied += result.bytesWritten;
                return result;
              },
              sync: () => handle.sync(),
              close: () => handle.close()
            };
          }
          if (path !== source || ++sourceOpens !== 2) return handle;
          let reads = 0;
          return {
            async stat(options) {
              const metadata = await handle.stat(options);
              if (scenario === 'during copy growth' && grew) metadata.size = 536_870_913n;
              return metadata;
            },
            async read(buffer, offset, length, position) {
              largestRead = Math.max(largestRead, buffer.length);
              assert.ok(length <= 64 * 1024);
              assert.ok(position + length <= bytes.length);
              if (++reads === 1 && scenario === 'truncated') await fs.truncate(source, 1);
              if (scenario === 'oversized read result') return { bytesRead: length + 1 };
              const result = await handle.read(buffer, offset, length, position);
              if (scenario === 'during copy growth') grew = true;
              return result;
            },
            close: () => handle.close()
          };
        }
      };
      const operation = run({ root: fixture.root, environment: enabled }, fixture.adapter);
      if (scenario === 'stable') {
        assert.equal((await operation).status, 'signed');
        assert.equal(copied, bytes.length);
        assert.equal(largestRead, 64 * 1024);
        assert.equal(largestWrite, 64 * 1024);
      } else {
        const code = scenario.includes('growth') ? 'RELEASE_ARTIFACT_TOO_LARGE' :
          scenario === 'zero write' ? 'RELEASE_ARTIFACT_IO' : 'RELEASE_ARTIFACT_CHANGED';
        await assert.rejects(operation, { code });
        assert.ok(!fixture.effects.includes('process'));
        assert.ok(copied <= bytes.length);
        await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
      }
      assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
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

test('guarded signing refuses same-byte output-parent replacement across promotion', async (t) => {
  for (const phase of ['before link', 'after link']) {
    await t.test(phase, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const parent = join(fixture.root, 'artifacts', 'release');
      const previous = join(fixture.root, 'artifacts', 'previous');
      await mkdir(parent, { recursive: true });
      await writeFile(join(parent, 'owner-marker'), 'unchanged owner bytes');
      fixture.adapter.input.outputPath = join(parent, 'result.hap');
      const rootIdentity = await fs.lstat(fixture.root, { bigint: true });
      const parentIdentity = await fs.lstat(parent, { bigint: true });
      let substitutions = 0;
      fixture.adapter.fs = {
        ...fs,
        async link(source, destination) {
          if (phase === 'after link') await fs.link(source, destination);
          await rename(parent, previous);
          await fs.cp(previous, parent, { recursive: true });
          substitutions++;
          assert.equal((await fs.lstat(fixture.root, { bigint: true })).ino, rootIdentity.ino);
          assert.notEqual((await fs.lstat(parent, { bigint: true })).ino, parentIdentity.ino);
          assert.equal(await readFile(join(parent, 'owner-marker'), 'utf8'), 'unchanged owner bytes');
          if (phase === 'before link') await fs.link(source, destination);
        }
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_OUTPUT_IO');
        assert.ok(!`${error.message}\n${error.stack}`.includes(parent));
        return true;
      });
      assert.equal(substitutions, 1);
      assert.equal((await fs.lstat(fixture.root, { bigint: true })).ino, rootIdentity.ino);
      assert.notEqual((await fs.lstat(parent, { bigint: true })).ino, parentIdentity.ino);
      assert.equal(await readFile(join(previous, 'owner-marker'), 'utf8'), 'unchanged owner bytes');
      assert.equal(await readFile(join(parent, 'owner-marker'), 'utf8'), 'unchanged owner bytes');
      assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
      assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('guarded signing detects an output ancestor replacement even when the leaf directory survives', async (t) => {
  const fixture = await signingFixture(t);
  const fs = await import('node:fs/promises');
  const ancestor = join(fixture.root, 'artifacts');
  const parent = join(ancestor, 'release');
  const previous = join(fixture.root, 'previous-artifacts');
  await mkdir(parent, { recursive: true });
  await writeFile(join(ancestor, 'owner-marker'), 'unchanged ancestor bytes');
  fixture.adapter.input.outputPath = join(parent, 'result.hap');
  const ancestorIdentity = await fs.lstat(ancestor, { bigint: true });
  const leafIdentity = await fs.lstat(parent, { bigint: true });
  fixture.adapter.fs = {
    ...fs,
    async link(source, destination) {
      await rename(ancestor, previous);
      await mkdir(ancestor);
      await writeFile(join(ancestor, 'owner-marker'), 'unchanged ancestor bytes');
      await rename(join(previous, 'release'), parent);
      assert.notEqual((await fs.lstat(ancestor, { bigint: true })).ino, ancestorIdentity.ino);
      assert.equal((await fs.lstat(parent, { bigint: true })).ino, leafIdentity.ino);
      await fs.link(source, destination);
    }
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
    { code: 'RELEASE_OUTPUT_IO' });
  assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
  assert.equal(await readFile(join(ancestor, 'owner-marker'), 'utf8'), 'unchanged ancestor bytes');
  assert.equal(await readFile(join(previous, 'owner-marker'), 'utf8'), 'unchanged ancestor bytes');
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
});

test('output parent custody spans preparation, cleanup and final verification outside the repository', async (t) => {
  for (const phase of ['prepare', 'cleanup', 'final verification']) {
    await t.test(phase, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-owned-output-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const parent = join(outside, 'artifacts', 'release');
      const previous = join(outside, 'artifacts', 'previous');
      await mkdir(parent, { recursive: true });
      await writeFile(join(parent, 'owner-marker'), 'same external owner bytes');
      fixture.adapter.input.outputPath = join(parent, 'result.hap');
      let substitutions = 0;
      const replaceParent = async () => {
        await rename(parent, previous);
        await fs.cp(previous, parent, { recursive: true });
        substitutions++;
      };
      if (phase === 'prepare') {
        const prepare = fixture.adapter.provider.signCommand;
        fixture.adapter.provider.signCommand = async (request) => {
          const command = await prepare(request);
          await replaceParent();
          return command;
        };
      } else if (phase === 'cleanup') {
        fixture.adapter.fs = {
          ...fs,
          async rm(path, options) {
            await replaceParent();
            return fs.rm(path, options);
          }
        };
      } else {
        fixture.adapter.fs = {
          ...fs,
          async open(path, ...args) {
            const handle = await fs.open(path, ...args);
            if (path !== fixture.adapter.input.outputPath) return handle;
            return {
              stat: (...options) => handle.stat(...options),
              read: (...options) => handle.read(...options),
              async close() {
                await handle.close();
                await replaceParent();
              }
            };
          }
        };
      }
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
        assert.equal(error.code, 'RELEASE_OUTPUT_IO');
        assert.ok(!`${error.message}\n${error.stack}`.includes(outside));
        return true;
      });
      assert.equal(substitutions, 1);
      assert.equal(await readFile(join(parent, 'owner-marker'), 'utf8'), 'same external owner bytes');
      assert.equal(await readFile(join(previous, 'owner-marker'), 'utf8'), 'same external owner bytes');
      if (phase === 'prepare') {
        assert.ok(!fixture.effects.includes('process'));
        await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
      } else {
        assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
        assert.deepEqual(await readFile(join(previous, 'result.hap')), signedBytes);
      }
      assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('unchanged nested and external output directories retain no-clobber two-to-one-link promotion', async (t) => {
  for (const scope of ['repository', 'external']) {
    await t.test(scope, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const base = scope === 'repository' ? fixture.root : await mkdtemp(join(tmpdir(), 'orcasql-owned-output-'));
      if (scope === 'external') subtest.after(() => rm(base, { recursive: true, force: true }));
      const parent = join(base, 'artifacts', 'release');
      await mkdir(parent, { recursive: true });
      fixture.adapter.input.outputPath = join(parent, 'result.hap');
      const originalIdentity = await fs.lstat(parent, { bigint: true });
      const prepare = fixture.adapter.provider.signCommand;
      fixture.adapter.provider.signCommand = async (request) => {
        await mkdir(join(parent, 'unrelated-directory'));
        await writeFile(join(parent, 'owner-marker'), 'unrelated output entry');
        return prepare(request);
      };
      let promoted = 0;
      fixture.adapter.fs = {
        ...fs,
        async link(source, destination) {
          await fs.link(source, destination);
          promoted++;
          assert.equal((await fs.lstat(source, { bigint: true })).nlink, 2n);
        }
      };
      const result = await run({ root: fixture.root, environment: enabled }, fixture.adapter);
      assert.equal(result.status, 'signed');
      assert.equal(result.artifact.path, fixture.adapter.input.outputPath);
      assert.equal((await fs.lstat(parent, { bigint: true })).ino, originalIdentity.ino);
      assert.equal((await fs.lstat(result.artifact.path, { bigint: true })).nlink, 1n);
      assert.equal(promoted, 1);
      assert.equal(await readFile(join(parent, 'owner-marker'), 'utf8'), 'unrelated output entry');
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('invalid output ancestors and existing linked destinations fail without signing or deleting owner data', async (t) => {
  for (const kind of ['missing parent', 'file parent', 'linked ancestor', 'hard-linked destination']) {
    await t.test(kind, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const parent = join(fixture.root, 'artifacts', 'release');
      fixture.adapter.input.outputPath = join(parent, 'result.hap');
      if (kind === 'file parent') {
        await mkdir(dirname(parent));
        await writeFile(parent, 'owner file, not a directory');
      } else if (kind === 'linked ancestor') {
        const actual = join(fixture.root, 'real-artifacts');
        await mkdir(join(actual, 'release'), { recursive: true });
        await symlink(actual, dirname(parent), 'junction');
      } else if (kind === 'hard-linked destination') {
        await mkdir(parent, { recursive: true });
        await writeFile(join(parent, 'owner-artifact.hap'), 'previous owner artifact');
        await link(join(parent, 'owner-artifact.hap'), fixture.adapter.input.outputPath);
      }
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: kind === 'hard-linked destination' ? 'RELEASE_OUTPUT_EXISTS' : 'RELEASE_OUTPUT_IO' });
      assert.ok(!fixture.effects.includes('secret'));
      assert.ok(!fixture.effects.includes('process'));
      if (kind === 'hard-linked destination') {
        assert.equal(await readFile(fixture.adapter.input.outputPath, 'utf8'), 'previous owner artifact');
        assert.equal(await readFile(join(parent, 'owner-artifact.hap'), 'utf8'), 'previous owner artifact');
      }
      if (kind === 'file parent') assert.equal(await readFile(parent, 'utf8'), 'owner file, not a directory');
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
    });
  }
});

test('output ancestor identity comparison retains every BigInt inode and device bit', async (t) => {
  for (const field of ['ino', 'dev']) {
    await t.test(field, async (subtest) => {
      const fixture = await signingFixture(subtest);
      const fs = await import('node:fs/promises');
      const ancestor = join(fixture.root, 'artifacts');
      const parent = join(ancestor, 'release');
      await mkdir(parent, { recursive: true });
      fixture.adapter.input.outputPath = join(parent, 'result.hap');
      let changed = false;
      const exact = 2n ** 54n;
      assert.equal(Number(exact), Number(exact + 1n));
      fixture.adapter.fs = {
        ...fs,
        async lstat(path, options) {
          const metadata = await fs.lstat(path, options);
          if (path === ancestor) {
            assert.deepEqual(options, { bigint: true });
            metadata[field] = exact + (changed ? 1n : 0n);
          }
          return metadata;
        }
      };
      const prepare = fixture.adapter.provider.signCommand;
      fixture.adapter.provider.signCommand = async (request) => {
        const command = await prepare(request);
        changed = true;
        return command;
      };
      await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter),
        { code: 'RELEASE_OUTPUT_IO' });
      assert.ok(!fixture.effects.includes('process'));
      assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
      await assert.rejects(readFile(fixture.adapter.input.outputPath), { code: 'ENOENT' });
    });
  }
});

test('output namespace uncertainty never suppresses private cleanup failure or deletes replacement data', async (t) => {
  const fixture = await signingFixture(t);
  const fs = await import('node:fs/promises');
  const parent = join(fixture.root, 'artifacts', 'release');
  const previous = join(fixture.root, 'artifacts', 'previous');
  await mkdir(parent, { recursive: true });
  fixture.adapter.input.outputPath = join(parent, 'result.hap');
  fixture.adapter.fs = {
    ...fs,
    async link(source, destination) {
      await fs.link(source, destination);
      await rename(parent, previous);
      await fs.cp(previous, parent, { recursive: true });
    },
    rm() { throw new Error('synthetic-private-cleanup-diagnostic'); }
  };
  await assert.rejects(run({ root: fixture.root, environment: enabled }, fixture.adapter), (error) => {
    assert.equal(error.code, 'RELEASE_CLEANUP_FAILED');
    assert.doesNotMatch(`${error.message}\n${error.stack}`, /synthetic-private-cleanup-diagnostic/);
    return true;
  });
  assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
  assert.deepEqual(await readFile(join(previous, 'result.hap')), signedBytes);
  assert.equal((await readdir(fixture.temporaryDirectory)).length, 1);
  assert.deepEqual(fixture.secret, Buffer.alloc(fixture.secret.length));
});

test('repository root mismatch keeps precedence over a concurrent output-parent replacement', async (t) => {
  const fixture = await signingFixture(t);
  const fs = await import('node:fs/promises');
  const parent = join(fixture.root, 'artifacts', 'release');
  const previous = join(fixture.root, 'artifacts', 'previous');
  await mkdir(parent, { recursive: true });
  fixture.adapter.input.outputPath = join(parent, 'result.hap');
  const contract = JSON.parse(await readFile(
    join(fixture.root, 'release', 'config', 'release-prerequisites.json'), 'utf8')).signing;
  let rootChanged = false;
  fixture.adapter.verifyRoot = async () => {
    if (rootChanged) {
      throw Object.assign(new Error('Release adapter root must match the admitted repository'),
        { code: 'RELEASE_ROOT_MISMATCH' });
    }
  };
  fixture.adapter.fs = {
    ...fs,
    async link(source, destination) {
      await fs.link(source, destination);
      await rename(parent, previous);
      await fs.cp(previous, parent, { recursive: true });
      rootChanged = true;
    }
  };
  await assert.rejects(signVerifiedArtifact(fixture.adapter, contract, contract.primaryMechanism),
    { code: 'RELEASE_ROOT_MISMATCH' });
  assert.deepEqual(await readFile(fixture.adapter.input.outputPath), signedBytes);
  assert.deepEqual(await readFile(join(previous, 'result.hap')), signedBytes);
  assert.deepEqual(await readdir(fixture.temporaryDirectory), []);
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
        join(fixture.root, 'release', 'config', 'release-prerequisites.json'), 'utf8')).signing;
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
  const prerequisites = blockedReleasePrerequisites();
  prerequisites.signing = {
    approved: true, configurationFields: ['fixture'], fileTypes: ['fixture'],
    secretNames: ['FIXTURE_SIGNING_MATERIAL'], encoding: 'base64',
    materializationProcedure: 'fixture-only', cleanupProcedure: 'fixture-only',
    verificationCommand: 'fixture-verifier', primaryMechanism: 'fixture-primary',
    fallbackMechanism: 'fixture-fallback', fallbackTrigger: 'fixture-pre-sign-unavailable',
    references: ['offline-fixture-owner-contract']
  };
  for (const [path, content] of [
    ['release/config/release-prerequisites.json', JSON.stringify(prerequisites)],
    ['release/config/toolchain-evidence.json', JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false })],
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

async function appSigningFixture(t) {
  const fixture = await signingFixture(t);
  const { adapter } = fixture;
  const path = join(fixture.root, 'release', 'config', 'release-prerequisites.json');
  const previous = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...manualAppPrerequisites(), signing: previous.signing }));
  const application = {
    bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0',
    versionCode: 1000001, product: 'default', buildMode: 'release'
  };
  await writeFile(join(fixture.root, 'AppScope', 'app.json5'), JSON.stringify({ app: application }));
  const bytes = makeApp();
  const comment = Buffer.from('synthetic signature fixture, not an SDK signature');
  const signedApp = Buffer.concat([bytes, comment]);
  signedApp.writeUInt16LE(comment.length, bytes.length - 2);
  const inputPath = join(fixture.root, 'OrcaSQL-0.1.0-unsigned.app');
  await writeFile(inputPath, bytes);
  adapter.input.identity.releaseTag = 'v0.1.0';
  adapter.input.artifact = {
    role: 'app', path: inputPath, fileName: basename(inputPath), byteLength: bytes.length, sha256: digest(bytes)
  };
  adapter.input.binding.expectedProfileSha256 = 'f'.repeat(64);
  adapter.input.outputPath = join(fixture.root, '.release-output', 'signed', 'OrcaSQL-0.1.0.app');
  adapter.input.appRelease = { buildManifestPath: 'build-manifest.json' };
  await writeFile(join(fixture.root, 'build-manifest.json'), JSON.stringify(createAppManifest({
    identity: adapter.input.identity, application, artifact: adapter.input.artifact, signature: null
  })));
  adapter.spawnSync = (_file, args) => {
    fixture.effects.push('process');
    assert.equal(args[0].endsWith('.app'), true);
    writeFileSync(args[0], signedApp);
    return { status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  adapter.provider.inspectSignature = ({ artifact }) => ({
    state: artifact.sha256 === digest(bytes) ? 'unsigned' : 'signed',
    sha256: artifact.sha256, signerSha256: signer, profileSha256: 'f'.repeat(64),
    verifier: 'harmonyos-hap-sign-tool-26.0.0.105'
  });
  return { ...fixture, signedApp };
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
