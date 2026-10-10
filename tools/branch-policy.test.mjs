import assert from 'node:assert/strict';
import nativeChildProcess, { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BRANCH_REPOSITORY, PROMOTION_WORKFLOW, PROMOTION_PREPARATION_JOB, PROMOTION_VALIDATION_JOB,
  branchGit, branchGithub, branchWorkflowViolation, promotionPlan, pullRequestRoute,
  promotionBranch, promotionDigest, promotionReceipt, promotionValidationJob,
  pushRoute, readBranchEvent, validatePromotionRun, verifyPromotionTree
} from './branch-policy.mjs';
import { checkBranchPolicy } from './check-branch-policy.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = 'a'.repeat(40);
const base = 'b'.repeat(40);
const head = 'f'.repeat(40);

test('planning binds stable versions and full immutable SHAs to the two lanes', () => {
  assert.deepEqual(promotionPlan(inputs()), {
    channel: 'stage', version: '1.2.0', sourceSha: source, sourceBranch: 'master',
    targetBranch: 'stage', headBranch: `promote/stage/1.2.0/${source}`
  });
  assert.equal(promotionPlan(inputs('release')).targetBranch, 'release/1.2.0');
  for (const value of [
    null, {}, { ...inputs(), channel: 'production' }, { ...inputs(), extra: true },
    { ...inputs(), source_sha: 'HEAD' }, { ...inputs(), source_sha: source.toUpperCase() },
    ...['v1.2.0', '01.2.0', '1.2.0-rc.1', '1.2.0+build', '1.2.0;echo bad', '1.2.0/other']
      .map((version) => ({ ...inputs(), version }))
  ]) assert.throws(() => promotionPlan(value), /Promotion requires/);
});

test('validated plan fingerprints are canonical and bind every field and preparation identity', () => {
  const original = receipt();
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  assert.deepEqual(promotionReceipt(reordered), original);
  assert.equal(promotionDigest(reordered), promotionDigest(original));
  assert.match(promotionDigest(original), /^[0-9a-f]{64}$/);
  for (const change of [
    { channel: 'release' }, { version: '9.9.9' }, { sourceSha: 'c'.repeat(40) },
    { baseSha: 'd'.repeat(40) }, { headSha: 'e'.repeat(40) }, { runId: 92 }, { runAttempt: 2 }
  ]) {
    const changed = { ...original, ...change };
    assert.notEqual(promotionDigest(changed), promotionDigest(original));
  }
  assert.notEqual(promotionBranch({ ...original, runAttempt: 2 }), promotionBranch(original));
  assert.notEqual(promotionBranch({ ...original, runId: 92 }), promotionBranch(original));
  for (const change of [
    { schemaVersion: 1 }, { runAttempt: 0 }, { runAttempt: 1.1 }, { runId: Number.MAX_SAFE_INTEGER + 1 },
    { headSha: 'HEAD' }, { baseSha: base.toUpperCase() }, { extra: true },
    { baseSha: [base] }, { headSha: [head] }, { sourceSha: [source] }
  ]) assert.throws(() => promotionReceipt({ ...original, ...change }), /validated plan/);
});

test('development uses master and accommodates app-generated and fork feature branches', () => {
  for (const name of ['feat/editor', 'fix/recovery', 'docs/branches', 'shawnxxy-release-branch-design']) {
    assert.equal(pullRequestRoute(prEvent('master', name)).kind, 'development');
  }
  const fork = prEvent('master', 'feat/editor');
  fork.pull_request.head.repo.full_name = 'fixture/fork';
  assert.equal(pullRequestRoute(fork).kind, 'development');
  for (const name of ['master', 'stage', 'test', 'release/1.2.0', `promote/stage/1.2.0/${source}`]) {
    assert.throws(() => pullRequestRoute(prEvent('master', name)));
  }
  for (const name of ['../branch', 'fix//name', 'fix/.hidden', 'fix/name.lock', 'fix/name.', 'fix/name/']) {
    assert.throws(() => pullRequestRoute(prEvent('master', name)), /identity/);
  }
});

