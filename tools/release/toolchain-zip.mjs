import { createHash } from 'node:crypto';
import { closeSync, constants, createReadStream, fstatSync, openSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { types } from 'node:util';
import { crc32 } from 'node:zlib';
import { fromFdPromise } from 'yauzl';
import { createExclusiveDirectory, integer, pathWithin } from '../shared/release-io.mjs';

const GiB = 1024 ** 3;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const DIGEST = /^[a-f0-9]{64}$/;

export function toolchainZipLimits(limits) {
  if (limits?.format !== 'zip' || limits.storage !== 'file-backed-zip-v1' ||
      !DIGEST.test(limits.sha256) || /^0+$/.test(limits.sha256)) {
    throw new Error('File-backed toolchains require ZIP format and an approved SHA-256.');
  }
  return {
    maximumBytes: integer(limits.maximumBytes, 'toolchain archive limit', 4 * GiB),
    maximumEntries: integer(limits.maximumEntries, 'toolchain entry limit', 150_000),
    maximumExpandedBytes: integer(limits.maximumExpandedBytes, 'toolchain expanded limit', 12 * GiB),
    maximumEntryBytes: integer(limits.maximumEntryBytes, 'toolchain member limit', 512 * 1024 ** 2),
    sha256: limits.sha256
  };
}

export async function downloadToolchainZip({
  root, destination, url, limits, requestTimeoutMs, fetch: request = fetch, verifyRoot = async () => {}
}) {
  const bounds = toolchainZipLimits(limits);
  let address;
  try { address = new URL(url); } catch { throw new Error('Toolchain download requires a valid public HTTPS URL.'); }
  if (address.protocol !== 'https:' || address.username || address.password || address.search ||
      address.hash || address.hostname.endsWith('.') || !address.hostname.includes('.') ||
      address.hostname === 'localhost' || address.hostname.endsWith('.localhost') ||
      /^[\d.]+$/.test(address.hostname) || address.hostname.startsWith('[')) {
    throw new Error('Toolchain download requires an approved public HTTPS URL without credentials or query.');
  }
  integer(requestTimeoutMs, 'toolchain download timeout', 30 * 60 * 1000);
  await verifyRoot();
  const path = await pathWithin(root, destination, true);
  const controller = new AbortController();
  let timer;
  let handle;
  let identity;
  let verifiedMetadata;
  let cleanupResult;
  let failure;
  let result;
  try {
    await verifyRoot();
    handle = await fs.open(path, 'wx', 0o600);
    identity = await handle.stat({ bigint: true });
    const bytes = await Promise.race([
      download(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Toolchain download timed out.'));
        }, requestTimeoutMs);
      })
    ]);
    await handle.sync();
    await pathWithin(root, destination);
    verifiedMetadata = await handle.stat({ bigint: true });
    await assertNamedFile(path, verifiedMetadata);
    await verifyRoot();
    result = Object.defineProperties({ path, byteLength: bytes, sha256: bounds.sha256 }, {
      identity: { value: Object.freeze({ dev: identity.dev, ino: identity.ino }) },
      validate: { value: validateDownload },
      cleanup: { value: () => (cleanupResult ??= cleanupDownload()) }
    });
  } catch {
    failure = new Error('Toolchain download failed its HTTP, size, timeout, or SHA-256 check; URL withheld.');
  } finally {
    controller.abort();
    clearTimeout(timer);
    try { await handle?.close(); } catch {
      failure = new Error('Toolchain staging file could not be closed safely.');
    }
    if (failure && identity) {
      try {
        await pathWithin(root, destination);
        const named = await fs.lstat(path, { bigint: true });
        if (!sameFile(identity, named) || named.isSymbolicLink() || named.nlink !== 1n) {
          throw new Error('staging identity changed');
        }
        await fs.unlink(path);
      } catch {
        failure = new Error('Toolchain download failed and staging cleanup could not be confirmed; inspect the build workspace.');
      }
    }
  }
  if (failure) throw failure;
  return result;

  async function validateDownload() {
    await pathWithin(root, destination);
    const named = await fs.lstat(path, { bigint: true });
    if (!sameFile(named, identity) || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1n ||
        named.size !== verifiedMetadata.size || named.mode !== verifiedMetadata.mode) {
      throw new Error('Downloaded toolchain identity or contents changed; staging file was preserved.');
    }
    if (!sameFileState(named, verifiedMetadata)) {
      const verified = await hashFileSnapshot(path, named);
      if (verified.sha256 !== bounds.sha256) {
        throw new Error('Downloaded toolchain contents changed; staging file was preserved.');
      }
      verifiedMetadata = verified.metadata;
    }
    await pathWithin(root, destination);
    await assertNamedFile(path, verifiedMetadata);
  }

  async function cleanupDownload() {
    await validateDownload();
    await fs.unlink(path);
  }

  async function download() {
    const response = await request(address.href, { redirect: 'error', signal: controller.signal });
    if (controller.signal.aborted) throw new Error('Toolchain download cancelled.');
    const status = response.status;
    const body = status === 200 ? response.body : undefined;
    if (!body) throw new Error('unexpected download response');
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of body) {
      if (controller.signal.aborted) throw new Error('Toolchain download cancelled.');
      if (!types.isUint8Array(chunk)) throw new Error('invalid archive bytes');
      const length = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(Uint8Array.prototype), 'byteLength').get.call(chunk);
      if (length > 8 * 1024 * 1024 || length > bounds.maximumBytes - bytes) {
        throw new Error('archive exceeded its chunk or total size limit');
      }
      const copy = Buffer.alloc(length);
      Uint8Array.prototype.set.call(copy, chunk);
      digest.update(copy);
      await writeAll(handle, copy);
      bytes += length;
    }
    if (controller.signal.aborted || bytes === 0 || digest.digest('hex') !== bounds.sha256) {
      throw new Error('archive digest mismatch or cancellation');
    }
    return bytes;
  }
}

