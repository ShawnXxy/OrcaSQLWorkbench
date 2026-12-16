#!/usr/bin/env node
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseJsonDocument, readFileForReplacement, readFileWithin, replaceFiles, sha256
} from '../shared/release-io.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const PRIVACY_SOURCE_REPOSITORY = 'OrcaSQL-Workbench/orcasql-workbench.github.io';
export const PRIVACY_SOURCE_FILES = Object.freeze({
  snapshot: 'release/config/privacy-policy-source.json',
  text: 'entry/src/main/resources/rawfile/privacy/policy-zh-Hans.txt',
  runtime: 'entry/src/main/ets/app/privacy/PrivacyPolicy.ets',
  fixture: 'entry/src/test/app/PrivacyPolicyFixture.ets'
});
const START = '// privacy-policy:generated:start';
const END = '// privacy-policy:generated:end';
const POLICY_LIMIT = 65536;
const JSON_LIMIT = 32768;
const SNAPSHOT_LIMIT = JSON_LIMIT * 2;
const COMMIT = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const POLICY_ROOT = 'https://orcasql-workbench.github.io/privacy/';
const MANIFEST_FIELDS = [
  'schemaVersion', 'locale', 'effectiveDate', 'policyFile', 'sha256', 'headings', 'policyUrl'
];

function exactFields(value, fields, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== fields.length ||
      fields.some(field => !Object.hasOwn(value, field))) {
    throw new Error(`${label} has unsupported or missing fields.`);
  }
}

function decode(bytes, label) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${label} must be valid UTF-8.`);
  }
}

function normalized(text) {
  return text.replace(/\r\n/g, '\n');
}

export function validatePrivacyPolicyManifest(manifest, text) {
  exactFields(manifest, MANIFEST_FIELDS, 'Privacy policy manifest');
  if (manifest.schemaVersion !== 1 || manifest.locale !== 'zh-Hans' ||
      manifest.policyFile !== 'policy-zh-Hans.txt' ||
      typeof manifest.sha256 !== 'string' || !DIGEST.test(manifest.sha256) ||
      manifest.policyUrl !== `${POLICY_ROOT}versions/${manifest.sha256}/`) {
    throw new Error('Privacy policy manifest identity or immutable policy URL is invalid.');
  }
  if (typeof manifest.effectiveDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(manifest.effectiveDate) ||
      !Number.isFinite(Date.parse(manifest.effectiveDate)) ||
      new Date(manifest.effectiveDate).toISOString().slice(0, 10) !== manifest.effectiveDate) {
    throw new Error('Privacy policy effective date is invalid.');
  }
  if (typeof text !== 'string' || text.length === 0 ||
      Buffer.byteLength(text, 'utf8') > POLICY_LIMIT || !text.isWellFormed() ||
      /[\r\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\ufeff]/u.test(text) ||
      !text.endsWith('\n') || text.endsWith('\n\n')) {
    throw new Error('Privacy policy must be bounded UTF-8/LF text with exactly one final newline.');
  }
  if (sha256(Buffer.from(text, 'utf8')) !== manifest.sha256) {
    throw new Error('Privacy policy text does not match the complete-text SHA-256.');
  }
  const paragraphs = text.slice(0, -1).split('\n\n');
  if (!Array.isArray(manifest.headings) || manifest.headings.length < 2 ||
      manifest.headings.length > 64 || new Set(manifest.headings).size !== manifest.headings.length) {
    throw new Error('Privacy policy headings must be a bounded ordered unique list.');
  }
  let previous = -1;
  for (const heading of manifest.headings) {
    if (typeof heading !== 'string' || heading.length === 0 || heading.length > 200 ||
        !heading.isWellFormed() || heading !== heading.trim() || /[\r\n\u0000-\u001f]/u.test(heading)) {
      throw new Error('Privacy policy heading is invalid.');
    }
    const index = paragraphs.indexOf(heading);
    if (index <= previous || paragraphs.lastIndexOf(heading) !== index) {
      throw new Error('Privacy policy headings are absent, repeated, or out of order in the text.');
    }
    previous = index;
  }
  if (manifest.headings[0] !== paragraphs[0] || previous >= paragraphs.length - 1) {
    throw new Error('Privacy policy must retain its title and complete final body.');
  }
  return manifest;
}

export function validatePrivacyPolicySnapshot(snapshot, text, requirePublished = false) {
  exactFields(snapshot, ['schemaVersion', 'repository', 'sourceCommit', 'manifest'], 'Privacy policy snapshot');
  if (snapshot.schemaVersion !== 1 || snapshot.repository !== PRIVACY_SOURCE_REPOSITORY ||
      (snapshot.sourceCommit !== null &&
        (typeof snapshot.sourceCommit !== 'string' || !COMMIT.test(snapshot.sourceCommit)))) {
    throw new Error('Privacy policy snapshot requires the canonical repository and an exact source commit.');
  }
  if (requirePublished && snapshot.sourceCommit === null) {
    throw new Error('Privacy policy is an unpublished local preview; synchronize the published website before release.');
  }
  validatePrivacyPolicyManifest(snapshot.manifest, text);
  return snapshot;
}

function quoted(value) {
  return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";
}

function generatedMetadata(manifest) {
  return `${START}
