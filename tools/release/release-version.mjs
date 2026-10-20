import { Worker } from 'node:worker_threads';
import { integer, object, parseJsonDocument, sha256 } from '../shared/release-io.mjs';

const SHA = /^[0-9a-f]{40}$/;
const isSha = value => typeof value === 'string' && SHA.test(value);
const VERSION = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
export const VERSION_FILES = ['AppScope/app.json5', 'release/config/release-prerequisites.json'];
export const VERSION_LEDGER_BRANCH = 'release-version-ledger';
export const VERSION_WORKFLOW = '.github/workflows/version-preparation.yml';
export const VERSION_PREPARE_JOB = 'Prepare release version plan';
export const VERSION_CREATE_JOB = 'Create release version PR';

function exact(value, fields, label) {
  object(value, label);
  if (Object.keys(value).sort().join() !== [...fields].sort().join()) {
    throw new Error(`${label} has unsupported or missing fields`);
  }
}

export function versionChannel(branch) {
  if (branch === 'master') return 'development';
  if (branch === 'stage') return 'preview';
  if (typeof branch === 'string' && branch.startsWith('release/') && VERSION.test(branch.slice(8))) {
    return 'stable';
  }
  throw new Error('version preparation requires master, stage, or release/<major.minor.patch>');
}

export function validateVersionLedger(ledger) {
  exact(ledger, ['schemaVersion', 'floor', 'reservations'], 'version ledger');
  if (ledger.schemaVersion !== 1 || !Array.isArray(ledger.reservations) || ledger.reservations.length > 10000) {
    throw new Error('unsupported or unbounded version ledger');
  }
  integer(ledger.floor, 'version ledger floor', 2147483647);
  let previous = ledger.floor;
  const identities = new Set();
  const tags = new Set();
  for (const entry of ledger.reservations) {
    exact(entry, ['branch', 'sourceSha', 'baselineTag', 'baselineSha', 'tag',
      'versionName', 'versionCode', 'headSha'], 'version reservation');
    if (!isSha(entry.sourceSha) || !isSha(entry.headSha) || !isSha(entry.baselineSha) ||
        typeof entry.baselineTag !== 'string' || !entry.baselineTag.startsWith('v') ||
        !VERSION.test(entry.baselineTag.slice(1)) ||
        entry.sourceSha === entry.headSha || typeof entry.versionName !== 'string' ||
        typeof entry.tag !== 'string' || !VERSION.test(entry.versionName) ||
        !Number.isSafeInteger(entry.versionCode) || entry.versionCode <= previous ||
        entry.versionCode > 2147483647 ||
        !(entry.branch === 'stage' && new RegExp(`^v${entry.versionName.replaceAll('.', '\\.')}-rc\\.[1-9]\\d{0,8}$`).test(entry.tag) ||
          entry.branch === `release/${entry.versionName}` && entry.tag === `v${entry.versionName}`) ||
        identities.has(`${entry.branch}:${entry.sourceSha}`) || tags.has(entry.tag)) {
      throw new Error('version reservation identity, baseline, tag, or increasing counter is invalid');
    }
    previous = entry.versionCode;
    identities.add(`${entry.branch}:${entry.sourceSha}`);
    tags.add(entry.tag);
  }
  return ledger;
}

