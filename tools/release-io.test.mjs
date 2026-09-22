import assert from 'node:assert/strict';
import { promises as mutableFs } from 'node:fs';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import test from 'node:test';
import { crc32, extractArchive, extractArchiveWithCleanup, inspectArchive, inspectArtifact, integer, object,
  pathWithin, readFileForReplacement, readFileWithin, readJsonWithin, relativePath, replaceFiles, sha256
} from './release-io.mjs';

const limits = { format: 'zip', maximumEntries: 100, maximumEntryBytes: 4096, maximumExpandedBytes: 65536 };

test('validates bounded scalar and portable path contracts', () => {
  assert.equal(integer(4, 'value', 4), 4);
  assert.equal(integer(0, 'value', 4, 0), 0);
  for (const value of [0, 5, -1, 1.1, NaN, Infinity, '1']) {
    assert.throws(() => integer(value, 'value', 4), /integer/);
  }
  assert.deepEqual(object({ x: 1 }, 'value'), { x: 1 });
  for (const value of [undefined, null, [], 1]) assert.throws(() => object(value, 'value'));
  assert.equal(relativePath('sdk/bin/tool.sh'), 'sdk/bin/tool.sh');
  for (const path of ['', '/absolute', '../escape', 'a/../b', './a', 'a//b', 'C:/a', 'a\\b',
    'CON.txt', 'aux', 'com1.log', 'NUL', 'a.', 'a ', 'a:b', 'a?b', 'a\nb', 'a\u0000b', 'x'.repeat(1025)]) {
    assert.throws(() => relativePath(path), /safe portable/);
  }
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('reads bounded regular inputs and rejects links, aliases, and missing paths', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'input.json'), '{"value":1}');
  assert.deepEqual(await readJsonWithin(root, 'input.json'), { value: 1 });
  assert.equal((await readFileWithin(root, 'input.json')).bytes.toString(), '{"value":1}');
  await assert.rejects(readFileWithin(root, 'input.json', 2), /bounded regular/);
  await assert.rejects(readFileWithin(root, 'input.json', 0), /integer/);
  await assert.rejects(readFileWithin(root, 'absent'), { code: 'ENOENT' });
  await assert.rejects(pathWithin(root, 'input.json/child'), /non-directories/);
  await fs.link(join(root, 'input.json'), join(root, 'alias'));
  await assert.rejects(readFileWithin(root, 'input.json'), /single-link/);
  await fs.mkdir(join(root, 'directory'));
  await assert.rejects(readFileWithin(root, 'directory'), /regular/);
  await fs.symlink(join(root, 'directory'), join(root, 'junction'), 'junction');
  await assert.rejects(pathWithin(root, 'junction/child', true), /links/);
  await assert.rejects(pathWithin(join(root, 'junction'), 'child', true), /real directory/);
  assert.equal(await pathWithin(root, 'missing/child', true), join(root, 'missing', 'child'));
  await fs.writeFile(join(root, 'bad.json'), '{');
  await assert.rejects(readJsonWithin(root, 'bad.json'), SyntaxError);
});

test('replacement reads retain opaque parent custody without changing the ordinary reader shape', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(join(root, 'parent'));
  await fs.writeFile(join(root, 'parent', 'version'), 'old');
  const snapshot = await readFileForReplacement(root, 'parent/version');
  assert.deepEqual(Object.keys(snapshot), ['path', 'bytes', 'mode']);
  assert.equal(typeof snapshot.identity.ino, 'bigint');
  assert.equal(typeof snapshot.identity.dev, 'bigint');
  assert.equal(Object.isFrozen(snapshot.identity), true);
  assert.equal(typeof snapshot.verifyParents, 'function');
  assert.throws(() => { snapshot.verifyParents = async () => {}; }, TypeError);
  await snapshot.verifyParents();
  await fs.rename(join(root, 'parent'), join(root, 'original-parent'));
  await fs.cp(join(root, 'original-parent'), join(root, 'parent'), { recursive: true });
  assert.deepEqual((await readFileWithin(root, 'parent/version')).bytes, snapshot.bytes);
  await assert.rejects(snapshot.verifyParents(), /directory identity changed/);
  await assert.rejects(replaceFiles(root, [{
    path: 'parent/version', before: snapshot.bytes, after: Buffer.from('new'),
    verifyParents: snapshot.verifyParents
  }]), /directory identity changed/);
  assert.equal(await fs.readFile(join(root, 'parent', 'version'), 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(join(root, 'parent')), ['version']);
});

test('immutable read checkpoints reject content and same-byte inode replacement', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'input');
  await fs.writeFile(path, 'original');
  const snapshot = await readFileForReplacement(root, 'input');
  assert.deepEqual(Object.keys(snapshot), ['path', 'bytes', 'mode']);
  await snapshot.verifyUnchanged();
  await fs.writeFile(path, 'modified');
  await assert.rejects(snapshot.verifyUnchanged(), /contents or mode changed/);
  await fs.writeFile(path, 'original');
  await snapshot.verifyUnchanged();
  await fs.rename(path, join(root, 'old-input'));
  await fs.copyFile(join(root, 'old-input'), path);
  await assert.rejects(snapshot.verifyUnchanged(), /identity changed/);
});
test('repository JSON rejects duplicate decoded keys at every object depth without echoing them', async (t) => {
  const root = await fixture(t);
  for (const text of [
    '{"approved":false,"approved":true}',
    '{"approved":false,"\\u0061pproved":true}',
    '{"signing":{"approved":false,"approved":true}}',
    '{"entries":[{"PRIVATE_DUPLICATE_KEY":1,"PRIVATE_DUPLICATE_KEY":2}]}',
    '{"\\ud83d\\ude00":1,"\u{1f600}":2}'
  ]) {
    await fs.writeFile(join(root, 'contract.json'), text);
    await assert.rejects(readJsonWithin(root, 'contract.json'), (error) => {
      assert.ok(error instanceof SyntaxError);
      assert.match(error.message, /duplicate JSON field/);
      assert.equal(error.message.includes('PRIVATE_DUPLICATE_KEY'), false);
      return true;
    });
  }
  const valid = { entries: [{ approved: false }, { approved: true }], text: '"approved":false,"approved":true' };
  await fs.writeFile(join(root, 'contract.json'), JSON.stringify(valid));
  assert.deepEqual(await readJsonWithin(root, 'contract.json'), valid);
});

