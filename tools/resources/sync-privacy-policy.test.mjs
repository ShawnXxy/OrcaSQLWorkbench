import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import {
  checkPrivacyPolicy, fetchPrivacyPolicy, generatePrivacyPolicyFixture,
  PRIVACY_SOURCE_FILES, PRIVACY_SOURCE_REPOSITORY, runPrivacyPolicy,
  synchronizePrivacyPolicy, validatePrivacyPolicyManifest, validatePrivacyPolicySnapshot,
  writePrivacyPolicy
} from './sync-privacy-policy.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const commit = '1'.repeat(40);
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');

function policy(text = "Policy title\n\nEffective date\n2026-10-11\n\nFinal heading\n\nBody: 'quotes', `code`, ${notCode} & tables.\n") {
  const revision = digest(text);
  const manifest = { schemaVersion: 1, locale: 'zh-Hans', effectiveDate: '2026-10-11',
    policyFile: 'policy-zh-Hans.txt', sha256: revision, headings: ['Policy title', 'Final heading'],
    policyUrl: `https://orcasql-workbench.github.io/privacy/versions/${revision}/` };
  return { text, snapshot: { schemaVersion: 1, repository: PRIVACY_SOURCE_REPOSITORY,
    sourceCommit: commit, manifest } };
}

function policyWithHeadings(headings) {
  const data = policy(headings.join('\n\n') + '\n\nBody.\n');
  data.snapshot.manifest.headings = headings;
  return data;
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-policy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const path of Object.values(PRIVACY_SOURCE_FILES)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), path === PRIVACY_SOURCE_FILES.runtime
      ? '// privacy-policy:generated:start\n// placeholder\n// privacy-policy:generated:end\n\nexport const retained: boolean = true;\n'
      : '');
  }
  const data = policy();
  await writePrivacyPolicy(data.snapshot, data.text, directory);
  return { directory, ...data };
}

function responses(data, overrides = {}) {
  const api = `https://api.github.com/repos/${PRIVACY_SOURCE_REPOSITORY}`;
  const source = `${api}/contents/site/privacy/`;
  return new Map([
    [`${api}/git/ref/heads/main`, JSON.stringify(
      { ref: 'refs/heads/main', object: { type: 'commit', sha: commit } })],
    [`${source}manifest.json?ref=${commit}`, JSON.stringify(data.snapshot.manifest)],
    [`${source}policy-zh-Hans.txt?ref=${commit}`, data.text],
    [data.snapshot.manifest.policyUrl + 'manifest.json', JSON.stringify(data.snapshot.manifest)],
    [data.snapshot.manifest.policyUrl + 'policy-zh-Hans.txt', data.text],
    ...Object.entries(overrides)
  ]);
}

function mockFetch(values, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(values.has(url), `Unexpected request: ${url}`);
    const value = values.get(url);
    return value instanceof Response ? value : new Response(value);
  };
}

test('manifest validation binds complete LF bytes, headings, locale, date and immutable URL', () => {
  const { snapshot, text } = policy();
  assert.equal(validatePrivacyPolicyManifest(snapshot.manifest, text), snapshot.manifest);
  const invalid = [
    value => { value.schemaVersion = 2; },
    value => { value.locale = 'en'; },
    value => { value.effectiveDate = '2026-02-30'; },
    value => { value.policyFile = '../policy.txt'; },
    value => { value.sha256 = '0'.repeat(64); },
    value => { value.policyUrl = 'https://example.com/privacy/'; },
    value => { value.headings.reverse(); },
    value => { value.headings.push('Final heading'); },
    value => { value.headings.push('Missing heading'); },
    value => { value.extra = true; },
    value => { delete value.effectiveDate; }
  ];
  for (const mutate of invalid) {
    const manifest = structuredClone(snapshot.manifest);
    mutate(manifest);
    assert.throws(() => validatePrivacyPolicyManifest(manifest, text), /Privacy policy/);
  }
  for (const changed of [text.trim(), text + '\n', text.replace(/\n/g, '\r\n'),
    text.replace('Body:', 'Edited:'), text + 'x', '\ufeff' + text, text + '\ufffd\n',
    'x'.repeat(65536) + '\n']) {
    assert.throws(() => validatePrivacyPolicyManifest(snapshot.manifest, changed), /Privacy policy/);
  }
});