export const PRIVACY_POLICY_URL: string = ${quoted(manifest.policyUrl)};
export const PRIVACY_POLICY_FILE: string = 'privacy/policy-zh-Hans.txt';
export const PRIVACY_POLICY_REVISION: string =
  ${quoted(manifest.sha256)};

const POLICY_HEADINGS: string[] = [
${manifest.headings.map(heading => `  ${quoted(heading)}`).join(',\n')}
];
${END}`;
}

function replaceMetadata(source, manifest) {
  const start = source.indexOf(START);
  const end = source.indexOf(END);
  if (start < 0 || end <= start || source.indexOf(START, start + START.length) >= 0 ||
      source.indexOf(END, end + END.length) >= 0) {
    throw new Error('PrivacyPolicy.ets must contain exactly one intact generated metadata region.');
  }
  return source.slice(0, start) + generatedMetadata(manifest) + source.slice(end + END.length);
}

export function generatePrivacyPolicyFixture(manifest, text) {
  validatePrivacyPolicyManifest(manifest, text);
  const lastHeading = manifest.headings.at(-1);
  const escaped = text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const digest = value => quoted(sha256(Buffer.from(value, 'utf8')));
  const edited = text.slice(0, -2) + (text.at(-2) === '!' ? '?' : '!') + '\n';
  return `// Generated by tools/resources/sync-privacy-policy.mjs; do not edit.
export const PRIVACY_POLICY_FIXTURE_LAST_HEADING: string = ${quoted(lastHeading)};

export function privacyPolicyFixture(): string {
  return \`${escaped}\`;
}

export function privacyPolicyFixtureEditedText(): string {
  const original = privacyPolicyFixture();
  const replacement = original.charAt(original.length - 2) === '!' ? '?' : '!';
  return original.substring(0, original.length - 2) + replacement + '\\n';
}

export function privacyPolicyFixtureFingerprint(text: string): string {
  const original = privacyPolicyFixture().replace(/\\r\\n/g, '\\n');
  if (text === original) return ${digest(text)};
  const heading = PRIVACY_POLICY_FIXTURE_LAST_HEADING;
  if (text === original.substring(0, original.lastIndexOf(heading) + heading.length)) {
    return ${digest(text.slice(0, text.lastIndexOf(lastHeading) + lastHeading.length))};
  }
  if (text === privacyPolicyFixtureEditedText()) {
    return ${digest(edited)};
  }
  if (text === original + 'Additional unapproved policy text.\\n') {
    return ${digest(text + 'Additional unapproved policy text.\n')};
  }
  if (text === original.trim()) return ${digest(text.trim())};
  if (text === original + '\\n') return ${digest(text + '\n')};
  throw new Error('Unexpected privacy policy digest fixture input.');
}
`;
}

function policyOutputs(snapshot, text, runtime) {
  validatePrivacyPolicySnapshot(snapshot, text);
  return new Map([
    [PRIVACY_SOURCE_FILES.snapshot, JSON.stringify(snapshot, null, 2) + '\n'],
    [PRIVACY_SOURCE_FILES.text, text],
    [PRIVACY_SOURCE_FILES.runtime, replaceMetadata(normalized(runtime), snapshot.manifest)],
    [PRIVACY_SOURCE_FILES.fixture, generatePrivacyPolicyFixture(snapshot.manifest, text)]
  ]);
}

function sameManifest(left, right) {
  return MANIFEST_FIELDS.every(field => JSON.stringify(left[field]) === JSON.stringify(right[field]));
}