test('frozen branches admit scoped fixes but reject direct features, forks, and wrong versions', () => {
  assert.equal(pullRequestRoute(prEvent('stage', 'fix/stage/editor')).kind, 'stage-fix');
  assert.equal(pullRequestRoute(prEvent('release/1.2.0', 'fix/release/1.2.0/version')).kind, 'release-fix');
  for (const [target, head] of [
    ['stage', 'feat/editor'], ['stage', 'master'], ['release/1.2.0', 'stage'],
    ['release/1.2.0', 'fix/release/1.3.0/editor'], ['test', 'feat/editor'],
    ['release/invalid', 'fix/release/invalid/editor']
  ]) assert.throws(() => pullRequestRoute(prEvent(target, head)));
  const fork = prEvent('stage', 'fix/stage/editor');
  fork.pull_request.head.repo.full_name = 'fixture/fork';
  assert.throws(() => pullRequestRoute(fork), /same-repository/);
  const invalid = prEvent('master', 'feat/editor');
  invalid.pull_request.base.repo.full_name = 'fixture/other';
  assert.throws(() => pullRequestRoute(invalid), /identity/);
});

test('promotion receipt, head, lane, version, repository and target SHA cannot drift', () => {
  for (const channel of ['stage', 'release']) {
    const event = promotionEvent(channel);
    assert.equal(pullRequestRoute(event).kind, 'promotion');
    for (const mutate of [
      (e) => { e.pull_request.head.sha = 'c'.repeat(40); },
      (e) => { e.pull_request.base.sha = 'c'.repeat(40); },
      (e) => { e.pull_request.base.ref = 'release/1.3.0'; },
      (e) => { e.pull_request.body = ''; },
      (e) => { e.pull_request.body += `\n${e.pull_request.body}`; },
      (e) => { e.pull_request.body = receiptBody({ ...receipt(channel), runId: 0 }); },
      (e) => { e.pull_request.body = receiptBody({ ...receipt(channel), extra: true }); },
      (e) => { e.pull_request.body = receiptBody({ ...receipt(channel), schemaVersion: 1 }); },
      (e) => { e.pull_request.body = receiptBody({ ...receipt(channel), headSha: source }); },
      (e) => { e.pull_request.head.ref = promotionBranch({ ...receipt(channel), runId: 92 }); },
      (e) => { e.pull_request.head.ref = promotionBranch({ ...receipt(channel), runAttempt: 2 }); },
      (e) => { e.pull_request.body = e.pull_request.body.replace('"schemaVersion":2', '"schemaVersion":2,"schemaVersion":2'); }
    ]) {
      const changed = structuredClone(event);
      mutate(changed);
      assert.throws(() => pullRequestRoute(changed));
    }
  }
});

test('lifecycle pushes are validated without claiming to prevent direct pushes', () => {
  for (const branch of ['master', 'stage', 'release/1.2.0']) {
    const event = { repository: { full_name: BRANCH_REPOSITORY }, ref: `refs/heads/${branch}`, after: source };
    assert.equal(pushRoute(event).branch, branch);
    assert.throws(() => pushRoute({ ...event, deleted: true }));
  }
  for (const ref of ['refs/tags/v1.2.0', 'refs/heads/test', 'refs/heads/release/invalid']) {
    assert.throws(() => pushRoute({ repository: { full_name: BRANCH_REPOSITORY }, ref, after: source }));
  }
});

