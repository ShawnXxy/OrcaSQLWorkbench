import assert from 'node:assert/strict';
import nativeFs from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { sha256 } from '../shared/release-io.mjs';
import { downloadToolchainZip, extractToolchainZip, toolchainZipLimits } from './toolchain-zip.mjs';
import { makeZip } from '../test-fixtures/toolchain-test-fixtures.mjs';

test('streams ZIP64 members with spaces without changing the ordinary archive reader', async (t) => {
  const fixture = await archiveFixture(t, [
    { name: 'tools/bin/hvigorw.bat', data: 'synthetic-wrapper' },
    { name: 'tools/license notices.txt', data: 'synthetic-license' }
  ], true);
  const result = await fixture.extract();
  assert.equal(await readFile(join(result.path, 'tools', 'license notices.txt'), 'utf8'), 'synthetic-license');
  assert.equal(result.entries.length, 2);
  await result.validate();
  await result.cleanup();
  await assert.rejects(stat(result.path), { code: 'ENOENT' });
});

test('extracts and validates empty files and explicit directory entries', { timeout: 5000 }, async (t) => {
  const fixture = await archiveFixture(t, [
    { name: 'tools/', data: '', mode: 0o040700 },
    { name: 'tools/empty', data: '' },
    { name: 'tools/nonempty', data: 'fixture' }
  ], true);
  const result = await fixture.extract();
  assert.equal((await stat(join(result.path, 'tools', 'empty'))).size, 0);
  await result.validate();
  await result.cleanup();
});

test('archive descriptors close exactly once on success and every ZIP setup failure stage', async (t) => {
  for (const stage of ['success', 'digest', 'zip-open', 'entries', 'crc']) {
    await t.test(stage, async (subtest) => {
      const fixture = await archiveFixture(subtest, [{
        name: stage === 'entries' ? '../unsafe' : 'tool/file',
        data: 'synthetic',
        badCrc: stage === 'crc'
      }], true);
      if (stage === 'digest') fixture.limits.sha256 = 'a'.repeat(64);
      if (stage === 'zip-open') {
        fixture.bytes = Buffer.from('invalid synthetic ZIP');
        await writeFile(join(fixture.root, 'archive.zip'), fixture.bytes);
        fixture.limits = archiveLimits(fixture.bytes);
      }
      const archive = join(fixture.root, 'archive.zip');
      const originalOpen = nativeFs.openSync;
      const originalClose = nativeFs.close;
      const originalCloseSync = nativeFs.closeSync;
      let descriptor;
      let closes = 0;
      nativeFs.openSync = (...args) => {
        const fd = originalOpen(...args);
        if (args[0] === archive) descriptor = fd;
        return fd;
      };
      nativeFs.close = (fd, callback) => {
        if (fd === descriptor) closes++;
        return originalClose(fd, callback);
      };
      nativeFs.closeSync = (fd) => {
        if (fd === descriptor) closes++;
        return originalCloseSync(fd);
      };
      syncBuiltinESMExports();
      let result;
      try {
        if (stage === 'success') result = await fixture.extract();
        else await assert.rejects(fixture.extract());
        assert.equal(typeof descriptor, 'number');
        assert.throws(() => nativeFs.fstatSync(descriptor), { code: 'EBADF' });
        assert.equal(closes, 1);
      } finally {
        nativeFs.openSync = originalOpen;
        nativeFs.close = originalClose;
        nativeFs.closeSync = originalCloseSync;
        syncBuiltinESMExports();
      }
      await result?.cleanup();
    });
  }
});

