import assert from 'node:assert/strict';
import test from 'node:test';

const source = 'a'.repeat(40);
const baseline = 'b'.repeat(40);
const head = 'c'.repeat(40);

async function planner() {
  return import('./release-version.mjs');
}

function input(overrides = {}) {
  return {
    branch: 'stage', sourceSha: source, baselineTag: 'v0.1.0', baselineSha: baseline,
    commits: [{ sha: source, message: 'fix(ui): repair the result grid\n' }],
    ledger: { schemaVersion: 1, floor: 1000001, reservations: [] },
    currentVersionCode: 1000001, maximumVersionCode: 2147483647, ...overrides
  };
}

test('master proposes a version without allocating a code or a publication tag', async () => {
  const { planReleaseVersion } = await planner();
  const plan = planReleaseVersion(input({ branch: 'master' }));
  assert.equal(plan.status, 'proposed');
  assert.equal(plan.channel, 'development');
  assert.equal(plan.versionName, '0.1.1');
  assert.equal(plan.versionCode, null);
  assert.equal(plan.tag, null);
});

test('Conventional Commits select the greatest required bump independently of commit order', async () => {
  const { planReleaseVersion } = await planner();
  for (const [messages, want] of [
    [['fix(ui): repair focus'], '0.1.1'],
    [['perf(core): reduce allocations'], '0.1.1'],
    [['revert: restore the previous editor behavior'], '0.1.1'],
    [['fix(ui): repair focus', 'feat(editor): add completion'], '0.2.0'],
    [['feat(core)!: change the public contract'], '1.0.0'],
    [['fix(core): reject old input\n\nBREAKING CHANGE: old inputs are unsupported'], '1.0.0'],
    [['fix(core): reject old input\n\nBREAKING-CHANGE: old inputs are unsupported'], '1.0.0']
  ]) {
    const commits = messages.map((message, index) => ({ sha: String(index + 1).repeat(40), message }));
    assert.equal(planReleaseVersion(input({ commits })).versionName, want);
    assert.equal(planReleaseVersion(input({ commits: [...commits].reverse() })).versionName, want);
  }
});

test('Conventional Commit headers are case-insensitive without relaxing breaking-footer casing', async () => {
  const { planReleaseVersion } = await planner();
  for (const [message, versionName, status] of [
    ['FEAT(editor): add completion', '0.2.0', 'proposed'],
    ['FeAt(editor): add completion', '0.2.0', 'proposed'],
    ['FIX(core)!: change the public API', '1.0.0', 'proposed'],
    ['CUSTOM(core)!: change the public API', '1.0.0', 'proposed'],
    ['DOCS: clarify installation', '0.1.0', 'no-release'],
    ['Chore(release): prepare metadata', '0.1.0', 'no-release'],
    ['fix(core): repair input\n\nbreaking change: lowercase is not a breaking footer', '0.1.1', 'proposed']
  ]) {
    const plan = planReleaseVersion(input({ branch: 'master', commits: [{ sha: source, message }] }));
    assert.equal(plan.versionName, versionName, message);
    assert.equal(plan.status, status, message);
    assert.deepEqual(plan.unclassified, [], message);
  }
});

test('maintenance-only changes do not prepare a release and unclassified changes remain visible', async () => {
  const { planReleaseVersion } = await planner();
  const maintenance = planReleaseVersion(input({ commits: [
    { sha: source, message: 'docs: clarify installation' },
    { sha: head, message: 'ci: bound the runner' },
    { sha: baseline, message: 'chore(release): prepare v0.1.1-rc.1' }
  ] }));
  assert.equal(maintenance.status, 'no-release');
  assert.equal(maintenance.versionCode, null);
  assert.equal(maintenance.tag, null);
  const legacy = planReleaseVersion(input({ commits: [{ sha: source, message: 'Repair the editor' }] }));
  assert.equal(legacy.versionName, '0.1.1');
  assert.deepEqual(legacy.unclassified, [source]);
});