test('candidate proof requires the exact manual workflow and one passing, executed validation job', async () => {
  const plan = promotionPlan(inputs());
  const run = runRecord();
  const jobs = proofJobs();
  const api = async (_, path) => path.includes('/jobs?') ? jobs : run;
  await validatePromotionRun(api, plan, receipt(), true);
  for (const change of [
    { head_sha: base }, { path: 'other.yml' }, { event: 'pull_request' },
    { head_branch: 'stage' }, { id: 92 }, { run_attempt: 2 }, { status: 'in_progress' }, { conclusion: 'failure' },
    { head_repository: { full_name: 'fixture/fork' } }
  ]) {
    await assert.rejects(validatePromotionRun(async (_, path) =>
      path.includes('/jobs?') ? jobs : { ...run, ...change }, plan, receipt(), true));
  }
  for (const changed of [
    { jobs: [preparationJob(), validationJob()] }, { total_count: 0, jobs: [] },
    { total_count: 3, jobs: [preparationJob(), validationJob(), validationJob()] },
    { total_count: 101, jobs: [preparationJob(), validationJob()] },
    { total_count: 2, jobs: [preparationJob(), { ...validationJob(), conclusion: 'skipped' }] },
    { total_count: 2, jobs: [preparationJob(), { ...validationJob(), head_sha: base }] },
    { total_count: 2, jobs: [preparationJob(), { ...validationJob(), run_attempt: 2 }] },
    { total_count: 2, jobs: [preparationJob(), { ...validationJob(), run_id: 92 }] },
    { total_count: 2, jobs: [preparationJob(), { ...validationJob(), name: PROMOTION_VALIDATION_JOB }] },
    { total_count: 1, jobs: [validationJob()] },
    { total_count: 2, jobs: [{ ...preparationJob(), conclusion: 'skipped' }, validationJob()] },
    { total_count: 2, jobs: [null, { name: 7 }] }
  ]) await assert.rejects(validatePromotionRun(async (_, path) => path.includes('/jobs?') ? changed : {
    ...run, status: 'in_progress', conclusion: null
  }, plan, receipt()));
});

test('PR checking is lazy for ordinary development and verifies promotion history and execution', async () => {
  const environment = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: BRANCH_REPOSITORY };
  assert.equal((await checkBranchPolicy(prEvent('master', 'feat/editor'), environment, () => {
    assert.fail('development checks must not construct a network adapter');
  })).kind, 'development');
  const result = await checkBranchPolicy(promotionEvent(), environment, {
    git: fixtureGit(), api: async (_, path) => path.includes('/jobs?') ? proofJobs() : runRecord()
  });
  assert.equal(result.sourceSha, source);
  await assert.rejects(checkBranchPolicy(prEvent('master', 'feat/editor'),
    { ...environment, GITHUB_EVENT_NAME: 'workflow_dispatch' }), /only/);
  await assert.rejects(checkBranchPolicy(prEvent('master', 'feat/editor'),
    { ...environment, GITHUB_REPOSITORY: 'fixture/fork' }), /configured repository/);
  assert.equal((await checkBranchPolicy({
    repository: { full_name: BRANCH_REPOSITORY }, ref: 'refs/heads/master', after: source
  }, { ...environment, GITHUB_EVENT_NAME: 'push' })).kind, 'push');
});

test('a successful source run cannot certify a consistently substituted version and target base', async () => {
  for (const change of [
    { version: '9.9.9' }, { baseSha: 'e'.repeat(40) },
    { version: '9.9.9', baseSha: 'e'.repeat(40) }, { headSha: 'e'.repeat(40) },
    { channel: 'release' }
  ]) {
    const substituted = { ...receipt(), ...change };
    const plan = promotionPlan({ channel: substituted.channel, version: substituted.version,
      source_sha: substituted.sourceSha });
    const event = promotionEvent();
    event.pull_request.head.ref = promotionBranch(substituted);
    event.pull_request.head.sha = substituted.headSha;
    event.pull_request.base.ref = plan.targetBranch;
    event.pull_request.base.sha = substituted.baseSha;
    event.pull_request.body = receiptBody(substituted);
    assert.equal(pullRequestRoute(event).kind, 'promotion');
    await assert.rejects(checkBranchPolicy(event, {
      GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: BRANCH_REPOSITORY
    }, {
      git: () => assert.fail('substituted plans must fail producer proof before Git checks'),
      api: async (_, path) => path.includes('/jobs?') ? proofJobs() :
        { ...runRecord(), head_branch: plan.sourceBranch }
    }), /validated plan/i);
  }
});