export async function extractToolchainZip({
  root, archivePath, destination, limits, verifyRoot = async () => {}, expectedArchiveIdentity
}) {
  const bounds = toolchainZipLimits(limits);
  await verifyRoot();
  const source = await pathWithin(root, archivePath);
  const before = await fs.lstat(source, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size < 1n ||
      before.size > BigInt(bounds.maximumBytes)) {
    throw new Error('Toolchain archive must be a bounded regular single-link file.');
  }
  if (expectedArchiveIdentity !== undefined && !sameFile(before, expectedArchiveIdentity)) {
    throw new Error('Downloaded toolchain archive identity changed before extraction.');
  }
  const fd = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let zip;
  let zipError;
  let target;
  let targetDirectory;
  let cleanupResult;
  const manifest = new Map();
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!sameFile(before, opened) || !opened.isFile() || opened.nlink !== 1n ||
        before.size !== opened.size || before.mtimeNs !== opened.mtimeNs ||
        (process.platform !== 'win32' && before.ctimeNs !== opened.ctimeNs)) {
      throw new Error('Toolchain archive changed while opening.');
    }
    if (await hashStream(createReadStream(source, { fd, autoClose: false }),
      bounds.maximumBytes) !== bounds.sha256) {
      throw new Error('Toolchain archive SHA-256 mismatch.');
    }
    zip = await fromFdPromise(fd, {
      autoClose: false, lazyEntries: true, decodeStrings: false, validateEntrySizes: true
    });
    zip.on('error', (error) => { zipError ??= error; });
    integer(zip.entryCount, 'toolchain ZIP entry count', bounds.maximumEntries);
    const entries = await readEntries(zip, bounds);
    await assertArchiveUnchanged(source, fd, opened);
    await verifyRoot();
    targetDirectory = await createExclusiveDirectory(root, destination);
    target = targetDirectory.path;
    for (const entry of entries) {
      if (zipError) throw zipError;
      const parts = entry.path.split('/');
      await ensureDirectories(entry.type === 'directory' ? parts : parts.slice(0, -1));
      if (entry.type === 'directory') continue;
      if (manifest.size >= bounds.maximumEntries) throw new Error('Toolchain filesystem entry limit exceeded.');
      await assertParents(entry.path);
      const path = join(target, ...parts);
      const handle = await fs.open(path, constants.O_WRONLY | constants.O_CREAT |
        constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), entry.mode);
      const file = {
        path: entry.path, type: 'file', identity: null, verified: null, size: 0, sha256: null, mode: 0
      };
      manifest.set(entry.path, file);
      try {
        const metadata = await handle.stat({ bigint: true });
        if (!metadata.isFile() || metadata.nlink !== 1n) throw new Error('Unsafe extracted file.');
        file.identity = metadata;
        file.mode = Number(metadata.mode & 0o777n);
        const input = await new Promise((done, fail) =>
          zip.openReadStream(entry.source, (error, stream) => error ? fail(error) : done(stream)));
        const digest = createHash('sha256');
        let checksum = 0;
        for await (const chunk of input) {
          file.size += chunk.length;
          if (file.size > entry.size || file.size > bounds.maximumEntryBytes) {
            throw new Error('Toolchain member exceeds its declared size.');
          }
          checksum = crc32(chunk, checksum);
          digest.update(chunk);
          await writeAll(handle, chunk);
        }
        file.sha256 = digest.digest('hex');
        if (file.size !== entry.size || checksum !== entry.source.crc32) {
          throw new Error('Toolchain member size or CRC32 mismatch.');
        }
        await handle.chmod(entry.mode);
        file.mode = Number((await handle.stat({ bigint: true })).mode & 0o777n);
      } finally {
        await handle.close();
      }
    }
    await assertArchiveUnchanged(source, fd, opened);
    if (zipError) throw zipError;
    await verifyRoot();
    await validate();
    return {
      path: target,
      entries: entries.map(({ path, type, size, mode }) => ({ path, type, byteLength: size, mode })),
      validate,
      cleanup: () => (cleanupResult ??= cleanup())
    };
  } catch (error) {
    if (targetDirectory) {
      try { await cleanup(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError],
          'Toolchain extraction failed; changed or incomplete workspace requires inspection.');
      }
    }
    throw new Error('Toolchain ZIP failed validation or extraction.', { cause: error });
  } finally {
    if (zip) {
      // yauzl owns the descriptor after construction; its close event follows fs.close.
      await new Promise((done, fail) => {
        zip.once('close', done);
        zip.once('error', fail);
        zip.close();
      });
    } else {
      closeSync(fd);
    }
  }

  async function assertRoot() {
    await targetDirectory.validate();
  }

  async function assertParents(path) {
    await assertRoot();
    const parts = path.split('/');
    for (let length = 1; length < parts.length; length++) {
      const key = parts.slice(0, length).join('/');
      const expected = manifest.get(key);
      if (!expected || expected.type !== 'directory' ||
          !sameFile(expected.identity, await directoryIdentity(join(target, ...parts.slice(0, length))))) {
        throw new Error('Toolchain parent directory identity changed.');
      }
    }
  }

  async function ensureDirectories(parts) {
    await assertRoot();
    for (let length = 1; length <= parts.length; length++) {
      const path = parts.slice(0, length).join('/');
      const existing = manifest.get(path);
      if (existing) {
        if (existing.type !== 'directory' ||
            !sameFile(existing.identity, await directoryIdentity(join(target, ...parts.slice(0, length))))) {
          throw new Error('Toolchain directory changed.');
        }
        continue;
      }
      if (manifest.size >= bounds.maximumEntries) throw new Error('Toolchain filesystem entry limit exceeded.');
      const absolute = join(target, ...parts.slice(0, length));
      await fs.mkdir(absolute, { mode: 0o700 });
      manifest.set(path, { path, type: 'directory', identity: await directoryIdentity(absolute) });
    }
  }

  async function validate() {
    await verifyRoot();
    await assertRoot();
    const pending = [''];
    const seen = new Set();
    while (pending.length) {
      const parent = pending.pop();
      if (parent) {
        await assertParents(parent);
        const expected = manifest.get(parent);
        if (!sameFile(expected?.identity, await directoryIdentity(join(target, ...parent.split('/'))))) {
          throw new Error('Toolchain parent directory identity changed.');
        }
      }
      const directory = await fs.opendir(join(target, ...parent.split('/')));
      for await (const child of directory) {
        const path = parent ? `${parent}/${child.name}` : child.name;
        const expected = manifest.get(path);
        if (!expected || seen.has(path) || seen.size >= bounds.maximumEntries) {
          throw new Error('Unexpected entry in toolchain workspace.');
        }
        await assertParents(path);
        const absolute = join(target, ...path.split('/'));
        const metadata = await fs.lstat(absolute, { bigint: true });
        if (!sameFile(expected.identity, metadata) || metadata.isSymbolicLink()) {
          throw new Error('Toolchain entry identity changed.');
        }
        if (expected.type === 'directory') {
          if (!metadata.isDirectory()) throw new Error('Toolchain directory changed.');
          pending.push(path);
        } else {
          if (!metadata.isFile() || metadata.nlink !== 1n || metadata.size !== BigInt(expected.size) ||
              Number(metadata.mode & 0o777n) !== expected.mode || expected.sha256 === null) {
            throw new Error('Toolchain file contents changed.');
          }
          if (!sameFileState(metadata, expected.verified)) {
            const verified = await hashFileSnapshot(absolute, metadata);
            if (verified.sha256 !== expected.sha256) throw new Error('Toolchain file contents changed.');
            expected.verified = verified.metadata;
          }
        }
        seen.add(path);
      }
    }
    if (seen.size !== manifest.size) throw new Error('Toolchain workspace is incomplete.');
    await verifyRoot();
  }

  async function cleanup() {
    await validate();
    for (const entry of manifest.values()) {
      if (entry.type !== 'file') continue;
      await assertParents(entry.path);
      const path = join(target, ...entry.path.split('/'));
      await assertNamedFile(path, entry.verified);
      await fs.unlink(path);
    }
    const directories = [...manifest.values()].filter((entry) => entry.type === 'directory')
      .sort((a, b) => b.path.split('/').length - a.path.split('/').length);
    for (const entry of directories) {
      await assertParents(entry.path);
      const path = join(target, ...entry.path.split('/'));
      if (!sameFile(entry.identity, await directoryIdentity(path))) throw new Error('Cleanup directory changed.');
      await fs.rmdir(path);
    }
    await assertRoot();
    await targetDirectory.cleanup();
  }
}