test('strict repository JSON keeps its grammar and bounded structural validation', async (t) => {
  const root = await fixture(t);
  for (const text of ['{"value":1,}', "{'value':1}", '{/*comment*/"value":1}',
    '['.repeat(26) + '0' + ']'.repeat(26), JSON.stringify(Array(20001).fill(0))]) {
    await fs.writeFile(join(root, 'contract.json'), text);
    await assert.rejects(readJsonWithin(root, 'contract.json'), SyntaxError);
  }
  await fs.writeFile(join(root, 'contract.json'), JSON.stringify(Array(19999).fill(0)));
  assert.equal((await readJsonWithin(root, 'contract.json')).length, 19999);
  await fs.writeFile(join(root, 'contract.json'), '['.repeat(24) + '0' + ']'.repeat(24));
  assert.ok(Array.isArray(await readJsonWithin(root, 'contract.json')));
});

test('preserves exact large inode/device identities and nanosecond timestamps across file reads', async (t) => {
  const original = 2n ** 54n;
  const replacement = original + 1n;
  assert.notEqual(original, replacement);
  assert.equal(Number(original), Number(replacement));
  const root = resolve('synthetic-release-stat-root');
  const path = join(root, 'input.json');
  const bytes = Buffer.from('abc');
  let scenario;
  let namedSnapshots;
  let handleSnapshots;
  let closed;
  t.mock.method(mutableFs, 'realpath', async (directory) => {
    assert.equal(directory, root);
    return root;
  });
  t.mock.method(mutableFs, 'lstat', async (file, options) => {
    if (file === root) return { isDirectory: () => true, isSymbolicLink: () => false };
    assert.equal(file, path);
    if (options === undefined) return { isDirectory: () => false, isSymbolicLink: () => false };
    assert.deepEqual(options, { bigint: true });
    return snapshot(++namedSnapshots === 1 ? 'before' : 'named');
  });
  t.mock.method(mutableFs, 'open', async (file) => {
    assert.equal(file, path);
    return {
      async stat(options) {
        assert.deepEqual(options, { bigint: true });
        return snapshot(++handleSnapshots === 1 ? 'opened' : 'after');
      },
      async read(buffer, offset, length, position) {
        const bytesRead = Math.min(length, bytes.length - position);
        bytes.copy(buffer, offset, position, position + bytesRead);
        return { bytesRead };
      },
      async close() { closed += 1; }
    };
  });
  syncBuiltinESMExports();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    for (const host of ['win32', 'linux']) {
      Object.defineProperty(process, 'platform', { ...platform, value: host });
      for (scenario of ['stable', 'open-ctime-change', 'opened-inode', 'named-inode', 'opened-device', 'named-device',
        'after-mtime', 'named-mtime', 'after-ctime', 'named-ctime']) {
        namedSnapshots = 0;
        handleSnapshots = 0;
        closed = 0;
        if (scenario === 'stable' || (scenario === 'open-ctime-change' && host === 'win32')) {
          const result = await readFileWithin(root, 'input.json');
          assert.deepEqual(result.bytes, bytes);
          assert.equal(result.mode, 0o600);
        } else {
          await assert.rejects(readFileWithin(root, 'input.json'),
            scenario.startsWith('opened-') || scenario === 'open-ctime-change'
              ? /changed while opening/ : /changed while reading/);
        }
        assert.equal(closed, 1, `${host}:${scenario}`);
      }
    }
  } finally {
    Object.defineProperty(process, 'platform', platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }

  function snapshot(phase) {
    return {
      ino: scenario === `${phase}-inode` ? replacement : original,
      dev: scenario === `${phase}-device` ? replacement : original,
      size: BigInt(bytes.length), nlink: 1n, mode: 0o600n,
      mtimeNs: scenario === `${phase}-mtime` ? replacement : original,
      // Only the Windows reopen allowance may ignore this first change time.
      ctimeNs: scenario === `${phase}-ctime` ? replacement
        : scenario === 'open-ctime-change' && phase === 'before' ? original - 1n : original,
      isFile: () => true, isSymbolicLink: () => false
    };
  }
});

test('parses stored/deflated ZIP and TAR/gzip with explicit nonempty member inspection', async (t) => {
  const root = await fixture(t);
  const members = [{ path: 'sdk/', directory: true }, { path: 'sdk/tool', text: 'run', executable: true },
    { path: 'sdk/config.json', text: '{"ok":true}', compressed: true }];
  for (const [format, bytes] of [['zip', zip(members)], ['tar', tar(members)],
    ['tar.gz', gzipSync(tar(members))]]) {
    const entries = inspectArchive(bytes, { ...limits, format });
    assert.deepEqual(entries.map((entry) => [entry.path, entry.type, entry.bytes.toString()]), [
      ['sdk', 'directory', ''], ['sdk/tool', 'file', 'run'], ['sdk/config.json', 'file', '{"ok":true}']
    ]);
    assert.equal(entries[1].mode, 0o700);
    await fs.writeFile(join(root, 'artifact.har'), bytes);
    const result = await inspectArtifact({ root, path: 'artifact.har', ...limits, format,
      maximumBytes: 65536, requiredMembers: ['sdk/tool'] });
    assert.equal(result.sha256, sha256(bytes));
    assert.equal(result.byteLength, bytes.length);
    assert.equal(result.members[1].byteLength, 3);
  }
  await assert.rejects(inspectArtifact({ root, path: 'artifact.har', ...limits, format: 'tar.gz',
    maximumBytes: 65536, requiredMembers: ['missing'] }), /member missing/);
  await assert.rejects(inspectArtifact({ root, requiredMembers: [] }), /explicit member/);
});