async function readSnapshot(root) {
  const { bytes } = await readFileWithin(root, PRIVACY_SOURCE_FILES.snapshot, SNAPSHOT_LIMIT);
  return parseJsonDocument(decode(bytes, 'Privacy policy snapshot'), 'Privacy policy snapshot');
}

export async function checkPrivacyPolicy(root = ROOT, requirePublished = false) {
  const snapshot = await readSnapshot(root);
  const { bytes } = await readFileWithin(root, PRIVACY_SOURCE_FILES.text, POLICY_LIMIT);
  const text = normalized(decode(bytes, 'Bundled privacy policy'));
  validatePrivacyPolicySnapshot(snapshot, text, requirePublished);
  const runtime = await readFileWithin(root, PRIVACY_SOURCE_FILES.runtime);
  const outputs = policyOutputs(snapshot, text, decode(runtime.bytes, 'Privacy policy runtime'));
  const stale = [];
  for (const [path, expected] of outputs) {
    const actual = await readFileWithin(root, path);
    if (normalized(decode(actual.bytes, path)) !== expected) stale.push(path);
  }
  if (stale.length > 0) {
    throw new Error(`Generated privacy policy files are stale: ${stale.join(', ')}. Run npm run generate:privacy-policy.`);
  }
  return { revision: snapshot.manifest.sha256, sourceCommit: snapshot.sourceCommit, changed: [] };
}

export async function writePrivacyPolicy(snapshot, text, root = ROOT) {
  validatePrivacyPolicySnapshot(snapshot, text);
  const files = new Map();
  for (const path of Object.values(PRIVACY_SOURCE_FILES)) {
    files.set(path, await readFileForReplacement(root, path));
  }
  const outputs = policyOutputs(snapshot, text,
    decode(files.get(PRIVACY_SOURCE_FILES.runtime).bytes, 'Privacy policy runtime'));
  const changes = [];
  for (const [path, after] of outputs) {
    const before = files.get(path);
    if (normalized(decode(before.bytes, path)) !== after) {
      changes.push({ path, before: before.bytes, after: Buffer.from(after, 'utf8'),
        mode: before.mode, identity: before.identity, verifyParents: before.verifyParents });
    }
  }
  await replaceFiles(root, changes);
  return { revision: snapshot.manifest.sha256, sourceCommit: snapshot.sourceCommit,
    changed: changes.map(change => change.path) };
}