test('creates missing destination parents and removes only the directories it owns', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'tool/file', data: 'fixture' }], true);
  await mkdir(join(fixture.root, 'existing'));
  await writeFile(join(fixture.root, 'existing', 'keep'), 'user-owned');
  const result = await extractToolchainZip({
    root: fixture.root, archivePath: 'archive.zip', destination: 'existing/nested/cache/installed',
    limits: fixture.limits
  });
  assert.equal(await readFile(join(result.path, 'tool', 'file'), 'utf8'), 'fixture');
  await result.cleanup();
  await assert.rejects(stat(join(fixture.root, 'existing', 'nested')), { code: 'ENOENT' });
  assert.equal(await readFile(join(fixture.root, 'existing', 'keep'), 'utf8'), 'user-owned');
});

test('preserves a replaced extraction ancestor instead of deleting its contents', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'file', data: 'fixture' }]);
  const result = await extractToolchainZip({
    root: fixture.root, archivePath: 'archive.zip', destination: 'nested/installed', limits: fixture.limits
  });
  await rename(join(fixture.root, 'nested'), join(fixture.root, 'original-parent'));
  await mkdir(join(fixture.root, 'nested', 'installed'), { recursive: true });
  await writeFile(join(fixture.root, 'nested', 'installed', 'keep'), 'foreign');
  await assert.rejects(result.cleanup(), /identity changed/);
  assert.equal(await readFile(join(fixture.root, 'nested', 'installed', 'keep'), 'utf8'), 'foreign');
  assert.equal(await readFile(join(fixture.root, 'original-parent', 'installed', 'file'), 'utf8'), 'fixture');
});

test('rejects unsafe, case-colliding, linked, and encrypted members before creating a destination', async (t) => {
  for (const entries of [
    [{ name: '../escape' }], [{ name: 'a\\escape' }], [{ name: 'C:/escape' }],
    [{ name: 'a/NUL.txt' }], [{ name: '/root' }], [{ name: 'a./file' }],
    [{ name: 'a' }, { name: 'A' }], [{ name: 'a' }, { name: 'a/file' }],
    [{ name: 'a/file' }, { name: 'a' }],
    [{ name: 'a/', data: '', mode: 0o040700 }, { name: 'a/', data: '', mode: 0o040700 }],
    [{ name: 'symbolic', mode: 0o120777 }], [{ name: 'encrypted', flags: 1 }]
  ]) {
    const fixture = await archiveFixture(t, entries);
    await assert.rejects(fixture.extract());
    await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('rejects implicit ancestor case collisions before creating a destination', async (t) => {
  for (const names of [
    ['A/x', 'a/y'], ['tools/A/x', 'tools/a/y'], ['A/', 'a/y'], ['a/x', 'A/']
  ]) {
    await t.test(names.join(', '), async (subtest) => {
      const fixture = await archiveFixture(subtest, names.map((name) =>
        ({ name, data: '', mode: name.endsWith('/') ? 0o040700 : 0o100600 })), true);
      await assertRejectedBeforeDestination(fixture);
    });
  }
});

test('implicit directories and files share the manifest entry limit without leaking a workspace', async (t) => {
  for (const { names, maximumEntries } of [
    { names: ['a/b'], maximumEntries: 1 },
    { names: ['a/b/c'], maximumEntries: 2 },
    { names: ['a/x', 'a/y'], maximumEntries: 2 },
    { names: ['a/b/'], maximumEntries: 1 }
  ]) {
    await t.test(names.join(', '), async (subtest) => {
      const fixture = await archiveFixture(subtest, names.map((name) =>
        ({ name, data: '', mode: name.endsWith('/') ? 0o040700 : 0o100600 })), true);
      fixture.limits.maximumEntries = maximumEntries;
      await assertRejectedBeforeDestination(fixture);
    });
  }
});

test('accepts a manifest at its exact limit with explicit directories after their children', async (t) => {
  const fixture = await archiveFixture(t, [
    { name: 'a/b/c', data: 'fixture' }, { name: 'a/', data: '', mode: 0o040700 },
    { name: 'a/b/', data: '', mode: 0o040700 }
  ], true);
  fixture.limits.maximumEntries = 3;
  const result = await fixture.extract();
  assert.equal(await readFile(join(result.path, 'a', 'b', 'c'), 'utf8'), 'fixture');
  await result.validate();
  await result.cleanup();
  await assert.rejects(stat(result.path), { code: 'ENOENT' });
});

test('rejects archive digest, compressed size, entry count and expansion-limit violations', async (t) => {
  for (const change of [
    (f) => { f.limits.sha256 = 'a'.repeat(64); },
    (f) => { f.limits.maximumBytes = f.bytes.length - 1; },
    (f) => { f.limits.maximumEntries = 1; },
    (f) => { f.limits.maximumExpandedBytes = 2; },
    (f) => { f.limits.maximumEntryBytes = 1; }
  ]) {
    const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello' }, { name: 'b', data: 'world' }]);
    change(fixture);
    await assert.rejects(fixture.extract());
    await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
  }
});

test('does not read a hard-linked archive or overwrite an existing destination', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello' }]);
  await link(join(fixture.root, 'archive.zip'), join(fixture.root, 'alias.zip'));
  await assert.rejects(fixture.extract(), /single-link/);
  await rm(join(fixture.root, 'alias.zip'));
  await mkdir(join(fixture.root, 'installed'));
  await writeFile(join(fixture.root, 'installed', 'keep'), 'user-owned');
  await assert.rejects(fixture.extract());
  assert.equal(await readFile(join(fixture.root, 'installed', 'keep'), 'utf8'), 'user-owned');
});

test('validates member CRC32 and never reports corrupt extraction as successful', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello', badCrc: true }]);
  await assert.rejects(fixture.extract(), /Toolchain/);
});

test('preserves a modified extraction tree instead of deleting foreign content', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello' }]);
  const result = await fixture.extract();
  await writeFile(join(result.path, 'a'), 'changed');
  await assert.rejects(result.validate(), /contents changed/);
  await assert.rejects(result.cleanup(), /contents changed/);
  assert.equal(await readFile(join(result.path, 'a'), 'utf8'), 'changed');
});