test('only explicit local previews permit an absent source commit', () => {
  const data = policy();
  validatePrivacyPolicySnapshot(data.snapshot, data.text, true);
  for (const sourceCommit of ['main', '', '1'.repeat(39), 'A'.repeat(40), undefined]) {
    assert.throws(() => validatePrivacyPolicySnapshot({ ...data.snapshot, sourceCommit }, data.text),
      /exact source commit/);
  }
  const local = { ...data.snapshot, sourceCommit: null };
  validatePrivacyPolicySnapshot(local, data.text);
  assert.throws(() => validatePrivacyPolicySnapshot(local, data.text, true), /unpublished local preview/);
  assert.throws(() => validatePrivacyPolicySnapshot(
    { ...data.snapshot, repository: 'someone/else' }, data.text), /canonical repository/);
});

test('the text budget accepts exactly 65536 UTF-8 bytes and rejects one byte more', () => {
  const prefix = 'Policy title\n\nEffective date\n2026-10-11\n\nFinal heading\n\n';
  const exact = prefix + 'x'.repeat(65536 - Buffer.byteLength(prefix) - 1) + '\n';
  const accepted = policy(exact);
  assert.equal(Buffer.byteLength(exact), 65536);
  validatePrivacyPolicyManifest(accepted.snapshot.manifest, exact);
  const over = policy(exact.slice(0, -1) + 'x\n');
  assert.throws(() => validatePrivacyPolicyManifest(over.snapshot.manifest, over.text), /bounded UTF-8/);
  const multibyte = policy(prefix + '汉'.repeat(22000) + '\n');
  assert.ok(multibyte.text.length < 65536);
  assert.throws(() => validatePrivacyPolicyManifest(multibyte.snapshot.manifest, multibyte.text), /bounded UTF-8/);
});

test('heading admission preserves the exact count and UTF-16 code-unit boundaries', () => {
  for (const heading of ['H'.repeat(200), '😀'.repeat(100)]) {
    const data = policyWithHeadings(['Policy title', heading]);
    validatePrivacyPolicyManifest(data.snapshot.manifest, data.text);
  }
  for (const heading of ['H'.repeat(201), '😀'.repeat(101)]) {
    const data = policyWithHeadings(['Policy title', heading]);
    assert.throws(() => validatePrivacyPolicyManifest(data.snapshot.manifest, data.text), /heading is invalid/);
  }
  for (const count of [64, 65]) {
    const data = policyWithHeadings(Array.from({ length: count }, (_, index) => `Heading ${index}`));
    if (count === 64) {
      validatePrivacyPolicyManifest(data.snapshot.manifest, data.text);
    } else {
      assert.throws(() => validatePrivacyPolicyManifest(data.snapshot.manifest, data.text), /headings must be a bounded/);
    }
  }
});

test('Unicode and control admission distinguishes body text, headings, and trim boundaries', () => {
  const original = policy().text;
  for (const code of [0x09, 0x0a, 0x80, 0x85, 0x9f, 0x2028, 0x2029, 0x1f600]) {
    const data = policy(original.replace('Body:', 'Body: ' + String.fromCodePoint(code)));
    validatePrivacyPolicyManifest(data.snapshot.manifest, data.text);
  }
  for (const code of [0x00, 0x08, 0x0b, 0x0c, 0x0d, 0x0e, 0x1f, 0x7f, 0xd800, 0xfffd, 0xfeff]) {
    const data = policy(original.replace('Body:', 'Body: ' + String.fromCodePoint(code)));
    assert.throws(() => validatePrivacyPolicyManifest(data.snapshot.manifest, data.text), /Privacy policy/);
  }
  for (const code of [0x85, 0x180e, 0x200b]) {
    const edge = String.fromCodePoint(code);
    const data = policyWithHeadings(['Policy title', edge + 'Heading' + edge]);
    validatePrivacyPolicyManifest(data.snapshot.manifest, data.text);
  }
  for (const heading of ['A\tB', 'A\nB', ' Heading', '\u00a0Heading', '\u2028Heading', 'Heading\u2029']) {
    const data = policyWithHeadings(['Policy title', heading]);
    assert.throws(() => validatePrivacyPolicyManifest(data.snapshot.manifest, data.text), /heading is invalid/);
  }
});