test('rejects traversal, duplicates, links, conflicting ancestors, and unsafe archive names', () => {
  for (const format of ['zip', 'tar']) {
    const build = format === 'zip' ? zip : tar;
    for (const members of [
      [{ path: '../escape', text: 'x' }],
      [{ path: '/absolute', text: 'x' }],
      [{ path: 'a\\..\\b', text: 'x' }],
      [{ path: 'A', text: 'x' }, { path: 'a', text: 'y' }],
      [{ path: 'a', text: 'x' }, { path: 'a/b', text: 'y' }],
      [{ path: 'link', text: 'target', link: true }],
      [{ path: 'nul.txt', text: 'x' }]
    ]) assert.throws(() => inspectArchive(build(members), { ...limits, format }));
  }
  assert.throws(() => inspectArchive(Buffer.alloc(0), { ...limits, format: '7z' }), /unsupported archive/);
  assert.throws(() => inspectArchive('zip', limits), /Buffer/);
  assert.throws(() => inspectArchive(tar([]), { ...limits, format: 'tar' }), /empty/);
});

test('enforces ZIP checksums, size/range bounds, and unsupported format rejection', () => {
  const bytes = zip([{ path: 'file', text: 'payload', compressed: true }]);
  const directory = bytes.readUInt32LE(bytes.length - 6);
  const corruptions = [
    (copy) => copy.writeUInt16LE(1, copy.length - 18),
    (copy) => copy.writeUInt16LE(0xffff, copy.length - 12),
    (copy) => copy.writeUInt32LE(1, directory),
    (copy) => copy.writeUInt16LE(1, directory + 8),
    (copy) => copy.writeUInt16LE(99, directory + 10),
    (copy) => copy.writeUInt32LE(0, directory + 16),
    (copy) => copy.writeUInt32LE(0xffff, directory + 20),
    (copy) => copy.writeUInt32LE(0xffff, directory + 24),
    (copy) => copy.writeUInt16LE(0xffff, directory + 28),
    (copy) => copy.writeUInt16LE(1, directory + 34),
    (copy) => copy.writeUInt32LE(0xffffffff, directory + 42),
    (copy) => copy.writeUInt16LE(8, 6),
    (copy) => copy.writeUInt16LE(99, 8),
    (copy) => copy.writeUInt32LE(0, 14),
    (copy) => copy.writeUInt32LE(0, 18),
    (copy) => copy.writeUInt32LE(0, 22),
    (copy) => { copy[30] = 88; },
    (copy) => { copy[34] ^= 0xff; }
  ];
  for (const corrupt of corruptions) {
    const copy = Buffer.from(bytes);
    corrupt(copy);
    assert.throws(() => inspectArchive(copy, limits));
  }
  assert.throws(() => inspectArchive(bytes.subarray(0, bytes.length - 1), limits), /end record/);
  assert.throws(() => inspectArchive(bytes, { ...limits, maximumEntryBytes: 2 }), /oversized/);
  assert.throws(() => inspectArchive(zip([{ path: 'a', text: '123' }, { path: 'b', text: '123' }]),
    { ...limits, maximumEntries: 1 }), /entry count/);
  assert.throws(() => inspectArchive(zip([{ path: 'a', text: '123' }, { path: 'b', text: '123' }]),
    { ...limits, maximumEntryBytes: 4, maximumExpandedBytes: 5 }), /oversized/);
  const invalidName = zip([{ path: 'a', text: '1' }]);
  invalidName[30] = 0xff;
  invalidName[invalidName.readUInt32LE(invalidName.length - 6) + 46] = 0xff;
  assert.throws(() => inspectArchive(invalidName, limits));
});

test('enforces TAR framing, header checksums, limits, and supported members', () => {
  const build = (members) => inspectArchive(tar(members), { ...limits, format: 'tar' });
  assert.throws(() => build([{ path: 'x', text: 'x', flag: 'x' }]), /extended headers/);
  assert.throws(() => build([{ path: 'x', text: 'x', magic: 'other' }]), /header/);
  const badChecksum = tar([{ path: 'x', text: 'abc' }]);
  badChecksum[0] = 120 + 1;
  assert.throws(() => inspectArchive(badChecksum, { ...limits, format: 'tar' }), /checksum/);
  assert.throws(() => inspectArchive(tar([{ path: 'x', text: 'abc' }]).subarray(0, 512),
    { ...limits, format: 'tar' }), /size/);
  assert.throws(() => inspectArchive(tar([{ path: 'x', text: 'abc' }]).subarray(0, 1024),
    { ...limits, format: 'tar' }), /end records/);
  assert.throws(() => inspectArchive(tar([{ path: 'x', text: 'abc' }]),
    { ...limits, format: 'tar', maximumEntryBytes: 2 }), /size/);
  assert.throws(() => inspectArchive(tar([{ path: 'x', text: 'abc' }, { path: 'y', text: 'd' }]),
    { ...limits, format: 'tar', maximumEntries: 1 }), /entry limit/);
  assert.throws(() => inspectArchive(gzipSync(tar([{ path: 'x', text: 'abc' }])),
    { ...limits, format: 'tar.gz', maximumExpandedBytes: 100, maximumEntryBytes: 10 }));
});