test('preview tags advance RC sequence and share the global code counter with stable versions', async () => {
  const { planReleaseVersion } = await planner();
  const first = planReleaseVersion(input());
  assert.equal(first.tag, 'v0.1.1-rc.1');
  assert.equal(first.versionName, '0.1.1');
  assert.equal(first.versionCode, 1000002);
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [
    { branch: 'stage', sourceSha: head, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1-rc.1',
      versionName: '0.1.1', versionCode: 1000002, headSha: 'd'.repeat(40) },
    { branch: 'release/0.1.1', sourceSha: 'e'.repeat(40), baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1',
      versionName: '0.1.1', versionCode: 1000003, headSha: 'f'.repeat(40) }
  ] };
  const next = planReleaseVersion(input({ ledger }));
  assert.equal(next.tag, 'v0.1.2-rc.1');
  assert.equal(next.versionCode, 1000004);
  assert.equal(next.channel, 'preview');
});

test('a retry reuses the reserved identity rather than incrementing RC or versionCode', async () => {
  const { planReleaseVersion } = await planner();
  const reservation = { branch: 'stage', sourceSha: source, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1-rc.1',
    versionName: '0.1.1', versionCode: 1000002, headSha: head };
  const plan = planReleaseVersion(input({ ledger: {
    schemaVersion: 1, floor: 1000001, reservations: [reservation]
  } }));
  assert.equal(plan.tag, reservation.tag);
  assert.equal(plan.versionCode, reservation.versionCode);
});

test('stable preparation must match the frozen branch and cannot replace a prepared stable version', async () => {
  const { planReleaseVersion } = await planner();
  const stable = planReleaseVersion(input({ branch: 'release/0.1.1' }));
  assert.equal(stable.tag, 'v0.1.1');
  assert.equal(stable.versionCode, 1000002);
  assert.equal(stable.channel, 'stable');
  assert.throws(() => planReleaseVersion(input({ branch: 'release/0.2.0' })), /frozen release version/);
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [{
    branch: 'release/0.1.1', sourceSha: head, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1',
    versionName: '0.1.1', versionCode: 1000002, headSha: 'd'.repeat(40)
  }] };
  assert.throws(() => planReleaseVersion(input({ branch: 'release/0.1.1', ledger })), /already prepared/);
});

test('new candidates advance past sealed stable preparations without deleting or reusing allocations', async () => {
  const { planReleaseVersion } = await planner();
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [{
    branch: 'release/0.1.1', sourceSha: head, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1',
    versionName: '0.1.1', versionCode: 1000002, headSha: 'd'.repeat(40)
  }] };
  const before = JSON.stringify(ledger);
  const stable = planReleaseVersion(input({ branch: 'release/0.1.2', ledger }));
  assert.equal(stable.tag, 'v0.1.2');
  assert.equal(stable.versionName, '0.1.2');
  assert.equal(stable.versionCode, 1000003);
  assert.equal(planReleaseVersion(input({ branch: 'master', ledger })).versionName, '0.1.2');
  assert.equal(planReleaseVersion(input({ ledger })).tag, 'v0.1.2-rc.1');
  assert.throws(() => planReleaseVersion(input({ branch: 'release/0.1.1', ledger })), /already prepared/);
  assert.equal(JSON.stringify(ledger), before);
});

test('retries replay their original allocation even after later stable preparations seal more versions', async () => {
  const { planReleaseVersion } = await planner();
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [
    { branch: 'stage', sourceSha: 'd'.repeat(40), baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1-rc.1',
      versionName: '0.1.1', versionCode: 1000002, headSha: 'e'.repeat(40) },
    { branch: 'release/0.1.1', sourceSha: head, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1',
      versionName: '0.1.1', versionCode: 1000003, headSha: 'f'.repeat(40) },
    { branch: 'release/0.1.2', sourceSha: source, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.2',
      versionName: '0.1.2', versionCode: 1000004, headSha: 'd'.repeat(40) },
    { branch: 'release/0.1.3', sourceSha: 'e'.repeat(40), baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.3',
      versionName: '0.1.3', versionCode: 1000005, headSha: 'f'.repeat(40) }
  ] };
  const stable = planReleaseVersion(input({ branch: 'release/0.1.2', ledger }));
  assert.equal(stable.tag, 'v0.1.2');
  assert.equal(stable.versionCode, 1000004);
  const preview = planReleaseVersion(input({ sourceSha: 'd'.repeat(40), ledger,
    knownTags: ['v0.1.1-rc.1', 'v0.1.1-rc.9'] }));
  assert.equal(preview.tag, 'v0.1.1-rc.1');
  assert.equal(preview.versionCode, 1000002);
});