test('reuses verified digests only while file identity and metadata remain unchanged', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello' }]);
  const result = await fixture.extract();
  const originalOpen = nativeFs.promises.open;
  let reads = 0;
  nativeFs.promises.open = (...args) => {
    reads++;
    return originalOpen(...args);
  };
  syncBuiltinESMExports();
  try {
    await result.validate();
    assert.equal(reads, 0);
  } finally {
    nativeFs.promises.open = originalOpen;
    syncBuiltinESMExports();
  }
  const path = join(result.path, 'a');
  const before = await stat(path);
  await writeFile(path, 'world');
  await utimes(path, before.atime, before.mtime);
  await assert.rejects(result.validate(), /contents changed/);
  await assert.rejects(result.cleanup(), /contents changed/);
});

test('rejects a replaced parent directory even when it points at the original files', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a/b/file', data: 'hello' }]);
  const result = await fixture.extract();
  const moved = join(fixture.root, 'moved-parent');
  await rename(join(result.path, 'a'), moved);
  await symlink(moved, join(result.path, 'a'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(result.validate());
  await assert.rejects(result.cleanup());
  assert.equal(await readFile(join(moved, 'b', 'file'), 'utf8'), 'hello');
});

test('downloads exact bytes to an exclusive file while enforcing digest and limits', async (t) => {
  const root = await temporaryRoot(t);
  const bytes = Buffer.from('synthetic archive bytes');
  const limits = archiveLimits(bytes);
  const observed = [];
  const result = await downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip', limits,
    requestTimeoutMs: 1000, fetch: async (url, options) => {
      observed.push({ url, redirect: options.redirect });
      return { status: 200, body: Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]) };
    }
  });
  assert.deepEqual(await readFile(result.path), bytes);
  assert.deepEqual(observed, [{ url: 'https://download.invalid/archive.zip', redirect: 'error' }]);
  await assert.rejects(downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip', limits,
    requestTimeoutMs: 1000, fetch() { throw new Error('must not fetch an existing target'); }
  }));
  assert.deepEqual(await readFile(result.path), bytes);
});