test('extracts exclusively, cleans incomplete trees, and preserves preexisting directories', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([{ path: 'a/', directory: true }, { path: 'a/file', text: 'ok' }]), limits);
  await extractArchive(root, 'installed', entries);
  assert.equal(await fs.readFile(join(root, 'installed', 'a', 'file'), 'utf8'), 'ok');
  await assert.rejects(extractArchive(root, 'installed', entries), { code: 'EEXIST' });
  assert.equal(await fs.readFile(join(root, 'installed', 'a', 'file'), 'utf8'), 'ok');
  await assert.rejects(extractArchive(root, 'incomplete', [...entries, { path: '../escape', type: 'file' }]),
    /safe portable/);
  await assert.rejects(fs.stat(join(root, 'incomplete')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(root, 'escape')), { code: 'ENOENT' });
});

test('extracts into a nested destination whose parents do not yet exist', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([{ path: 'tool', text: 'synthetic toolchain' }]), limits);

  assert.equal(await extractArchive(root, 'nested/cache/installed', entries),
    join(root, 'nested', 'cache', 'installed'));
  assert.equal((await readFileWithin(root, 'nested/cache/installed/tool')).bytes.toString(),
    'synthetic toolchain');
});

test('extraction cleanup is bound to its captured tree and cannot delete a later replacement', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);
  const extraction = await extractArchiveWithCleanup(root, 'new/installed', entries);
  assert.equal(extraction.path, join(root, 'new', 'installed'));
  assert.ok(Object.isFrozen(extraction));

  await Promise.all([extraction.cleanup(), extraction.cleanup()]);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.mkdir(extraction.path, { recursive: true });
  await fs.writeFile(join(extraction.path, 'foreign'), 'later replacement');
  await extraction.cleanup();
  assert.equal(await fs.readFile(join(extraction.path, 'foreign'), 'utf8'), 'later replacement');
});

test('a refused extraction cleanup is not retried against a subsequently restored path', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([{ path: 'tool', text: 'original installation' }]), limits);
  const extraction = await extractArchiveWithCleanup(root, 'installed', entries);
  await fs.rename(extraction.path, join(root, 'moved'));
  await fs.mkdir(extraction.path);
  await fs.writeFile(join(extraction.path, 'foreign'), 'replacement data');
  await assert.rejects(extraction.cleanup(), /directory identity changed/);
  assert.equal(await fs.readFile(join(extraction.path, 'foreign'), 'utf8'), 'replacement data');

  await fs.rename(extraction.path, join(root, 'replacement'));
  await fs.rename(join(root, 'moved'), extraction.path);
  await assert.rejects(extraction.cleanup(), /directory identity changed/);
  assert.equal(await fs.readFile(join(extraction.path, 'tool'), 'utf8'), 'original installation');
});

test('an extraction manifest validates explicit and implicit directories, empty files, and clean cleanup', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([
    { path: 'sdk/', directory: true }, { path: 'sdk/bin/tool', text: 'toolchain' },
    { path: 'sdk/empty', text: '' }
  ]), limits);
  const extraction = await extractArchiveWithCleanup(root, 'new/installed', entries);

  await extraction.validate();
  const file = await readFileWithin(root, 'new/installed/sdk/bin/tool');
  assert.deepEqual(Object.keys(file).sort(), ['bytes', 'mode', 'path']);
  assert.doesNotThrow(() => JSON.stringify(file));
  await extraction.cleanup();
  await extraction.cleanup();
  assert.deepEqual(await fs.readdir(root), []);
});

test('extraction retains the entry-count ceiling before creating a destination', async (t) => {
  const root = await fixture(t);
  await assert.rejects(extractArchiveWithCleanup(root, 'installed', Array(100_001).fill(null)),
    /extracted entry count/);
  assert.deepEqual(await fs.readdir(root), []);
  await assert.rejects(extractArchiveWithCleanup(root, 'installed', Array(100_000).fill({ path: '../outside' })),
    /safe portable/);
  assert.deepEqual(await fs.readdir(root), []);
});

test('cleanup never recursively removes a foreign child inserted after manifest validation', async (t) => {
  const root = await fixture(t);
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);
  const extraction = await extractArchiveWithCleanup(root, 'installed', entries);
  interceptFilesystem(t, 'unlink', async (unlink, path) => {
    await unlink(path);
    if (path === join(extraction.path, 'tool')) {
      await fs.writeFile(join(extraction.path, 'foreign'), 'late foreign data');
    }
  });

  await assert.rejects(extraction.cleanup());
  assert.equal(await fs.readFile(join(extraction.path, 'foreign'), 'utf8'), 'late foreign data');
  await assert.rejects(extraction.cleanup());
  assert.equal(await fs.readFile(join(extraction.path, 'foreign'), 'utf8'), 'late foreign data');
});

test('extracted files keep creation-time BigInt identities instead of adopting equal-content replacements', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'installed', 'tool');
  const inode = 2n ** 54n;
  let replaced = false;
  assert.equal(Number(inode), Number(inode + 1n));
  interceptFilesystem(t, 'open', async (open, file, ...args) => {
    const handle = await open(file, ...args);
    if (file === path) {
      const stat = handle.stat.bind(handle);
      t.mock.method(handle, 'stat', async (options) => {
        assert.deepEqual(options, { bigint: true });
        const metadata = await stat(options);
        metadata.ino = replaced ? inode + 1n : inode;
        return metadata;
      });
    }
    return handle;
  });
  interceptFilesystem(t, 'lstat', async (lstat, file, options) => {
    const metadata = await lstat(file, options);
    if (file === path && options?.bigint === true) metadata.ino = replaced ? inode + 1n : inode;
    return metadata;
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'same content' }]), limits);
  const extraction = await extractArchiveWithCleanup(root, 'installed', entries);
  replaced = true;

  await assert.rejects(extraction.validate(), /could not be verified/);
  await assert.rejects(extraction.cleanup(), /could not be verified/);
  assert.equal(await fs.readFile(path, 'utf8'), 'same content');
});