test('producer reruns cannot mix a successful job from a different attempt or changing run state', async () => {
  const plan = promotionPlan(inputs());
  for (const change of [
    { runAttempt: 2 }, { runId: 92 }
  ]) {
    const changed = { ...receipt(), ...change };
    await assert.rejects(validatePromotionRun(async (_, path) => path.includes('/jobs?')
      ? proofJobs() : { ...runRecord(), id: changed.runId, run_attempt: changed.runAttempt },
    plan, changed, true), /validated plan/);
  }
  let reads = 0;
  await assert.rejects(validatePromotionRun(async (_, path) => path.includes('/jobs?') ? proofJobs() :
    ++reads === 1 ? runRecord() : { ...runRecord(), run_attempt: 2 },
  plan, receipt(), true), /run changed/);
  await assert.rejects(validatePromotionRun(() => assert.fail('mismatched source plan must not query GitHub'),
    promotionPlan({ ...inputs(), version: '9.9.9' }), receipt(), true), /validated plan/);
});

test('PR verification rejects a digest-bound head whose identity or content differs from the candidate', async () => {
  for (const kind of ['identity', 'tree', 'ancestry', 'timestamps']) {
    const original = fixtureGit();
    const git = (args) => {
      if (kind === 'identity' && args[0] === 'hash-object') return 'e'.repeat(40);
      if (kind === 'tree' && args[1] === `${head}^{tree}`) return 'e'.repeat(40);
      if (kind === 'ancestry' && args[0] === 'merge-base' && args[2] === base) {
        throw new Error('target base is not in the promotion head');
      }
      if (kind === 'timestamps' && args[0] === 'show') return 'malformed timestamp';
      return original(args);
    };
    await assert.rejects(checkBranchPolicy(promotionEvent(), {
      GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: BRANCH_REPOSITORY
    }, { git, api: async (_, path) => path.includes('/jobs?') ? proofJobs() : runRecord() }));
  }
});

