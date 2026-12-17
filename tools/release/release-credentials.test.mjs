import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { inspect } from 'node:util';
import {
  boundedInteger, buildSdkSigningCommand, buildSdkVerificationCommand, encodeJavaArguments, hashRegularArtifact,
  inspectReleaseBindings, inspectSigningArtifact, MAX_SIGNING_ARTIFACT_BYTES, protectWindowsDirectory,
  providerCall, readApprovedContract,
  ReleaseOperationError, requireAbsent, requireProviderMethods, resolveOperationAdapter,
  runBoundedProcess, sameIdentity, usingSecrets, validateArtifact, validateIdentity,
  validateSignature, verifyPublicationEvidence, withCredentialFiles
} from './release-credentials.mjs';

test('provider inspection reports genuine default-binding implementation blockers without effects', () => {
  const result = inspectReleaseBindings();
  assert.equal(result.schemaVersion, 1);
  assert.deepEqual(result.operations.map((value) => value.operation),
    ['materialize-signing', 'run-fallback-signing', 'agc-publish']);
  for (const value of result.operations.slice(0, 2)) {
    assert.deepEqual(value.providerIds, ['harmonyos-sdk-hap-sign-tool-v1']);
    assert.deepEqual(value.implementationBlockers, []);
  }
  assert.deepEqual(result.operations[2].providerIds, []);
  assert.equal(result.operations[2].implementationBlockers.length, 3);
});