test('file-handle initialization and close failures retain diagnostics and close owned handles', async (t) => {
  for (const operation of ['stat', 'close']) {
    await t.test(operation, async (subtest) => {
      const root = await fixture(subtest);
      const path = join(root, 'installed', 'tool');
      const failure = new Error(`synthetic file ${operation} failure`);
      let closes = 0;
      interceptFilesystem(subtest, 'open', async (open, file, ...args) => {
        const handle = await open(file, ...args);
        if (file !== path || args[0] !== 'wx') return handle;
        return {
          async stat(options) {
            if (operation === 'stat') throw failure;
            return handle.stat(options);
          },
          writeFile: (...values) => handle.writeFile(...values),
          async close() {
            await handle.close();
            closes += 1;
            if (operation === 'close') throw failure;
          }
        };
      });
      const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);
      const result = await extractArchiveWithCleanup(root, 'installed', entries)
        .then(() => assert.fail('file failure must propagate'), (error) => error);

      assert.ok(errorIncludes(result, failure));
      assert.equal(closes, 1);
      if (operation === 'stat') assert.equal((await fs.lstat(path)).isFile(), true);
      else assert.deepEqual(await fs.readdir(root), []);
    });
  }
});

test('reuses safe parents without clobbering existing destinations or parent contents', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(join(root, 'cache'));
  await fs.writeFile(join(root, 'cache', 'keep'), 'existing parent content');
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await extractArchive(root, 'cache/installed', entries);
  await assert.rejects(extractArchive(root, 'cache/installed', entries), { code: 'EEXIST' });
  assert.equal((await readFileWithin(root, 'cache/installed/tool')).bytes.toString(), 'toolchain');
  assert.equal((await readFileWithin(root, 'cache/keep')).bytes.toString(), 'existing parent content');
});

test('rejects junction and non-directory destination parents without modifying their contents', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(join(root, 'outside'));
  await fs.writeFile(join(root, 'outside', 'keep'), 'outside content');
  await fs.symlink(join(root, 'outside'), join(root, 'junction'), 'junction');
  await fs.writeFile(join(root, 'not-directory'), 'original file');
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  for (const destination of ['junction/installed', 'not-directory/installed']) {
    await assert.rejects(extractArchive(root, destination, entries), /links or non-directories/);
  }
  assert.deepEqual(await fs.readdir(join(root, 'outside')), ['keep']);
  assert.equal(await fs.readFile(join(root, 'not-directory'), 'utf8'), 'original file');
});

test('rolls back only created empty parents after a nested directory creation failure', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(join(root, 'existing'));
  await fs.writeFile(join(root, 'existing', 'keep'), 'parent content');
  const failure = Object.assign(new Error('synthetic directory creation failure'), { code: 'EACCES' });
  interceptFilesystem(t, 'mkdir', async (mkdir, path, options) => {
    if (path === join(root, 'existing', 'new', 'blocked')) throw failure;
    return mkdir(path, options);
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await assert.rejects(extractArchive(root, 'existing/new/blocked/installed', entries),
    (error) => error === failure);
  assert.deepEqual(await fs.readdir(join(root, 'existing')), ['keep']);
  assert.equal(await fs.readFile(join(root, 'existing', 'keep'), 'utf8'), 'parent content');
});

test('rolls back created parents and the extraction tree when writing an archive member fails', async (t) => {
  const root = await fixture(t);
  const failure = new Error('synthetic archive write failure');
  interceptFilesystem(t, 'writeFile', async (writeFile, path, ...args) => {
    if (path === join(root, 'new', 'cache', 'installed', 'fail')) throw failure;
    return writeFile(path, ...args);
  });
  const entries = inspectArchive(zip([{ path: 'ok', text: 'first' }, { path: 'fail', text: 'second' }]), limits);

  await assert.rejects(extractArchive(root, 'new/cache/installed', entries), (error) => error === failure);
  assert.deepEqual(await fs.readdir(root), []);
});

test('retains a concurrently created safe parent instead of claiming cleanup ownership', async (t) => {
  const root = await fixture(t);
  interceptFilesystem(t, 'mkdir', async (mkdir, path, options) => {
    if (path === join(root, 'shared')) {
      await mkdir(path, options);
      await fs.writeFile(join(path, 'keep'), 'concurrent parent content');
      throw Object.assign(new Error('another writer created the parent'), { code: 'EEXIST' });
    }
    return mkdir(path, options);
  });
  const entries = inspectArchive(zip([{ path: 'ok', text: 'first' }]), limits);

  await assert.rejects(extractArchive(root, 'shared/installed',
    [...entries, { path: '../escape', type: 'file' }]), /safe portable/);
  assert.deepEqual(await fs.readdir(join(root, 'shared')), ['keep']);
  assert.equal(await fs.readFile(join(root, 'shared', 'keep'), 'utf8'), 'concurrent parent content');
});

test('refuses cleanup when a newly created parent is replaced with a junction before validation', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(join(root, 'outside'));
  await fs.writeFile(join(root, 'outside', 'keep'), 'outside content');
  interceptFilesystem(t, 'mkdir', async (mkdir, path, options) => {
    await mkdir(path, options);
    if (path === join(root, 'new')) {
      await fs.rename(path, join(root, 'moved'));
      await fs.symlink(join(root, 'outside'), path, 'junction');
    }
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await assert.rejects(extractArchive(root, 'new/installed', entries), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /link or non-directory/);
    assert.match(error.errors[1].message, /ownership was not established/);
    return true;
  });
  assert.deepEqual(await fs.readdir(join(root, 'outside')), ['keep']);
  assert.equal((await fs.lstat(join(root, 'new'))).isSymbolicLink(), true);
});

