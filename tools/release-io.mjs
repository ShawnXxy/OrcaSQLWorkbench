import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';

export function integer(value, label, maximum, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be an integer in [${minimum}, ${maximum}]`);
  }
  return value;
}

export function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function relativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 ||
    /[\\\u0000-\u0020\u007f<>:"|?*]/u.test(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..' ||
      /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(part))) {
    throw new Error('expected a safe portable relative path');
  }
  return value;
}

export async function pathWithin(root, path, allowMissing = false) {
  relativePath(path);
  const base = resolve(root);
  const rootInfo = await fs.lstat(base);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() ||
    relative(base, await fs.realpath(base)) !== '') {
    throw new Error('release root must be a canonical real directory');
  }
  let current = base;
  const parts = path.split('/');
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]);
    let info;
    try {
      info = await fs.lstat(current);
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') continue;
      throw error;
    }
    if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) {
      throw new Error('release paths must not traverse links or non-directories');
    }
  }
  return current;
}

export async function readFileWithin(root, path, maximumBytes = 1024 * 1024) {
  const { path: absolute, bytes, mode } = await readFileSnapshotWithin(root, path, maximumBytes);
  return { path: absolute, bytes, mode };
}

export async function readFileForReplacement(root, path, maximumBytes = 1024 * 1024, expectedIdentity) {
  const parents = await captureParentChain(root, path);
  const { path: absolute, bytes, mode, identity } =
    await readFileSnapshotWithin(root, path, maximumBytes, expectedIdentity);
  await validateDirectoryChain(parents);
  return Object.defineProperties({ path: absolute, bytes, mode }, {
    identity: { value: Object.freeze(identity) },
    verifyParents: { value: () => validateDirectoryChain(parents) },
    verifyUnchanged: { value: async () => {
      await validateDirectoryChain(parents);
      const current = await readFileSnapshotWithin(root, path, maximumBytes, identity);
      if (!current.bytes.equals(bytes) || current.mode !== mode) {
        throw new Error('release snapshot contents or mode changed');
      }
      await validateDirectoryChain(parents);
    } }
  });
}

async function readFileSnapshotWithin(root, path, maximumBytes, expectedIdentity) {
  integer(maximumBytes, 'file size limit', 512 * 1024 * 1024);
  const absolute = await pathWithin(root, path);
  const before = await fs.lstat(absolute, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maximumBytes)) {
    throw new Error('release input must be a bounded regular single-link file');
  }
  if (expectedIdentity !== undefined &&
    (before.ino !== expectedIdentity.ino || before.dev !== expectedIdentity.dev)) {
    throw new Error('release input identity changed');
  }
  const handle = await fs.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.ino !== before.ino || opened.dev !== before.dev || !opened.isFile() ||
      (process.platform !== 'win32' && opened.ctimeNs !== before.ctimeNs)) {
      throw new Error('release input changed while opening');
    }
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    await pathWithin(root, path);
    const named = await fs.lstat(absolute, { bigint: true });
    // Keep the opened-to-final check even where Windows permits an open-time ctime update.
    if (BigInt(offset) !== before.size || after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs || after.ctimeNs !== opened.ctimeNs || after.nlink !== 1n ||
      named.ino !== after.ino || named.dev !== after.dev || named.mtimeNs !== after.mtimeNs ||
      named.ctimeNs !== after.ctimeNs || named.isSymbolicLink()) {
      throw new Error('release input changed while reading');
    }
    return { path: absolute, bytes: buffer.subarray(0, offset), mode: Number(before.mode & 0o777n),
      identity: { ino: after.ino, dev: after.dev } };
  } finally {
    await handle.close();
  }
}

export async function readJsonWithin(root, path) {
  const { bytes } = await readFileWithin(root, path);
  return parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function parseJsonDocument(text, label = 'JSON') {
  let value;
  try {
    if (typeof text !== 'string') throw new SyntaxError();
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError(`${label}: malformed JSON`);
  }
  // JSON.parse silently accepts repeated keys, including escaped aliases.
  let offset = 0;
  let nodes = 0;
  const whitespace = () => { while (/\s/.test(text[offset] ?? '') && offset < text.length) offset++; };
  const stringToken = () => {
    const start = offset++;
    while (text[offset] !== '"') {
      if (text[offset] === '\\') offset++;
      offset++;
    }
    offset++;
    return JSON.parse(text.slice(start, offset));
  };
  const visit = (depth) => {
    if (depth > 24 || ++nodes > 20000) throw new SyntaxError(`${label}: JSON structure exceeds limits`);
    whitespace();
    if (text[offset] === '{') {
      offset++;
      whitespace();
      const keys = new Set();
      while (text[offset] !== '}') {
        const key = stringToken();
        if (keys.has(key)) throw new SyntaxError(`${label}: duplicate JSON field`);
        keys.add(key);
        whitespace();
        offset++;
        visit(depth + 1);
        whitespace();
        if (text[offset] !== ',') break;
        offset++;
        whitespace();
      }
      offset++;
    } else if (text[offset] === '[') {
      offset++;
      whitespace();
      while (text[offset] !== ']') {
        visit(depth + 1);
        whitespace();
        if (text[offset] !== ',') break;
        offset++;
      }
      offset++;
    } else if (text[offset] === '"') {
      stringToken();
    } else {
      while (offset < text.length && !/[\s,\]}]/.test(text[offset])) offset++;
    }
  };
  visit(0);
  return value;
}

export async function inspectArtifact(options) {
  const { root, path, requiredMembers, maximumBytes, ...limits } = object(options, 'artifact inspection');
  if (!Array.isArray(requiredMembers) || requiredMembers.length === 0) {
    throw new Error('artifact inspection requires explicit member paths');
  }
  requiredMembers.forEach(relativePath);
  const { bytes } = await readFileWithin(root, path, maximumBytes);
  const entries = inspectArchive(bytes, limits);
  for (const member of requiredMembers) {
    if (!entries.some((entry) => entry.path === member && entry.type === 'file' && entry.bytes.length > 0)) {
      throw new Error(`required nonempty artifact member missing: ${member}`);
    }
  }
  return { byteLength: bytes.length, sha256: sha256(bytes),
    members: entries.map((entry) => ({ path: entry.path, type: entry.type, byteLength: entry.bytes.length })) };
}

export function inspectArchive(bytes, limits) {
  const { format } = object(limits, 'archive limits');
  const maximumEntries = integer(limits.maximumEntries, 'entry limit', 100_000);
  const maximumExpandedBytes = integer(
    limits.maximumExpandedBytes, 'expanded size limit', 512 * 1024 * 1024);
  const maximumEntryBytes = integer(limits.maximumEntryBytes, 'entry size limit', maximumExpandedBytes);
  if (!Buffer.isBuffer(bytes)) throw new Error('archive must be a Buffer');
  let entries;
  if (format === 'zip') {
    entries = zipEntries(bytes, maximumEntries, maximumExpandedBytes, maximumEntryBytes);
  } else if (format === 'tar' || format === 'tar.gz') {
    const tar = format === 'tar.gz'
      ? gunzipSync(bytes, { maxOutputLength: maximumExpandedBytes })
      : bytes;
    entries = tarEntries(tar, maximumEntries, maximumExpandedBytes, maximumEntryBytes);
  } else {
    throw new Error('unsupported archive format; approved zip, tar, or tar.gz required');
  }
  if (entries.length === 0) throw new Error('archive must not be empty');
  const paths = new Map();
  for (const entry of entries) {
    relativePath(entry.path);
    const key = entry.path.toLowerCase();
    if (paths.has(key)) throw new Error('duplicate or case-colliding archive path');
    paths.set(key, entry.type);
  }
  for (const [path] of paths) {
    const parts = path.split('/');
    parts.pop();
    while (parts.length > 0) {
      if (paths.get(parts.join('/')) === 'file') {
        throw new Error('archive file is also an ancestor directory');
      }
      parts.pop();
    }
  }
  return entries;
}

function zipEntries(bytes, maximumEntries, maximumExpandedBytes, maximumEntryBytes) {
  let end = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index -= 1) {
    if (bytes.readUInt32LE(index) === 0x06054b50 &&
      index + 22 + bytes.readUInt16LE(index + 20) === bytes.length) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error('ZIP end record missing');
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16);
  const directoryStart = offset;
  if (bytes.readUInt32LE(end + 4) !== 0 || count !== bytes.readUInt16LE(end + 8) ||
    count === 0xffff || offset + directorySize !== end) {
    throw new Error('unsupported split, ZIP64, or malformed ZIP');
  }
  integer(count, 'ZIP entry count', maximumEntries);
  const result = [];
  const ranges = [];
  let expanded = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('malformed ZIP directory');
    }
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16);
    const compressed = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const attributes = bytes.readUInt32LE(offset + 38);
    const local = bytes.readUInt32LE(offset + 42);
    if ((flags & ~0x808) !== 0 || ![0, 8].includes(method) ||
      bytes.readUInt16LE(offset + 34) !== 0 || size > maximumEntryBytes ||
      (expanded += size) > maximumExpandedBytes ||
      offset + 46 + nameLength + extraLength + commentLength > end) {
      throw new Error('unsupported or oversized ZIP entry');
    }
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = archiveText(nameBytes);
    const type = name.endsWith('/') ? 'directory' : 'file';
    const unixType = (attributes >>> 16) & 0xf000;
    if (![0, type === 'directory' ? 0x4000 : 0x8000].includes(unixType) ||
      (type === 'directory' && size !== 0)) {
      throw new Error('ZIP links and special files are forbidden');
    }
    if (local + 30 > directoryStart || bytes.readUInt32LE(local) !== 0x04034b50 ||
      bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) {
      throw new Error('ZIP local header mismatch');
    }
    const localNameLength = bytes.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
    if (!bytes.subarray(local + 30, local + 30 + localNameLength).equals(nameBytes) ||
      start + compressed > directoryStart || ranges.some(([a, b]) => local < b && start + compressed > a)) {
      throw new Error('ZIP entry range or filename mismatch');
    }
    if ((flags & 8) === 0 && (bytes.readUInt32LE(local + 14) !== crc ||
      bytes.readUInt32LE(local + 18) !== compressed || bytes.readUInt32LE(local + 22) !== size)) {
      throw new Error('ZIP local size or checksum mismatch');
    }
    ranges.push([local, start + compressed]);
    const data = bytes.subarray(start, start + compressed);
    const content = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
    if (content.length !== size || crc32(content) !== crc) {
      throw new Error('ZIP content size or checksum mismatch');
    }
    result.push({ path: type === 'directory' ? name.slice(0, -1) : name, type,
      bytes: content, mode: ((attributes >>> 16) & 0o111) !== 0 ? 0o700 : 0o600 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset !== end) throw new Error('ZIP directory size mismatch');
  return result;
}

function tarEntries(bytes, maximumEntries, maximumExpandedBytes, maximumEntryBytes) {
  const result = [];
  let offset = 0;
  let expanded = 0;
  while (offset + 512 <= bytes.length && bytes.subarray(offset, offset + 512).some((byte) => byte !== 0)) {
    if (result.length >= maximumEntries) throw new Error('TAR entry limit exceeded');
    const header = bytes.subarray(offset, offset + 512);
    const number = (start, length) => {
      const value = header.subarray(start, start + length).toString('ascii').replace(/\0.*$/s, '').trim();
      if (!/^[0-7]+$/.test(value)) throw new Error('unsupported TAR numeric field');
      return Number.parseInt(value, 8);
    };
    const checksum = header.reduce((sum, byte, index) =>
      sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (number(148, 8) !== checksum) throw new Error('TAR checksum mismatch');
    const text = (start, length) =>
      archiveText(header.subarray(start, start + length).subarray(0,
        header.subarray(start, start + length).indexOf(0) < 0
          ? length : header.subarray(start, start + length).indexOf(0)));
    if (!['ustar', ''].includes(text(257, 6).trim())) throw new Error('unsupported TAR header');
    const prefix = text(345, 155);
    const name = (prefix ? `${prefix}/` : '') + text(0, 100);
    const flag = header[156];
    if (![0, 48, 53].includes(flag) || text(157, 100) !== '') {
      throw new Error('TAR links, extended headers, and special files are forbidden');
    }
    const size = number(124, 12);
    const type = flag === 53 ? 'directory' : 'file';
    if (size > maximumEntryBytes || (expanded += size) > maximumExpandedBytes ||
      offset + 512 + size > bytes.length || (type === 'directory' && size !== 0)) {
      throw new Error('TAR content size exceeds limits');
    }
    result.push({ path: type === 'directory' && name.endsWith('/') ? name.slice(0, -1) : name,
      type, bytes: bytes.subarray(offset + 512, offset + 512 + size),
      mode: (number(100, 8) & 0o111) !== 0 ? 0o700 : 0o600 });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (offset + 1024 > bytes.length || bytes.subarray(offset).some((byte) => byte !== 0)) {
    throw new Error('TAR end records missing or trailing data present');
  }
  return result;
}

function archiveText(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) === 0 ? 0 : 0xedb88320);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function extractArchive(root, destination, entries) {
  return (await extractArchiveWithCleanup(root, destination, entries)).path;
}

export async function extractArchiveWithCleanup(root, destination, entries, verifyRoot) {
  const directories = [];
  const manifest = new Map();
  const emptyDigest = sha256(Buffer.alloc(0));
  let target;
  let expandedBytes = 0;
  try {
    if (!Array.isArray(entries)) throw new Error('archive entries must be an array');
    integer(entries.length, 'extracted entry count', 100_000, 0);
    target = await createPrivateDirectory(root, destination, directories, verifyRoot);
    for (const entry of entries) {
      await validateDirectoryChain(directories);
      relativePath(entry.path);
      if (!['directory', 'file'].includes(entry.type) || !Buffer.isBuffer(entry.bytes) ||
        (entry.type === 'directory' && entry.bytes.length !== 0)) {
        throw new Error('archive entries must describe regular files or empty directories');
      }
      expandedBytes += entry.bytes.length;
      integer(expandedBytes, 'extracted byte count', 512 * 1024 * 1024, 0);
      const parts = entry.path.split('/');
      if (entry.type === 'directory') {
        await ensureDirectories(parts);
      } else {
        await ensureDirectories(parts.slice(0, -1));
        if (manifest.size >= 100_000) throw new Error('extracted manifest entry limit exceeded');
        const path = await pathWithin(target, entry.path, true);
        const digest = sha256(entry.bytes);
        const handle = await fs.open(path, 'wx', entry.mode);
        const file = { path: entry.path, type: 'file', identity: null,
          size: 0, digest: emptyDigest, mode: entry.mode };
        manifest.set(entry.path, file);
        let writeFailure;
        let writeFailed = false;
        try {
          const opened = await handle.stat({ bigint: true });
          if (!opened.isFile() || opened.nlink !== 1n) {
            throw new Error('new extracted file must be a regular single-link file');
          }
          file.identity = { ino: opened.ino, dev: opened.dev };
          file.mode = Number(opened.mode & 0o777n);
          if (opened.size !== 0n) throw new Error('new extracted file changed before write');
          await handle.writeFile(entry.bytes);
          file.size = entry.bytes.length;
          file.digest = digest;
        } catch (error) {
          writeFailure = error;
          writeFailed = true;
        }
        try {
          await handle.close();
        } catch (error) {
          throw new AggregateError(writeFailed ? [writeFailure, error] : [error],
            'extracted file close failed');
        }
        if (writeFailed) throw writeFailure;
      }
    }
    await validateTree();
    let cleanupResult;
    return Object.freeze({
      path: target,
      validate: validateTree,
      cleanup: () => (cleanupResult ??= cleanup())
    });
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'archive extraction and cleanup failed');
    }
    throw error;
  }

  async function ensureDirectories(parts) {
    for (let length = 1; length <= parts.length; length += 1) {
      await validateDirectoryChain(directories);
      const path = parts.slice(0, length).join('/');
      const existing = manifest.get(path);
      if (existing !== undefined) {
        if (existing.type !== 'directory') throw new Error('extracted parent is not a directory');
        await validateEntry(existing);
        continue;
      }
      if (manifest.size >= 100_000) throw new Error('extracted manifest entry limit exceeded');
      if (length > 1) await validateEntry(manifest.get(parts.slice(0, length - 1).join('/')));
      const absolute = await pathWithin(target, path, true);
      await fs.mkdir(absolute, { mode: 0o700 });
      const entry = { path, type: 'directory', identity: null };
      manifest.set(path, entry);
      entry.identity = await directoryIdentity(absolute);
    }
  }

  async function validateEntry(entry) {
    await validateDirectoryChain(directories);
    const parts = entry.path.split('/');
    for (let length = 1; length < parts.length; length += 1) {
      const parent = manifest.get(parts.slice(0, length).join('/'));
      if (parent?.type !== 'directory' || parent.identity === null) {
        throw new Error('extracted parent ownership is unknown');
      }
      const identity = await directoryIdentity(join(target, ...parts.slice(0, length)));
      if (identity.ino !== parent.identity.ino || identity.dev !== parent.identity.dev) {
        throw new Error('extracted parent identity changed');
      }
    }
    if (entry.identity === null) throw new Error('extracted entry ownership is unknown');
    if (entry.type === 'directory') {
      const identity = await directoryIdentity(await pathWithin(target, entry.path));
      if (identity.ino !== entry.identity.ino || identity.dev !== entry.identity.dev) {
        throw new Error('extracted directory identity changed');
      }
    } else {
      const snapshot = await readFileSnapshotWithin(target, entry.path, Math.max(1, entry.size), entry.identity);
      if (snapshot.identity.ino !== entry.identity.ino || snapshot.identity.dev !== entry.identity.dev ||
        snapshot.bytes.length !== entry.size || sha256(snapshot.bytes) !== entry.digest ||
        snapshot.mode !== entry.mode) {
        throw new Error('extracted file identity or contents changed');
      }
    }
  }

  async function validateTree() {
    try {
      await validateDirectoryChain(directories);
      const pending = [''];
      const seen = new Set();
      while (pending.length > 0) {
        const parent = pending.pop();
        if (parent !== '') await validateEntry(manifest.get(parent));
        const directory = await fs.opendir(parent === '' ? target : await pathWithin(target, parent));
        for await (const child of directory) {
          const path = parent === '' ? child.name : `${parent}/${child.name}`;
          const expected = manifest.get(path);
          if (!expected || seen.has(path) || seen.size >= 100_000) {
            throw new Error('unexpected extracted entry');
          }
          await validateEntry(expected);
          seen.add(path);
          if (expected.type === 'directory') pending.push(path);
        }
      }
      if (seen.size !== manifest.size) throw new Error('missing extracted entry');
      await validateDirectoryChain(directories);
    } catch {
      throw new Error('extracted tree identity or contents could not be verified; refusing use or cleanup');
    }
  }

  async function cleanup() {
    await validateDirectoryChain(directories);
    if (target !== undefined) {
      await validateTree();
      for (const entry of manifest.values()) {
        if (entry.type !== 'file') continue;
        await validateEntry(entry);
        await fs.unlink(join(target, ...entry.path.split('/')));
      }
      const nested = [...manifest.values()].filter((entry) => entry.type === 'directory')
        .sort((left, right) => right.path.split('/').length - left.path.split('/').length);
      for (const entry of nested) {
        await validateEntry(entry);
        await fs.rmdir(join(target, ...entry.path.split('/')));
      }
    }
    await removeCreatedDirectories(directories);
  }
}

export async function createExclusiveDirectory(root, destination, verifyRoot) {
  const directories = [];
  let path;
  try {
    path = await createPrivateDirectory(root, destination, directories, verifyRoot);
  } catch (error) {
    try {
      await removeCreatedDirectories(directories);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'directory creation and cleanup failed');
    }
    throw error;
  }
  let cleanupResult;
  return Object.freeze({
    path,
    validate: () => validateDirectoryChain(directories),
    cleanup: () => (cleanupResult ??= removeCreatedDirectories(directories))
  });
}

async function createPrivateDirectory(root, destination, directories, verifyRoot) {
  await verifyRoot?.();
  const target = await pathWithin(root, destination, true);
  let current = resolve(root);
  directories.push({ path: current, identity: await directoryIdentity(current), created: false, verifyRoot });
  const parts = destination.split('/');
  for (let index = 0; index < parts.length; index += 1) {
    await validateDirectoryChain(directories);
    current = join(current, parts[index]);
    const directory = { path: current, identity: null, created: false, leaf: index === parts.length - 1 };
    try {
      await fs.mkdir(current, { mode: 0o700 });
      directory.created = true;
    } catch (error) {
      // Existing parents are reusable; the extraction directory must stay exclusive.
      if (error.code !== 'EEXIST' || directory.leaf) throw error;
    }
    directories.push(directory);
    directory.identity = await directoryIdentity(current);
    await validateDirectoryChain(directories);
  }
  return target;
}

async function directoryIdentity(path) {
  const metadata = await fs.lstat(path, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink() ||
    relative(path, await fs.realpath(path)) !== '') {
    throw new Error('release directory must not be a link or non-directory');
  }
  return { ino: metadata.ino, dev: metadata.dev };
}

async function captureParentChain(root, path, directories = new Map()) {
  const parts = relativePath(path).split('/').slice(0, -1);
  const chain = [];
  let current = resolve(root);
  for (const part of ['', ...parts]) {
    if (part !== '') current = join(current, part);
    let directory = directories.get(current);
    if (directory === undefined) {
      directory = { path: current, identity: await directoryIdentity(current) };
      directories.set(current, directory);
    }
    chain.push(directory);
  }
  await validateDirectoryChain(chain);
  return chain;
}

async function validateDirectoryChain(directories) {
  for (const directory of directories) {
    await directory.verifyRoot?.();
    if (directory.identity === null) {
      throw new Error('release directory ownership was not established; refusing cleanup');
    }
    const current = await directoryIdentity(directory.path);
    if (current.ino !== directory.identity.ino || current.dev !== directory.identity.dev) {
      throw new Error('release directory identity changed');
    }
  }
}

async function removeCreatedDirectories(directories) {
  for (let index = directories.length - 1; index > 0; index -= 1) {
    const directory = directories[index];
    if (!directory.created) continue;
    await validateDirectoryChain(directories.slice(0, index + 1));
    // Never recurse: an unmatched child must survive even if it appears during cleanup.
    await fs.rmdir(directory.path);
  }
}

export async function replaceFiles(root, changes, rename = fs.rename, verifyRoot) {
  if (changes.length === 0) return [];
  await verifyRoot?.();
  const parents = [{ path: resolve(root), identity: await directoryIdentity(resolve(root)), verifyRoot }];
  const lockPath = await pathWithin(root, '.release-version.lock', true);
  await validateDirectoryChain(parents);
  const lock = await fs.open(lockPath, 'wx', 0o600);
  const staged = [];
  const committed = [];
  let lockIdentity = null;
  let failure;
  let failed = false;
  try {
    const opened = await lock.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n) throw new Error('version lock must be a regular single-link file');
    lockIdentity = { ino: opened.ino, dev: opened.dev };
    await validateLock();
    const names = new Set();
    const directories = new Map([[parents[0].path, parents[0]]]);
    const plans = [];
    for (const change of changes) {
      await validateLock();
      const verifyParents = change.verifyParents;
      await verifyParents?.();
      const path = relativePath(change.path);
      const key = path.toLowerCase();
      if (names.has(key)) throw new Error('duplicate transaction path');
      names.add(key);
      const chain = await captureParentChain(root, path, directories);
      const item = { ...change, path, parents: chain, verifyParents };
      await validateChange(item);
      const before = await readFileSnapshotWithin(root, path, 1024 * 1024, change.identity);
      if (!before.bytes.equals(change.before) ||
        (change.mode !== undefined && before.mode !== change.mode)) {
        throw new Error('version input changed before staging');
      }
      const temporaryPath = `${path}.release-${randomUUID()}.tmp`;
      plans.push({ ...item, absolute: before.path, originalIdentity: before.identity,
        temporaryPath, temporary: join(resolve(root), ...temporaryPath.split('/')),
        temporaryIdentity: null, mode: before.mode });
    }
    for (const item of plans) {
      await verifyFile(item, item.path, item.originalIdentity, item.before);
      await writeTemporary(item, item.after);
    }
    for (const item of staged) {
      await verifyFile(item, item.path, item.originalIdentity, item.before);
      await verifyFile(item, item.temporaryPath, item.temporaryIdentity, item.after);
      await validateChange(item);
      await rename(item.temporary, item.absolute);
      item.committedIdentity = item.temporaryIdentity;
      committed.push(item);
      await verifyFile(item, item.path, item.committedIdentity, item.after);
    }
  } catch (error) {
    failure = error;
    failed = true;
    for (const item of committed.reverse()) {
      try {
        await verifyFile(item, item.path, item.committedIdentity, item.after);
        await writeTemporary(item, item.before);
        await verifyFile(item, item.temporaryPath, item.temporaryIdentity, item.before);
        await verifyFile(item, item.path, item.committedIdentity, item.after);
        await fs.rename(item.temporary, item.absolute);
      } catch (rollback) {
        recordFailure(rollback, 'version transaction rollback failed');
      }
    }
  } finally {
    for (const item of staged) {
      try {
        await item.verifyParents?.();
        await validateDirectoryChain(item.parents);
        let named;
        try {
          named = await fs.lstat(await pathWithin(root, item.temporaryPath), { bigint: true });
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        if (item.temporaryIdentity === null || !named.isFile() || named.isSymbolicLink() ||
          named.nlink !== 1n || named.ino !== item.temporaryIdentity.ino ||
          named.dev !== item.temporaryIdentity.dev) {
          throw new Error('version staging ownership changed; refusing cleanup');
        }
        await fs.unlink(item.temporary);
      } catch (cleanup) {
        recordFailure(cleanup, 'version staging cleanup failed');
      }
    }
    try {
      await validateLock();
      // Keep the opened object alive until its matching pathname has been unlinked.
      await fs.unlink(lockPath);
    } catch (cleanup) {
      recordFailure(cleanup, 'version lock cleanup failed');
    }
    try {
      await lock.close();
    } catch (cleanup) {
      recordFailure(cleanup, 'version lock close failed');
    }
  }
  if (failed) throw failure;
  const snapshots = [];
  for (const item of committed) {
    await item.verifyParents?.();
    await validateDirectoryChain(item.parents);
    const snapshot = await readFileForReplacement(root, item.path,
      Math.max(1, item.after.length), item.committedIdentity);
    if (!snapshot.bytes.equals(item.after) || snapshot.mode !== item.mode) {
      throw new Error('version output changed after replacement');
    }
    await validateDirectoryChain(item.parents);
    snapshots.push({ path: item.path, snapshot });
  }
  return snapshots;

  async function writeTemporary(item, bytes) {
    await validateChange(item);
    const handle = await fs.open(item.temporary, 'wx', item.mode);
    if (!staged.includes(item)) staged.push(item);
    item.temporaryIdentity = null;
    let writeError;
    let writeFailed = false;
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || opened.size !== 0n) {
        throw new Error('version staging ownership was not established');
      }
      item.temporaryIdentity = Object.freeze({ ino: opened.ino, dev: opened.dev });
      await handle.writeFile(bytes);
      await validateChange(item);
    } catch (error) {
      writeError = error;
      writeFailed = true;
    }
    try {
      await handle.close();
    } catch (error) {
      throw new AggregateError(writeFailed ? [writeError, error] : [error], 'version staging close failed');
    }
    if (writeFailed) throw writeError;
  }

  async function verifyFile(item, path, identity, bytes) {
    await validateChange(item);
    if (identity === null) throw new Error('version file ownership was not established');
    const current = await readFileSnapshotWithin(root, path, Math.max(1, bytes.length), identity);
    if (!current.bytes.equals(bytes) || current.mode !== item.mode) {
      throw new Error('version file identity or contents changed');
    }
    await validateChange(item);
  }

  async function validateChange(item) {
    await validateLock();
    await item.verifyParents?.();
    await validateDirectoryChain(item.parents);
  }

  async function validateLock() {
    if (lockIdentity === null) {
      throw new Error('version lock ownership was not established; refusing cleanup');
    }
    await validateDirectoryChain(parents);
    const opened = await lock.stat({ bigint: true });
    const named = await fs.lstat(lockPath, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !named.isFile() ||
      named.isSymbolicLink() || named.nlink !== 1n ||
      opened.ino !== lockIdentity.ino || opened.dev !== lockIdentity.dev ||
      named.ino !== lockIdentity.ino || named.dev !== lockIdentity.dev) {
      throw new Error('version lock ownership changed; refusing mutation or cleanup');
    }
  }

  function recordFailure(error, message) {
    failure = new AggregateError(failed ? [failure, error] : [error], message);
    failed = true;
  }
}