export function planReleaseVersion(input) {
  const { branch, sourceSha, baselineTag, baselineSha, commits, currentVersionCode, maximumVersionCode } = input;
  const channel = versionChannel(branch);
  if (!isSha(sourceSha) || !isSha(baselineSha) ||
      typeof baselineTag !== 'string' || !baselineTag.startsWith('v') || !VERSION.test(baselineTag.slice(1)) ||
      !Array.isArray(commits) || commits.length > 2000) {
    throw new Error('version planning requires immutable source/baseline identities and bounded commit history');
  }
  const knownTags = input.knownTags === undefined ? [] : input.knownTags;
  if (!Array.isArray(knownTags) || knownTags.length > 30000 ||
      knownTags.some(tag => typeof tag !== 'string' || tag.length === 0 || tag.length > 128)) {
    throw new Error('known release tags require a bounded array of tag names');
  }
  const ledger = validateVersionLedger(input.ledger);
  integer(maximumVersionCode, 'maximumVersionCode', 2147483647);
  integer(currentVersionCode, 'currentVersionCode', maximumVersionCode);
  const latestCode = ledger.reservations.at(-1)?.versionCode ?? ledger.floor;
  if (currentVersionCode > latestCode) throw new Error('version ledger is behind the current application versionCode');
  const reservationIndex = ledger.reservations.findIndex(entry => entry.branch === branch && entry.sourceSha === sourceSha);
  const reserved = ledger.reservations[reservationIndex];
  if (reserved && (reserved.baselineTag !== baselineTag || reserved.baselineSha !== baselineSha)) {
    throw new Error('reserved baseline differs from the immutable candidate');
  }
  let bump = 0;
  const unclassified = [];
  for (const commit of commits) {
    if (!isSha(commit?.sha) || typeof commit.message !== 'string' ||
        commit.message.length === 0 || Buffer.byteLength(commit.message) > 65536) {
      throw new Error('version history requires bounded commit messages and full SHAs');
    }
    const header = /^([a-z]+)(?:\([^\r\n()]+\))?(!)?: [^\r\n]+/i.exec(commit.message);
    const type = header?.[1].toLowerCase();
    let change = 0;
    if (header?.[2] || /(?:^|\n)BREAKING(?: CHANGE|-CHANGE):[ \t]*\S/.test(commit.message)) change = 3;
    else if (type === 'feat') change = 2;
    else if (['fix', 'perf', 'revert'].includes(type)) change = 1;
    else if (!header || !['docs', 'chore', 'ci', 'test', 'build', 'style', 'refactor'].includes(type)) {
      change = 1;
      unclassified.push(commit.sha);
    }
    bump = Math.max(bump, change);
  }
  const result = { branch, channel, sourceSha, baselineTag, baselineSha,
    status: 'no-release', versionName: baselineTag.slice(1), tag: null, versionCode: null, unclassified };
  if (bump === 0) return result;
  const parts = baselineTag.slice(1).split('.').map(Number);
  const index = 3 - bump;
  parts[index]++;
  for (let offset = index + 1; offset < 3; offset++) parts[offset] = 0;
  // Replays use only the history that preceded their original allocation.
  const preceding = reservationIndex < 0 ? ledger.reservations : ledger.reservations.slice(0, reservationIndex);
  const sealed = new Set([
    ...preceding.filter(entry => entry.branch.startsWith('release/')).map(entry => entry.tag),
    ...knownTags.filter(tag => tag.startsWith('v') && VERSION.test(tag.slice(1)) &&
      (!reserved || tag !== `v${reserved.versionName}`))
  ]);
  let versionName = parts.join('.');
  while (sealed.has(`v${versionName}`)) {
    parts[2]++;
    versionName = parts.join('.');
  }
  if (!VERSION.test(versionName)) throw new Error('semantic version range is exhausted');
  if (channel === 'development') return { ...result, status: 'proposed', versionName };
  if (channel === 'stable' && branch !== `release/${versionName}`) {
    if (sealed.has(`v${branch.slice(8)}`)) {
      throw new Error(`stable version is already prepared; use the new patch release lane release/${versionName}`);
    }
    throw new Error(`frozen release version must match the calculated ${versionName}`);
  }
  if (reserved) {
    if (reserved.versionName !== versionName) throw new Error('reserved version differs from the immutable candidate');
    return { ...result, status: 'prepared', versionName, tag: reserved.tag, versionCode: reserved.versionCode };
  }
  let rc = 1;
  if (channel === 'preview') {
    const pattern = new RegExp(`^v${versionName.replaceAll('.', '\\.')}-rc\\.([1-9]\\d{0,8})$`);
    for (const tag of new Set([...ledger.reservations.map(entry => entry.tag), ...knownTags])) {
      const match = pattern.exec(tag);
      if (match) rc = Math.max(rc, Number(match[1]) + 1);
    }
    if (rc > 999999999) throw new Error('RC sequence range is exhausted');
  }
  const versionCode = latestCode + 1;
  if (versionCode > maximumVersionCode) throw new Error('versionCode range is exhausted');
  return { ...result, status: 'prepared', versionName, versionCode,
    tag: `v${versionName}${channel === 'preview' ? `-rc.${rc}` : ''}` };
}