test('RC identities account for manual tags and mappings independently of the bootstrap code floor', async () => {
  const { planReleaseVersion } = await planner();
  const plan = planReleaseVersion(input({
    ledger: { schemaVersion: 1, floor: 1000002, reservations: [] },
    currentVersionCode: 1000002,
    knownTags: ['v0.1.0', 'v0.1.1-rc.1', 'v0.1.1-rc.4', 'v0.2.0-rc.99']
  }));
  assert.equal(plan.tag, 'v0.1.1-rc.5');
  assert.equal(plan.versionCode, 1000003);
});

test('manual stable mapping identities are sealed before selecting new versions', async () => {
  const { planReleaseVersion } = await planner();
  const options = {
    ledger: { schemaVersion: 1, floor: 1000002, reservations: [] },
    currentVersionCode: 1000002, knownTags: ['v0.1.0', 'v0.1.1']
  };
  const preview = planReleaseVersion(input(options));
  assert.equal(preview.tag, 'v0.1.2-rc.1');
  assert.equal(preview.versionCode, 1000003);
  assert.equal(planReleaseVersion(input({ ...options, branch: 'master' })).versionName, '0.1.2');
  assert.equal(planReleaseVersion(input({ ...options, branch: 'release/0.1.2' })).tag, 'v0.1.2');
  assert.throws(() => planReleaseVersion(input({ ...options, branch: 'release/0.1.1' })), /already prepared/);
  const reservation = { branch: 'stage', sourceSha: source, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.2-rc.1',
    versionName: '0.1.2', versionCode: 1000003, headSha: head };
  const replay = planReleaseVersion(input({
    ...options, ledger: { ...options.ledger, reservations: [reservation] },
    knownTags: [...options.knownTags, 'v0.1.2', 'v0.1.3']
  }));
  assert.equal(replay.tag, 'v0.1.2-rc.1');
  assert.equal(replay.versionCode, 1000003);
});

test('sealed-version advancement and RC selection remain bounded and validate their identity inputs', async () => {
  const { planReleaseVersion } = await planner();
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [{
    branch: 'release/0.1.999999999', sourceSha: head, baselineTag: 'v0.1.999999998',
    baselineSha: baseline, tag: 'v0.1.999999999',
    versionName: '0.1.999999999', versionCode: 1000002, headSha: 'd'.repeat(40)
  }] };
  assert.throws(() => planReleaseVersion(input({
    branch: 'master', baselineTag: 'v0.1.999999998', ledger
  })), /semantic version range/);
  assert.throws(() => planReleaseVersion(input({ knownTags: ['v0.1.1-rc.999999999'] })), /RC sequence.*exhausted/);
  assert.equal(planReleaseVersion(input({
    branch: 'release/0.1.1', knownTags: ['v0.1.1-rc.999999999']
  })).tag, 'v0.1.1');
  for (const knownTags of [null, {}, [1], [''], ['x'.repeat(129)], Array(30001).fill('v0.1.0')]) {
    assert.throws(() => planReleaseVersion(input({ knownTags })), /known.*tags/);
  }
});

test('the allocator rejects malformed, reordered, duplicated, or exhausted ledgers', async () => {
  const { planReleaseVersion, validateVersionLedger } = await planner();
  const entry = { branch: 'stage', sourceSha: source, baselineTag: 'v0.1.0', baselineSha: baseline, tag: 'v0.1.1-rc.1',
    versionName: '0.1.1', versionCode: 1000002, headSha: head };
  for (const ledger of [
    null, {}, { schemaVersion: 2, floor: 1, reservations: [] },
    { schemaVersion: 1, floor: 0, reservations: [] },
    { schemaVersion: 1, floor: 1000001, reservations: [entry, entry] },
    { schemaVersion: 1, floor: 1000002, reservations: [entry] },
    { schemaVersion: 1, floor: 1000001, reservations: [{ ...entry, branch: 'master' }] },
    { schemaVersion: 1, floor: 1000001, reservations: [{ ...entry, tag: 'v9.9.9-rc.1' }] },
    { schemaVersion: 1, floor: 1000001, reservations: [{ ...entry, sourceSha: [source] }] },
    { schemaVersion: 1, floor: 1000001, reservations: [{ ...entry, headSha: [head] }] },
    { schemaVersion: 1, floor: 1000001, reservations: [{ ...entry, extra: true }] }
  ]) assert.throws(() => validateVersionLedger(ledger), /ledger|reservation/);
  assert.throws(() => planReleaseVersion(input({ maximumVersionCode: 1000001 })), /exhausted/);
  assert.throws(() => planReleaseVersion(input({ currentVersionCode: 1000005 })), /ledger.*behind/);
});