test('real Git merge-tree rejects missing backports, conflicts, empty promotions and detached ancestry', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-branch-tree-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (args) => execFileSync('git', ['--no-pager', ...args], { cwd: directory, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(['init', '--quiet']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  await writeFile(join(directory, 'fixture.txt'), 'base\n');
  git(['add', 'fixture.txt']);
  git(['commit', '--quiet', '-m', 'baseline']);
  const baseline = git(['rev-parse', 'HEAD']);
  await writeFile(join(directory, 'fixture.txt'), 'candidate\n');
  git(['commit', '--quiet', '-am', 'candidate']);
  const candidate = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/master', candidate]);
  const plan = promotionPlan({ ...inputs(), source_sha: candidate });
  const checkedGit = branchGit(directory, process.env);
  verifyPromotionTree(checkedGit, plan, baseline);
  assert.throws(() => verifyPromotionTree(checkedGit, plan, candidate), /no content changes/);
  git(['checkout', '--quiet', '--detach', baseline]);
  await writeFile(join(directory, 'target-only.txt'), 'fix\n');
  git(['add', 'target-only.txt']);
  git(['commit', '--quiet', '-m', 'target-only fix']);
  assert.throws(() => verifyPromotionTree(checkedGit, plan, git(['rev-parse', 'HEAD'])), /backport/);
  await writeFile(join(directory, 'fixture.txt'), 'conflicting fix\n');
  git(['commit', '--quiet', '-am', 'conflict']);
  assert.throws(() => verifyPromotionTree(checkedGit, plan, git(['rev-parse', 'HEAD'])), /Git candidate verification/);
  git(['update-ref', 'refs/remotes/origin/master', baseline]);
  assert.throws(() => verifyPromotionTree(checkedGit, plan, baseline), /Git candidate verification/);
});

test('GitHub transport is bounded, host-fixed, token-isolated, and redacts failure diagnostics', async () => {
  const original = nativeChildProcess.execFileSync;
  const calls = [];
  try {
    nativeChildProcess.execFileSync = (file, args, options) => {
      calls.push({ file, args, options });
      return '{"ok":true}';
    };
    syncBuiltinESMExports();
    const environment = { ...process.env, GH_TOKEN: 'synthetic-only', PROMOTION_PREFLIGHT_TOKEN: 'other-synthetic',
      NODE_OPTIONS: 'unsafe-preload', GIT_CONFIG_COUNT: '1' };
    const api = branchGithub(environment);
    assert.deepEqual(await api('GET', `repos/${BRANCH_REPOSITORY}/branches/master`), { ok: true });
    assert.deepEqual(await api('GET', `repos/${BRANCH_REPOSITORY}`), { ok: true });
    await api('POST', `repos/${BRANCH_REPOSITORY}/git/refs`, { sha: source });
    assert(calls[0].args.includes('github.com'));
    assert.equal(calls[0].options.env.GH_TOKEN, 'synthetic-only');
    for (const key of ['PROMOTION_PREFLIGHT_TOKEN', 'NODE_OPTIONS', 'GIT_CONFIG_COUNT']) {
      assert.equal(calls[0].options.env[key], undefined);
    }
    assert.equal(calls[2].options.input, JSON.stringify({ sha: source }));
    await assert.rejects(api('GET', 'repos/fixture/other/branches/master'), /only accesses/);
    nativeChildProcess.execFileSync = () => {
      const error = new Error('synthetic-only must not escape');
      error.stderr = 'synthetic-only (HTTP 403)';
      throw error;
    };
    syncBuiltinESMExports();
    await assert.rejects(api('GET', `repos/${BRANCH_REPOSITORY}/branches/master`), (error) => {
      assert.equal(error.status, 403);
      assert.doesNotMatch(error.message, /synthetic-only/);
      return true;
    });
    nativeChildProcess.execFileSync = () => '{"duplicate":1,"duplicate":2}';
    syncBuiltinESMExports();
    await assert.rejects(api('GET', `repos/${BRANCH_REPOSITORY}/branches/master`), /GitHub GET failed/);
    assert.throws(() => branchGithub({}), /required/);
  } finally {
    nativeChildProcess.execFileSync = original;
    syncBuiltinESMExports();
  }
});

test('workflow admission preserves always-running PR checks and the guarded manual topology', async () => {
  for (const name of ['branch-policy.yml', 'branch-promotion.yml']) {
    const content = await readFile(join(root, '.github', 'workflows', name), 'utf8');
    assert.equal(branchWorkflowViolation(name, content), null);
    assert.equal(branchWorkflowViolation(name, content.replace(/\r\n?/g, '\n').replaceAll('\n', '\r\n')), null);
    const original = JSON.parse(content);
    for (const mutate of [
      (w) => { w.permissions.contents = 'write'; },
      (w) => { w.on.push = { tags: ['*'] }; },
      (w) => { Object.values(w.jobs)[0].steps[0].with['persist-credentials'] = true; },
      (w) => { Object.values(w.jobs)[0].steps[2]['continue-on-error'] = true; },
      (w) => { Object.values(w.jobs)[0].steps[2].if = 'false'; },
      (w) => { Object.values(w.jobs)[0].environment = 'release-signing'; },
      (w) => { Object.values(w.jobs)[0].steps.push({ run: 'gh pr merge --auto' }); }
    ]) {
      const changed = structuredClone(original);
      mutate(changed);
      assert.notEqual(branchWorkflowViolation(name, JSON.stringify(changed, null, 2)), null);
    }
    assert.notEqual(branchWorkflowViolation(name, content.replace('"name":', '"name": "duplicate", "name":')), null);
    assert.notEqual(branchWorkflowViolation(name, JSON.stringify(original)), null);
    if (name === 'branch-promotion.yml') {
      for (const mutate of [
        (w) => { w.jobs.validate.name = PROMOTION_VALIDATION_JOB; },
        (w) => { w.jobs.prepare.outputs.plan_digest = 'not-validated'; },
        (w) => { w.jobs.validate.needs = []; },
        (w) => { delete w.jobs.validate.steps[2].env.PROMOTION_PLAN; },
        (w) => { delete w.jobs.create.steps[2].env.PROMOTION_PLAN; },
        (w) => { w.jobs.create.needs = ['prepare']; }
      ]) {
        const changed = structuredClone(original);
        mutate(changed);
        assert.notEqual(branchWorkflowViolation(name, JSON.stringify(changed, null, 2)), null);
      }
    }
  }
  assert.notEqual(branchWorkflowViolation('other.yml', '{}'), null);
  assert.notEqual(branchWorkflowViolation('branch-policy.yml', 'on: pull_request'), null);
});

test('event readers and CLI accept real workflow input but fail closed on invalid invocations', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-branch-event-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'input'));
  const path = join(directory, 'input', 'event.json');
  await writeFile(path, JSON.stringify(prEvent('master', 'feat/editor')));
  assert.equal((await readBranchEvent({ GITHUB_EVENT_PATH: path })).pull_request.base.ref, 'master');
  await assert.rejects(readBranchEvent({ GITHUB_EVENT_PATH: 'relative.json' }), /absolute/);
  const environment = { ...process.env, GITHUB_EVENT_PATH: path, GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REPOSITORY: BRANCH_REPOSITORY };
  const cli = join(root, 'tools', 'check-branch-policy.mjs');
  const good = spawnSync(process.execPath, [cli], { env: environment, encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /passed: development/);
  const bad = spawnSync(process.execPath, [cli, '--unexpected'], { env: environment, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  await writeFile(path, '{"duplicate":1,"duplicate":2}');
  await assert.rejects(readBranchEvent({ GITHUB_EVENT_PATH: path }), /duplicate JSON field/);
});

function inputs(channel = 'stage') { return { channel, version: '1.2.0', source_sha: source }; }
function prEvent(target, head) {
  return { repository: { full_name: BRANCH_REPOSITORY }, pull_request: {
    base: { ref: target, sha: base, repo: { full_name: BRANCH_REPOSITORY } },
    head: { ref: head, sha: source, repo: { full_name: BRANCH_REPOSITORY } }, body: ''
  } };
}
function receipt(channel = 'stage') {
  return { schemaVersion: 2, channel, version: '1.2.0', sourceSha: source, baseSha: base,
    headSha: head, runId: 91, runAttempt: 1 };
}
function receiptBody(value) { return `<!-- orcasql-promotion:${JSON.stringify(value)} -->`; }
function promotionEvent(channel = 'stage') {
  const plan = promotionPlan(inputs(channel));
  const event = prEvent(plan.targetBranch, promotionBranch(receipt(channel)));
  event.pull_request.head.sha = head;
  event.pull_request.body = receiptBody(receipt(channel));
  return event;
}
function runRecord() {
  return { id: 91, run_attempt: 1, path: PROMOTION_WORKFLOW, event: 'workflow_dispatch', head_branch: 'master',
    head_sha: source, repository: { full_name: BRANCH_REPOSITORY },
    head_repository: { full_name: BRANCH_REPOSITORY }, status: 'completed', conclusion: 'success' };
}
function validationJob() {
  return { name: promotionValidationJob(receipt()), run_id: 91, run_attempt: 1,
    head_sha: source, status: 'completed', conclusion: 'success' };
}
function preparationJob() { return { ...validationJob(), name: PROMOTION_PREPARATION_JOB }; }
function proofJobs() { return { total_count: 2, jobs: [preparationJob(), validationJob()] }; }
function fixtureGit() {
  return (args) => {
    if (args[0] === 'merge-base') return '';
    if (args[0] === 'hash-object') return head;
    if (args[0] === 'show') return '1700000000';
    if (args[0] === 'merge-tree' || [source, head].some((sha) => args[1] === `${sha}^{tree}`)) {
      return 'c'.repeat(40);
    }
    return 'd'.repeat(40);
  };
}
