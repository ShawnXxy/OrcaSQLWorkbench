#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const INCLUDED_DIRECTORIES = Object.freeze([
  'entry/src/main/ets/',
  'entry/src/main/resources/',
  'orcasql_core/src/main/ets/'
]);
const INCLUDED_FILES = new Set([
  'entry/src/main/module.json5',
  'entry/build-profile.json5',
  'entry/oh-package.json5',
  'orcasql_core/Index.ets',
  'orcasql_core/build-profile.json5'
]);

export function computeProductionSourceFingerprint(repositoryRoot = DEFAULT_ROOT) {
  const root = resolve(repositoryRoot);
  const paths = trackedFiles(root)
    .map(normalizeRepositoryPath)
    .filter(isProductionSourcePath)
    .sort(compareOrdinal);
  return hashProductionFiles(paths, (path) => {
    const absolutePath = resolve(root, ...path.split('/'));
    assertRepositoryDescendant(root, absolutePath, path);
    const metadata = lstatSync(absolutePath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`production source path must be a regular file: ${path}`);
    }
    return readFileSync(absolutePath);
  });
}

export function computeProductionSourceFingerprintAtCommit(repositoryRoot, commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('commit must be exactly 40 lowercase hexadecimal characters');
  }
  const root = resolve(repositoryRoot);
  const resolvedCommit = execFileSync(
    'git',
    ['rev-parse', '--verify', `${commit}^{commit}`],
    { cwd: root, encoding: 'utf8', windowsHide: true }
  ).trim();
  if (resolvedCommit !== commit) {
    throw new Error(`commit does not resolve to the expected object: ${commit}`);
  }
  const paths = commitFiles(root, commit)
    .map(normalizeRepositoryPath)
    .filter(isProductionSourcePath)
    .sort(compareOrdinal);
  return hashProductionFiles(paths, (path) =>
    execFileSync('git', ['show', `${commit}:${path}`], {
      cwd: root,
      encoding: 'buffer',
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true
    }));
}

function hashProductionFiles(paths, readContent) {
  const hash = createHash('sha256');

  for (const path of paths) {
    const pathBytes = Buffer.from(path, 'utf8');
    const content = readContent(path);
    hash.update(uint64(pathBytes.byteLength));
    hash.update(pathBytes);
    hash.update(uint64(content.byteLength));
    hash.update(content);
  }

  return hash.digest('hex');
}

function trackedFiles(root) {
  const output = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'buffer',
    windowsHide: true
  });
  if (output.length === 0) {
    return [];
  }

  return output.toString('utf8').split('\0').filter((value) => value.length > 0);
}

function commitFiles(root, commit) {
  const output = execFileSync(
    'git',
    ['ls-tree', '-r', '-z', '--name-only', commit],
    {
      cwd: root,
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true
    }
  );
  if (output.length === 0) {
    return [];
  }
  return output.toString('utf8').split('\0').filter((value) => value.length > 0);
}

function normalizeRepositoryPath(path) {
  return path.replaceAll('\\', '/');
}

function isProductionSourcePath(path) {
  return INCLUDED_FILES.has(path) ||
    INCLUDED_DIRECTORIES.some((prefix) => path.startsWith(prefix));
}

function compareOrdinal(left, right) {
  return Buffer.from(left, 'utf8').compare(Buffer.from(right, 'utf8'));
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

function parseRoot(args) {
  if (args.length === 0) {
    return DEFAULT_ROOT;
  }
  if (args.length === 2 && args[0] === '--root' &&
    typeof args[1] === 'string' && args[1].trim() !== '') {
    return args[1];
  }
  throw new Error('usage: node tools/source-fingerprint.mjs [--root PATH]');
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