test('surfaces validation failure without deleting a directory whose ownership is unknown', async (t) => {
  const root = await fixture(t);
  const target = join(root, 'new', 'installed');
  const failure = Object.assign(new Error('synthetic metadata validation failure'), { code: 'EACCES' });
  interceptFilesystem(t, 'lstat', async (lstat, path, options) => {
    if (path === target && options?.bigint === true) throw failure;
    return lstat(path, options);
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await assert.rejects(extractArchive(root, 'new/installed', entries), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0], failure);
    assert.match(error.errors[1].message, /ownership was not established/);
    return true;
  });
  assert.deepEqual(await fs.readdir(target), []);
});

test('preserves concurrent parent contents rather than recursively deleting them on rollback', async (t) => {
  const root = await fixture(t);
  const writeFailure = new Error('synthetic write failure');
  interceptFilesystem(t, 'writeFile', async (writeFile, path, ...args) => {
    if (path === join(root, 'new', 'installed', 'tool')) {
      await writeFile(join(root, 'new', 'keep'), 'concurrent parent content');
      throw writeFailure;
    }
    return writeFile(path, ...args);
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await assert.rejects(extractArchive(root, 'new/installed', entries), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0], writeFailure);
    return true;
  });
  assert.deepEqual(await fs.readdir(join(root, 'new')), ['keep']);
  assert.equal(await fs.readFile(join(root, 'new', 'keep'), 'utf8'), 'concurrent parent content');
});

test('rejects a replacement parent with a distinct BigInt inode before extraction or cleanup', async (t) => {
  const root = await fixture(t);
  const parent = join(root, 'new');
  const inode = 2n ** 54n;
  let replaced = false;
  assert.equal(Number(inode), Number(inode + 1n));
  interceptFilesystem(t, 'lstat', async (lstat, path, options) => {
    const metadata = await lstat(path, options);
    if (path === parent && options?.bigint === true) metadata.ino = replaced ? inode + 1n : inode;
    return metadata;
  });
  interceptFilesystem(t, 'mkdir', async (mkdir, path, options) => {
    await mkdir(path, options);
    if (path === join(parent, 'installed')) {
      await fs.writeFile(join(parent, 'keep'), 'replacement content');
      replaced = true;
    }
  });
  const entries = inspectArchive(zip([{ path: 'tool', text: 'toolchain' }]), limits);

  await assert.rejects(extractArchive(root, 'new/installed', entries), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /directory identity changed/);
    assert.match(error.errors[1].message, /directory identity changed/);
    return true;
  });
  assert.deepEqual(await fs.readdir(join(parent, 'installed')), []);
  assert.equal(await fs.readFile(join(parent, 'keep'), 'utf8'), 'replacement content');
});

test('atomically replaces version files and rolls back errors without losing originals', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'a.json'), 'old a');
  await fs.writeFile(join(root, 'b.json'), 'old b');
  const changes = ['a', 'b'].map((name) => ({ path: `${name}.json`,
    before: Buffer.from(`old ${name}`), after: Buffer.from(`new ${name}`) }));
  await replaceFiles(root, []);
  let calls = 0;
  await assert.rejects(replaceFiles(root, changes, async (from, to) => {
    if (++calls === 2) throw new Error('synthetic rename failure');
    await fs.rename(from, to);
  }), /synthetic rename failure/);
  assert.equal(await fs.readFile(join(root, 'a.json'), 'utf8'), 'old a');
  assert.equal(await fs.readFile(join(root, 'b.json'), 'utf8'), 'old b');
  assert.deepEqual((await fs.readdir(root)).sort(), ['a.json', 'b.json']);
  await assert.rejects(replaceFiles(root, [changes[0], changes[0]]), /duplicate transaction/);
  await assert.rejects(replaceFiles(root, [{ ...changes[0], before: Buffer.from('stale') }]), /changed/);
  await replaceFiles(root, changes);
  assert.equal(await fs.readFile(join(root, 'a.json'), 'utf8'), 'new a');
  assert.equal(await fs.readFile(join(root, 'b.json'), 'utf8'), 'new b');
  await fs.writeFile(join(root, '.release-version.lock'), 'another invocation');
  await assert.rejects(replaceFiles(root, changes), { code: 'EEXIST' });
  assert.equal(await fs.readFile(join(root, '.release-version.lock'), 'utf8'), 'another invocation');
});

test('does not overwrite a concurrent edit during transaction rollback', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'a'), 'a');
  await fs.writeFile(join(root, 'b'), 'b');
  let calls = 0;
  await assert.rejects(replaceFiles(root, ['a', 'b'].map((path) => ({
    path, before: Buffer.from(path), after: Buffer.from(`${path}+`)
  })), async (from, to) => {
    if (++calls === 2) {
      await fs.writeFile(join(root, 'a'), 'concurrent user edit');
      throw new Error('second replacement failed');
    }
    await fs.rename(from, to);
  }), /rollback failed/);
  assert.equal(await fs.readFile(join(root, 'a'), 'utf8'), 'concurrent user edit');
  assert.equal(await fs.readFile(join(root, 'b'), 'utf8'), 'b');
});

test('completed replacement snapshots retain the owned post-image identity', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'version');
  await fs.writeFile(path, 'old');
  const original = await fs.lstat(path, { bigint: true });
  const [result] = await replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }]);
  assert.equal(result.path, 'version');
  assert.deepEqual(result.snapshot.bytes, Buffer.from('new'));
  assert.notEqual(result.snapshot.identity.ino, original.ino);
  await result.snapshot.verifyUnchanged();
  await fs.rename(path, join(root, 'owned-version'));
  await fs.copyFile(join(root, 'owned-version'), path);
  await assert.rejects(result.snapshot.verifyUnchanged(), /identity changed/);
});