test('generated ArkTS fixtures preserve literal text and independently checked digest vectors', () => {
  const originalPolicy = policy();
  for (const data of [originalPolicy, policy(originalPolicy.text.replace(/\.\n$/, '!\n'))]) {
    const { snapshot, text } = data;
    const source = generatePrivacyPolicyFixture(snapshot.manifest, text);
    const { original, edited, fingerprint } = new Script(stripTypeScriptTypes(source.replace(/^export /gm, '')) +
      '; ({ original: privacyPolicyFixture(), edited: privacyPolicyFixtureEditedText(), ' +
      'fingerprint: privacyPolicyFixtureFingerprint });').runInNewContext({}, { timeout: 1000 });
    assert.equal(original, text);
    assert.notEqual(edited, original);
    const heading = snapshot.manifest.headings.at(-1);
    for (const changed of [text, text.slice(0, text.lastIndexOf(heading) + heading.length),
      edited, text + 'Additional unapproved policy text.\n', text.trim(), text + '\n']) {
      assert.equal(fingerprint(changed), digest(changed));
    }
    assert.throws(() => fingerprint('unexpected'), /Unexpected/);
  }
});

test('generated heading literals cannot turn policy text into ArkTS code', async t => {
  const data = await fixture(t);
  const heading = "Final 'heading' \\" + String.fromCharCode(0x2028) + 'end';
  const changed = policy(data.text.replace('Final heading', heading));
  changed.snapshot.manifest.headings[1] = heading;
  await writePrivacyPolicy(changed.snapshot, changed.text, data.directory);
  const source = (await readFile(join(data.directory, PRIVACY_SOURCE_FILES.runtime), 'utf8'))
    .replace(/^export /gm, '');
  const actual = new Script(stripTypeScriptTypes(source) + '; POLICY_HEADINGS[1];')
    .runInNewContext({}, { timeout: 1000 });
  assert.equal(actual, heading);
});

test('generation is idempotent, offline checking is read-only, and runtime logic is retained', async t => {
  const data = await fixture(t);
  const before = new Map();
  for (const path of Object.values(PRIVACY_SOURCE_FILES)) {
    before.set(path, await readFile(join(data.directory, path)));
  }
  assert.deepEqual((await writePrivacyPolicy(data.snapshot, data.text, data.directory)).changed, []);
  assert.deepEqual((await checkPrivacyPolicy(data.directory, true)).changed, []);
  for (const [path, bytes] of before) {
    assert.deepEqual(await readFile(join(data.directory, path)), bytes);
  }
  assert.match(before.get(PRIVACY_SOURCE_FILES.runtime).toString(), /export const retained: boolean = true;/);
});

test('checking catches edited resources, stale fixtures and damaged metadata regions', async t => {
  const data = await fixture(t);
  const resource = join(data.directory, PRIVACY_SOURCE_FILES.text);
  await writeFile(resource, data.text.trim());
  await assert.rejects(checkPrivacyPolicy(data.directory), /exactly one final newline/);
  await writeFile(resource, data.text);
  const path = join(data.directory, PRIVACY_SOURCE_FILES.fixture);
  await writeFile(path, 'stale fixture\n');
  await assert.rejects(checkPrivacyPolicy(data.directory), /files are stale/);
  await writePrivacyPolicy(data.snapshot, data.text, data.directory);
  await writeFile(join(data.directory, PRIVACY_SOURCE_FILES.runtime), '// missing generated boundaries\n');
  await assert.rejects(writePrivacyPolicy(data.snapshot, data.text, data.directory), /exactly one intact/);
  assert.equal(await readFile(resource, 'utf8'), data.text);
});

test('remote synchronization resolves main once and verifies both immutable source and published bytes', async () => {
  const data = policy();
  const calls = [];
  const actual = await fetchPrivacyPolicy(mockFetch(responses(data), calls));
  assert.deepEqual(actual, data);
  assert.equal(calls.length, 5);
  assert.equal(calls.filter(call => call.url.includes('?ref=')).length, 2);
  assert.ok(calls.filter(call => call.url.includes('?ref='))
    .every(call => call.url.endsWith(`?ref=${commit}`)));
});

test('manifest key ordering does not change source/publication equivalence', async () => {
  const data = policy();
  const values = responses(data);
  values.set(data.snapshot.manifest.policyUrl + 'manifest.json',
    JSON.stringify(Object.fromEntries(Object.entries(data.snapshot.manifest).reverse())));
  assert.deepEqual(await fetchPrivacyPolicy(mockFetch(values)), data);
});

test('wire manifests accept exactly 32768 bytes and reject one byte more', async () => {
  const data = policy();
  const values = responses(data);
  const manifestUrl = [...values.keys()].find(url => url.includes('/contents/site/privacy/manifest.json'));
  const exact = JSON.stringify(data.snapshot.manifest).padEnd(32768, ' ');
  assert.equal(Buffer.byteLength(exact), 32768);
  values.set(manifestUrl, exact);
  assert.deepEqual(await fetchPrivacyPolicy(mockFetch(values)), data);
  values.set(manifestUrl, exact + ' ');
  await assert.rejects(fetchPrivacyPolicy(mockFetch(values)), /byte budget/);
});