export function versionPreparationReceipt(value) {
  exact(value, ['schemaVersion', 'branch', 'sourceSha', 'baselineTag', 'baselineSha', 'tag',
    'versionName', 'versionCode', 'headSha', 'policySha', 'ledgerSha', 'runId', 'runAttempt'], 'version receipt');
  const { branch, sourceSha, baselineTag, baselineSha, tag, versionName, versionCode, headSha } = value;
  validateVersionLedger({ schemaVersion: 1, floor: versionCode - 1,
    reservations: [{ branch, sourceSha, baselineTag, baselineSha, tag, versionName, versionCode, headSha }] });
  if (value.schemaVersion !== 1 || ![value.baselineSha, value.policySha, value.ledgerSha].every(isSha) ||
      typeof value.baselineTag !== 'string' || !value.baselineTag.startsWith('v') ||
      !VERSION.test(value.baselineTag.slice(1))) throw new Error('invalid version receipt source or baseline');
  integer(value.runId, 'version receipt runId', Number.MAX_SAFE_INTEGER);
  integer(value.runAttempt, 'version receipt runAttempt', Number.MAX_SAFE_INTEGER);
  return Object.fromEntries(['schemaVersion', 'branch', 'sourceSha', 'baselineTag', 'baselineSha', 'tag',
    'versionName', 'versionCode', 'headSha', 'policySha', 'ledgerSha', 'runId', 'runAttempt'].map(key => [key, value[key]]));
}

export function versionPreparationDigest(receipt) {
  return sha256(Buffer.from(JSON.stringify(versionPreparationReceipt(receipt))));
}

export function versionPreparationJob(receipt) {
  return `${VERSION_CREATE_JOB} (${versionPreparationDigest(receipt)})`;
}

export async function resolveAppVersion(policy, tag) {
  if (policy.approved !== true || typeof policy.tagPattern !== 'string' ||
      policy.tagPattern.length > 512 || !policy.tagPattern.startsWith('^') ||
      !policy.tagPattern.endsWith('$') || !['allow', 'reject'].includes(policy.preReleasePolicy) ||
      typeof policy.updateCorePackageVersion !== 'boolean') {
    throw new Error('unsupported or unapproved tag/version policy');
  }
  integer(policy.maximumVersionCode, 'maximumVersionCode', Number.MAX_SAFE_INTEGER);
  const groups = await matchTag(policy.tagPattern, tag);
  const versionName = mapped(policy.versionNameMapping, 'versionName');
  const mappedCode = mapped(policy.versionCodeMapping, 'versionCode');
  if (typeof versionName !== 'string' ||
      !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(versionName) ||
      versionName.length > 128 ||
      versionName.split('-').slice(1).join('-').split('.').some(part => /^0[0-9]+$/.test(part))) {
    throw new Error('supported versionName mappings must produce a semantic version without build metadata');
  }
  const prerelease = versionName.includes('-');
  if (prerelease && policy.preReleasePolicy === 'reject') throw new Error('the approved policy rejects prerelease versions');
  if (typeof mappedCode === 'string' && !/^[1-9]\d{0,15}$/.test(mappedCode)) {
    throw new Error('versionCode capture must contain canonical positive decimal digits');
  }
  const versionCode = integer(typeof mappedCode === 'string' ? Number(mappedCode) : mappedCode,
    'versionCode', policy.maximumVersionCode);
  return { tag, versionName, versionCode, prerelease, corePackageVersion: policy.updateCorePackageVersion ? versionName : null };

  function mapped(descriptor, label) {
    let mapping;
    try { mapping = parseJsonDocument(descriptor, `${label}Mapping`); } catch {
      throw new Error(`${label}Mapping requires an owner-approved JSON capture or values descriptor`);
    }
    object(mapping, `${label}Mapping`);
    if (Object.keys(mapping).length !== 1) throw new Error(`unsupported ${label}Mapping descriptor`);
    if (typeof mapping.capture === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(mapping.capture)) {
      if (!Object.hasOwn(groups, mapping.capture) || groups[mapping.capture] === undefined) {
        throw new Error(`${label} mapping capture did not participate in the approved tag`);
      }
      return groups[mapping.capture];
    }
    if (mapping.values !== undefined) {
      object(mapping.values, `${label} mapping values`);
      if (!Object.hasOwn(mapping.values, tag)) throw new Error(`${label} mapping has no explicit value for the tag`);
      return mapping.values[tag];
    }
    throw new Error(`unsupported ${label}Mapping descriptor; no arithmetic is inferred`);
  }
}