test('replacement cannot adopt a same-byte post-image substituted during final cleanup', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'version');
  await fs.writeFile(path, 'old');
  let replaced = false;
  interceptFilesystem(t, 'open', async (open, file, ...args) => {
    const handle = await open(file, ...args);
    if (file !== join(root, '.release-version.lock')) return handle;
    const close = handle.close.bind(handle);
    t.mock.method(handle, 'close', async () => {
      await close();
      if (!replaced) {
        replaced = true;
        await fs.rename(path, join(root, 'owned-version'));
        await fs.copyFile(join(root, 'owned-version'), path);
      }
    });
    return handle;
  });
  await assert.rejects(replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }]), /identity changed/);
  assert.equal(replaced, true);
  assert.equal(await fs.readFile(path, 'utf8'), 'new');
  assert.equal(await fs.readFile(join(root, 'owned-version'), 'utf8'), 'new');
});

test('unverified lock initialization closes the handle without unlinking an unknown lock', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'version'), 'old');
  const lockPath = join(root, '.release-version.lock');
  const initializationFailure = new Error('synthetic lock metadata failure');
  let closes = 0;
  interceptFilesystem(t, 'open', async (open, path, ...args) => {
    const handle = await open(path, ...args);
    if (path !== lockPath) return handle;
    return {
      async stat(options) {
        assert.deepEqual(options, { bigint: true });
        throw initializationFailure;
      },
      async close() { await handle.close(); closes += 1; }
    };
  });

  const failure = await replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }]).then(() => assert.fail('initialization must fail'), (error) => error);
  assert.ok(errorIncludes(failure, initializationFailure));
  assert.equal(closes, 1);
  assert.equal(await fs.readFile(join(root, 'version'), 'utf8'), 'old');
  assert.equal((await fs.lstat(lockPath)).isFile(), true);
  await assert.rejects(replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }]), { code: 'EEXIST' });
});

test('lock cleanup reports unlink or close failures without masking caller failures', async (t) => {
  for (const operation of ['unlink', 'close']) {
    for (const callerFails of [false, true]) {
      await t.test(`${operation} with caller failure ${callerFails}`, async (subtest) => {
        const root = await fixture(subtest);
        await fs.writeFile(join(root, 'version'), 'old');
        const lockPath = join(root, '.release-version.lock');
        const cleanupFailure = new Error(`synthetic lock ${operation} failure`);
        const callerFailure = new Error('synthetic rename failure');
        let closes = 0;
        interceptFilesystem(subtest, 'open', async (open, path, ...args) => {
          const handle = await open(path, ...args);
          if (path !== lockPath) return handle;
          return {
            stat: (options) => handle.stat(options),
            async close() {
              await handle.close();
              closes += 1;
              if (operation === 'close') throw cleanupFailure;
            }
          };
        });
        if (operation === 'unlink') {
          interceptFilesystem(subtest, 'unlink', async (unlink, path) => {
            if (path === lockPath) throw cleanupFailure;
            return unlink(path);
          });
        }
        const failure = await replaceFiles(root, [{
          path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
        }], async (from, to) => {
          if (callerFails) throw callerFailure;
          await fs.rename(from, to);
        }).then(() => assert.fail('cleanup must fail'), (error) => error);
        assert.ok(errorIncludes(failure, cleanupFailure));
        if (callerFails) assert.ok(errorIncludes(failure, callerFailure));
        assert.equal(closes, 1);
        assert.equal(await fs.readFile(join(root, 'version'), 'utf8'), callerFails ? 'old' : 'new');
        if (operation === 'unlink') assert.equal((await fs.lstat(lockPath)).isFile(), true);
        else await assert.rejects(fs.lstat(lockPath), { code: 'ENOENT' });
      });
    }
  }
});

test('version transactions refuse linked repository ancestors before creating locks or invoking callers', async (t) => {
  const container = await fixture(t);
  const original = join(container, 'original');
  const foreign = join(container, 'foreign');
  const alias = join(container, 'current');
  await fs.mkdir(join(original, 'repository'), { recursive: true });
  await fs.mkdir(join(foreign, 'repository'), { recursive: true });
  await fs.writeFile(join(original, 'repository', 'version'), 'old');
  await fs.writeFile(join(foreign, 'repository', '.release-version.lock'), 'foreign owner', { flag: 'wx' });
  await fs.writeFile(join(foreign, 'repository', 'version'), 'foreign version');
  await fs.symlink(original, alias, 'junction');
  const root = join(alias, 'repository');
  let calls = 0;
  await assert.rejects(replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }], async () => {
    calls++;
    await fs.rename(alias, join(container, 'previous-link'));
    await fs.symlink(foreign, alias, 'junction');
  }), /link|canonical/);

  assert.equal(calls, 0);
  assert.equal(await fs.readFile(join(foreign, 'repository', '.release-version.lock'), 'utf8'), 'foreign owner');
  assert.equal(await fs.readFile(join(foreign, 'repository', 'version'), 'utf8'), 'foreign version');
  assert.equal(await fs.readFile(join(original, 'repository', 'version'), 'utf8'), 'old');
  await assert.rejects(fs.lstat(join(original, 'repository', '.release-version.lock')), { code: 'ENOENT' });
});

test('lock identity uses distinct BigInt inode values that alias as Numbers', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'version'), 'old');
  const lockPath = join(root, '.release-version.lock');
  const inode = 2n ** 54n;
  assert.equal(Number(inode), Number(inode + 1n));
  let closes = 0;
  interceptFilesystem(t, 'open', async (open, path, ...args) => {
    const handle = await open(path, ...args);
    if (path !== lockPath) return handle;
    return {
      async stat(options) {
        assert.deepEqual(options, { bigint: true });
        const metadata = await handle.stat(options);
        metadata.ino = inode;
        return metadata;
      },
      async close() { await handle.close(); closes += 1; }
    };
  });
  interceptFilesystem(t, 'lstat', async (lstat, path, options) => {
    const metadata = await lstat(path, options);
    if (path === lockPath && options?.bigint === true) metadata.ino = inode + 1n;
    return metadata;
  });

  await assert.rejects(replaceFiles(root, [{
    path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
  }]), /lock cleanup failed/);
  assert.equal(closes, 1);
  assert.equal(await fs.readFile(join(root, 'version'), 'utf8'), 'old');
  assert.equal((await fs.lstat(lockPath)).isFile(), true);
});