test('download handles retain creation identity across validation, extraction, and cleanup', async (t) => {
  const root = await temporaryRoot(t);
  const bytes = makeZip([{ name: 'tool/file', data: 'fixture' }], true);
  const limits = archiveLimits(bytes);
  const result = await downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip',
    limits, requestTimeoutMs: 1000, fetch: async () => new Response(bytes)
  });
  assert.deepEqual(Object.keys(result), ['path', 'byteLength', 'sha256']);
  assert.equal(Object.isFrozen(result.identity), true);
  await result.validate();
  await rename(result.path, join(root, 'retained.zip'));
  await writeFile(result.path, bytes);
  await assert.rejects(result.validate(), /identity or contents changed/);
  await assert.rejects(extractToolchainZip({
    root, archivePath: 'download.zip', destination: 'installed', limits,
    expectedArchiveIdentity: result.identity
  }), /identity changed before extraction/);
  await assert.rejects(result.cleanup(), /identity or contents changed/);
  assert.deepEqual(await readFile(result.path), bytes);
  await assert.rejects(stat(join(root, 'installed')), { code: 'ENOENT' });
});

test('download cleanup is idempotent and preserves modified content on the original inode', async (t) => {
  const root = await temporaryRoot(t);
  const bytes = Buffer.from('fixture');
  const acquire = (destination) => downloadToolchainZip({
    root, destination, url: 'https://download.invalid/archive.zip', limits: archiveLimits(bytes),
    requestTimeoutMs: 1000, fetch: async () => new Response(bytes)
  });
  const removable = await acquire('remove.zip');
  await removable.cleanup();
  await removable.cleanup();
  await assert.rejects(stat(removable.path), { code: 'ENOENT' });
  const modified = await acquire('changed.zip');
  await writeFile(modified.path, 'changed');
  await assert.rejects(modified.cleanup(), /contents changed/);
  assert.equal(await readFile(modified.path, 'utf8'), 'changed');
});

test('download failures remove only the owned staging file and do not expose the URL', async (t) => {
  const bytes = Buffer.from('fixture');
  for (const kind of ['digest', 'overflow', 'http', 'transport']) {
    const root = await temporaryRoot(t);
    const limits = archiveLimits(bytes);
    if (kind === 'digest') limits.sha256 = 'a'.repeat(64);
    if (kind === 'overflow') limits.maximumBytes = bytes.length - 1;
    const failure = await downloadToolchainZip({
      root, destination: 'download.zip', url: 'https://download.invalid/private-canary.zip',
      limits, requestTimeoutMs: 1000, fetch: async () => {
        if (kind === 'transport') throw new Error('private-canary');
        return { status: kind === 'http' ? 403 : 200, body: Readable.from([bytes]) };
      }
    }).then(() => undefined, (error) => error);
    assert(failure instanceof Error);
    assert.doesNotMatch(failure.message, /private-canary/);
    await assert.rejects(stat(join(root, 'download.zip')), { code: 'ENOENT' });
  }
});

test('download budgets use intrinsic byte lengths instead of chunk-owned properties', async (t) => {
  const root = await temporaryRoot(t);
  const bytes = Buffer.from('synthetic archive');
  const chunk = Buffer.from(bytes);
  let foreignReads = 0;
  for (const key of ['length', 'byteLength', 'buffer', 'byteOffset', 'valueOf']) {
    Object.defineProperty(chunk, key, { get() { foreignReads++; throw new Error('private-byte-hook'); } });
  }
  const result = await downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip',
    limits: archiveLimits(bytes), requestTimeoutMs: 1000,
    fetch: async () => ({ status: 200, body: { async *[Symbol.asyncIterator]() { yield chunk; } } })
  });
  assert.equal(foreignReads, 0);
  assert.deepEqual(await readFile(result.path), bytes);
});