async function download(url, maximumBytes, fetchImpl, accept = 'application/json') {
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { Accept: accept, 'User-Agent': 'OrcaSQL-Privacy-Policy-Sync' } });
  if (!response.ok || response.body === null) {
    if (response.body !== null) await response.body.cancel();
    throw new Error(`Privacy policy source request failed (HTTP ${response.status}): ${url}`);
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximumBytes)) {
    await response.body.cancel();
    throw new Error('Privacy policy source response exceeds its byte budget.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) {
        await reader.cancel();
        throw new Error('Privacy policy source response exceeds its byte budget.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

export async function fetchPrivacyPolicy(fetchImpl = fetch) {
  const api = `https://api.github.com/repos/${PRIVACY_SOURCE_REPOSITORY}`;
  const reference = parseJsonDocument(decode(
    await download(`${api}/git/ref/heads/main`, JSON_LIMIT, fetchImpl), 'Website source reference'));
  const commit = reference?.object?.sha;
  if (reference?.ref !== 'refs/heads/main' || reference?.object?.type !== 'commit' ||
      typeof commit !== 'string' || !COMMIT.test(commit)) {
    throw new Error('Website main did not resolve to an exact commit.');
  }
  const sourceUrl = path => `${api}/contents/site/privacy/${path}?ref=${commit}`;
  const manifest = parseJsonDocument(decode(await download(
    sourceUrl('manifest.json'), JSON_LIMIT, fetchImpl, 'application/vnd.github.raw+json'),
  'Website privacy manifest'), 'Website privacy manifest');
  const text = decode(await download(sourceUrl('policy-zh-Hans.txt'), POLICY_LIMIT,
    fetchImpl, 'application/vnd.github.raw+json'), 'Website privacy text');
  validatePrivacyPolicyManifest(manifest, text);
  const publishedManifest = parseJsonDocument(decode(await download(
    manifest.policyUrl + 'manifest.json', JSON_LIMIT, fetchImpl), 'Published privacy manifest'));
  const publishedText = decode(await download(manifest.policyUrl + manifest.policyFile,
    POLICY_LIMIT, fetchImpl, 'text/plain'), 'Published privacy text');
  validatePrivacyPolicyManifest(publishedManifest, publishedText);
  if (!sameManifest(publishedManifest, manifest) || publishedText !== text) {
    throw new Error('Website source and published immutable policy differ; wait for a successful website deployment.');
  }
  return { snapshot: { schemaVersion: 1, repository: PRIVACY_SOURCE_REPOSITORY,
    sourceCommit: commit, manifest }, text };
}

export async function synchronizePrivacyPolicy(root = ROOT, fetchImpl = fetch) {
  await checkPrivacyPolicy(root);
  const current = await readSnapshot(root);
  const incoming = await fetchPrivacyPolicy(fetchImpl);
  if (current.sourceCommit !== null &&
      sameManifest(current.manifest, incoming.snapshot.manifest)) {
    return { revision: current.manifest.sha256, sourceCommit: current.sourceCommit, changed: [] };
  }
  return writePrivacyPolicy(incoming.snapshot, incoming.text, root);
}

async function writeOutputs(result, output) {
  if (typeof output !== 'string' || !isAbsolute(output)) {
    throw new Error('GITHUB_OUTPUT must identify an absolute runner output file.');
  }
  const snapshot = await readFileForReplacement(dirname(output), basename(output), JSON_LIMIT);
  if (result.sourceCommit === null) throw new Error('Unpublished policy previews cannot produce automation outputs.');
  const contents = `changed=${result.changed.length > 0}\nsource_commit=${result.sourceCommit}\n` +
    `policy_revision=${result.revision}\npolicy_url=${POLICY_ROOT}versions/${result.revision}/\n`;
  if (snapshot.bytes.length + Buffer.byteLength(contents) > JSON_LIMIT) {
    throw new Error('Privacy policy automation outputs exceed their byte budget.');
  }
  const handle = await open(snapshot.path, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.ino !== snapshot.identity.ino ||
        info.dev !== snapshot.identity.dev) {
      throw new Error('Privacy policy runner output file changed before writing.');
    }
    await snapshot.verifyUnchanged();
    await handle.writeFile(contents);
  } finally {
    await handle.close();
  }
}

export async function runPrivacyPolicy(args, root = ROOT, environment = process.env, fetchImpl = fetch) {
  const mode = args[0];
  let result;
  if (mode === '--check' && (args.length === 1 ||
      (args.length === 2 && args[1] === '--require-published'))) {
    result = await checkPrivacyPolicy(root, args.length === 2);
  } else if (mode === '--generate' && args.length === 1) {
    const snapshot = await readSnapshot(root);
    const { bytes } = await readFileWithin(root, PRIVACY_SOURCE_FILES.text, POLICY_LIMIT);
    result = await writePrivacyPolicy(snapshot, normalized(decode(bytes, 'Bundled privacy policy')), root);
  } else if (mode === '--local-site' && args.length === 2 && isAbsolute(args[1])) {
    const website = resolve(args[1]);
    const manifest = parseJsonDocument(decode((await readFileWithin(
      website, 'site/privacy/manifest.json', JSON_LIMIT)).bytes, 'Local website privacy manifest'));
    const text = decode((await readFileWithin(
      website, 'site/privacy/policy-zh-Hans.txt', POLICY_LIMIT)).bytes, 'Local website privacy text');
    result = await writePrivacyPolicy({ schemaVersion: 1, repository: PRIVACY_SOURCE_REPOSITORY,
      sourceCommit: null, manifest }, text, root);
  } else if (mode === '--update' && (args.length === 1 ||
      (args.length === 2 && args[1] === '--github-output'))) {
    result = await synchronizePrivacyPolicy(root, fetchImpl);
    if (args.length === 2) await writeOutputs(result, environment.GITHUB_OUTPUT);
  } else {
    throw new Error('Use --check [--require-published], --generate, --update [--github-output], ' +
      'or --local-site <absolute website repository root>.');
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runPrivacyPolicy(process.argv.slice(2));
    console.log(`Privacy policy ${result.revision}: ${result.changed.length} generated file(s) updated.`);
    if (result.sourceCommit === null) {
      console.warn('Unpublished local preview: publish the website, then run npm run sync:privacy-policy before release.');
    } else {
      console.log(`Website source commit: ${result.sourceCommit}`);
    }
  } catch (error) {
    console.error(`Privacy policy synchronization failed: ${error.message}`);
    process.exitCode = 1;
  }
}