async function readEntries(zip, limits) {
  const entries = [];
  const paths = new Map();
  let expanded = 0;
  await new Promise((done, fail) => {
    zip.once('end', done);
    zip.once('error', fail);
    zip.on('entry', (entry) => {
      try {
        if (!Buffer.isBuffer(entry.fileName) || entry.fileName.length > 1024) throw new Error('Invalid ZIP filename.');
        const name = UTF8.decode(entry.fileName);
        const directory = name.endsWith('/');
        const path = directory ? name.slice(0, -1) : name;
        toolchainPath(path);
        const mode = entry.externalFileAttributes >>> 16;
        const kind = mode & 0o170000;
        if (![0, 0o100000, 0o040000].includes(kind) ||
            (kind === 0o040000 && !directory) || (kind === 0o100000 && directory) ||
            (entry.generalPurposeBitFlag & 1) !== 0 || ![0, 8].includes(entry.compressionMethod)) {
          throw new Error('Unsupported toolchain archive member.');
        }
        integer(entry.uncompressedSize, 'toolchain member size', limits.maximumEntryBytes, 0);
        integer(entry.compressedSize, 'toolchain compressed member size', limits.maximumBytes, 0);
        if (directory && entry.uncompressedSize !== 0) throw new Error('Nonempty ZIP directory.');
        expanded += entry.uncompressedSize;
        if (expanded > limits.maximumExpandedBytes || entries.length >= limits.maximumEntries) {
          throw new Error('Toolchain ZIP bounds exceeded.');
        }
        const parts = path.split('/');
        for (let length = 1; length <= parts.length; length++) {
          const current = parts.slice(0, length).join('/');
          const key = current.toLowerCase();
          const explicit = length === parts.length;
          const type = !explicit || directory ? 'directory' : 'file';
          const existing = paths.get(key);
          if (existing && (existing.path !== current || existing.type !== type ||
              (explicit && existing.explicit))) {
            throw new Error('Toolchain ZIP path uniqueness or casing failed.');
          }
          if (!existing) {
            if (paths.size >= limits.maximumEntries) {
              throw new Error('Toolchain filesystem entry limit exceeded.');
            }
            paths.set(key, { path: current, type, explicit });
          } else if (explicit) {
            existing.explicit = true;
          }
        }
        entries.push({ path, type: directory ? 'directory' : 'file', size: entry.uncompressedSize,
          mode: (mode & 0o100) ? 0o700 : 0o600, source: entry });
        zip.readEntry();
      } catch (error) { fail(error); }
    });
    zip.readEntry();
  });
  if (entries.length !== zip.entryCount || !entries.length) throw new Error('ZIP entry count mismatch.');
  return entries;
}