test('a wire-sized manifest stays readable after snapshot provenance and indentation are added', async t => {
  const { directory } = await fixture(t);
  let incoming;
  for (let length = 140; length <= 195; length++) {
    const data = policyWithHeadings(Array.from({ length: 64 }, (_, index) =>
      `H${String(index).padStart(2, '0')}` + '界'.repeat(length)));
    const wireBytes = Buffer.byteLength(JSON.stringify(data.snapshot.manifest, null, 2) + '\n');
    const snapshotBytes = Buffer.byteLength(JSON.stringify(data.snapshot, null, 2) + '\n');
    if (wireBytes <= 32768 && snapshotBytes > 32768) {
      incoming = data;
      break;
    }
  }
  assert.ok(incoming, 'The fixture must fit the wire budget and exceed it only after wrapping.');
  const result = await synchronizePrivacyPolicy(directory, mockFetch(responses(incoming)));
  assert.equal(result.revision, incoming.snapshot.manifest.sha256);
  const stored = await readFile(join(directory, PRIVACY_SOURCE_FILES.snapshot));
  assert.ok(stored.byteLength > 32768 && stored.byteLength <= 65536);
  await checkPrivacyPolicy(directory, true);
  assert.deepEqual((await synchronizePrivacyPolicy(directory, mockFetch(responses(incoming)))).changed, []);
});

test('stored policy snapshots retain their separate 65536-byte read bound', async t => {
  const { directory } = await fixture(t);
  const path = join(directory, PRIVACY_SOURCE_FILES.snapshot);
  const before = await readFile(path);
  await writeFile(path, Buffer.concat([before, Buffer.alloc(65537 - before.byteLength, 0x20)]));
  await assert.rejects(checkPrivacyPolicy(directory), /bounded regular single-link file/);
});

test('remote failures and unpublished or mismatched policies cannot modify local files', async t => {
  const data = await fixture(t);
  const values = responses(data);
  const paths = [...values.keys()];
  const cases = [
    [paths[0], new Response('denied', { status: 403 })],
    [paths[0], JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: 'main' } })],
    [paths[1], '{"schemaVersion":1,"schemaVersion":1}'],
    [paths[2], data.text + 'changed\n'],
    [paths[3], new Response('not published', { status: 404 })],
    [paths[3], JSON.stringify({ ...data.snapshot.manifest, effectiveDate: '2026-10-12' })],
    [paths[4], data.text.replace('Body:', 'Different:')],
    [paths[2], new Response('x'.repeat(65537))],
    [paths[2], new Response('text', { headers: { 'Content-Length': '65537' } })],
    [paths[2], new Response(Uint8Array.from([0xff]))]
  ];
  const before = await readFile(join(data.directory, PRIVACY_SOURCE_FILES.snapshot));
  for (const [path, value] of cases) {
    await assert.rejects(synchronizePrivacyPolicy(data.directory,
      mockFetch(new Map([...values, [path, value]]))));
    assert.deepEqual(await readFile(join(data.directory, PRIVACY_SOURCE_FILES.snapshot)), before);
    assert.equal(await readFile(join(data.directory, PRIVACY_SOURCE_FILES.text), 'utf8'), data.text);
  }
});

test('unrelated website commits do not cause churn and changed policies update every derived file', async t => {
  const data = await fixture(t);
  const previousCommit = '2'.repeat(40);
  await writePrivacyPolicy({ ...data.snapshot, sourceCommit: previousCommit }, data.text, data.directory);
  const unchanged = await synchronizePrivacyPolicy(data.directory, mockFetch(responses(data)));
  assert.deepEqual(unchanged.changed, []);
  assert.equal(unchanged.sourceCommit, previousCommit);
  const changed = policy(data.text.replace('Body:', 'Changed body:'));
  const result = await synchronizePrivacyPolicy(data.directory, mockFetch(responses(changed)));
  assert.deepEqual(new Set(result.changed), new Set(Object.values(PRIVACY_SOURCE_FILES)));
  await checkPrivacyPolicy(data.directory, true);
});

