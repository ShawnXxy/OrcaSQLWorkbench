import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRANCH_CHECK, BRANCH_REPOSITORY, branchGit, pullRequestRoute } from '../branches/branch-policy.mjs';
import { checkBranchPolicy } from '../branches/check-branch-policy.mjs';
import { parseJsonDocument } from '../shared/release-io.mjs';
import {
  VERSION_CREATE_JOB, VERSION_LEDGER_BRANCH, VERSION_PREPARE_JOB, VERSION_WORKFLOW,
  versionPreparationDigest, versionPreparationJob
} from './release-version.mjs';

const prefix = `repos/${BRANCH_REPOSITORY}`;
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const load = () => import('./prepare-release-version.mjs');

test('disabled or candidate-controlled workflows fail before credential adapters are constructed', async () => {
  const { prepareReleaseVersion } = await load();
  for (const enabled of [undefined, false, 'TRUE', '1', 'false']) {
    await assert.rejects(prepareReleaseVersion({}, { RELEASE_VERSIONING_ENABLED: enabled }, '--create',
      () => assert.fail('disabled adapter constructed')), /RELEASE_VERSIONING_ENABLED/);
  }
  for (const change of [
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/stage' }, { GITHUB_REPOSITORY: 'fixture/fork' },
    { GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/${VERSION_WORKFLOW}@refs/heads/stage` }
  ]) {
    const environment = { RELEASE_VERSIONING_ENABLED: 'true', ...change };
    await assert.rejects(prepareReleaseVersion({}, environment, '--create',
      () => assert.fail('untrusted workflow adapter constructed')), /trusted default-branch workflow_run/);
  }
});

test('preview preparation reserves a global code and opens an exact version-only PR without touching the checkout', async (t) => {
  const { prepareReleaseVersion, verifyVersionPreparation } = await load();
  const f = await fixture(t);
  const checked = await f.run('--check');
  assert.equal(checked.plan.tag, 'v0.1.1-rc.1');
  assert.equal(checked.plan.versionCode, 1000002);
  assert.equal(f.writes.length, 0);
  f.bind(checked);
  const created = await f.run('--create');
  assert.equal(created.status, 'created-pr');
  assert.equal(created.url, `https://github.com/${BRANCH_REPOSITORY}/pull/71`);
  assert.equal(f.git(['rev-parse', 'HEAD']), f.policySha);
  assert.equal(f.git(['status', '--porcelain', '--untracked-files=all']), '');
  assert.equal(f.git(['show', `${f.sourceSha}:AppScope/app.json5`]).includes('"0.1.0"'), true);
  const paths = f.git(['diff', '--name-only', f.sourceSha, checked.receipt.headSha]).split('\n');
  assert.deepEqual(paths, ['AppScope/app.json5', 'release/config/release-prerequisites.json']);
  const ledger = JSON.parse(f.git(['show', `${f.state.ledgerSha}:ledger.json`]));
  assert.equal(ledger.reservations.length, 1);
  assert.equal(ledger.reservations[0].headSha, checked.receipt.headSha);
  assert.equal(ledger.reservations[0].versionCode, 1000002);
  assert.equal(f.writes.filter(call => call.method === 'PATCH').length, 1);
  assert(f.writes.every(call => !/releases|merge|tags|environments/.test(call.path)));
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'success';
  f.state.createStatus = 'completed';
  const route = pullRequestRoute({ repository: { full_name: BRANCH_REPOSITORY }, pull_request: f.state.pulls[0] });
  assert.equal(route.kind, 'version-preparation');
  await verifyVersionPreparation(route.receipt, f.adapters);
  assert.equal((await checkBranchPolicy({
    repository: { full_name: BRANCH_REPOSITORY, default_branch: 'master' }, pull_request: f.state.pulls[0]
  }, {
    GITHUB_REPOSITORY: BRANCH_REPOSITORY, GITHUB_EVENT_NAME: 'pull_request_target',
    GITHUB_REF: 'refs/heads/master', GITHUB_WORKFLOW_SHA: f.policySha,
    GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/heads/master`
  }, f.adapters)).kind, 'version-preparation');
  const priorWrites = f.writes.length;
  assert.equal((await prepareReleaseVersion(f.event, f.environment, '--create', f.adapters)).status, 'existing-pr');
  assert.equal(f.writes.length, priorWrites);
});

test('promoting a prepared preview finalizes a stable version with the next global package code', async (t) => {
  const f = await fixture(t);
  const preview = await f.run('--check');
  f.bind(preview);
  await f.run('--create');
  const accepted = f.git(['commit-tree', f.git(['rev-parse', `${preview.receipt.headSha}^{tree}`]),
    '-p', f.sourceSha, '-p', preview.receipt.headSha, '-m', 'Merge accepted preview metadata']);
  f.state.sourceBranch = 'release/0.1.1';
  f.state.sourceHead = accepted;
  for (const run of [f.event.workflow_run, f.state.trigger]) {
    run.head_branch = f.state.sourceBranch;
    run.head_sha = accepted;
  }
  f.environment.GITHUB_RUN_ID = '92';
  f.state.producer.id = 92;
  delete f.environment.VERSION_PLAN;
  const stable = await f.run('--check');
  assert.equal(stable.plan.tag, 'v0.1.1');
  assert.equal(stable.plan.versionName, '0.1.1');
  assert.equal(stable.plan.versionCode, 1000003);
  f.bind(stable);
  await f.run('--create');
  const app = JSON.parse(f.git(['show', `${stable.receipt.headSha}:AppScope/app.json5`]));
  assert.equal(app.app.versionCode, 1000003);
  const prerequisites = JSON.parse(f.git(['show', `${stable.receipt.headSha}:release/config/release-prerequisites.json`]));
  assert.deepEqual(JSON.parse(prerequisites.tagVersionPolicy.versionCodeMapping).values, {
    'v0.1.0': 1000001, 'v0.1.1-rc.1': 1000002, 'v0.1.1': 1000003
  });
  assert.deepEqual(prerequisites.githubRelease, { approved: false });
  assert.deepEqual(prerequisites.appGallery, { approved: false });
  assert.equal(f.state.pulls.length, 2);
});

test('ledger capacity exhaustion preserves the last readable allocation before any remote writes', async (t) => {
  const f = await fixture(t);
  const historical = Array.from({ length: 2220 }, (_, index) => ({
    branch: 'stage', sourceSha: (index + 1).toString(16).padStart(40, '0'),
    baselineTag: 'v0.1.0', baselineSha: f.policySha, tag: `v0.1.1-rc.${index + 1}`,
    versionName: '0.1.1', versionCode: 1000002 + index, headSha: 'f'.repeat(40)
  }));
  f.state.ledgerSha = f.commitLedger({
    schemaVersion: 1, floor: 1000001, reservations: historical
  }, f.state.ledgerSha);
  const first = await f.run('--check');
  assert.equal(first.plan.tag, 'v0.1.1-rc.2221');
  assert.equal(first.plan.versionCode, 1002222);
  f.bind(first);
  await f.run('--create');
  const readable = f.state.ledgerSha;
  assert.equal(parseJsonDocument(f.git(['show', `${readable}:ledger.json`])).reservations.length, 2221);
  f.git(['checkout', '--quiet', '--detach', f.sourceSha]);
  await writeFile(join(f.directory, 'candidate.mjs'), '// next candidate at the ledger boundary\n');
  f.git(['commit', '--quiet', '-am', 'fix(ui): next candidate at ledger capacity']);
  const nextSource = f.git(['rev-parse', 'HEAD']);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  f.select('stage', nextSource, 92);
  const next = await f.run('--check');
  assert.equal(next.plan.tag, 'v0.1.1-rc.2222');
  f.bind(next);
  const writes = f.writes.length;
  await assert.rejects(f.run('--create'), /version ledger.*(?:limit|capacity|size)/);
  assert.equal(f.state.ledgerSha, readable);
  assert.equal(f.writes.length, writes);
  assert.equal(parseJsonDocument(f.git(['show', `${readable}:ledger.json`])).reservations.length, 2221);
  f.select('stage', f.sourceSha, 93);
  const retry = await f.run('--check');
  assert.equal(retry.plan.versionCode, 1002222);
  f.bind(retry);
  assert.equal((await f.run('--create')).status, 'existing-pr');
  assert.equal(f.state.ledgerSha, readable);
});

test('trusted version policy waits for producer completion after PR creation and receipt updates', async (t) => {
  const f = await fixture(t);
  const first = await f.run('--check');
  f.bind(first);
  await f.run('--create');
  const policy = () => checkBranchPolicy({
    repository: { full_name: BRANCH_REPOSITORY, default_branch: 'master' }, pull_request: f.state.pulls[0]
  }, {
    GITHUB_REPOSITORY: BRANCH_REPOSITORY, GITHUB_EVENT_NAME: 'pull_request_target',
    GITHUB_REF: 'refs/heads/master', GITHUB_WORKFLOW_SHA: f.policySha,
    GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/heads/master`
  }, f.adapters);
  let elapsed = 0;
  let sleeps = 0;
  f.adapters.monotonicNow = () => elapsed;
  f.adapters.sleep = async milliseconds => {
    elapsed += milliseconds;
    if (++sleeps === 2) {
      f.state.producer.status = 'completed';
      f.state.producer.conclusion = 'success';
      f.state.createStatus = 'completed';
    }
  };
  const writes = f.writes.length;
  assert.equal((await policy()).kind, 'version-preparation');
  assert.equal(sleeps, 2);
  assert.equal(f.writes.length, writes);
  f.environment.GITHUB_RUN_ATTEMPT = '2';
  f.state.producer.run_attempt = 2;
  f.state.producer.status = 'in_progress';
  f.state.producer.conclusion = null;
  f.state.createStatus = 'in_progress';
  delete f.environment.VERSION_PLAN;
  const rerun = await f.run('--check');
  f.bind(rerun);
  assert.equal((await f.run('--create')).status, 'existing-pr');
  elapsed = 0;
  sleeps = 0;
  const updatedWrites = f.writes.length;
  assert.equal((await policy()).receipt.runAttempt, 2);
  assert.equal(sleeps, 2);
  assert.equal(f.writes.length, updatedWrites);
  const producer = structuredClone(f.state.producer);
  for (const scenario of [
    { name: 'pending producer times out', message: /bounded wait/,
      advance() {} },
    { name: 'failed producer is never certified', message: /producer.*success/,
      advance() { f.state.producer.status = 'completed'; f.state.producer.conclusion = 'failure'; } },
    { name: 'a changed attempt is never certified', message: /producer.*attempt/,
      advance() { f.state.producer.run_attempt = 3; } },
    { name: 'successful run still requires successful create jobs', message: /producer.*jobs/,
      advance() {
        f.state.producer.status = 'completed';
        f.state.producer.conclusion = 'success';
        f.state.createStatus = 'skipped';
      } },
    { name: 'delay failures are not hidden', message: /fixture producer polling failure/,
      advance() { throw new Error('fixture producer polling failure'); } }
  ]) {
    await t.test(scenario.name, async () => {
      Object.assign(f.state.producer, producer, { status: 'in_progress', conclusion: null });
      f.state.createStatus = 'in_progress';
      elapsed = 0;
      sleeps = 0;
      f.adapters.sleep = async milliseconds => {
        elapsed += milliseconds;
        sleeps++;
        scenario.advance();
      };
      await assert.rejects(policy(), scenario.message);
      assert(sleeps > 0 && sleeps <= 60);
      assert(elapsed <= 120000);
      assert.equal(f.writes.length, updatedWrites);
    });
  }
  await t.test('a non-advancing clock cannot cause unbounded polling', async () => {
    Object.assign(f.state.producer, producer, { status: 'in_progress', conclusion: null });
    f.adapters.monotonicNow = () => 0;
    sleeps = 0;
    f.adapters.sleep = async () => { sleeps++; };
    await assert.rejects(policy(), /bounded wait/);
    assert(sleeps > 0 && sleeps <= 60);
    assert.equal(f.writes.length, updatedWrites);
  });
  for (const now of [() => NaN, () => -1]) {
    await t.test('invalid polling clocks fail explicitly', async () => {
      f.adapters.monotonicNow = now;
      await assert.rejects(policy(), /clock/);
      assert.equal(f.writes.length, updatedWrites);
    });
  }
  await t.test('the default clock and timer wait before certifying completion', async () => {
    Object.assign(f.state.producer, producer, { status: 'in_progress', conclusion: null });
    f.state.createStatus = 'in_progress';
    delete f.adapters.monotonicNow;
    delete f.adapters.sleep;
    const read = f.adapters.api;
    let reads = 0;
    f.adapters.api = async (method, path) => {
      if (path === `${prefix}/actions/runs/91` && ++reads === 2) {
        f.state.producer.status = 'completed';
        f.state.producer.conclusion = 'success';
        f.state.createStatus = 'completed';
      }
      return read(method, path);
    };
    assert.equal((await policy()).kind, 'version-preparation');
    assert(reads >= 2);
    assert.equal(f.writes.length, updatedWrites);
  });
});

test('version PR verification survives higher-code publication from another release lane', async (t) => {
  const { verifyVersionPreparation } = await load();
  const f = await fixture(t);
  const preview = await f.run('--check');
  f.bind(preview);
  await f.run('--create');
  f.select('release/0.1.1', f.sourceSha, 92);
  const stable = await f.run('--check');
  f.bind(stable);
  await f.run('--create');
  f.git(['tag', '-a', 'v0.1.1', stable.receipt.headSha, '-m', 'published separate stable lane']);
  assert.equal(stable.receipt.versionCode, 1000003);
  const retainedLedger = f.state.ledgerSha;
  const writes = f.writes.length;
  f.state.producer.id = 91;
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'success';
  f.state.createStatus = 'completed';
  f.bind(preview);
  assert.deepEqual(await verifyVersionPreparation(preview.receipt, f.adapters), preview.receipt);
  assert.equal(f.state.pulls[0].head.sha, preview.receipt.headSha);
  assert.equal(f.state.ledgerSha, retainedLedger);
  assert.equal(f.writes.length, writes);
  f.git(['checkout', '--quiet', '--detach', stable.receipt.headSha]);
  await writeFile(join(f.directory, 'AppScope', 'app.json5'),
    '{"app":{"vendor":"Orcas","versionName":"0.1.2","versionCode":1000004}}\n');
  f.git(['commit', '--quiet', '-am', 'chore(release): publish an unrecorded code']);
  f.git(['tag', '-a', 'v0.1.2', '-m', 'unrecorded later publication']);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  await assert.rejects(verifyVersionPreparation(preview.receipt, f.adapters), /ledger.*behind/);
  assert.equal(f.state.ledgerSha, retainedLedger);
  assert.equal(f.writes.length, writes);
});

test('a corrected candidate can use the next patch lane after a failed stable preparation', async (t) => {
  const f = await fixture(t, { branch: 'release/0.1.1' });
  const first = await f.run('--check');
  f.bind(first);
  f.state.failPull = true;
  await assert.rejects(f.run('--create'), /fixture PR failure/);
  assert.equal(f.state.pulls.length, 0);
  const reservedLedger = f.state.ledgerSha;
  f.git(['checkout', '--quiet', '--detach', f.sourceSha]);
  await writeFile(join(f.directory, 'candidate.mjs'), '// corrected release candidate\n');
  f.git(['commit', '--quiet', '-am', 'fix(core): correct the release candidate']);
  const corrected = f.git(['rev-parse', 'HEAD']);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  f.select('release/0.1.2', corrected, 92);
  f.state.failPull = false;
  const next = await f.run('--check');
  assert.equal(next.plan.tag, 'v0.1.2');
  assert.equal(next.plan.versionCode, 1000003);
  f.bind(next);
  await f.run('--create');
  const ledger = JSON.parse(f.git(['show', `${f.state.ledgerSha}:ledger.json`]));
  assert.deepEqual(ledger.reservations.map(entry => [entry.tag, entry.versionCode]), [
    ['v0.1.1', 1000002], ['v0.1.2', 1000003]
  ]);
  f.git(['merge-base', '--is-ancestor', reservedLedger, f.state.ledgerSha]);
});

test('bootstrap skips both published and mapped manual RC identities', async (t) => {
  for (const previewTag of [true, false]) {
    await t.test(previewTag ? 'published RC' : 'mapping without a tag', async subtest => {
      const f = await fixture(subtest, { manualPreview: true, previewTag });
      const checked = await f.run('--check');
      assert.equal(checked.plan.tag, 'v0.1.1-rc.2');
      assert.equal(checked.plan.versionCode, 1000003);
      const policy = JSON.parse(f.git(['show', `${checked.receipt.headSha}:release/config/release-prerequisites.json`]));
      assert.deepEqual(JSON.parse(policy.tagVersionPolicy.versionCodeMapping).values, {
        'v0.1.0': 1000001, 'v0.1.1-rc.1': 1000002, 'v0.1.1-rc.2': 1000003
      });
      assert.equal(f.writes.length, 0);
    });
  }
});

test('manual stable mappings remain reserved during bootstrap', async (t) => {
  const f = await fixture(t, { branch: 'release/0.1.2', manualStable: true });
  const checked = await f.run('--check');
  assert.equal(checked.plan.tag, 'v0.1.2');
  assert.equal(checked.plan.versionCode, 1000003);
  f.bind(checked);
  await f.run('--create');
  const policy = JSON.parse(f.git(['show', `${checked.receipt.headSha}:release/config/release-prerequisites.json`]));
  assert.deepEqual(JSON.parse(policy.tagVersionPolicy.versionCodeMapping).values, {
    'v0.1.0': 1000001, 'v0.1.1': 1000002, 'v0.1.2': 1000003
  });
  const retainedLedger = f.state.ledgerSha;
  f.select('release/0.1.2', f.sourceSha, 92);
  const replay = await f.run('--check');
  assert.equal(replay.plan.tag, 'v0.1.2');
  assert.equal(replay.plan.versionCode, 1000003);
  assert.equal(replay.receipt.headSha, checked.receipt.headSha);
  assert.equal(f.state.ledgerSha, retainedLedger);
});

test('full reruns restore the reserved baseline after another lane publishes', async (t) => {
  const { verifyVersionPreparation } = await load();
  for (const retainedPr of [true, false]) {
    await t.test(retainedPr ? 'retained PR' : 'failure before PR creation', async subtest => {
      const f = await fixture(subtest);
      const first = await f.run('--check');
      f.bind(first);
      f.state.failPull = !retainedPr;
      if (retainedPr) await f.run('--create');
      else await assert.rejects(f.run('--create'), /fixture PR failure/);
      const failedProducer = { ...f.state.producer, status: 'completed', conclusion: 'failure' };
      f.state.failPull = false;
      f.select('release/0.1.1', f.sourceSha, 92);
      const stable = await f.run('--check');
      f.bind(stable);
      await f.run('--create');
      f.git(['tag', '-a', 'v0.1.1', stable.receipt.headSha, '-m', 'later stable publication']);
      const retainedLedger = f.state.ledgerSha;
      f.select('stage', f.sourceSha, 93);
      const read = f.adapters.api;
      f.adapters.api = (method, path) => path === `${prefix}/actions/runs/91`
        ? Promise.resolve(failedProducer) : read(method, path);
      const replay = await f.run('--check');
      assert.equal(replay.status, 'prepared');
      assert.equal(replay.receipt.baselineTag, 'v0.1.0');
      assert.equal(replay.receipt.baselineSha, f.policySha);
      assert.equal(replay.receipt.headSha, first.receipt.headSha);
      assert.equal(replay.plan.tag, 'v0.1.1-rc.1');
      assert.equal(replay.plan.versionCode, 1000002);
      const reservation = JSON.parse(f.git(['show', `${retainedLedger}:ledger.json`])).reservations[0];
      assert.equal(reservation.baselineTag, 'v0.1.0');
      assert.equal(reservation.baselineSha, f.policySha);
      f.bind(replay);
      assert.equal((await f.run('--create')).status, retainedPr ? 'existing-pr' : 'created-pr');
      assert.equal(f.state.ledgerSha, retainedLedger);
      assert.equal(f.state.heads.get('version/1000002'), first.receipt.headSha);
      assert.equal(f.state.pulls.length, 2);
      assert.equal(f.writes.filter(call => call.method === 'PATCH' && call.path.includes('/git/refs/')).length, 2);
      f.state.producer.status = 'completed';
      f.state.producer.conclusion = 'success';
      f.state.createStatus = 'completed';
      await verifyVersionPreparation(replay.receipt, f.adapters);
    });
  }
});

test('master only proposes a version and maintenance-only candidates allocate nothing', async (t) => {
  for (const [branch, message, status] of [
    ['master', 'feat(editor): add completion', 'proposed'],
    ['stage', 'docs: describe the result grid', 'no-release']
  ]) {
    const f = await fixture(t, { branch, message });
    const checked = await f.run('--check');
    assert.equal(checked.status, status);
    assert.equal(checked.receipt, null);
    f.bind(checked);
    await f.run('--create');
    assert.equal(f.writes.length, 0);
  }
});

test('a released tag on the frozen lane remains the baseline without merging that lane back into master', async (t) => {
  const f = await fixture(t, { branch: 'master' });
  await writeFile(join(f.directory, 'AppScope', 'app.json5'),
    '{"app":{"vendor":"Orcas","versionName":"0.1.1","versionCode":1000002}}\n');
  f.git(['commit', '--quiet', '-am', 'chore(release): prepare v0.1.1']);
  const released = f.git(['rev-parse', 'HEAD']);
  f.git(['tag', '-a', 'v0.1.1', '-m', 'published on a frozen lane']);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  assert.notEqual(f.git(['merge-base', f.sourceSha, released]), released);
  f.state.ledgerSha = f.commitLedger({ schemaVersion: 1, floor: 1000002, reservations: [] });
  const result = await f.run('--check');
  assert.equal(result.plan.baselineTag, 'v0.1.1');
  assert.equal(result.plan.versionName, '0.1.2');
  assert.equal(f.writes.length, 0);
});

test('known manual mapping reservations cannot be reused by an out-of-date global ledger', async (t) => {
  const f = await fixture(t, { extraMapping: true });
  await assert.rejects(f.run('--check'), /ledger.*behind/);
  assert.equal(f.writes.length, 0);
});

test('lower-SemVer tagged releases still raise the global versionCode high-water mark', async (t) => {
  const f = await fixture(t);
  for (const [tag, code] of [['v0.2.0', 1000003], ['v0.1.1', 1000010]]) {
    await writeFile(join(f.directory, 'AppScope', 'app.json5'),
      JSON.stringify({ app: { vendor: 'Orcas', versionName: tag.slice(1), versionCode: code } }));
    f.git(['commit', '--quiet', '-am', `chore(release): prepare ${tag}`]);
    f.git(['tag', '-a', tag, '-m', 'separate released lane']);
    f.git(['checkout', '--quiet', '--detach', f.policySha]);
  }
  f.state.ledgerSha = f.commitLedger({ schemaVersion: 1, floor: 1000003, reservations: [] });
  await assert.rejects(f.run('--check'), /ledger.*behind/);
  assert.equal(f.writes.length, 0);
});

test('single-parent squash or rebase-shaped version merges are recognized in both lanes', async (t) => {
  for (const branch of ['stage', 'release/0.1.1']) {
    await t.test(branch, async subtest => {
      const f = await fixture(subtest, { branch });
      const checked = await f.run('--check');
      f.bind(checked);
      await f.run('--create');
      const merged = f.git(['commit-tree', f.git(['rev-parse', `${checked.receipt.headSha}^{tree}`]),
        '-p', f.sourceSha, '-m', `chore(release): finalize ${checked.plan.tag}`]);
      f.state.sourceHead = merged;
      f.event.workflow_run.head_sha = merged;
      f.state.trigger.head_sha = merged;
      delete f.environment.VERSION_PLAN;
      const count = f.writes.length;
      assert.equal((await f.run('--check')).status, 'already-prepared');
      assert.equal(f.writes.length, count);
    });
  }
});

test('successive master promotions discard only ledger-proven metadata and still require specific fix backports', async (t) => {
  const { preparePromotionCandidate, promotionPlan } = await import('../branches/branch-policy.mjs');
  const f = await fixture(t);
  const first = await f.run('--check');
  f.bind(first);
  await f.run('--create');
  const stage = f.git(['commit-tree', f.git(['rev-parse', `${first.receipt.headSha}^{tree}`]),
    '-p', f.sourceSha, '-p', first.receipt.headSha, '-m', 'Merge first preview metadata']);
  f.git(['checkout', '--quiet', '--detach', f.sourceSha]);
  await writeFile(join(f.directory, 'candidate.mjs'), '// new master functionality\n');
  const appPath = join(f.directory, 'AppScope', 'app.json5');
  const policyPath = join(f.directory, 'release', 'config', 'release-prerequisites.json');
  const app = JSON.parse(await readFile(appPath, 'utf8'));
  app.app.label = 'new-master-label';
  await writeFile(appPath, JSON.stringify(app));
  const policy = JSON.parse(await readFile(policyPath, 'utf8'));
  policy.githubRelease.references = ['master-owned configuration'];
  await writeFile(policyPath, JSON.stringify(policy));
  f.git(['commit', '--quiet', '-am', 'feat(editor): next batch']);
  const nextSource = f.git(['rev-parse', 'HEAD']);
  f.git(['update-ref', 'refs/remotes/origin/master', nextSource]);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  const plan = promotionPlan({ channel: 'stage', version: '0.2.0', source_sha: nextSource });
  const next = await preparePromotionCandidate(f.adapters, plan, stage, 93, 1);
  assert.equal(next.commit.tree, f.git(['rev-parse', `${nextSource}^{tree}`]));
  assert.deepEqual(next.commit.parents, [stage, nextSource]);

  f.git(['checkout', '--quiet', '--detach', stage]);
  const stagePolicy = JSON.parse(await readFile(policyPath, 'utf8'));
  stagePolicy.githubRelease.references = ['stage fix requires a specific backport'];
  await writeFile(policyPath, JSON.stringify(stagePolicy));
  await writeFile(join(f.directory, 'backport.mjs'), '// necessary stage correction\n');
  f.git(['add', '.']);
  f.git(['commit', '--quiet', '-m', 'fix(stage): correct a frozen candidate']);
  const fixedSource = f.git(['rev-parse', 'HEAD']);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  f.select('stage', fixedSource, 94);
  const fixed = await f.run('--check');
  f.bind(fixed);
  await f.run('--create');
  const fixedStage = f.git(['commit-tree', f.git(['rev-parse', `${fixed.receipt.headSha}^{tree}`]),
    '-p', fixedSource, '-p', fixed.receipt.headSha, '-m', 'Merge corrected preview metadata']);
  await assert.rejects(preparePromotionCandidate(f.adapters, plan, fixedStage, 95, 1), /backport|configuration/);

  f.git(['checkout', '--quiet', '--detach', nextSource]);
  policy.githubRelease.references = stagePolicy.githubRelease.references;
  await writeFile(policyPath, JSON.stringify(policy));
  f.git(['commit', '--quiet', '-am', 'fix(release): backport configuration']);
  const policyBackport = f.git(['rev-parse', 'HEAD']);
  f.git(['update-ref', 'refs/remotes/origin/master', policyBackport]);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  const policyPlan = promotionPlan({ channel: 'stage', version: '0.2.0', source_sha: policyBackport });
  await assert.rejects(preparePromotionCandidate(f.adapters, policyPlan, fixedStage, 96, 1), /absent|backport/);

  f.git(['checkout', '--quiet', '--detach', policyBackport]);
  await writeFile(join(f.directory, 'backport.mjs'), '// necessary stage correction\n');
  f.git(['add', 'backport.mjs']);
  f.git(['commit', '--quiet', '-m', 'fix(editor): backport the stage correction']);
  const complete = f.git(['rev-parse', 'HEAD']);
  f.git(['update-ref', 'refs/remotes/origin/master', complete]);
  f.git(['checkout', '--quiet', '--detach', f.policySha]);
  const completePlan = promotionPlan({ channel: 'stage', version: '0.2.0', source_sha: complete });
  const promoted = await preparePromotionCandidate(f.adapters, completePlan, fixedStage, 97, 1);
  assert.equal(promoted.commit.tree, f.git(['rev-parse', `${complete}^{tree}`]));
  assert.deepEqual(promoted.commit.parents, [fixedStage, complete]);
});

test('manifest-only promotions retain functional source configuration', async (t) => {
  const { preparePromotionCandidate, promotionPlan } = await import('../branches/branch-policy.mjs');
  const f = await fixture(t);
  const first = await f.run('--check');
  f.bind(first);
  await f.run('--create');
  const stage = f.git(['commit-tree', f.git(['rev-parse', `${first.receipt.headSha}^{tree}`]),
    '-p', f.sourceSha, '-p', first.receipt.headSha, '-m', 'Merge prepared preview metadata']);
  f.git(['update-ref', 'refs/remotes/origin/master', f.sourceSha]);
  const unchanged = promotionPlan({ channel: 'stage', version: '0.1.1', source_sha: f.sourceSha });
  await assert.rejects(preparePromotionCandidate(f.adapters, unchanged, stage, 93, 1), /no content changes/);
  for (const path of ['AppScope/app.json5', 'release/config/release-prerequisites.json']) {
    await t.test(path, async () => {
      f.git(['checkout', '--quiet', '--detach', f.sourceSha]);
      const absolute = join(f.directory, ...path.split('/'));
      const document = JSON.parse(await readFile(absolute, 'utf8'));
      if (path === 'AppScope/app.json5') document.app.label = 'new-functional-label';
      else document.githubRelease.references = ['new functional release configuration'];
      await writeFile(absolute, JSON.stringify(document));
      f.git(['commit', '--quiet', '-am', 'fix(app): update functional manifest configuration']);
      const sourceSha = f.git(['rev-parse', 'HEAD']);
      f.git(['update-ref', 'refs/remotes/origin/master', sourceSha]);
      f.git(['checkout', '--quiet', '--detach', f.policySha]);
      const plan = promotionPlan({ channel: 'stage', version: '0.1.1', source_sha: sourceSha });
      const candidate = await preparePromotionCandidate(f.adapters, plan, stage, 94, 1);
      assert.equal(candidate.commit.tree, f.git(['rev-parse', `${sourceSha}^{tree}`]));
      assert.deepEqual(candidate.commit.parents, [stage, sourceSha]);
    });
  }
});

test('unapproved policy, visibility drift, stale candidates, untrusted checks, and missing protection stop all remote writes', async (t) => {
  const unapproved = await fixture(t, { approved: false });
  await assert.rejects(unapproved.run('--check'), /explicitly approved/);
  assert.equal(unapproved.writes.length, 0);
  for (const change of [{ private: true }, { default_branch: 'test' }, { full_name: 'fixture/other' }]) {
    const f = await fixture(t);
    const checked = await f.run('--check');
    f.bind(checked);
    Object.assign(f.state.repository, change);
    await assert.rejects(f.run('--check'), /unchanged public repository/);
    await assert.rejects(f.run('--create'), /unchanged public repository/);
    assert.equal(f.writes.length, 0);
  }
  const mutations = [
    f => { f.state.sourceHead = 'f'.repeat(40); },
    f => { f.event.workflow_run.event = 'pull_request'; },
    f => { f.event.workflow_run.head_repository.full_name = 'fixture/fork'; },
    f => { f.state.trigger.conclusion = 'failure'; },
    f => { f.state.trigger.head_sha = 'f'.repeat(40); },
    f => { f.state.protected = false; },
    f => { f.state.bypass = [{ actor_type: 'RepositoryRole', actor_id: 5 }]; },
    f => { f.state.actionsPr = false; },
    f => { f.environment.BRANCH_PROMOTION_ENABLED = 'false'; }
  ];
  for (const mutate of mutations) {
    const f = await fixture(t);
    const checked = await f.run('--check');
    f.bind(checked);
    mutate(f);
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
});

test('Actions GITHUB_TOKEN repository permissions do not block --create while missing PR approval, mismatched repo, or writer auth errors fail closed', async (t) => {
  for (const permissions of [{ push: false }, undefined, { push: true }]) {
    const f = await fixture(t);
    const checked = await f.run('--check');
    f.bind(checked);
    if (permissions === undefined) delete f.state.writerRepository.permissions;
    else f.state.writerRepository.permissions = permissions;
    const created = await f.run('--create');
    assert.equal(created.status, 'created-pr');
    assert.equal(f.state.pulls.length, 1);
    assert(f.writes.length > 0);
  }
  for (const mutate of [
    f => { f.state.actionsPr = false; },
    f => { f.state.writerRepository.full_name = 'fixture/other'; }
  ]) {
    const denied = await fixture(t);
    const plan = await denied.run('--check');
    denied.bind(plan);
    mutate(denied);
    await assert.rejects(denied.run('--create'),
      /Actions PR creation and the job write permissions must be ready before any branch\/PR write\./);
    assert.equal(denied.writes.length, 0);
  }
  for (const status of [401, 403]) {
    const denied = await fixture(t);
    const plan = await denied.run('--check');
    denied.bind(plan);
    const original = denied.adapters.writer;
    denied.adapters.writer = async (method, path, body) => {
      if (method === 'GET' && path === prefix) throw Object.assign(new Error(`HTTP ${status}`), { status });
      return original(method, path, body);
    };
    await assert.rejects(denied.run('--create'), new RegExp(`HTTP ${status}`));
    assert.equal(denied.writes.length, 0);
  }
});

test('read-only planning needs no rule-writer details but creation rechecks the full controls', async (t) => {
  const { verifyVersionPreparation } = await load();
  const f = await fixture(t);
  const complete = f.adapters.api;
  const readOnly = async (method, path) => {
    if (path.includes('/rulesets/')) throw Object.assign(new Error('rule-writer details are unavailable'), { status: 403 });
    return complete(method, path);
  };
  f.adapters.api = readOnly;
  const checked = await f.run('--check');
  assert.equal(checked.status, 'prepared');
  f.bind(checked);
  await assert.rejects(f.run('--create'), /rule-writer details/);
  assert.equal(f.writes.length, 0);
  f.adapters.api = complete;
  await f.run('--create');
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'success';
  f.state.createStatus = 'completed';
  f.adapters.api = readOnly;
  await verifyVersionPreparation(checked.receipt, f.adapters);
});

test('a global-ledger race is rejected without overwriting an allocation or creating a PR', async (t) => {
  const f = await fixture(t);
  const checked = await f.run('--check');
  f.bind(checked);
  const originalLedger = f.state.ledgerSha;
  const newer = f.commitLedger({ schemaVersion: 1, floor: 1000001, reservations: [{
    branch: 'release/0.9.0', sourceSha: f.policySha, baselineTag: 'v0.1.0',
    baselineSha: f.policySha, tag: 'v0.9.0',
    versionName: '0.9.0', versionCode: 1000002, headSha: f.sourceSha
  }] }, originalLedger);
  f.state.ledgerSha = newer;
  await assert.rejects(f.run('--create'), /ledger changed/);
  assert.equal(f.state.ledgerSha, newer);
  assert.equal(f.state.pulls.length, 0);
  assert.equal(f.writes.length, 0);
});

test('failed PR creation retains its reservation and retries never allocate another code', async (t) => {
  const f = await fixture(t);
  const checked = await f.run('--check');
  f.bind(checked);
  f.state.failPull = true;
  await assert.rejects(f.run('--create'), /fixture PR failure/);
  const retained = f.state.ledgerSha;
  assert.notEqual(retained, checked.receipt.ledgerSha);
  assert.equal(JSON.parse(f.git(['show', `${retained}:ledger.json`])).reservations.length, 1);
  const fresh = join(f.directory, 'fresh');
  execFileSync('git', ['clone', '--quiet', '--no-local', f.directory, fresh], { stdio: 'pipe' });
  const cloneGit = branchGit(fresh, process.env);
  cloneGit(['fetch', '--quiet', 'origin', `${retained}:refs/remotes/origin/${VERSION_LEDGER_BRANCH}`]);
  cloneGit(['checkout', '--quiet', '--detach', f.policySha]);
  assert.throws(() => execFileSync('git', ['cat-file', '-e', `${checked.receipt.headSha}^{commit}`],
    { cwd: fresh, stdio: 'pipe' }),
    'the fresh checkout must not acquire an unreferenced failed-attempt version commit');
  f.adapters.git = cloneGit;
  f.state.failPull = false;
  const result = await f.run('--create');
  assert.equal(result.status, 'created-pr');
  assert.equal(f.state.ledgerSha, retained);
  assert.equal(f.writes.filter(call => call.method === 'PATCH').length, 1);
});

test('retained version PRs recover failed responses and full reruns without changing their assignment', async (t) => {
  const { verifyVersionPreparation } = await load();
  for (const response of ['lost', 'invalid']) {
    await t.test(response, async subtest => {
      const f = await fixture(subtest);
      const first = await f.run('--check');
      f.bind(first);
      const write = f.adapters.writer;
      f.adapters.writer = async (method, path, body) => {
        const result = await write(method, path, body);
        if (method === 'POST' && path === `${prefix}/pulls`) {
          if (response === 'lost') throw new Error('fixture persisted PR response lost');
          return { ...result, body: 'fixture invalid PR response' };
        }
        return result;
      };
      await assert.rejects(f.run('--create'),
        response === 'lost' ? /persisted PR response lost/ : /created version PR identity differs/);
      assert.equal(f.state.pulls.length, 1);
      const retainedLedger = f.state.ledgerSha;
      const retainedHead = f.state.pulls[0].head.sha;
      f.state.pulls[0].body += '\n\nOwner note: keep the inspected candidate.\n';
      const retainedProse = f.state.pulls[0].body.replace(/<!-- orcasql-version:[^\r\n]*? -->/, '');
      const failedProducer = { ...f.state.producer, status: 'completed', conclusion: 'failure' };
      const read = f.adapters.api;
      f.adapters.api = (method, path) => path === `${prefix}/actions/runs/91`
        ? Promise.resolve(failedProducer) : read(method, path);
      f.environment.GITHUB_RUN_ID = '92';
      f.state.producer.id = 92;
      delete f.environment.VERSION_PLAN;
      const retry = await f.run('--check');
      f.bind(retry);
      assert.equal((await f.run('--create')).status, 'existing-pr');
      let receipt = pullRequestRoute({
        repository: { full_name: BRANCH_REPOSITORY }, pull_request: f.state.pulls[0]
      }).receipt;
      assert.equal(receipt.runId, 92);
      assert.equal(receipt.runAttempt, 1);
      assert.equal(receipt.tag, 'v0.1.1-rc.1');
      assert.equal(receipt.versionCode, 1000002);
      assert.equal(receipt.headSha, retainedHead);
      assert.equal(f.state.pulls[0].body.replace(/<!-- orcasql-version:[^\r\n]*? -->/, ''), retainedProse);
      f.state.producer.status = 'completed';
      f.state.producer.conclusion = 'success';
      f.state.createStatus = 'completed';
      await verifyVersionPreparation(receipt, f.adapters);
      f.environment.GITHUB_RUN_ATTEMPT = '2';
      f.state.producer.run_attempt = 2;
      f.state.producer.status = 'in_progress';
      f.state.producer.conclusion = null;
      f.state.createStatus = 'in_progress';
      delete f.environment.VERSION_PLAN;
      const rerun = await f.run('--check');
      f.bind(rerun);
      assert.equal((await f.run('--create')).status, 'existing-pr');
      receipt = pullRequestRoute({
        repository: { full_name: BRANCH_REPOSITORY }, pull_request: f.state.pulls[0]
      }).receipt;
      assert.equal(receipt.runId, 92);
      assert.equal(receipt.runAttempt, 2);
      assert.equal(receipt.headSha, retainedHead);
      assert.equal(receipt.versionCode, 1000002);
      assert.equal(f.state.ledgerSha, retainedLedger);
      assert.equal(f.state.pulls.length, 1);
      assert.equal(f.writes.filter(call => call.method === 'PATCH' &&
        call.path.includes('/git/refs/')).length, 1);
      assert.equal(f.state.pulls[0].body.replace(/<!-- orcasql-version:[^\r\n]*? -->/, ''), retainedProse);
      const writes = f.writes.length;
      assert.equal((await f.run('--create')).status, 'existing-pr');
      assert.equal(f.writes.length, writes, 'an unchanged receipt must not be rewritten');
      f.state.producer.status = 'completed';
      f.state.producer.conclusion = 'success';
      f.state.createStatus = 'completed';
      await verifyVersionPreparation(receipt, f.adapters);
    });
  }
});

test('existing version PR full reruns bind the current producer attempt', async (t) => {
  const f = await fixture(t);
  const first = await f.run('--check');
  f.bind(first);
  await f.run('--create');
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'success';
  f.state.createStatus = 'completed';
  f.environment.GITHUB_RUN_ATTEMPT = '2';
  f.state.producer.run_attempt = 2;
  f.state.producer.status = 'in_progress';
  f.state.producer.conclusion = null;
  f.state.createStatus = 'in_progress';
  delete f.environment.VERSION_PLAN;
  const rerun = await f.run('--check');
  f.bind(rerun);
  const writes = f.writes.length;
  const retainedLedger = f.state.ledgerSha;
  const originalBody = f.state.pulls[0].body;
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'failure';
  await assert.rejects(f.run('--create'), /producer/);
  assert.equal(f.writes.length, writes);
  f.state.producer.status = 'in_progress';
  f.state.producer.conclusion = null;
  for (const change of [
    { sourceSha: f.policySha }, { headSha: 'd'.repeat(40) }, { versionCode: 1000003 },
    { versionName: '0.1.2', tag: 'v0.1.2-rc.1' }
  ]) {
    f.state.pulls[0].body = originalBody.replace(/<!-- orcasql-version:[^\r\n]*? -->/,
      `<!-- orcasql-version:${JSON.stringify({ ...first.receipt, ...change })} -->`);
    await assert.rejects(f.run('--create'), /assignment differs/);
    assert.equal(f.writes.length, writes);
  }
  f.state.pulls[0].body = originalBody;
  const read = f.adapters.api;
  let pullReads = 0;
  f.adapters.api = async (method, path) => {
    if (path === `${prefix}/pulls/71` && ++pullReads === 2) {
      f.state.pulls[0].body += '\nOwner changed the review notes during preflight.\n';
    }
    return read(method, path);
  };
  await assert.rejects(f.run('--create'), /changed during receipt recovery/);
  assert.equal(f.writes.length, writes);
  assert.equal(f.state.pulls[0].body, originalBody + '\nOwner changed the review notes during preflight.\n');
  f.adapters.api = read;
  const write = f.adapters.writer;
  f.adapters.writer = async (method, path, body) => {
    const result = await write(method, path, body);
    return method === 'PATCH' && path === `${prefix}/pulls/71`
      ? { ...result, body: 'fixture invalid receipt update response' } : result;
  };
  await assert.rejects(f.run('--create'), /receipt update differs/);
  f.adapters.writer = write;
  const beforeRetry = f.writes.length;
  assert.equal((await f.run('--create')).status, 'existing-pr');
  const receipt = pullRequestRoute({
    repository: { full_name: BRANCH_REPOSITORY }, pull_request: f.state.pulls[0]
  }).receipt;
  assert.equal(receipt.runId, 91);
  assert.equal(receipt.runAttempt, 2);
  assert.equal(receipt.versionCode, 1000002);
  assert.equal(receipt.headSha, first.receipt.headSha);
  assert.equal(f.state.ledgerSha, retainedLedger);
  assert.equal(f.writes.length, beforeRetry);
  assert.equal(f.state.pulls[0].body.replace(/<!-- orcasql-version:[^\r\n]*? -->/, ''),
    originalBody.replace(/<!-- orcasql-version:[^\r\n]*? -->/, '') +
      '\nOwner changed the review notes during preflight.\n');
});

test('merging generated version metadata does not recursively prepare another release', async (t) => {
  const f = await fixture(t);
  const checked = await f.run('--check');
  f.bind(checked);
  await f.run('--create');
  const merged = f.git(['commit-tree', f.git(['rev-parse', `${checked.receipt.headSha}^{tree}`]),
    '-p', f.sourceSha, '-p', checked.receipt.headSha, '-m', 'Merge prepared version']);
  f.state.sourceHead = merged;
  f.event.workflow_run.head_sha = merged;
  f.state.trigger.head_sha = merged;
  delete f.environment.VERSION_PLAN;
  const count = f.writes.length;
  assert.equal((await f.run('--check')).status, 'already-prepared');
  assert.equal(f.writes.length, count);
});

test('trusted PR verification rejects changed metadata, unrelated files, and unsuccessful producer jobs', async (t) => {
  const { verifyVersionPreparation } = await load();
  const f = await fixture(t);
  const checked = await f.run('--check');
  f.bind(checked);
  await f.run('--create');
  f.state.producer.status = 'completed';
  f.state.producer.conclusion = 'success';
  f.state.createStatus = 'completed';
  await verifyVersionPreparation(checked.receipt, f.adapters);
  for (const change of [
    { versionCode: 1000003 }, { headSha: f.sourceSha },
    { sourceSha: f.policySha }, { baselineSha: f.sourceSha },
    { policySha: 'd'.repeat(40) }, { runAttempt: 2 }
  ]) await assert.rejects(verifyVersionPreparation({ ...checked.receipt, ...change }, f.adapters));
  f.state.createStatus = 'skipped';
  await assert.rejects(verifyVersionPreparation(checked.receipt, f.adapters), /producer|job/);
});

test('the version workflow has a narrow trusted topology and cannot acquire signing or publication authority', async () => {
  const { branchWorkflowViolation } = await import('../branches/branch-policy.mjs');
  const content = await readFile(join(repoRoot, '.github', 'workflows', 'version-preparation.yml'), 'utf8');
  assert.equal(branchWorkflowViolation('version-preparation.yml', content), null);
  for (const mutate of [
    w => { w.on = { push: { branches: ['stage'] } }; },
    w => { delete w.jobs.create.needs; },
    w => { w.jobs.create.environment = 'release-signing'; },
    w => { w.jobs.create.steps.push({ run: 'npm run release:appgallery' }); },
    w => { w.concurrency['cancel-in-progress'] = true; },
    w => { w.jobs.prepare.steps[0].with.ref = '${{ github.event.workflow_run.head_sha }}'; }
  ]) {
    const changed = JSON.parse(content);
    mutate(changed);
    assert.notEqual(branchWorkflowViolation('version-preparation.yml', JSON.stringify(changed, null, 2)), null);
  }
});

test('version preparation admission requires the bounded shared queue and rejects lossy replacements', async () => {
  const { branchWorkflowViolation } = await import('../branches/branch-policy.mjs');
  const content = await readFile(join(repoRoot, '.github', 'workflows', 'version-preparation.yml'), 'utf8');
  const queued = JSON.parse(content);
  queued.concurrency.queue = 'max';
  assert.equal(branchWorkflowViolation('version-preparation.yml', JSON.stringify(queued, null, 2)), null);
  assert.deepEqual(JSON.parse(content).concurrency, {
    group: 'release-version-preparation', 'cancel-in-progress': false, queue: 'max'
  });
  for (const queue of [undefined, 'single', 'unbounded']) {
    const changed = structuredClone(queued);
    if (queue === undefined) delete changed.concurrency.queue;
    else changed.concurrency.queue = queue;
    assert.notEqual(branchWorkflowViolation('version-preparation.yml', JSON.stringify(changed, null, 2)), null);
  }
});

test('workflow outputs preserve runner data and the CLI stays disabled before token access', async (t) => {
  const { writeVersionOutputs } = await load();
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-version-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'output');
  await writeFile(output, 'existing=value\n');
  await writeVersionOutputs({ receipt: null }, { GITHUB_OUTPUT: output });
  assert.equal(await readFile(output, 'utf8'), 'existing=value\nplan=\nplan_digest=\nneeded=false\n');
  const event = join(directory, 'event.json');
  await writeFile(event, '{}');
  const result = spawnSync(process.execPath, [join(repoRoot, 'tools', 'release/prepare-release-version.mjs'), '--check'], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GITHUB_EVENT_PATH: event, RELEASE_VERSIONING_ENABLED: 'false' },
    encoding: 'utf8', windowsHide: true
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RELEASE_VERSIONING_ENABLED/);
  assert.equal(result.stdout, '');
});

async function fixture(t, {
  branch = 'stage', message = 'fix(ui): repair focus', approved = true, extraMapping = false,
  manualPreview = false, previewTag = true, manualStable = false
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-version-preparation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (args, input, raw = false) => {
    const value = execFileSync('git', ['--no-pager', ...args], {
      cwd: directory, encoding: 'utf8', input, stdio: 'pipe'
    });
    return raw ? value : value.trim();
  };
  git(['init', '--quiet', '--initial-branch=master']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  await mkdir(join(directory, 'AppScope'));
  await mkdir(join(directory, 'release', 'config'), { recursive: true });
  const app = '{"app":{"vendor":"Orcas","versionName":"0.1.0","versionCode":1000001}}\n';
  const prerequisites = {
    schemaVersion: 1, tagVersionPolicy: {
      approved: true, tagPattern: '^v(?<versionName>[0-9]+\\.[0-9]+\\.[0-9]+)(?:-rc\\.[1-9][0-9]*)?$',
      versionNameMapping: '{"capture":"versionName"}',
      versionCodeMapping: JSON.stringify({ values: extraMapping
        ? { 'v0.1.0': 1000001, 'v8.0.0': 1000009 } : { 'v0.1.0': 1000001 } }),
      maximumVersionCode: 2147483647, preReleasePolicy: 'reject', updateCorePackageVersion: false,
      references: ['synthetic version policy']
    },
    githubRelease: { approved: false }, appGallery: { approved: false }
  };
  if (manualStable) {
    prerequisites.tagVersionPolicy.versionCodeMapping =
      '{"values":{"v0.1.0":1000001,"v0.1.1":1000002}}';
  }
  const policy = { schemaVersion: 1, approved, ledgerBranch: VERSION_LEDGER_BRANCH,
    breakingChange: 'major', nonConventionalCommits: 'patch-with-warning' };
  await writeFile(join(directory, 'AppScope', 'app.json5'), app);
  await writeFile(join(directory, 'release', 'config', 'release-prerequisites.json'), JSON.stringify(prerequisites));
  await writeFile(join(directory, 'release', 'config', 'version-automation.json'), JSON.stringify(policy));
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'chore: baseline']);
  const policySha = git(['rev-parse', 'HEAD']);
  git(['tag', '-a', 'v0.1.0', '-m', 'fixture baseline']);
  if (branch !== 'master') git(['checkout', '--quiet', '-b', branch]);
  await writeFile(join(directory, 'candidate.mjs'), "throw new Error('candidate code must never run');\n");
  git(['add', 'candidate.mjs']);
  git(['commit', '--quiet', '-m', message]);
  if (manualPreview) {
    await writeFile(join(directory, 'AppScope', 'app.json5'),
      '{"app":{"vendor":"Orcas","versionName":"0.1.1","versionCode":1000002}}\n');
    prerequisites.tagVersionPolicy.versionCodeMapping =
      '{"values":{"v0.1.0":1000001,"v0.1.1-rc.1":1000002}}';
    await writeFile(join(directory, 'release', 'config', 'release-prerequisites.json'), JSON.stringify(prerequisites));
    git(['commit', '--quiet', '-am', 'chore(release): prepare manual preview']);
    if (previewTag) git(['tag', '-a', 'v0.1.1-rc.1', '-m', 'manual preview']);
    await writeFile(join(directory, 'candidate.mjs'), '// fix after the manual preview\n');
    git(['commit', '--quiet', '-am', message]);
  }
  const sourceSha = git(['rev-parse', 'HEAD']);
  if (branch === 'master') {
    // The trusted controller can be newer than the triggering source without selecting a newer source.
    git(['update-ref', 'refs/heads/master', sourceSha]);
  }
  git(['checkout', '--quiet', '--detach', policySha]);
  const environment = {
    RELEASE_VERSIONING_ENABLED: 'true', BRANCH_PROMOTION_ENABLED: 'true',
    GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REPOSITORY: BRANCH_REPOSITORY,
    GITHUB_REF: 'refs/heads/master', GITHUB_SHA: policySha, GITHUB_WORKFLOW_SHA: policySha,
    GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/${VERSION_WORKFLOW}@refs/heads/master`,
    GITHUB_RUN_ID: '91', GITHUB_RUN_ATTEMPT: '1'
  };
  const repository = { full_name: BRANCH_REPOSITORY, private: false, default_branch: 'master',
    permissions: { push: true } };
  const trigger = { id: 77, run_attempt: 1, event: 'push', path: '.github/workflows/sql-editor-checks.yml',
    name: 'SQL editor checks', status: 'completed', conclusion: 'success', head_sha: sourceSha, head_branch: branch,
    repository, head_repository: { full_name: BRANCH_REPOSITORY } };
  const event = { repository, workflow_run: structuredClone(trigger) };
  const state = {
    repository: structuredClone(repository),
    writerRepository: structuredClone(repository),
    sourceHead: sourceSha, sourceBranch: branch, protected: true, bypass: [], actionsPr: true,
    trigger, producer: { id: 91, run_attempt: 1, event: 'workflow_run', path: VERSION_WORKFLOW,
      head_sha: policySha, head_branch: 'master', status: 'in_progress', conclusion: null,
      repository, head_repository: { full_name: BRANCH_REPOSITORY } },
    createStatus: 'in_progress', pulls: [], heads: new Map(), receipt: null, failPull: false
  };
  const writes = [];
  const commitLedger = (ledger, parent) => {
    const blob = git(['hash-object', '-w', '--stdin'], `${JSON.stringify(ledger, null, 2)}\n`);
    const tree = git(['mktree'], `100644 blob ${blob}\tledger.json\n`);
    return git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Reserve release version']);
  };
  state.ledgerSha = commitLedger({
    schemaVersion: 1, floor: manualPreview || manualStable ? 1000002 : 1000001, reservations: []
  });
  git(['update-ref', `refs/remotes/origin/${VERSION_LEDGER_BRANCH}`, state.ledgerSha]);
  const reference = (ref, sha) => ({ ref: `refs/heads/${ref}`, object: { type: 'commit', sha } });
  const api = async (method, path) => {
    assert.equal(method, 'GET', 'the preflight adapter must remain read-only');
    if (path === prefix) return state.repository;
    if (path === `${prefix}/actions/permissions/workflow`) return { can_approve_pull_request_reviews: state.actionsPr };
    if (path === `${prefix}/actions/runs/77`) return state.trigger;
    if (path === `${prefix}/actions/runs/${state.producer.id}`) return state.producer;
    if (path === `${prefix}/actions/runs/${state.producer.id}/attempts/${state.producer.run_attempt}/jobs?per_page=100`) return { total_count: 2, jobs: [
      { name: VERSION_PREPARE_JOB, status: 'completed', conclusion: 'success', run_id: state.producer.id,
        run_attempt: state.producer.run_attempt, head_sha: policySha },
      { name: state.receipt ? versionPreparationJob(state.receipt) : VERSION_CREATE_JOB,
        status: state.createStatus, conclusion: state.createStatus === 'completed' ? 'success' : null,
        run_id: state.producer.id, run_attempt: state.producer.run_attempt, head_sha: policySha }
    ] };
    if (path.startsWith(`${prefix}/branches/`)) {
      const name = decodeURIComponent(path.slice(`${prefix}/branches/`.length));
      return { name, protected: state.protected, commit: { sha: name === VERSION_LEDGER_BRANCH ? state.ledgerSha :
        name === state.sourceBranch ? state.sourceHead : policySha } };
    }
    if (path.startsWith(`${prefix}/rules/branches/`)) {
      const ledger = path.endsWith(VERSION_LEDGER_BRANCH);
      return [
        { type: 'non_fast_forward', ruleset_id: 1 }, { type: 'deletion', ruleset_id: 1 },
        ...ledger ? [] : [{ type: 'pull_request', ruleset_id: 1 },
          { type: 'required_status_checks', ruleset_id: 1, parameters: {
            strict_required_status_checks_policy: true, required_status_checks: [{ context: BRANCH_CHECK }]
          } }]
      ];
    }
    if (path === `${prefix}/rulesets/1`) return { id: 1, enforcement: 'active', bypass_actors: state.bypass };
    if (path === `${prefix}/git/ref/heads/${VERSION_LEDGER_BRANCH}`) return reference(VERSION_LEDGER_BRANCH, state.ledgerSha);
    if (path.startsWith(`${prefix}/git/ref/heads/version/`)) {
      const name = path.slice(`${prefix}/git/ref/heads/`.length);
      if (!state.heads.has(name)) throw Object.assign(new Error('not found'), { status: 404 });
      return reference(name, state.heads.get(name));
    }
    if (path.startsWith(`${prefix}/pulls?`)) {
      const query = new URL(`https://fixture.invalid/${path}`).searchParams;
      return structuredClone(state.pulls.filter(pr =>
        query.get('head') === `ShawnXxy:${pr.head.ref}` && query.get('base') === pr.base.ref));
    }
    if (path.startsWith(`${prefix}/pulls/`)) {
      const pr = state.pulls.find(item => String(item.number) === path.slice(`${prefix}/pulls/`.length));
      if (!pr) throw Object.assign(new Error('not found'), { status: 404 });
      return structuredClone(pr);
    }
    throw new Error(`unexpected fixture read ${path}`);
  };
  const writer = async (method, path, body) => {
    if (method === 'GET' && path === prefix) return state.writerRepository;
    if (method === 'GET') return api(method, path);
    writes.push({ method, path, body: structuredClone(body) });
    if (method === 'POST' && path === `${prefix}/git/blobs`) {
      assert.equal(body.encoding, 'base64');
      return { sha: git(['hash-object', '-w', '--stdin'], Buffer.from(body.content, 'base64')) };
    }
    if (method === 'POST' && path === `${prefix}/git/trees`) {
      return { sha: git(['mktree', '-z'], body.tree.map(entry =>
        `${entry.mode === '040000' ? '040000' : entry.mode} ${entry.type} ${entry.sha}\t${entry.path}\0`).join('')) };
    }
    if (method === 'POST' && path === `${prefix}/git/commits`) {
      const person = identity => `${identity.name} <${identity.email}> ${Date.parse(identity.date) / 1000} +0000`;
      const raw = `tree ${body.tree}\n` + body.parents.map(sha => `parent ${sha}\n`).join('') +
        `author ${person(body.author)}\ncommitter ${person(body.committer)}\n\n${body.message}`;
      return { sha: git(['hash-object', '-t', 'commit', '-w', '--stdin'], raw),
        tree: { sha: body.tree }, parents: body.parents.map(sha => ({ sha })) };
    }
    if (method === 'PATCH' && path === `${prefix}/git/refs/heads/${VERSION_LEDGER_BRANCH}`) {
      assert.equal(body.force, false);
      git(['merge-base', '--is-ancestor', state.ledgerSha, body.sha]);
      state.ledgerSha = body.sha;
      git(['update-ref', `refs/remotes/origin/${VERSION_LEDGER_BRANCH}`, body.sha]);
      return reference(VERSION_LEDGER_BRANCH, body.sha);
    }
    if (method === 'POST' && path === `${prefix}/git/refs`) {
      const name = body.ref.slice('refs/heads/'.length);
      assert.equal(state.heads.has(name), false, 'frozen preparation branches must never be overwritten');
      state.heads.set(name, body.sha);
      return reference(name, body.sha);
    }
    if (method === 'POST' && path === `${prefix}/pulls`) {
      if (state.failPull) throw new Error('fixture PR failure');
      const number = 71 + state.pulls.length;
      const pr = { ...body, number, html_url: `https://github.com/${BRANCH_REPOSITORY}/pull/${number}`,
        state: 'open', merged_at: null, auto_merge: null,
        head: { ref: body.head, sha: state.heads.get(body.head), repo: { full_name: BRANCH_REPOSITORY } },
        base: { ref: body.base, sha: state.sourceHead, repo: { full_name: BRANCH_REPOSITORY } } };
      state.pulls.push(pr);
      return pr;
    }
    if (method === 'PATCH' && path.startsWith(`${prefix}/pulls/`)) {
      assert.deepEqual(Object.keys(body), ['body'], 'recovery may update only the retained receipt body');
      const pr = state.pulls.find(item => String(item.number) === path.slice(`${prefix}/pulls/`.length));
      if (!pr) throw Object.assign(new Error('not found'), { status: 404 });
      pr.body = body.body;
      return structuredClone(pr);
    }
    throw new Error(`unexpected fixture write ${method} ${path}`);
  };
  const adapters = { api, writer, git };
  return {
    directory, git, sourceSha, policySha, environment, event, state, writes, adapters, commitLedger,
    bind(result) { state.receipt = result.receipt; if (result.receipt) environment.VERSION_PLAN = JSON.stringify(result.receipt); },
    select(selectedBranch, sha, runId) {
      state.sourceBranch = selectedBranch;
      state.sourceHead = sha;
      for (const run of [event.workflow_run, state.trigger]) { run.head_branch = selectedBranch; run.head_sha = sha; }
      environment.GITHUB_RUN_ID = String(runId);
      state.producer.id = runId;
      delete environment.VERSION_PLAN;
    },
    async run(mode) { return (await load()).prepareReleaseVersion(event, environment, mode, adapters); }
  };
}