async function matchTag(pattern, tag) {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    try {
      const match = new RegExp(workerData.pattern).exec(workerData.tag);
      parentPort.postMessage(match && match.index === 0 && match[0] === workerData.tag
        ? { groups: match.groups || {} } : { error: 'tag does not match the approved grammar' });
    } catch { parentPort.postMessage({ error: 'invalid approved tag grammar' }); }
  `, { eval: true, workerData: { pattern, tag }, env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4 } });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('approved tag grammar exceeded its time limit')), 1000);
      worker.once('message', message => message.error ? reject(new Error(message.error)) : resolve(message.groups));
      worker.once('error', () => reject(new Error('approved tag grammar worker failed')));
      worker.once('exit', code => { if (code !== 0) reject(new Error('approved tag grammar worker stopped')); });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export async function renderReleaseVersionFiles(prerequisitesText, appText, version) {
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const prerequisites = parseJsonDocument(prerequisitesText, 'release prerequisites');
  const policy = object(prerequisites.tagVersionPolicy, 'tag policy');
  if (policy.updateCorePackageVersion !== false) throw new Error('automatic APP preparation requires an independently versioned core');
  const mapping = parseJsonDocument(policy.versionCodeMapping, 'versionCodeMapping');
  exact(mapping, ['values'], 'automatic versionCode mapping');
  object(mapping.values, 'versionCode mapping values');
  if (Object.hasOwn(mapping.values, version.tag) && mapping.values[version.tag] !== version.versionCode) {
    throw new Error('automatic preparation cannot replace an existing mapping');
  }
  mapping.values[version.tag] = version.versionCode;
  policy.versionCodeMapping = JSON.stringify(mapping);
  const resolved = await resolveAppVersion(policy, version.tag);
  if (resolved.versionName !== version.versionName || resolved.versionCode !== version.versionCode) {
    throw new Error('generated release version differs from the approved mapping');
  }
  const app = parseJson5Document(appText);
  if (typeof app.app?.versionName !== 'string' || !Number.isSafeInteger(app.app.versionCode) ||
      app.app.versionCode > version.versionCode) throw new Error('automatic version preparation cannot downgrade the APP');
  return [
    { path: VERSION_FILES[0], text: replaceVersionProperties(appText, [
      [['app', 'versionName'], version.versionName], [['app', 'versionCode'], version.versionCode]
    ], parseJson5Document) },
    { path: VERSION_FILES[1], text: `${JSON.stringify(prerequisites, null, 2)}\n` }
  ];
}

export function replaceVersionProperties(text, replacements, parseJson5Document) {
  const tokens = [];
  const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}\[\]:,]|[^\s{}\[\]:,/]+/gy;
  let offset = 0;
  while (offset < text.length) {
    token.lastIndex = offset;
    const match = token.exec(text);
    if (!match) throw new Error('cannot tokenize version manifest safely');
    const value = match[0];
    if (!/^\s|^\/[/*]/.test(value)) tokens.push({ value, start: offset, end: token.lastIndex });
    offset = token.lastIndex;
  }
  let index = 0;
  const spans = new Map();
  visit([]);
  if (index !== tokens.length) throw new Error('unexpected version manifest tokens');
  const edits = replacements.map(([path, value]) => {
    const span = spans.get(JSON.stringify(path));
    if (!span) throw new Error('version manifest is missing a required property');
    return { ...span, value: JSON.stringify(value) };
  }).sort((left, right) => right.start - left.start);
  for (const edit of edits) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  parseJson5Document(text);
  return text;

  function visit(path) {
    const start = tokens[index]?.start;
    const current = tokens[index++]?.value;
    if (current === '{') {
      const keys = new Set();
      while (tokens[index]?.value !== '}') {
        const keyToken = tokens[index++]?.value;
        const key = /^["']/.test(keyToken) ? parseJson5Document(`[${keyToken}]`)[0] : keyToken;
        if (keys.has(key)) throw new Error('duplicate manifest properties are not safe to update');
        keys.add(key);
        if (tokens[index++]?.value !== ':') throw new Error('invalid manifest property');
        visit([...path, key]);
        if (tokens[index]?.value === ',') index++;
      }
      index++;
    } else if (current === '[') {
      let item = 0;
      while (tokens[index]?.value !== ']') {
        visit([...path, item++]);
        if (tokens[index]?.value === ',') index++;
      }
      index++;
    }
    spans.set(JSON.stringify(path), { start, end: tokens[index - 1].end });
  }
}
