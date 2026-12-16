#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJson5Document } from '../release/check-release-readiness.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
// Former core paths remain part of historical-commit fingerprinting.
const INCLUDED_DIRECTORIES = Object.freeze([
  'AppScope/resources/',
  'entry/src/main/ets/',
  'entry/src/main/resources/',
  'libs/',
  'orcasql_core/src/main/ets/'
]);
const INCLUDED_FILES = new Set([
  'AppScope/app.json5',
  'build-profile.json5',
  'hvigor/hvigor-config.json5',
  'hvigorfile.ts',
  'entry/src/main/module.json5',
  'entry/build-profile.json5',
  'entry/hvigorfile.ts',
  'entry/oh-package.json5',
  'entry/obfuscation-rules.txt',
  'release/config/arkdb-driver.json',
  'orcasql_core/Index.ets',
  'orcasql_core/build-profile.json5',
  'orcasql_core/consumer-rules.txt',
  'orcasql_core/hvigorfile.ts',
  'orcasql_core/oh-package.json5',
  'orcasql_core/obfuscation-rules.txt',
  'orcasql_core/src/main/module.json5'
]);
const TEXT_EXTENSIONS = new Set([
  '.css',
  '.ets',
  '.html',
  '.js',
  '.json',
  '.json5',
  '.md',
  '.mjs',
  '.svg',
  '.ts',
  '.txt',
  '.xml'
]);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export function computeProductionSourceFingerprint(repositoryRoot = DEFAULT_ROOT, runGit) {
  const root = resolve(repositoryRoot);
  const git = gitRunner(root, runGit);
  assertNoUntrackedProductionFiles(git);
  const entries = trackedEntries(git)
    .map((entry) => ({ ...entry, path: normalizeRepositoryPath(entry.path) }))
    .filter((entry) => isProductionSourcePath(entry.path))
    .sort(compareEntries);
  return hashProductionFiles(entries, (entry) => {
    assertRegularGitMode(entry);
    const absolutePath = resolve(root, ...entry.path.split('/'));
    const metadata = assertSafeWorkingTreeFile(root, absolutePath, entry.path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`production source path must be a regular file: ${entry.path}`);
    }

    return readFileSync(absolutePath);
  });
}

function gitRunner(root, runGit) {
  if (runGit === undefined) {
    return (args, options) => execFileSync('git', args, { ...options, cwd: root });
  }
  if (typeof runGit !== 'function') throw new TypeError('fingerprint Git runner must be a function');
  return runGit;
}

function assertNoUntrackedProductionFiles(git) {
  const output = git(['ls-files', '--others', '-z'], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  });
  const paths = decodeGitPathOutput(output, 'working-tree paths')
    .split('\0')
    .filter((value) => value.length > 0)
    .map(normalizeRepositoryPath)
    .filter(isProductionSourcePath)
    .sort(compareOrdinal);
  if (paths.length > 0) {
    throw new Error(
      `untracked production source files are not allowed: ${paths.join(', ')}`);
  }
}

export function computeProductionSourceFingerprintAtCommit(repositoryRoot, commit, runGit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('commit must be exactly 40 lowercase hexadecimal characters');
  }
  const root = resolve(repositoryRoot);
  const git = gitRunner(root, runGit);
  const resolvedCommit = git(
    ['rev-parse', '--verify', `${commit}^{commit}`],
    { encoding: 'utf8', windowsHide: true }
  ).trim();
  if (resolvedCommit !== commit) {
    throw new Error(`commit does not resolve to the expected object: ${commit}`);
  }
  const entries = commitEntries(git, commit)
    .map((entry) => ({ ...entry, path: normalizeRepositoryPath(entry.path) }))
    .filter((entry) => isProductionSourcePath(entry.path))
    .sort(compareEntries);
  return hashProductionFiles(entries, (entry) => {
    assertRegularGitMode(entry);
    return git(['show', `${commit}:${entry.path}`], {
      encoding: 'buffer',
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true
    });
  });
}

function hashProductionFiles(entries, readContent) {
  const hash = createHash('sha256');

  for (const entry of entries) {
    const pathBytes = Buffer.from(entry.path, 'utf8');
    const modeBytes = Buffer.from(entry.mode, 'ascii');
    const content = fingerprintContent(entry.path, readContent(entry));
    hash.update(uint64(pathBytes.byteLength));
    hash.update(pathBytes);
    hash.update(uint64(modeBytes.byteLength));
    hash.update(modeBytes);
    hash.update(uint64(content.byteLength));
    hash.update(content);
  }

  function fingerprintContent(path, rawContent) {
    if (path !== 'AppScope/app.json5' &&
      path !== 'build-profile.json5' &&
      path !== 'orcasql_core/oh-package.json5') {
      return TEXT_EXTENSIONS.has(extname(path).toLowerCase())
        ? Buffer.from(decodeProductionText(path, rawContent).replace(/\r\n?/g, '\n'), 'utf8')
        : rawContent;
    }
    const document = parseJson5Document(decodeProductionText(path, rawContent));
    if (path === 'AppScope/app.json5' && plainObject(document.app)) {
      delete document.app.versionCode;
      delete document.app.versionName;
      delete document.app.vendor;
    }
    if (path === 'build-profile.json5' && plainObject(document.app)) {
      delete document.app.signingConfigs;
    }
    if (path === 'orcasql_core/oh-package.json5') {
      delete document.version;
    }
    return Buffer.from(JSON.stringify(sortJsonValue(document)), 'utf8');
  }

  function sortJsonValue(value) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || Object.is(value, -0)) {
        throw new Error(
          'production JSON5 fingerprint inputs must not contain NaN, Infinity, or negative zero');
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.map(sortJsonValue);
    }
    if (!plainObject(value)) {
      return value;
    }
    const sorted = Object.create(null);
    for (const key of Object.keys(value).sort(compareOrdinal)) {
      sorted[key] = sortJsonValue(value[key]);
    }
    return sorted;
  }

  function plainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  return hash.digest('hex');
}