function toolchainPath(value) {
  if (!value || /[\\\u0000-\u001f\u007f<>:"|?*]/u.test(value) ||
      value.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(part))) {
    throw new Error('Unsafe toolchain member path.');
  }
  return value;
}

async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (!bytesWritten) throw new Error('Toolchain file write made no progress.');
    offset += bytesWritten;
  }
}

async function hashStream(stream, maximumBytes) {
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > maximumBytes) throw new Error('Toolchain file grew during hashing.');
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function hashFileSnapshot(path, before) {
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!sameFile(before, opened) || !opened.isFile() || opened.nlink !== 1n ||
        opened.size !== before.size || opened.mtimeNs !== before.mtimeNs ||
        (process.platform !== 'win32' && opened.ctimeNs !== before.ctimeNs)) {
      throw new Error('Toolchain file changed while opening.');
    }
    const digest = await hashStream(handle.createReadStream({ autoClose: false }), Number(before.size));
    const after = await handle.stat({ bigint: true });
    if (after.size !== opened.size || after.mtimeNs !== opened.mtimeNs ||
        after.ctimeNs !== opened.ctimeNs || after.nlink !== 1n) {
      throw new Error('Toolchain file changed during verification.');
    }
    await assertNamedFile(path, after);
    return { sha256: digest, metadata: after };
  } finally {
    await handle.close();
  }
}