test('transaction parent chains are captured before any file is staged', async (t) => {
  const root = await fixture(t);
  for (const parent of ['first', 'second']) {
    await fs.mkdir(join(root, parent, 'nested'), { recursive: true });
    await fs.writeFile(join(root, parent, 'nested', 'version'), 'old');
  }
  let replaced = false;
  interceptFilesystem(t, 'writeFile', async (writeFile, path, ...args) => {
    const result = await writeFile(path, ...args);
    if (!replaced && path.startsWith(join(root, 'first', 'nested', 'version.release-'))) {
      replaced = true;
      await fs.rename(join(root, 'second'), join(root, 'original-second'));
      await fs.cp(join(root, 'original-second'), join(root, 'second'), { recursive: true });
      await fs.writeFile(join(root, 'second', 'foreign'), 'foreign data');
    }
    return result;
  });
  await assert.rejects(replaceFiles(root, ['first', 'second'].map((parent) => ({
    path: `${parent}/nested/version`, before: Buffer.from('old'), after: Buffer.from('new')
  }))), /directory identity changed/);
  assert.equal(replaced, true);
  assert.equal(await fs.readFile(join(root, 'second', 'foreign'), 'utf8'), 'foreign data');
  for (const parent of ['first', 'second']) {
    assert.equal(await fs.readFile(join(root, parent, 'nested', 'version'), 'utf8'), 'old');
    assert.deepEqual(await fs.readdir(join(root, parent, 'nested')), ['version']);
  }
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

test('staging descriptor failures close owned handles and never remove unverified files', async (t) => {
  for (const phase of ['stat', 'partial-write', 'close']) {
    await t.test(phase, async (subtest) => {
      const root = await fixture(subtest);
      await fs.writeFile(join(root, 'version'), 'old');
      const failure = new Error(`synthetic staging ${phase}`);
      let closes = 0;
      let temporary;
      interceptFilesystem(subtest, 'open', async (open, path, ...args) => {
        const handle = await open(path, ...args);
        if (!path.endsWith('.tmp')) return handle;
        temporary = path;
        return {
          async stat(options) {
            if (phase === 'stat') throw failure;
            return handle.stat(options);
          },
          async writeFile(bytes) {
            if (phase === 'partial-write') {
              await handle.writeFile(bytes.subarray(0, 1));
              throw failure;
            }
            return handle.writeFile(bytes);
          },
          async close() {
            closes++;
            await handle.close();
            if (phase === 'close') throw failure;
          }
        };
      });
      const error = await replaceFiles(root, [{
        path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
      }]).then(() => assert.fail('descriptor failure must reject'), (value) => value);
      assert.ok(errorIncludes(error, failure));
      assert.equal(closes, 1);
      assert.equal(await fs.readFile(join(root, 'version'), 'utf8'), 'old');
      if (phase === 'stat') assert.equal((await fs.lstat(temporary)).isFile(), true);
      else await assert.rejects(fs.lstat(temporary), { code: 'ENOENT' });
      await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
    });
  }
});

test('a falsy caller rejection cannot become a successful version transaction', async (t) => {
  const root = await fixture(t);
  await fs.writeFile(join(root, 'version'), 'old');
  let rejected = false;
  try {
    await replaceFiles(root, [{
      path: 'version', before: Buffer.from('old'), after: Buffer.from('new')
    }], async () => { throw undefined; });
  } catch (error) {
    rejected = true;
    assert.equal(error, undefined);
  }
  assert.equal(rejected, true);
  assert.equal(await fs.readFile(join(root, 'version'), 'utf8'), 'old');
  await assert.rejects(fs.lstat(join(root, '.release-version.lock')), { code: 'ENOENT' });
});

function errorIncludes(error, expected) {
  return error === expected || error instanceof AggregateError &&
    error.errors.some((nested) => errorIncludes(nested, expected));
}

function interceptFilesystem(t, name, implementation) {
  const original = mutableFs[name];
  t.mock.method(mutableFs, name, (...args) => implementation(original, ...args));
  if (name === 'writeFile') {
    const open = mutableFs.open;
    t.mock.method(mutableFs, 'open', async (path, ...args) => {
      const handle = await open(path, ...args);
      const writeFile = handle.writeFile.bind(handle);
      t.mock.method(handle, 'writeFile', (...values) => implementation(
        (target, ...data) => target === path ? writeFile(...data) : original(target, ...data),
        path, ...values));
      return handle;
    });
  }
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'orcasql-release-io-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function zip(members) {
  const records = [];
  const directory = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.path);
    const data = Buffer.from(member.text ?? '');
    const content = member.compressed ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(member.compressed ? 8 : 0, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(content.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(member.compressed ? 8 : 0, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = (member.link ? 0xa000 : member.directory ? 0x4000 : 0x8000) |
      (member.executable ? 0o700 : 0o600);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    records.push(header, name, content);
    directory.push(central, name);
    offset += header.length + name.length + content.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, central, end]);
}

function tar(members) {
  const result = [];
  for (const member of members) {
    const bytes = Buffer.from(member.text ?? '');
    const header = Buffer.alloc(512);
    header.write(member.path, 0, 100);
    header.write((member.executable ? 0o700 : 0o600).toString(8).padStart(7, '0'), 100);
    header.write(bytes.length.toString(8).padStart(11, '0'), 124);
    header.fill(32, 148, 156);
    header.write(member.flag ?? (member.link ? '2' : member.directory ? '5' : '0'), 156);
    if (member.link) header.write('target', 157);
    header.write(member.magic ?? 'ustar', 257);
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0'), 148);
    header[154] = 0;
    result.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...result, Buffer.alloc(1024)]);
}