test('reservations require an immutable stable baseline for replay', async () => {
  const { planReleaseVersion, validateVersionLedger } = await planner();
  const entry = { branch: 'stage', sourceSha: source, tag: 'v0.1.1-rc.1',
    versionName: '0.1.1', versionCode: 1000002, headSha: head };
  assert.throws(() => validateVersionLedger({
    schemaVersion: 1, floor: 1000001, reservations: [entry]
  }), /reservation/);
  const reservation = { ...entry, baselineTag: 'v0.1.0', baselineSha: baseline };
  const ledger = { schemaVersion: 1, floor: 1000001, reservations: [reservation] };
  assert.deepEqual(validateVersionLedger(ledger), ledger);
  for (const change of [
    { baselineTag: 'v0.1.0-rc.1' }, { baselineTag: ['v0.1.0'] },
    { baselineSha: 'missing' }, { baselineSha: [baseline] }
  ]) {
    assert.throws(() => validateVersionLedger({ ...ledger, reservations: [{ ...reservation, ...change }] }),
      /reservation/);
  }
  assert.throws(() => planReleaseVersion(input({ ledger, baselineTag: 'v0.0.9' })), /reserved baseline/);
  assert.throws(() => planReleaseVersion(input({ ledger, baselineSha: 'd'.repeat(40) })), /reserved baseline/);
});

test('generated mappings preserve existing approvals and native JSON5 while leaving the core independent', async () => {
  const { renderReleaseVersionFiles } = await planner();
  const prerequisites = {
    schemaVersion: 1,
    tagVersionPolicy: {
      approved: true,
      tagPattern: '^v(?<versionName>[0-9]+\\.[0-9]+\\.[0-9]+)(?:-rc\\.[1-9][0-9]*)?$',
      versionNameMapping: '{"capture":"versionName"}',
      versionCodeMapping: '{"values":{"v0.1.0":1000001}}',
      maximumVersionCode: 2147483647, preReleasePolicy: 'reject',
      updateCorePackageVersion: false, references: ['fixture approval']
    },
    githubRelease: { approved: false }, appGallery: { approved: false }
  };
  const app = "{\r\n // preserved\r\n app: { versionName: '0.1.0', versionCode: 1000001, vendor: 'Orcas' }\r\n}\r\n";
  const files = await renderReleaseVersionFiles(JSON.stringify(prerequisites), app, {
    tag: 'v0.1.1-rc.1', versionName: '0.1.1', versionCode: 1000002
  });
  assert.deepEqual(files.map(file => file.path), [
    'AppScope/app.json5', 'release/config/release-prerequisites.json'
  ]);
  assert.equal(files[0].text, app.replace("'0.1.0'", '"0.1.1"').replace('1000001', '1000002'));
  const changed = JSON.parse(files[1].text);
  assert.deepEqual(changed.githubRelease, { approved: false });
  assert.deepEqual(changed.appGallery, { approved: false });
  assert.equal(changed.tagVersionPolicy.updateCorePackageVersion, false);
  assert.deepEqual(JSON.parse(changed.tagVersionPolicy.versionCodeMapping).values, {
    'v0.1.0': 1000001, 'v0.1.1-rc.1': 1000002
  });
  assert.equal(prerequisites.tagVersionPolicy.versionCodeMapping, '{"values":{"v0.1.0":1000001}}');
  const blocked = structuredClone(prerequisites);
  blocked.tagVersionPolicy.tagPattern = '^v(?<versionName>[0-9]+\\.[0-9]+\\.[0-9]+)$';
  await assert.rejects(renderReleaseVersionFiles(JSON.stringify(blocked), app, {
    tag: 'v0.1.1-rc.1', versionName: '0.1.1', versionCode: 1000002
  }), /approved grammar/);
  const conflict = structuredClone(prerequisites);
  conflict.tagVersionPolicy.versionCodeMapping = '{"values":{"v0.1.1-rc.1":1000009}}';
  await assert.rejects(renderReleaseVersionFiles(JSON.stringify(conflict), app, {
    tag: 'v0.1.1-rc.1', versionName: '0.1.1', versionCode: 1000002
  }), /existing mapping/);
});
