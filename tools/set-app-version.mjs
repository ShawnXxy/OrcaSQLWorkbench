import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('tagVersionReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { integer, object, parseJsonDocument, readJsonWithin, readFileForReplacement, replaceFiles } =
    await import('./release-io.mjs');
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const { Worker } = await import('node:worker_threads');
  const { root, input } = object(operations, 'version adapter');
  object(input, 'version input');
  await operations.verifyRoot();
  if (input.schemaVersion !== 1 || typeof root !== 'string' ||
    typeof input.tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.tag) ||
    input.tag.includes('..') || input.tag.endsWith('.') || input.tag.endsWith('.lock')) {
    throw new Error('version input requires schemaVersion 1, root, and a safe release tag');
  }
  const policy = object((await readJsonWithin(root,
    'docs/release/release-prerequisites.json')).tagVersionPolicy, 'tag policy');
  if (policy.approved !== true || typeof policy.tagPattern !== 'string' ||
    policy.tagPattern.length > 512 || !policy.tagPattern.startsWith('^') ||
    !policy.tagPattern.endsWith('$') || !['allow', 'reject'].includes(policy.preReleasePolicy) ||
    typeof policy.updateCorePackageVersion !== 'boolean') {
    throw new Error('unsupported or unapproved tag/version policy');
  }
  integer(policy.maximumVersionCode, 'maximumVersionCode', Number.MAX_SAFE_INTEGER);
  const groups = await matchTag(policy.tagPattern, input.tag);
  const versionName = mapped(policy.versionNameMapping, 'versionName');
  const mappedCode = mapped(policy.versionCodeMapping, 'versionCode');
  if (typeof versionName !== 'string' ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(versionName) ||
    versionName.length > 128 ||
    versionName.split('-').slice(1).join('-').split('.').some((part) => /^0[0-9]+$/.test(part))) {
    throw new Error('supported versionName mappings must produce a semantic version without build metadata');
  }
  const prerelease = versionName.includes('-');
  if (prerelease && policy.preReleasePolicy === 'reject') {
    throw new Error('the approved policy rejects prerelease versions');
  }
  if (typeof mappedCode === 'string' && !/^[1-9]\d{0,15}$/.test(mappedCode)) {
    throw new Error('versionCode capture must contain canonical positive decimal digits');
  }
  const versionCode = integer(typeof mappedCode === 'string' ? Number(mappedCode) : mappedCode,
    'versionCode', policy.maximumVersionCode);
  const result = { tag: input.tag, versionName, versionCode, prerelease,
    corePackageVersion: policy.updateCorePackageVersion ? versionName : null };
  if (input.checkOnly === true) return { ...result, changed: [] };
  if (input.checkOnly !== undefined && input.checkOnly !== false) {
    throw new Error('checkOnly must be boolean');
  }

  const app = await readFileForReplacement(root, 'AppScope/app.json5');
  const appText = decode(app.bytes);
  const appDocument = parseJson5Document(appText);
  object(appDocument.app, 'app manifest');
  integer(appDocument.app.versionCode, 'current versionCode', Number.MAX_SAFE_INTEGER);
  if (typeof appDocument.app.versionName !== 'string' || versionCode < appDocument.app.versionCode) {
    throw new Error('version mutation cannot downgrade the current versionCode');
  }
  const changes = [];
  stage('AppScope/app.json5', app, appText, [
    [['app', 'versionName'], versionName], [['app', 'versionCode'], versionCode]
  ]);
  if (policy.updateCorePackageVersion) {
    const core = await readFileForReplacement(root, 'orcasql_core/oh-package.json5');
    const coreText = decode(core.bytes);
    const coreDocument = parseJson5Document(coreText);
    if (coreDocument.name !== '@arkdb/mysql' || typeof coreDocument.version !== 'string') {
      throw new Error('core package must identify @arkdb/mysql and its existing version');
    }
    stage('orcasql_core/oh-package.json5', core, coreText, [[['version'], versionName]]);
  }
  await replaceFiles(root, changes, operations.rename, operations.verifyRoot);
  return { ...result, changed: changes.map((change) => change.path) };

  function decode(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  function mapped(descriptor, label) {
    let mapping;
    try {
      mapping = parseJsonDocument(descriptor, `${label}Mapping`);
    } catch {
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
      if (!Object.hasOwn(mapping.values, input.tag)) {
        throw new Error(`${label} mapping has no explicit value for the tag`);
      }
      return mapping.values[input.tag];
    }
    throw new Error(`unsupported ${label}Mapping descriptor; no arithmetic is inferred`);
  }

  async function matchTag(pattern, tag) {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      try {
        const match = new RegExp(workerData.pattern).exec(workerData.tag);
        parentPort.postMessage(match && match.index === 0 && match[0] === workerData.tag
          ? { groups: match.groups || {} } : { error: 'tag does not match the approved grammar' });
      } catch {
        parentPort.postMessage({ error: 'invalid approved tag grammar' });
      }
    `, { eval: true, workerData: { pattern, tag }, env: {},
      execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4 } });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('approved tag grammar exceeded its time limit')), 1000);
        worker.once('message', (message) => message.error
          ? reject(new Error(message.error)) : resolve(message.groups));
        worker.once('error', () => reject(new Error('approved tag grammar worker failed')));
        worker.once('exit', (code) => {
          if (code !== 0) reject(new Error('approved tag grammar worker stopped'));
        });
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }

  function stage(path, snapshot, text, replacements) {
    const before = snapshot.bytes;
    const after = Buffer.from(replaceProperties(text, replacements));
    if (!before.equals(after)) changes.push({
      path, before, after, mode: snapshot.mode, identity: snapshot.identity,
      verifyParents: snapshot.verifyParents
    });
  }

  function replaceProperties(text, replacements) {
    // Keep comments, indentation, and unrelated JSON5 values byte-for-byte.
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
          const key = /^["']/.test(keyToken)
            ? parseJson5Document(`[${keyToken}]`)[0] : keyToken;
          if (keys.has(key)) throw new Error('duplicate manifest properties are not safe to update');
          keys.add(key);
          if (tokens[index++]?.value !== ':') throw new Error('invalid manifest property');
          visit([...path, key]);
          if (tokens[index]?.value === ',') index += 1;
        }
        index += 1;
      } else if (current === '[') {
        let item = 0;
        while (tokens[index]?.value !== ']') {
          visit([...path, item++]);
          if (tokens[index]?.value === ',') index += 1;
        }
        index += 1;
      }
      spans.set(JSON.stringify(path), { start, end: tokens[index - 1].end });
    }
  }
});