test('download timeouts reject unresponsive transports and prevent late writes', async (t) => {
  const root = await temporaryRoot(t);
  const bytes = Buffer.from('fixture');
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  await assert.rejects(downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip',
    limits: archiveLimits(bytes), requestTimeoutMs: 20, fetch: () => pending
  }), /timeout/);
  await assert.rejects(stat(join(root, 'download.zip')), { code: 'ENOENT' });
  finish({ status: 200, body: Readable.from([bytes]) });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(stat(join(root, 'download.zip')), { code: 'ENOENT' });
});

test('download does not access a rejected HTTP response body', async (t) => {
  const root = await temporaryRoot(t);
  let bodyReads = 0;
  await assert.rejects(downloadToolchainZip({
    root, destination: 'download.zip', url: 'https://download.invalid/archive.zip',
    limits: archiveLimits(Buffer.from('fixture')), requestTimeoutMs: 1000,
    fetch: async () => ({
      status: 403,
      get body() { bodyReads++; throw new Error('private-response-body'); }
    })
  }), /Toolchain download failed/);
  assert.equal(bodyReads, 0);
});

test('failed policy verification prevents extraction from creating its destination', async (t) => {
  const fixture = await archiveFixture(t, [{ name: 'a', data: 'hello' }]);
  await assert.rejects(extractToolchainZip({
    root: fixture.root, archivePath: 'archive.zip', destination: 'installed', limits: fixture.limits,
    verifyRoot: async () => { throw new Error('fixture policy changed'); }
  }));
  await assert.rejects(stat(join(fixture.root, 'installed')), { code: 'ENOENT' });
});

test('refuses signed URLs and incompatible archive contracts without reading credentials', async (t) => {
  const root = await temporaryRoot(t);
  for (const url of ['http://download.invalid/a.zip', 'https://user:password@download.invalid/a.zip',
    'https://download.invalid/a.zip?token=private', 'https://localhost/a.zip', 'https://127.0.0.1/a.zip']) {
    await assert.rejects(downloadToolchainZip({
      root, destination: 'download.zip', url, limits: archiveLimits(Buffer.from('a')),
      requestTimeoutMs: 1000, fetch() { throw new Error('fetch must not run'); }
    }));
  }
  assert.throws(() => toolchainZipLimits({ ...archiveLimits(Buffer.from('a')), maximumBytes: 4 * 1024 ** 3 + 1 }));
  assert.throws(() => toolchainZipLimits({ ...archiveLimits(Buffer.from('a')), storage: 'unknown' }));
});

async function temporaryRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-toolchain-zip-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return root;
}

async function assertRejectedBeforeDestination(fixture) {
  const destination = join(fixture.root, 'installed');
  const originalMkdir = nativeFs.promises.mkdir;
  let creationAttempted = false;
  nativeFs.promises.mkdir = (...args) => {
    if (args[0] === destination) creationAttempted = true;
    return originalMkdir(...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.extract());
    assert.equal(creationAttempted, false);
  } finally {
    nativeFs.promises.mkdir = originalMkdir;
    syncBuiltinESMExports();
  }
  await assert.rejects(stat(destination), { code: 'ENOENT' });
}

async function archiveFixture(t, entries, zip64 = false) {
  const root = await temporaryRoot(t);
  const bytes = makeZip(entries, zip64);
  await writeFile(join(root, 'archive.zip'), bytes);
  const fixture = { root, bytes, limits: archiveLimits(bytes) };
  fixture.extract = () => extractToolchainZip({
    root, archivePath: 'archive.zip', destination: 'installed', limits: fixture.limits
  });
  return fixture;
}

function archiveLimits(bytes) {
  return { format: 'zip', storage: 'file-backed-zip-v1', sha256: sha256(bytes),
    maximumBytes: bytes.length, maximumEntries: 100, maximumExpandedBytes: 1024 * 1024,
    maximumEntryBytes: 1024 * 1024 };
}