test('adapter, provider and identity validators reject incomplete and ambiguous contracts', async (t) => {
  const root = await temporaryRoot(t);
  await assert.rejects(resolveOperationAdapter(undefined), { code: 'RELEASE_PROVIDER_REQUIRED' });
  await assert.rejects(resolveOperationAdapter({ input: {} }), { code: 'RELEASE_INPUT_INVALID' });
  await assert.rejects(resolveOperationAdapter({ root, input: { schemaVersion: 1 } }),
    { code: 'RELEASE_PROVIDER_REQUIRED' });
  const adapter = { root, input: { schemaVersion: 1 }, provider: {} };
  assert.equal(await resolveOperationAdapter(async () => adapter), adapter);
  await assert.rejects(resolveOperationAdapter(() => { throw new Error('sensitive-factory-diagnostic'); }),
    (error) => error.code === 'RELEASE_PROVIDER_FAILED' &&
      !String(error.stack).includes('sensitive-factory-diagnostic'));
  assert.throws(() => requireProviderMethods({}, ['read']), { code: 'RELEASE_PROVIDER_REQUIRED' });
  assert.throws(() => validateIdentity({}), { code: 'RELEASE_IDENTITY_INVALID' });
  const identity = { releaseTag: 'v1-fixture', tagObject: 'a'.repeat(40),
    sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  assert.deepEqual(validateIdentity(identity), identity);
  assert.throws(() => sameIdentity(identity, { ...identity, releaseTag: 'different' }),
    { code: 'RELEASE_IDENTITY_CHANGED' });
  assert.throws(() => validateArtifact({}), { code: 'RELEASE_ARTIFACT_INVALID' });
  assert.throws(() => validateSignature({}, { sha256: 'd'.repeat(64) }, null, 'unsigned'),
    { code: 'RELEASE_SIGNATURE_INVALID' });
  assert.throws(() => boundedInteger(Infinity, 1, 3, 'test'), { code: 'RELEASE_INPUT_INVALID' });
  const failure = new ReleaseOperationError('RELEASE_PROCESS_FAILED', 'safe message');
  await assert.rejects(providerCall('fixture', () => { throw failure; }), (error) => {
    assert.notEqual(error, failure);
    assert.equal(error.code, 'RELEASE_PROCESS_FAILED');
    assert.equal(error.message, 'Signing process did not complete successfully; output is suppressed');
    return true;
  });
  await assert.rejects(providerCall('fixture', () => { throw new Error('private-diagnostic'); }), (error) => {
    assert.equal(error.code, 'RELEASE_PROVIDER_FAILED');
    assert.ok(!String(error.stack).includes('private-diagnostic'));
    return true;
  });
  await assert.rejects(readApprovedContract(root, 'signing', { reference: 'fixture' }),
    { code: 'RELEASE_CONTRACT_INVALID' });
  await fs.mkdir(join(root, 'release', 'config'), { recursive: true });
  await fs.writeFile(join(root, 'release', 'config', 'release-prerequisites.json'),
    JSON.stringify({ schemaVersion: 1, signing: { approved: true, references: ['fixture'] } }));
  assert.equal((await readApprovedContract(root, 'signing', { reference: 'fixture' })).approved, true);
  await assert.rejects(readApprovedContract(root, 'signing', { reference: 'unknown' }),
    { code: 'RELEASE_CONTRACT_INVALID' });
});

test('approved contract reads honor root checkpoints before and after successful or failed reads', async (t) => {
  const root = await temporaryRoot(t);
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  await fs.mkdir(join(root, 'release', 'config'), { recursive: true });
  await fs.writeFile(path, JSON.stringify({
    schemaVersion: 1, signing: { approved: true, references: ['fixture'] }
  }));
  const failure = Object.assign(new Error('Release adapter root must match the admitted repository'),
    { code: 'RELEASE_ROOT_MISMATCH' });
  for (const failAt of [0, 1, 2]) {
    let checks = 0;
    const verifyRoot = async (...args) => {
      assert.deepEqual(args, []);
      if (++checks === failAt) throw failure;
    };
    const operation = readApprovedContract(root, 'signing', { reference: 'fixture' }, verifyRoot);
    if (failAt === 0) assert.equal((await operation).approved, true);
    else await assert.rejects(operation, (error) => error === failure);
    assert.equal(checks, failAt === 1 ? 1 : 2);
  }
  await fs.unlink(path);
  let checks = 0;
  await assert.rejects(readApprovedContract(root, 'signing', { reference: 'fixture' }, async () => {
    if (++checks === 2) throw failure;
  }), (error) => error === failure);
  assert.equal(checks, 2, 'a failed read must not hide root replacement behind a contract error');
});

test('approved contract reads enforce the existing 1 MiB repository-document bound and strict decoding', async (t) => {
  const root = await temporaryRoot(t);
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  await fs.mkdir(join(root, 'release', 'config'), { recursive: true });
  const document = JSON.stringify({
    schemaVersion: 1, signing: { approved: true, references: ['fixture'] }
  });
  const maximumBytes = 1024 * 1024;
  await fs.writeFile(path, document.padEnd(maximumBytes, ' '));
  assert.equal((await readApprovedContract(root, 'signing', { reference: 'fixture' })).approved, true);
  for (const bytes of [
    Buffer.from(document.padEnd(maximumBytes + 1, ' ')),
    Buffer.from('{"synthetic-private-contract-value":'),
    Buffer.concat([Buffer.from(document.slice(0, -1) + ',"note":"'), Buffer.from([0xff]), Buffer.from('"}')])
  ]) {
    await fs.writeFile(path, bytes);
    let checks = 0;
    await assert.rejects(readApprovedContract(root, 'signing', { reference: 'fixture' },
      async () => { checks++; }), (error) => {
      assert.equal(error.code, 'RELEASE_CONTRACT_INVALID');
      assert.equal(error.message, 'Cannot read the approved release contract');
      assert.ok(!`${error.stack}\n${JSON.stringify(error)}`.includes(root));
      assert.doesNotMatch(`${error.stack}\n${JSON.stringify(error)}`, /synthetic-private-contract-value/);
      return true;
    });
    assert.equal(checks, 2);
  }
  await fs.writeFile(path, 'null');
  await assert.rejects(readApprovedContract(root, 'signing', { reference: 'fixture' }),
    { code: 'RELEASE_CONTRACT_INVALID' });
});

test('provider failures preserve controlled codes but never provider-owned diagnostics or metadata', async (t) => {
  const marker = 'synthetic-private-error-boundary';
  class VendorError extends ReleaseOperationError {
    toJSON() { return { privateData: marker }; }
    toString() { return marker; }
    [inspect.custom]() { return marker; }
  }
  const contracts = [
    ['RELEASE_POLICY_CHANGED', 'Release approval policy changed after admission'],
    ['RELEASE_ROOT_MISMATCH', 'Release adapter root must match the admitted repository'],
    ['RELEASE_SDK_UNSUPPORTED', 'Configured SDK tools do not match the supported signing contract'],
    ['RELEASE_FALLBACK_REFUSED', 'The approved pre-signing fallback condition was not confirmed'],
    ['RELEASE_PROCESS_TIMEOUT', 'Signing process exceeded its time bound'],
    ['RELEASE_PROCESS_OUTPUT_LIMIT', 'Signing process exceeded its output bound'],
    ['RELEASE_SIGNATURE_INVALID', 'Signature verification did not match the artifact and approved signer'],
    ['RELEASE_PROFILE_PERMISSION_MISSING',
      'Release Profile lacks AppGallery ACL ohos.permission.FILE_ACCESS_PERSIST; request an updated Profile in AGC'],
    ['RELEASE_REQUEST_TIMEOUT', 'AppGallery request timed out; ambiguous mutations are not blindly retried']
  ];
  for (const [code, message] of contracts) {
    for (const kind of ['ordinary', 'exported', 'subclass']) {
      await t.test(`${code} ${kind}`, async () => {
        const failure = kind === 'ordinary' ? Object.assign(new Error(marker), { code }) :
          kind === 'exported' ? new ReleaseOperationError(code, marker) : new VendorError(code, marker);
        failure.stack = marker;
        failure.cause = new Error(marker);
        failure.details = { credential: marker };
        failure.stderr = marker;
        await assert.rejects(providerCall(marker, async () => { throw failure; }), (error) => {
          assert.notEqual(error, failure);
          assert.equal(Object.getPrototypeOf(error), ReleaseOperationError.prototype);
          assert.equal(error.code, code);
          assert.equal(error.message, message);
          assert.deepEqual(Object.keys(error).sort(), ['code', 'name']);
          assert.doesNotMatch(`${error}\n${error.stack}\n${inspect(error, { showHidden: true })}\n${JSON.stringify(error)}`,
            /synthetic-private-error-boundary/);
          return true;
        });
      });
    }
  }
});

test('provider error inspection rejects hostile accessors, proxies, unknown codes and primitives without evaluating diagnostics', async (t) => {
  const marker = 'synthetic-private-error-accessor';
  const genericMessage = 'Release provider operation failed; untrusted diagnostics are suppressed';
  let accessorCalls = 0;
  const forbidden = () => { accessorCalls++; throw new Error(marker); };
  const known = () => new ReleaseOperationError('RELEASE_PROCESS_TIMEOUT', marker);
  const diagnosticGetters = known();
  for (const property of ['name', 'message', 'stack', 'cause', 'details']) {
    Object.defineProperty(diagnosticGetters, property, { get: forbidden });
  }
  const codeGetter = known();
  Object.defineProperty(codeGetter, 'code', { get: forbidden });
  const inheritedGetter = Object.create(Object.defineProperty({}, 'code', { get: forbidden }));
  const coercibleCode = { code: { toString: forbidden, [Symbol.toPrimitive]: forbidden } };
  const revoked = Proxy.revocable(known(), {});
  revoked.revoke();
  const samples = [
    ['ordinary error', new Error(marker)],
    ['unknown exported code', new ReleaseOperationError(marker, marker)],
    ['unrecognized release code', new ReleaseOperationError('RELEASE_UNREVIEWED_CODE', marker)],
    ['accessor code', codeGetter],
    ['inherited accessor code', inheritedGetter],
    ['coercible code', coercibleCode],
    ['descriptor trap', new Proxy(known(), { getOwnPropertyDescriptor: forbidden })],
    ['revoked proxy', revoked.proxy],
    ['plain string', marker],
    ['symbol', Symbol(marker)],
    ['null', null],
    ['undefined', undefined],
    ['uncontracted external abort', Object.assign(new Error(marker), { name: 'AbortError', code: 'ABORT_ERR' })],
    ['diagnostic accessors', diagnosticGetters, 'RELEASE_PROCESS_TIMEOUT'],
    ['prototype and get traps', new Proxy(known(), { getPrototypeOf: forbidden, get: forbidden, ownKeys: forbidden }),
      'RELEASE_PROCESS_TIMEOUT']
  ];
  for (const [name, failure, code = 'RELEASE_PROVIDER_FAILED'] of samples) {
    await t.test(name, async () => {
      await assert.rejects(providerCall({ toString: forbidden }, () => { throw failure; }), (error) => {
        assert.equal(error.code, code);
        assert.equal(error.message, code === 'RELEASE_PROCESS_TIMEOUT'
          ? 'Signing process exceeded its time bound' : genericMessage);
        assert.deepEqual(Object.keys(error).sort(), ['code', 'name']);
        assert.doesNotMatch(`${error}\n${error.stack}\n${inspect(error, { showHidden: true })}\n${JSON.stringify(error)}`,
          /synthetic-private-error-accessor/);
        return true;
      });
    });
  }
  assert.equal(accessorCalls, 1, 'only the unavoidable Proxy descriptor trap may execute');
});

test('providerCall preserves opaque Buffer and primitive results but requires an explicit object-result projector', async () => {
  for (const value of [undefined, null, true, 7, 9n, 'value', Symbol('value'), Buffer.from('opaque')]) {
    assert.equal(await providerCall('opaque value', () => value), value);
  }
  const foreign = {
    value: 'accepted',
    get toJSON() { assert.fail('must not serialize provider results'); }
  };
  await assert.rejects(providerCall('unvalidated DTO', () => foreign), { code: 'RELEASE_PROVIDER_INVALID' });
  const result = await providerCall('validated DTO', () => foreign, (value) => ({ value: value.value }));
  assert.deepEqual(result, { value: 'accepted' });
  assert.notEqual(result, foreign);
  await assert.rejects(providerCall('async validator', () => foreign, async () => {
    throw new Error('synthetic-private-validator-diagnostic');
  }), (error) => error.code === 'RELEASE_PROVIDER_FAILED' &&
    !`${error.message}\n${error.stack}`.includes('synthetic-private-validator-diagnostic'));
});

test('artifact hashing is bounded and detects symlinks, truncation, replacement, length and digest changes', async (t) => {
  const root = await temporaryRoot(t);
  const path = join(root, 'input.hap');
  const bytes = Buffer.alloc(200_000, 42);
  await fs.writeFile(path, bytes);
  const expected = { byteLength: bytes.length, sha256: digest(bytes) };
  assert.deepEqual(await hashRegularArtifact(path, expected),
    { fileName: 'input.hap', ...expected });
  assert.equal((await hashRegularArtifact(path)).sha256, expected.sha256);
  await assert.rejects(hashRegularArtifact('relative.hap'), { code: 'RELEASE_ARTIFACT_INVALID' });
  await assert.rejects(hashRegularArtifact(join(root, 'missing.hap')), { code: 'RELEASE_ARTIFACT_IO' });
  await assert.rejects(hashRegularArtifact(root), { code: 'RELEASE_ARTIFACT_INVALID' });
  await assert.rejects(hashRegularArtifact(path, { ...expected, byteLength: 2 }),
    { code: 'RELEASE_ARTIFACT_CHANGED' });
  await assert.rejects(hashRegularArtifact(path, { ...expected, sha256: 'f'.repeat(64) }),
    { code: 'RELEASE_ARTIFACT_CHANGED' });
  await assert.rejects(hashRegularArtifact(path, expected, {
    ...fs, lstat: async () => ({ isFile: () => true, isSymbolicLink: () => true, size: bytes.length })
  }), { code: 'RELEASE_ARTIFACT_INVALID' });
  for (const failure of ['open-identity', 'truncated', 'changed-after-read', 'close']) {
    await t.test(failure, async () => {
      const io = {
        ...fs,
        async open(...args) {
          const handle = await fs.open(...args);
          let statCalls = 0;
          return {
            async stat(options) {
              const value = await handle.stat(options);
              statCalls++;
              if (failure === 'open-identity' || (failure === 'changed-after-read' && statCalls > 1)) {
                value.ino += 1n;
              }
              return value;
            },
            read: (...args) => failure === 'truncated'
              ? { bytesRead: 0 } : handle.read(...args),
            async close() {
              await handle.close();
              if (failure === 'close') throw new Error('sensitive-close-diagnostic');
            }
          };
        }
      };
      await assert.rejects(hashRegularArtifact(path, expected, io),
        { code: failure === 'close' ? 'RELEASE_ARTIFACT_IO' : 'RELEASE_ARTIFACT_CHANGED' });
    });
  }
  await requireAbsent(join(root, 'absent'));
  await assert.rejects(requireAbsent(path), { code: 'RELEASE_OUTPUT_EXISTS' });
  await assert.rejects(requireAbsent(path, {
    lstat: () => { throw new Error('sensitive-path-diagnostic'); }
  }), { code: 'RELEASE_OUTPUT_IO' });
});

test('the local signing ceiling is exactly 512 MiB and is checked without opening boundary-sized inputs', async () => {
  assert.equal(MAX_SIGNING_ARTIFACT_BYTES, 536_870_912);
  for (const byteLength of [536_870_911, 536_870_912, 536_870_913]) {
    const artifact = {
      role: 'hap', path: join(process.cwd(), 'boundary.hap'), fileName: 'boundary.hap',
      byteLength, sha256: 'd'.repeat(64)
    };
    let inspections = 0;
    const io = {
      lstat(path, options) {
        assert.equal(path, artifact.path);
        assert.deepEqual(options, { bigint: true });
        inspections++;
        return {
          isFile: () => true, isSymbolicLink: () => false, nlink: 1n, size: BigInt(byteLength)
        };
      },
      open() { assert.fail('the size preflight must not open or allocate the artifact'); }
    };
    if (byteLength <= 536_870_912) {
      assert.deepEqual(await inspectSigningArtifact(artifact, io), artifact);
      assert.equal(inspections, 1);
    } else {
      await assert.rejects(inspectSigningArtifact(artifact, io), { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
      assert.equal(inspections, 0, 'a declared oversize input requires no file inspection');
    }
  }
});

test('bounded hashing rejects over-limit growth at preopen, opened, after-read and named snapshots', async (t) => {
  const bytes = Buffer.alloc(64 * 1024 + 7, 23);
  for (const phase of ['before', 'opened', 'after', 'named']) {
    await t.test(phase, async () => {
      let pathReads = 0;
      let statReads = 0;
      let readBytes = 0;
      let opens = 0;
      let closes = 0;
      const snapshot = (current) => ({
        isFile: () => true, isSymbolicLink: () => false,
        dev: 1n, ino: 2n, nlink: 1n, mtimeNs: 3n, ctimeNs: 4n,
        size: current === phase ? 536_870_913n : BigInt(bytes.length)
      });
      const io = {
        lstat(_path, options) {
          assert.deepEqual(options, { bigint: true });
          return snapshot(++pathReads === 1 ? 'before' : 'named');
        },
        open() {
          opens++;
          return {
            stat: () => snapshot(++statReads === 1 ? 'opened' : 'after'),
            read(buffer, offset, length, position) {
              assert.ok(buffer.length <= 64 * 1024);
              assert.ok(position + length <= bytes.length);
              bytes.copy(buffer, offset, position, position + length);
              readBytes += length;
              return { bytesRead: length };
            },
            close() { closes++; }
          };
        }
      };
      await assert.rejects(hashRegularArtifact(join(process.cwd(), 'growing.hap'),
        { byteLength: bytes.length, sha256: digest(bytes) }, io, MAX_SIGNING_ARTIFACT_BYTES),
      { code: 'RELEASE_ARTIFACT_TOO_LARGE' });
      assert.equal(opens, phase === 'before' ? 0 : 1);
      assert.equal(closes, opens);
      assert.equal(readBytes, ['before', 'opened'].includes(phase) ? 0 : bytes.length);
    });
  }
});

test('general artifact hashing keeps its separate caller limit rather than inheriting the signing ceiling', async () => {
  const byteLength = 536_870_913;
  let opens = 0;
  let reads = 0;
  let closes = 0;
  const snapshot = () => ({
    isFile: () => true, isSymbolicLink: () => false, nlink: 1n,
    size: BigInt(byteLength), dev: 1n, ino: 2n, mtimeNs: 3n, ctimeNs: 4n
  });
  await assert.rejects(hashRegularArtifact(join(process.cwd(), 'publication-only.hap'),
    { byteLength, sha256: 'd'.repeat(64) }, {
      lstat: snapshot,
      open() {
        opens++;
        return {
          stat: snapshot,
          read(buffer, offset, length, position) {
            reads++;
            assert.equal(buffer.length, 64 * 1024);
            assert.equal(length, 64 * 1024);
            assert.equal(position, 0);
            return { bytesRead: 0 };
          },
          close() { closes++; }
        };
      }
    }), { code: 'RELEASE_ARTIFACT_CHANGED' });
  assert.equal(opens, 1);
  assert.equal(reads, 1);
  assert.equal(closes, 1);
});

test('artifact identity rejects distinct 64-bit inodes that round to the same JavaScript number', async (t) => {
  const originalInode = 2n ** 54n;
  const replacementInode = originalInode + 1n;
  assert.equal(Number(originalInode), Number(replacementInode));
  const bytes = Buffer.from('identical bytes do not make a replacement file the same identity');
  for (const phase of ['open', 'named-path-after-read']) {
    await t.test(phase, async () => {
      let pathReads = 0;
      let statReads = 0;
      let closed = false;
      const metadata = (inode, options) => ({
        isFile: () => true, isSymbolicLink: () => false,
        dev: options?.bigint ? 1n : 1,
        ino: options?.bigint ? inode : Number(inode),
        nlink: options?.bigint ? 1n : 1,
        size: options?.bigint ? BigInt(bytes.length) : bytes.length,
        mtimeMs: options?.bigint ? 1000n : 1000,
        ctimeMs: options?.bigint ? 1000n : 1000,
        mtimeNs: options?.bigint ? 1_000_000_000n : undefined,
        ctimeNs: options?.bigint ? 1_000_000_000n : undefined
      });
      const io = {
        lstat(_path, options) {
          pathReads++;
          return metadata(pathReads === 1 ? originalInode : replacementInode, options);
        },
        open: async () => ({
          stat(options) {
            statReads++;
            return metadata(phase === 'open' ? replacementInode : originalInode, options);
          },
          read(buffer, offset, length, position) {
            bytes.copy(buffer, offset, position, position + length);
            return { bytesRead: length };
          },
          close() { closed = true; }
        })
      };
      await assert.rejects(hashRegularArtifact(join(process.cwd(), 'precise-fixture.hap'),
        { byteLength: bytes.length, sha256: digest(bytes) }, io), { code: 'RELEASE_ARTIFACT_CHANGED' });
      assert.ok(statReads > 0);
      assert.equal(closed, true);
    });
  }
});

test('artifact hashing requires an exact single BigInt link at every identity snapshot', async (t) => {
  const bytes = Buffer.from('same bytes and identity with changing link custody');
  for (const phase of ['before', 'opened', 'after', 'named']) {
    for (const links of [0n, 2n, 1]) {
      await t.test(`${phase} ${typeof links}:${links}`, async () => {
        let pathReads = 0;
        let statReads = 0;
        let closes = 0;
        const snapshot = (current) => ({
          isFile: () => true, isSymbolicLink: () => false,
          dev: 5n, ino: 2n ** 54n, nlink: current === phase ? links : 1n,
          size: BigInt(bytes.length), mtimeNs: 9n, ctimeNs: 9n
        });
        const io = {
          lstat(_path, options) {
            assert.deepEqual(options, { bigint: true });
            return snapshot(++pathReads === 1 ? 'before' : 'named');
          },
          open: async () => ({
            stat(options) {
              assert.deepEqual(options, { bigint: true });
              return snapshot(++statReads === 1 ? 'opened' : 'after');
            },
            read(buffer, offset, length, position) {
              bytes.copy(buffer, offset, position, position + length);
              return { bytesRead: length };
            },
            close() { closes++; }
          })
        };
        await assert.rejects(hashRegularArtifact(join(process.cwd(), 'custody-fixture.hap'),
          { byteLength: bytes.length, sha256: digest(bytes) }, io),
        { code: phase === 'before' ? 'RELEASE_ARTIFACT_INVALID' : 'RELEASE_ARTIFACT_CHANGED' });
        assert.equal(closes, phase === 'before' ? 0 : 1);
      });
    }
  }
});

test('credential readers access only approved names and erase buffers on success, partial reads, and operation failure', async () => {
  for (const failing of [false, 'read', 'operation']) {
    const first = Buffer.from('fixture-one');
    const second = Buffer.from('fixture-two');
    const names = [];
    const work = usingSecrets(['FIXTURE_ONE', 'FIXTURE_TWO'], (name) => {
      names.push(name);
      if (name === 'FIXTURE_TWO' && failing === 'read') throw new Error('private-read-diagnostic');
      return name === 'FIXTURE_ONE' ? first : second;
    }, (values) => {
      assert.equal(values.get('FIXTURE_ONE').toString(), 'fixture-one');
      if (failing === 'operation') throw new Error('fixture operation failure');
      return 'complete';
    });
    if (failing) await assert.rejects(work);
    else assert.equal(await work, 'complete');
    assert.deepEqual(names, ['FIXTURE_ONE', 'FIXTURE_TWO']);
    assert.deepEqual(first, Buffer.alloc(first.length));
    if (failing !== 'read') assert.deepEqual(second, Buffer.alloc(second.length));
  }
  await assert.rejects(usingSecrets(['FIXTURE_ONE', 'FIXTURE_ONE'], () => {}, () => {}),
    { code: 'RELEASE_CREDENTIAL_INVALID' });
  await assert.rejects(usingSecrets(['lowercase'], () => {}, () => {}), { code: 'RELEASE_CREDENTIAL_INVALID' });
  await assert.rejects(usingSecrets(['FIXTURE_ONE'], undefined, () => {}), { code: 'RELEASE_PROVIDER_REQUIRED' });
  await assert.rejects(usingSecrets(['FIXTURE_ONE'], () => 'immutable-string', () => {}),
    { code: 'RELEASE_CREDENTIAL_INVALID' });
  const oversized = Buffer.alloc(1024 * 1024 + 1, 7);
  await assert.rejects(usingSecrets(['FIXTURE_ONE'], () => oversized, () => {}),
    { code: 'RELEASE_CREDENTIAL_INVALID' });
  assert.deepEqual(oversized, Buffer.alloc(oversized.length));
});

test('actual Windows ACL setup restricts only a new synthetic workspace and supports inherited private files', async (t) => {
  const root = await temporaryRoot(t);
  const path = await fs.mkdtemp(join(root, 'orcasql-signing-'));
  if (process.platform === 'win32') {
    assert.deepEqual(await protectWindowsDirectory(path), { restricted: true, verified: true });
    await fs.writeFile(join(path, 'synthetic.fixture'), 'no-real-credentials', { mode: 0o600 });
    await assert.rejects(protectWindowsDirectory(path), { code: 'RELEASE_PRIVATE_ACL_REQUIRED' });
  } else {
    let invoked = false;
    const result = await protectWindowsDirectory(path, {
      systemRoot: root,
      invoke(_file, args, options) {
        invoked = true;
        assert.ok(args.includes('-NoProfile'));
        assert.ok(args[args.length - 1].includes('SetAccessRuleProtection'));
        assert.ok(args[args.length - 1].includes('GetAccessRules'));
        assert.equal(options.env.ORCASQL_PRIVATE_DIRECTORY, path);
        return { status: 0, signal: null, stdout: Buffer.from('{"restricted":true,"verified":true}') };
      }
    });
    assert.deepEqual(result, { restricted: true, verified: true });
    assert.equal(invoked, true);
  }
});

test('private ACL setup fails closed on existing paths, invocation failures, and incorrect readback', async (t) => {
  const root = await temporaryRoot(t);
  await assert.rejects(protectWindowsDirectory(root, { systemRoot: root }),
    { code: 'RELEASE_PRIVATE_ACL_REQUIRED' });
  const path = await fs.mkdtemp(join(root, 'orcasql-signing-'));
  for (const invoke of [
    () => { throw new Error('private-native-diagnostic'); },
    () => ({ status: 1, signal: null, stderr: Buffer.from('private-native-diagnostic') }),
    () => ({ status: 0, signal: null, stdout: Buffer.from('{"restricted":true,"verified":false}') }),
    () => ({ status: null, signal: 'SIGKILL', error: { code: 'ETIMEDOUT' } })
  ]) {
    await assert.rejects(protectWindowsDirectory(path, { systemRoot: root, invoke }), (error) => {
      assert.equal(error.code, 'RELEASE_PRIVATE_ACL_REQUIRED');
      assert.ok(!String(error.stack).includes('private-native-diagnostic'));
      return true;
    });
  }
});

test('private workspace cleanup refuses a distinct 64-bit inode even when Number would alias it', async (t) => {
  const root = await temporaryRoot(t);
  let operationFinished = false;
  let cleanupCalls = 0;
  const io = {
    ...fs,
    async lstat(path, options) {
      const value = await fs.lstat(path, options);
      if (basename(path).startsWith('orcasql-signing-')) {
        const inode = 2n ** 54n + (operationFinished ? 1n : 0n);
        value.ino = options?.bigint ? inode : Number(inode);
      }
      return value;
    },
    rm() { cleanupCalls++; assert.fail('must not delete a replaced directory'); }
  };
  await assert.rejects(withCredentialFiles({
    temporaryDirectory: root, files: [], approvedNames: [], fs: io, platform: 'win32',
    protectDirectory: () => ({ restricted: true, verified: true })
  }, () => {
    operationFinished = true;
    return 'complete';
  }), { code: 'RELEASE_CLEANUP_FAILED' });
  assert.equal(cleanupCalls, 0);
});

test('private credential staging uses exclusive owner-only files, canonical decoding and deterministic cleanup', async (t) => {
  const root = await temporaryRoot(t);
  const values = new Map([
    ['FIXTURE_BINARY', Buffer.from(Buffer.from([0, 1, 2, 255]).toString('base64'))],
    ['FIXTURE_TEXT', Buffer.from('fixture-text')]
  ]);
  const opens = [];
  const modes = [];
  const io = {
    ...fs,
    async open(path, flags, mode) {
      opens.push(flags);
      modes.push(mode);
      return fs.open(path, flags, mode);
    }
  };
  const result = await withCredentialFiles({
    temporaryDirectory: root,
    files: [
      { secretName: 'FIXTURE_BINARY', fileName: 'binary.fixture', encoding: 'base64', maximumBytes: 100 },
      { secretName: 'FIXTURE_TEXT', fileName: 'text.fixture', encoding: 'utf8', maximumBytes: 100 }
    ],
    approvedNames: [...values.keys()], readSecret: (name) => values.get(name),
    fs: io, platform: 'win32', protectDirectory: () => ({ restricted: true, verified: true })
  }, async ({ directory, credentialFiles, writePrivateFile }) => {
    assert.ok(basename(directory).startsWith('orcasql-signing-'));
    assert.deepEqual(await fs.readFile(credentialFiles.get('FIXTURE_BINARY')), Buffer.from([0, 1, 2, 255]));
    assert.equal(await fs.readFile(credentialFiles.get('FIXTURE_TEXT'), 'utf8'), 'fixture-text');
    await writePrivateFile('configuration.fixture', Buffer.from('fixture-configuration'));
    await assert.rejects(writePrivateFile('configuration.fixture', Buffer.from('overwrite')), { code: 'EEXIST' });
    for (const name of ['..\\escape', 'CON', 'AUX.fixture', 'trailing.']) {
      await assert.rejects(writePrivateFile(name, Buffer.from('unsafe')), { code: 'RELEASE_CREDENTIAL_INVALID' });
    }
    return 'complete';
  });
  assert.equal(result, 'complete');
  assert.ok(opens.every((flags) => (flags & constants.O_EXCL) !== 0));
  assert.ok(modes.every((mode) => mode === 0o600));
  assert.deepEqual(await fs.readdir(root), []);
  for (const value of values.values()) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('POSIX mode verification is explicit and never treated as Windows ACL verification', async (t) => {
  const root = await temporaryRoot(t);
  const modes = [];
  const io = {
    ...fs,
    async chmod(path, mode) { modes.push(mode); await fs.chmod(path, mode); },
    async lstat(path, options) {
      const value = await fs.lstat(path, options);
      value.mode = options?.bigint ? (value.mode & ~0o777n) | 0o700n : (value.mode & ~0o777) | 0o700;
      return value;
    },
    async open(...args) {
      const handle = await fs.open(...args);
      return {
        stat: async () => { const value = await handle.stat(); value.mode = (value.mode & ~0o777) | 0o600; return value; },
        writeFile: (...args) => handle.writeFile(...args), sync: () => handle.sync(), close: () => handle.close()
      };
    }
  };
  await withCredentialFiles({
    temporaryDirectory: root, files: [{ secretName: 'FIXTURE', fileName: 'fixture', encoding: 'utf8', maximumBytes: 30 }],
    approvedNames: ['FIXTURE'], readSecret: () => Buffer.from('fixture'), fs: io, platform: 'linux'
  }, () => 'complete');
  assert.deepEqual(modes, [0o700]);
  await assert.rejects(withCredentialFiles({
    temporaryDirectory: root, files: [], approvedNames: [], platform: 'win32', protectDirectory: null
  }, () => assert.fail('unverified ACL')), { code: 'RELEASE_PRIVATE_ACL_REQUIRED' });
});

test('credential failures at ACL, read, decode, write, operation and cleanup cannot return success or leak buffers', async (t) => {
  for (const failure of ['acl', 'read', 'base64', 'canonical-padding', 'empty', 'utf8',
    'maximum', 'write', 'operation', 'cleanup']) {
    await t.test(failure, async (subtest) => {
      const root = await temporaryRoot(subtest);
      const secret = failure === 'utf8' ? Buffer.from([0xff]) :
        Buffer.from(failure === 'base64' ? '!bad!' : failure === 'canonical-padding' ? 'Zh==' :
          failure === 'empty' ? '' : Buffer.from('fixture').toString('base64'));
      let reads = 0;
      let cleanup = 0;
      const io = {
        ...fs,
        async rm(...args) {
          cleanup++;
          if (failure === 'cleanup') throw new Error('sensitive-cleanup-diagnostic');
          return fs.rm(...args);
        },
        async open(...args) {
          if (failure === 'write') throw new Error('sensitive-write-diagnostic');
          return fs.open(...args);
        }
      };
      await assert.rejects(withCredentialFiles({
        temporaryDirectory: root, approvedNames: ['FIXTURE'], fs: io, platform: 'win32',
        protectDirectory: () => ({ restricted: true, verified: failure !== 'acl' }),
        files: [{ secretName: 'FIXTURE', fileName: 'fixture', encoding: failure === 'utf8' ? 'utf8' : 'base64',
          maximumBytes: failure === 'maximum' ? 1 : 100 }],
        readSecret: () => {
          reads++;
          if (failure === 'read') throw new Error('sensitive-read-diagnostic');
          return secret;
        }
      }, async ({ directory }) => {
        await fs.mkdir(join(directory, 'nested'));
        await fs.writeFile(join(directory, 'nested', 'fixture'), 'synthetic');
        if (failure === 'operation') throw new Error('sensitive-operation-diagnostic');
        return 'complete';
      }), (error) => {
        assert.match(error.code, /^RELEASE_/);
        assert.ok(!String(error.stack).includes('sensitive-'));
        if (failure === 'cleanup') assert.equal(error.code, 'RELEASE_CLEANUP_FAILED');
        return true;
      });
      assert.equal(cleanup, 1);
      if (failure === 'acl') assert.equal(reads, 0);
      else if (failure !== 'read') assert.deepEqual(secret, Buffer.alloc(secret.length));
      if (failure !== 'cleanup') assert.deepEqual(await fs.readdir(root), []);
    });
  }
});

test('unsafe credential paths, duplicate descriptors and unapproved names fail before any staging or reads', async (t) => {
  const root = await temporaryRoot(t);
  for (const descriptor of [
    { fileName: '..\\escape' }, { fileName: 'NUL' }, { fileName: 'secret.' },
    { fileName: 'CON.fixture' }, { secretName: 'UNAPPROVED' }, { encoding: 'hex' }, { maximumBytes: 0 }
  ]) {
    const file = { secretName: 'FIXTURE', fileName: 'fixture', encoding: 'base64', maximumBytes: 100, ...descriptor };
    await assert.rejects(withCredentialFiles({
      temporaryDirectory: root, files: [file], approvedNames: ['FIXTURE'],
      readSecret: () => assert.fail('invalid credential read')
    }, () => assert.fail('invalid operation')));
  }
  const file = { secretName: 'FIXTURE', fileName: 'fixture', encoding: 'base64', maximumBytes: 100 };
  await assert.rejects(withCredentialFiles({
    temporaryDirectory: root, files: [file, file], approvedNames: ['FIXTURE']
  }, () => {}), { code: 'RELEASE_CREDENTIAL_INVALID' });
  assert.deepEqual(await fs.readdir(root), []);
});

test('bounded child process uses no shell or ambient environment and suppresses all child output', async (t) => {
  const root = await temporaryRoot(t);
  const command = { file: process.execPath, args: ['-e', 'process.stdout.write("fixture")'], cwd: root, environment: [] };
  const limits = { processTimeoutMs: 5000, maximumOutputBytes: 64 * 1024 };
  assert.deepEqual(runBoundedProcess(command, limits), { exitCode: 0 });
  const raw = Buffer.from('sensitive-process-diagnostic');
  assert.deepEqual(runBoundedProcess(command, limits, (_file, _args, options) => {
    assert.equal(options.shell, false);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal(options.timeout, 5000);
    assert.deepEqual(Object.keys(options.env), []);
    return { status: 0, signal: null, stdout: raw, stderr: raw };
  }), { exitCode: 0 });
  assert.deepEqual(raw, Buffer.alloc(raw.length));
  for (const [result, code] of [
    [{ status: 9, signal: null }, 'RELEASE_PROCESS_FAILED'],
    [{ status: 0, signal: 'SIGTERM' }, 'RELEASE_PROCESS_FAILED'],
    [{ error: { code: 'ETIMEDOUT' } }, 'RELEASE_PROCESS_TIMEOUT'],
    [{ error: { code: 'ENOBUFS' } }, 'RELEASE_PROCESS_OUTPUT_LIMIT'],
    [undefined, 'RELEASE_PROCESS_FAILED']
  ]) {
    assert.throws(() => runBoundedProcess(command, limits, () => result), { code });
  }
  assert.throws(() => runBoundedProcess(command, limits, () => { throw new Error('sensitive-spawn-diagnostic'); }),
    { code: 'RELEASE_PROCESS_FAILED' });
  assert.throws(() => runBoundedProcess({ ...command, file: join(root, 'script.cmd') }, limits),
    { code: 'RELEASE_COMMAND_INVALID' });
  assert.throws(() => runBoundedProcess({ ...command, args: 'interpolated command' }, limits),
    { code: 'RELEASE_COMMAND_INVALID' });
  assert.throws(() => runBoundedProcess({ ...command, file: join(root, 'cmd.exe') }, limits),
    { code: 'RELEASE_COMMAND_INVALID' });
  assert.throws(() => runBoundedProcess({ ...command, environment: new Proxy({}, {
    ownKeys() { assert.fail('ambient environment enumeration'); }
  }) }, limits), { code: 'RELEASE_COMMAND_INVALID' });
  for (const name of ['NODE_OPTIONS', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'LD_PRELOAD']) {
    assert.throws(() => runBoundedProcess({ ...command, environment: [{ name, value: 'forbidden' }] }, limits),
      { code: 'RELEASE_COMMAND_INVALID' });
  }
  assert.throws(() => runBoundedProcess({ ...command, args: ['-e', 'setTimeout(() => {}, 100000)'] },
    { ...limits, processTimeoutMs: 50 }), { code: 'RELEASE_PROCESS_TIMEOUT' });
  assert.throws(() => runBoundedProcess({ ...command, args: ['-e', 'process.stdout.write("x".repeat(65536))'] },
    { ...limits, maximumOutputBytes: 32 }), { code: 'RELEASE_PROCESS_OUTPUT_LIMIT' });
});

test('installed-SDK command builders use verified option spelling and private Java argument files, not password argv', async (t) => {
  const fixture = await sdkFixture(t);
  let saved;
  const command = await buildSdkSigningCommand({
    ...fixture,
    writePrivateFile: async (name, bytes) => {
      saved = Buffer.from(bytes);
      await fs.writeFile(join(fixture.directory, name), bytes);
      return join(fixture.directory, name);
    }
  });
  assert.deepEqual(command.args, [`@${join(fixture.directory, 'java-sign.args')}`]);
  assert.ok(!JSON.stringify(command).includes('fixture-password'));
  const argumentsText = saved.toString();
  for (const option of ['"sign-app"', '"localSign"', '"-compatibleVersion"', '"-profileSigned"', '"-keystorePwd"', '"-keyPwd"']) {
    assert.ok(argumentsText.includes(option));
  }
  assert.ok(argumentsText.includes('"fixture-password \\"quoted\\" \\\\slash"'));
  saved.fill(0);
  const verifier = buildSdkVerificationCommand({
    sdk: fixture.sdk, directory: fixture.directory, inputPath: fixture.outputPath,
    certificatePath: join(fixture.directory, 'verified-chain.cer'),
    profilePath: join(fixture.directory, 'verified-profile.p7b')
  });
  assert.ok(verifier.args.includes('-outCertChain'));
  assert.ok(!verifier.args.includes('-outCertchain'));
  assert.equal(verifier.args[2], 'verify-app');
});

test('Java argument encoding preserves quoted special characters and refuses every ASCII control character', () => {
  const values = ['--disable-@files', '@leading', '#comment-like', 'space and "quote"', 'trailing\\',
    '\\n is literal', "'single quotes'", '&|$;*<>%', ''];
  const encoded = encodeJavaArguments(values);
  assert.deepEqual(encoded.toString().trimEnd().split('\n').map((line) => JSON.parse(line)), values);
  encoded.fill(0);
  for (const code of [...Array.from({ length: 32 }, (_, index) => index), 127]) {
    assert.throws(() => encodeJavaArguments([`fixture${String.fromCharCode(code)}value`]),
      { code: 'RELEASE_COMMAND_INVALID' });
  }
  assert.throws(() => encodeJavaArguments([]), { code: 'RELEASE_COMMAND_INVALID' });
});

test('private argument preparation rejects control-character passwords and cleans the complete staging workspace', async (t) => {
  const fixture = await sdkFixture(t);
  const root = await temporaryRoot(t);
  const values = new Map(Object.values(fixture.sdk.credentialNames)
    .map((name) => [name, Buffer.from(name.endsWith('PASSWORD') ? 'fixture\tpassword' : 'synthetic-material')]));
  await assert.rejects(withCredentialFiles({
    temporaryDirectory: root,
    files: [...values.keys()].map((secretName) => ({
      secretName, fileName: `${secretName}.fixture`, encoding: 'utf8', maximumBytes: 1024
    })),
    approvedNames: [...values.keys()], readSecret: (name) => values.get(name),
    platform: 'win32', protectDirectory: () => ({ restricted: true, verified: true })
  }, ({ directory, credentialFiles, writePrivateFile }) => buildSdkSigningCommand({
    sdk: fixture.sdk, directory, credentialFiles, writePrivateFile,
    inputPath: join(directory, 'input.hap'), outputPath: join(directory, 'output.hap')
  })), { code: 'RELEASE_CREDENTIAL_INVALID' });
  assert.deepEqual(await fs.readdir(root), []);
  for (const value of values.values()) assert.deepEqual(value, Buffer.alloc(value.length));
});

test('SDK command preparation rejects wrong tool identity, mapping, password encoding and unsafe output', async (t) => {
  for (const change of [
    (f) => { f.sdk.apiLevel = 24; },
    (f) => { f.sdk.toolchainVersion = '6.1.1.125'; },
    (f) => { f.sdk.signToolSha256 = '9'.repeat(64); },
    (f) => { f.sdk.keyAlias = 'key\noption'; },
    (f) => { f.sdk.credentialNames.profile = 'UNKNOWN'; },
    async (f) => { await fs.writeFile(f.credentialFiles.get('STORE_PASSWORD'), Buffer.from([0xff])); }
  ]) {
    await t.test('reject unsupported command', async (subtest) => {
      const fixture = await sdkFixture(subtest);
      await change(fixture);
      await assert.rejects(buildSdkSigningCommand({
        ...fixture, writePrivateFile: () => assert.fail('unsafe argument file creation')
      }));
    });
  }
  const fixture = await sdkFixture(t);
  await assert.rejects(buildSdkSigningCommand({
    ...fixture, writePrivateFile: () => { throw new Error('sensitive-command-diagnostic'); }
  }), { code: 'RELEASE_COMMAND_INVALID' });
  assert.throws(() => buildSdkVerificationCommand({
    ...fixture, certificatePath: fixture.inputPath, profilePath: fixture.inputPath
  }), { code: 'RELEASE_COMMAND_INVALID' });
});

test('publication evidence default uses the trusted checker and rejects blocked/missing campaign without publishing', async (t) => {
  const root = await temporaryRoot(t);
  const identity = { releaseTag: 'fixture-v1', sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  await assert.rejects(verifyPublicationEvidence({ root }, identity, {}), { code: 'RELEASE_EVIDENCE_REQUIRED' });
  const path = join(root, 'release', 'evidence', 'mysql-v1');
  await fs.mkdir(path, { recursive: true });
  await fs.writeFile(join(path, 'campaign.json'), '{"status":"blocked"}');
  await assert.rejects(verifyPublicationEvidence({ root }, identity, {}), { code: 'RELEASE_EVIDENCE_REQUIRED' });
});

test('publication evidence root checkpoints surround evidence access without masking root mismatch', async (t) => {
  const root = await temporaryRoot(t);
  const identity = { releaseTag: 'fixture-v1', sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  const artifact = { fileName: 'fixture.hap', byteLength: 7, sha256: 'd'.repeat(64) };
  const failure = Object.assign(new Error('Release adapter root must match the admitted repository'),
    { code: 'RELEASE_ROOT_MISMATCH' });
  for (const failAt of [0, 1, 2]) {
    let checks = 0;
    let reads = 0;
    const adapter = {
      root,
      async verifyRoot() { if (++checks === failAt) throw failure; },
      readCampaign() {
        reads++;
        return {
          status: 'executed', gitCommit: identity.sourceCommit, sourceFingerprint: identity.sourceFingerprint,
          signedRuns: [{ signedArtifact: { ...artifact, releaseTag: identity.releaseTag, sourceCommit: identity.sourceCommit } }]
        };
      },
      validateCampaign: () => []
    };
    const operation = verifyPublicationEvidence(adapter, identity, artifact);
    if (failAt === 0) await operation;
    else await assert.rejects(operation, (error) => error === failure);
    assert.equal(checks, failAt === 1 ? 1 : 2);
    assert.equal(reads, failAt === 1 ? 0 : 1);
  }
  let checks = 0;
  await assert.rejects(verifyPublicationEvidence({
    root, async verifyRoot() { if (++checks === 2) throw failure; },
    readCampaign() { throw new Error('unavailable evidence'); }
  }, identity, artifact), (error) => error === failure);
  assert.equal(checks, 2);
});

test('default campaign link rejection retains both root checkpoints and does not mask root replacement', async (t) => {
  const root = await temporaryRoot(t);
  const directory = join(root, 'release', 'evidence', 'mysql-v1');
  await fs.mkdir(directory, { recursive: true });
  const record = join(directory, 'campaign.json');
  await fs.writeFile(record, '{}');
  await fs.link(record, join(root, 'foreign-campaign-alias.json'));
  const identity = { releaseTag: 'fixture-v1', sourceCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64) };
  const failure = Object.assign(new Error('Release adapter root must match the admitted repository'),
    { code: 'RELEASE_ROOT_MISMATCH' });
  for (const rootChanged of [false, true]) {
    let checks = 0;
    await assert.rejects(verifyPublicationEvidence({
      root,
      async verifyRoot() { if (++checks === 2 && rootChanged) throw failure; },
      validateCampaign() { assert.fail('untrusted file must not reach evidence validation'); }
    }, identity, {}), (error) => rootChanged ? error === failure : error.code === 'RELEASE_EVIDENCE_REQUIRED');
    assert.equal(checks, 2);
  }
});

async function temporaryRoot(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-credentials-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function sdkFixture(t) {
  const directory = await temporaryRoot(t);
  const jar = Buffer.from('synthetic-tool-identity-not-executable');
  const signToolPath = join(directory, 'hap-sign-tool.jar');
  await fs.writeFile(signToolPath, jar);
  const credentialNames = {
    storeFile: 'STORE_FILE', storePassword: 'STORE_PASSWORD', keyPassword: 'KEY_PASSWORD',
    certpath: 'CERTIFICATE', profile: 'PROFILE'
  };
  const credentialFiles = new Map();
  for (const name of Object.values(credentialNames)) {
    const path = join(directory, `${name}.fixture`);
    await fs.writeFile(path, name.endsWith('PASSWORD') ? 'fixture-password "quoted" \\slash' : 'synthetic-material');
    credentialFiles.set(name, path);
  }
  return {
    directory, credentialFiles, inputPath: join(directory, 'input.hap'), outputPath: join(directory, 'output.hap'),
    sdk: {
      toolchainVersion: '26.0.0.105', apiLevel: 26, compatibleVersion: 24, keyAlias: 'fixture-key',
      javaPath: join(directory, process.platform === 'win32' ? 'java.exe' : 'java'),
      signToolPath, signToolByteLength: jar.length, signToolSha256: digest(jar), credentialNames
    }
  };
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