async function directoryIdentity(path) {
  const metadata = await fs.lstat(path, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error('Toolchain destination must be a canonical directory.');
  }
  return metadata;
}

function sameFile(left, right) {
  return left?.dev === right?.dev && left?.ino === right?.ino;
}

function sameFileState(left, right) {
  return sameFile(left, right) && left?.size === right?.size &&
    left?.mtimeNs === right?.mtimeNs && left?.ctimeNs === right?.ctimeNs &&
    left?.mode === right?.mode && left?.nlink === right?.nlink;
}

async function assertNamedFile(path, expected) {
  const current = await fs.lstat(path, { bigint: true });
  if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n ||
      !sameFile(current, expected) || current.size !== expected.size ||
      current.mtimeNs !== expected.mtimeNs || current.ctimeNs !== expected.ctimeNs) {
    throw new Error('Toolchain file identity or contents changed.');
  }
}

async function assertArchiveUnchanged(path, fd, expected) {
  const current = fstatSync(fd, { bigint: true });
  if (!sameFile(current, expected) || current.size !== expected.size ||
      current.mtimeNs !== expected.mtimeNs || current.ctimeNs !== expected.ctimeNs ||
      current.nlink !== 1n) throw new Error('Toolchain archive changed during extraction.');
  await assertNamedFile(path, expected);
}