test('local website imports are explicitly unpublished and require no network or Git writes', async t => {
  const data = await fixture(t);
  const website = join(data.directory, 'website');
  await mkdir(join(website, 'site', 'privacy'), { recursive: true });
  await writeFile(join(website, 'site', 'privacy', 'manifest.json'), JSON.stringify(data.snapshot.manifest));
  await writeFile(join(website, 'site', 'privacy', 'policy-zh-Hans.txt'), data.text);
  const result = await runPrivacyPolicy(['--local-site', website], data.directory);
  assert.equal(result.sourceCommit, null);
  await checkPrivacyPolicy(data.directory);
  await assert.rejects(checkPrivacyPolicy(data.directory, true), /unpublished local preview/);
  for (const args of [[], ['--local-site', 'relative'], ['--check', '--unknown'], ['--generate', 'extra']]) {
    await assert.rejects(runPrivacyPolicy(args, data.directory), /Use --check/);
  }
});

test('automation outputs contain the actual published pin and never authorize a local preview', async t => {
  const data = await fixture(t);
  await writePrivacyPolicy({ ...data.snapshot, sourceCommit: null }, data.text, data.directory);
  const output = join(data.directory, 'github-output');
  await writeFile(output, 'retained=value\n');
  const result = await runPrivacyPolicy(['--update', '--github-output'], data.directory,
    { GITHUB_OUTPUT: output }, mockFetch(responses(data)));
  assert.equal(result.sourceCommit, commit);
  assert.equal(await readFile(output, 'utf8'), 'retained=value\nchanged=true\n' +
    `source_commit=${commit}\npolicy_revision=${data.snapshot.manifest.sha256}\n` +
    `policy_url=${data.snapshot.manifest.policyUrl}\n`);
  await assert.rejects(runPrivacyPolicy(['--update', '--github-output'], data.directory, {},
    mockFetch(responses(data))), /GITHUB_OUTPUT/);
});

test('the offline gate includes generation checks and covers every policy input on both CI triggers', async () => {
  assert.equal(PRIVACY_SOURCE_FILES.snapshot, 'release/config/privacy-policy-source.json');
  const { scripts } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(scripts['check:sql-editor'].split(' && ')
    .filter(value => value === 'npm run check:privacy-policy').length, 1);
  assert.equal(scripts['check:privacy-policy'],
    'node --test tools/resources/sync-privacy-policy.test.mjs && node tools/resources/sync-privacy-policy.mjs --check');
  const workflow = await readFile(join(root, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  for (const path of ['entry/src/main/resources/rawfile/privacy/**', 'entry/src/test/**',
    'release/**']) {
    assert.equal(workflow.split(`'${path}'`).length - 1, 2, path);
  }
});

test('scheduled synchronization limits authority, validates before writing and never merges or publishes', async () => {
  const workflow = JSON.parse(await readFile(join(root, '.github', 'workflows', 'privacy-policy-sync.yml'), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.concurrency, { group: 'privacy-policy-sync', 'cancel-in-progress': false });
  assert.equal(workflow.jobs.sync.if,
    "github.repository == 'ShawnXxy/OrcaSQLWorkbench' && github.ref == 'refs/heads/master'");
  const steps = workflow.jobs.sync.steps;
  assert.equal(steps[0].with.ref, 'master');
  assert.equal(steps[0].with['persist-credentials'], false);
  for (const step of steps.filter(value => value.uses)) {
    assert.match(step.uses, /@[a-f0-9]{40}$/);
  }
  const importer = steps.findIndex(value => value.id === 'sync');
  const validation = steps.findIndex(value => value.run?.includes('check:privacy-policy -- --require-published'));
  const writer = steps.findIndex(value => value.uses?.startsWith('peter-evans/create-pull-request@'));
  assert.ok(importer >= 0 && validation > importer && writer > validation);
  const creation = steps[writer];
  assert.equal(creation.if, undefined, 'unchanged imports must still let the action retire obsolete sync PRs');
  assert.equal(steps[validation].if, undefined);
  assert.deepEqual(new Set(creation.with['add-paths'].split('\n')), new Set(Object.values(PRIVACY_SOURCE_FILES)));
  assert.equal(creation.with.base, 'master');
  assert.equal(creation.with.branch, 'automation/privacy-policy-sync');
  assert.equal(creation.with['delete-branch'], false);
  assert.equal(creation.with['maintainer-can-modify'], false);
  assert.equal(creation.with.token, '${{ secrets.PRIVACY_POLICY_SYNC_TOKEN }}');
  assert.match(creation.with['commit-message'], /Co-authored-by: Copilot App/);
  assert.doesNotMatch(JSON.stringify(workflow), /pull_request_target|release:|id-token|auto-merge|gh pr merge/);
  assert.ok(steps.some(value => value.run?.includes('exit 1') &&
    value.env?.POLICY_SYNC_TOKEN === '${{ secrets.PRIVACY_POLICY_SYNC_TOKEN }}'));
});