function decodeProductionText(path, rawContent) {
  try {
    return UTF8_DECODER.decode(rawContent);
  } catch {
    throw new Error(`production text must contain valid UTF-8: ${path}`);
  }
}

function trackedEntries(git) {
  const output = git(['ls-files', '--stage', '-z'], {
    encoding: 'buffer',
    windowsHide: true
  });
  if (output.length === 0) {
    return [];
  }

  return parseGitEntries(output, 'index');
}

function commitEntries(git, commit) {
  const output = git(
    ['ls-tree', '-r', '-z', commit],
    {
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true
    }
  );
  if (output.length === 0) {
    return [];
  }
  return parseGitEntries(output, 'tree');
}

function parseGitEntries(output, source) {
  const entries = [];
  for (const record of decodeGitPathOutput(output, `${source} paths`).split('\0')) {
    if (record.length === 0) continue;
    const tab = record.indexOf('\t');
    const metadata = tab >= 0 ? record.slice(0, tab).split(' ') : [];
    const path = tab >= 0 ? record.slice(tab + 1) : '';
    const mode = metadata[0];
    const type = source === 'tree' ? metadata[1] : 'blob';
    const mergedIndexEntry = source !== 'index' || metadata[2] === '0';
    if (!/^[0-9]{6}$/.test(mode) || path.length === 0 ||
      type !== 'blob' || !mergedIndexEntry) {
      throw new Error(`unexpected Git ${source} entry: ${record}`);
    }
    entries.push({ mode, path });
  }
  return entries;
}

function normalizeRepositoryPath(path) {
  if (path.includes('\\')) {
    throw new Error(`Git repository paths must not contain backslashes: ${path}`);
  }
  return path;
}

function decodeGitPathOutput(output, label) {
  try {
    return UTF8_DECODER.decode(output);
  } catch {
    throw new Error(`Git ${label} must contain valid UTF-8`);
  }
}

function isProductionSourcePath(path) {
  return INCLUDED_FILES.has(path) ||
    INCLUDED_DIRECTORIES.some((prefix) => path.startsWith(prefix));
}

function compareEntries(left, right) {
  return compareOrdinal(left.path, right.path);
}

function compareOrdinal(left, right) {
  return Buffer.from(left, 'utf8').compare(Buffer.from(right, 'utf8'));
}

function assertRegularGitMode(entry) {
  if (entry.mode !== '100644' && entry.mode !== '100755') {
    throw new Error(
      `production source path must be a regular Git blob: ${entry.path} (${entry.mode})`);
  }
}

function uint64(value) {
  const bytes = Buffer.allocUnsafe(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

function assertRepositoryDescendant(root, candidate, path) {
  const repositoryRelative = relative(root, candidate);
  if (repositoryRelative === '' ||
    isAbsolute(repositoryRelative) ||
    win32.isAbsolute(repositoryRelative) ||
    repositoryRelative === '..' ||
    repositoryRelative.startsWith('../') ||
    repositoryRelative.startsWith('..\\')) {
    throw new Error(`tracked path escapes repository root: ${path}`);
  }
}

function assertSafeWorkingTreeFile(root, candidate, path) {
  assertRepositoryDescendant(root, candidate, path);
  const rootMetadata = lstatSync(root);
  if (rootMetadata.isSymbolicLink()) {
    throw new Error(
      `production source path must not contain symbolic links or junctions: ${path}`);
  }
  let current = root;
  let metadata = rootMetadata;
  for (const segment of path.split('/')) {
    current = join(current, segment);
    metadata = lstatSync(current);
    if (metadata.isSymbolicLink()) {
      throw new Error(
        `production source path must not contain symbolic links or junctions: ${path}`);
    }
  }
  const canonicalRoot = realpathSync.native(root);
  const canonicalCandidate = realpathSync.native(candidate);
  if (!isStrictDescendant(canonicalRoot, canonicalCandidate)) {
    throw new Error(`production source path escapes the canonical repository root: ${path}`);
  }
  return metadata;
}

function isStrictDescendant(root, candidate) {
  const value = relative(root, candidate);
  return value !== '' &&
    !isAbsolute(value) &&
    !win32.isAbsolute(value) &&
    value !== '..' &&
    !value.startsWith('../') &&
    !value.startsWith('..\\');
}

function parseRoot(args) {
  if (args.length === 0) {
    return DEFAULT_ROOT;
  }
  if (args.length === 2 && args[0] === '--root' &&
    typeof args[1] === 'string' && args[1].trim() !== '') {
    return args[1];
  }
  throw new Error('usage: node tools/shared/source-fingerprint.mjs [--root PATH]');
}

function main(args) {
  try {
    process.stdout.write(`${computeProductionSourceFingerprint(parseRoot(args))}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
