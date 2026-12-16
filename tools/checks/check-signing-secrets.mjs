#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseJson5Document } from '../release/check-release-readiness.mjs';
import { readFileWithin } from '../shared/release-io.mjs';

const MAX_PROFILE_BYTES = 1024 * 1024;
const PRIVATE_FILE = /(?:\.(?:p12|p7b|cer|csr)$|(?:^|\/)build-profile\.private\.json5$)/i;
const BUILD_PROFILE = /(?:^|\/)build-profile(?:\.[a-z0-9_-]+)?\.json5$/i;
const PRIVATE_FIELDS = new Set([
  'storefile', 'storepassword', 'keyalias', 'keypassword', 'certpath', 'profile'
]);
const HOOK = '#!/bin/sh\n' +
  '# OrcaSQL signing-material guard; installed by setup:signing-hook.\n' +
  'root=$(git rev-parse --show-toplevel) || exit 1\n' +
  'exec node "$root/tools/checks/check-signing-secrets.mjs" --staged\n';

export async function checkSigningSecrets({ root = process.cwd(), staged = false } = {}) {
  const repository = resolve(root);
  const entries = staged ? indexEntries(repository) : workingEntries(repository);
  const violations = [];
  for (const entry of entries) {
    const label = JSON.stringify(entry.path);
    if (PRIVATE_FILE.test(entry.path)) {
      violations.push(`${label}: private signing file must not be tracked.`);
      continue;
    }
    if (!BUILD_PROFILE.test(entry.path)) continue;
    if (staged && !['100644', '100755'].includes(entry.mode)) {
      violations.push(`${label}: build profile must be a regular file.`);
      continue;
    }
    let bytes;
    try {
      if (staged) {
        const length = Number(git(repository, ['cat-file', '-s', entry.oid]).toString('ascii').trim());
        if (!Number.isSafeInteger(length) || length < 1 || length > MAX_PROFILE_BYTES) {
          throw new Error('invalid size');
        }
        bytes = git(repository, ['cat-file', 'blob', entry.oid], MAX_PROFILE_BYTES + 1);
      } else {
        try {
          await lstat(join(repository, ...entry.path.split('/')));
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        ({ bytes } = await readFileWithin(repository, entry.path, MAX_PROFILE_BYTES));
      }
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const document = parseJson5Document(content, { rejectDuplicateKeys: true });
      if (hasPrivateSigningData(document)) {
        violations.push(`${label}: private signing fields belong outside Git, not in a build profile.`);
      }
    } catch {
      violations.push(`${label}: invalid or unreadable build profile; details withheld to protect credentials.`);
    } finally {
      bytes?.fill(0);
    }
  }
  return violations;
}

function hasPrivateSigningData(value) {
  if (value === null || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (PRIVATE_FIELDS.has(key.toLowerCase())) return true;
    if (key.toLowerCase() === 'signingconfigs' && (!Array.isArray(child) || child.length > 0)) return true;
    if (hasPrivateSigningData(child)) return true;
  }
  return false;
}

function workingEntries(root) {
  const paths = decodeGitPaths(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))
    .split('\0').filter(Boolean);
  return [...new Set(paths)].sort().map((path) => ({ path }));
}

function indexEntries(root) {
  return decodeGitPaths(git(root, ['ls-files', '--stage', '-z'])).split('\0').filter(Boolean).map((line) => {
    const match = /^(\d{6}) ([a-f0-9]{40,64}) ([0-3])\t([\s\S]+)$/.exec(line);
    if (!match) throw new Error('Unable to inspect Git index entries safely.');
    if (match[3] !== '0') throw new Error('Resolve the unresolved merge before checking staged signing data.');
    return { mode: match[1], oid: match[2], path: match[4] };
  });
}

function decodeGitPaths(output) {
  try {
    // A leading U+FEFF belongs to the filename, not to the command-output encoding.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output);
  } catch {
    throw new Error('Git paths must contain valid UTF-8.');
  }
}

function git(root, args, maxBuffer = 8 * 1024 * 1024) {
  try {
    return execFileSync('git', args, {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer, timeout: 30_000, windowsHide: true
    });
  } catch {
    throw new Error('Unable to inspect Git files safely; no credential values were printed.');
  }
}

export async function installSigningHook({ root = process.cwd() } = {}) {
  const repository = resolve(root);
  const configured = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
    cwd: repository, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, windowsHide: true
  });
  if (configured.status === 0) {
    throw new Error('core.hooksPath is already configured; integrate the staged check into the existing hook.');
  }
  if (configured.status !== 1) throw new Error('Unable to inspect the existing Git hook configuration.');
  const directory = decodeGitPaths(git(repository,
    ['rev-parse', '--path-format=absolute', '--git-path', 'hooks'])).trim();
  const path = join(directory, 'pre-commit');
  await mkdir(directory, { recursive: true });
  let handle;
  try {
    handle = await open(path, 'wx', 0o755);
  } catch (error) {
    if (error.code !== 'EEXIST') throw new Error('Unable to create the signing pre-commit hook.');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
        stat.size !== Buffer.byteLength(HOOK) || await readFile(path, 'utf8') !== HOOK) {
      throw new Error('An existing pre-commit hook was preserved; add the staged check to it manually.');
    }
    await chmod(path, 0o755);
    return 'unchanged';
  }
  try {
    await handle.writeFile(HOOK);
    await handle.chmod(0o755);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return 'installed';
}

async function main() {
  let root = process.cwd();
  let staged = false;
  let install = false;
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--root' && index + 1 < args.length) root = args[++index];
    else if (args[index] === '--staged' && !staged) staged = true;
    else if (args[index] === '--install-hook' && !install) install = true;
    else throw new Error('Usage: check-signing-secrets.mjs [--root PATH] [--staged | --install-hook]');
  }
  if (staged && install) throw new Error('Choose either staged inspection or hook installation.');
  if (install) {
    console.log(`Signing pre-commit hook ${await installSigningHook({ root })}.`);
    return;
  }
  const violations = await checkSigningSecrets({ root, staged });
  if (violations.length > 0) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`Signing material check passed (${staged ? 'Git index' : 'working tree'}).`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Signing material check failed.');
    process.exitCode = 1;
  }
}
