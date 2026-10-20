import assert from 'node:assert/strict';
import nativeChildProcess, { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BRANCH_REPOSITORY, PROMOTION_WORKFLOW, PROMOTION_PREPARATION_JOB, PROMOTION_VALIDATION_JOB,
  branchGit, branchGithub, branchWorkflowViolation, promotionPlan, pullRequestRoute,
  promotionBranch, promotionDigest, promotionReceipt, promotionValidationJob,
  preparePromotionHead, pushRoute, readBranchEvent, validatePromotionRun, verifyPromotionTree
} from './branch-policy.mjs';
import { checkBranchPolicy } from './check-branch-policy.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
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

test('workflow tampering cannot let a candidate certify its own forbidden route', async (t) => {
  for (const attack of ['package', 'checker', 'workflow']) {
    const fixture = await policyCheckoutFixture(t);
    const marker = "import { writeFileSync } from 'node:fs';\n" +
      "writeFileSync('candidate-executed.txt', 'candidate code ran');\n";
    const packageDocument = JSON.parse(await readFile(join(fixture.candidate, 'package.json'), 'utf8'));
    packageDocument.scripts['test:branch-workflow'] = 'node candidate-policy.mjs';
    if (attack === 'package') {
      packageDocument.scripts['check:branch-policy'] = 'node candidate-policy.mjs';
    }
    await writeFile(join(fixture.candidate, 'candidate-policy.mjs'), marker);
    await writeFile(join(fixture.candidate, 'package.json'), JSON.stringify(packageDocument));
    if (attack === 'checker') {
      await writeFile(join(fixture.candidate, 'tools', 'branches/check-branch-policy.mjs'), marker);
      await writeFile(join(fixture.candidate, 'tools', 'branches/branch-policy.mjs'), marker);
    }
    if (attack === 'workflow') {
      const workflow = JSON.parse(fixture.workflow);
      workflow.jobs.verify.steps = [{ run: 'node candidate-policy.mjs' }];
      await writeFile(join(fixture.candidate, '.github', 'workflows', 'branch-policy.yml'),
        JSON.stringify(workflow));
    }
    const event = prEvent('stage', 'feat/unapproved-candidate');
    assert.throws(() => pullRequestRoute(event), /Stage\/release PRs require/);
    const result = await runPolicyWorkflow(fixture, event);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1,
      `${attack} edits let a disallowed candidate self-report success:\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /Stage\/release PRs require/);
    await assert.rejects(readFile(join(fixture.candidate, 'candidate-executed.txt')), { code: 'ENOENT' });
    assert.equal(fixture.git(['rev-parse', 'HEAD']), fixture.trustedSha);
  }
});

test('trusted workflow admits development without executing candidate tools, tests or dependencies', async (t) => {
  const fixture = await policyCheckoutFixture(t);
  const marker = "import { writeFileSync } from 'node:fs';\n" +
    "writeFileSync('candidate-executed.txt', 'candidate code ran');\n";
  for (const name of ['branches/check-branch-policy.mjs', 'branches/branch-policy.mjs', 'branches/branch-policy.test.mjs']) {
    await writeFile(join(fixture.candidate, 'tools', name), marker);
  }
  await writeFile(join(fixture.candidate, 'candidate-policy.mjs'), marker);
  await writeFile(join(fixture.candidate, 'package.json'), JSON.stringify({
    scripts: { 'check:branch-policy': 'node candidate-policy.mjs',
      'test:branch-workflow': 'node candidate-policy.mjs', preinstall: 'node candidate-policy.mjs' }
  }));
  const alteredWorkflow = JSON.parse(fixture.workflow);
  alteredWorkflow.jobs.verify.steps = [{ run: 'node candidate-policy.mjs' }];
  await writeFile(join(fixture.candidate, '.github', 'workflows', 'branch-policy.yml'),
    JSON.stringify(alteredWorkflow));
  const result = await runPolicyWorkflow(fixture, prEvent('master', 'feat/editor'));
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /passed: development/);
  await assert.rejects(readFile(join(fixture.candidate, 'candidate-executed.txt')), { code: 'ENOENT' });
  assert.equal(fixture.git(['rev-parse', 'HEAD']), fixture.trustedSha);
  assert.equal(fixture.git(['status', '--porcelain', '--untracked-files=all']), '');
});

test('policy rejects candidate-controlled events, workflow origins and changed trusted checkouts', async () => {
  const event = prEvent('master', 'feat/editor');
  const environment = trustedEnvironment();
  for (const change of [
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_REF: 'refs/heads/stage' },
    { GITHUB_WORKFLOW_SHA: source.toUpperCase() }, { GITHUB_WORKFLOW_SHA: [source] },
    { GITHUB_WORKFLOW_SHA: undefined },
    { GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/pull/55/merge` }
  ]) await assert.rejects(checkBranchPolicy(event, { ...environment, ...change }, () => {
    assert.fail('untrusted contexts must fail before constructing adapters');
  }), /trusted pull_request_target/);
  for (const defaultBranch of ['stage', undefined]) {
    const changed = structuredClone(event);
    changed.repository.default_branch = defaultBranch;
    await assert.rejects(checkBranchPolicy(changed, environment, () => {
      assert.fail('an unexpected default branch must fail before constructing adapters');
    }), /trusted pull_request_target/);
  }
  for (const [checkoutSha, status] of [[base, ''], [source, ' M package.json']]) {
    await assert.rejects(checkBranchPolicy(event, environment, {
      git: (args) => args[0] === 'status' ? status : checkoutSha,
      api: () => assert.fail('changed checkouts must fail before network access')
    }), /clean checkout of the trusted workflow commit/);
  }
});

test('promotion objects are verified without checking out or executing the candidate', async (t) => {
  const fixture = await policyCheckoutFixture(t);
  const baseline = fixture.trustedSha;
  await writeFile(join(fixture.trusted, 'tools', 'branches/check-branch-policy.mjs'), "throw new Error('candidate executed');\n");
  fixture.git(['commit', '--quiet', '-am', 'candidate data only']);
  const candidate = fixture.git(['rev-parse', 'HEAD']);
  fixture.git(['update-ref', 'refs/remotes/origin/stage', candidate]);
  const plan = promotionPlan({ ...inputs('release'), source_sha: candidate });
  const prepared = preparePromotionHead(fixture.git, plan, baseline, 91, 1);
  fixture.git(['checkout', '--quiet', '--detach', baseline]);
  const event = prEvent(plan.targetBranch, promotionBranch(prepared.receipt));
  event.pull_request.base.sha = baseline;
  event.pull_request.head.sha = prepared.receipt.headSha;
  event.pull_request.body = receiptBody(prepared.receipt);
  const run = { ...runRecord(), head_branch: 'stage', head_sha: candidate };
  const job = { ...validationJob(), head_sha: candidate };
  const jobs = { total_count: 2, jobs: [
    { ...job, name: PROMOTION_PREPARATION_JOB },
    { ...job, name: promotionValidationJob(prepared.receipt) }
  ] };
  const commands = [];
  const result = await checkBranchPolicy(event, trustedEnvironment(baseline), {
    git: (args, input) => { commands.push(args); return fixture.git(args, input); },
    api: async (method, path) => {
      assert.equal(method, 'GET');
      return path.includes('/jobs?') ? jobs : run;
    }
  });
  assert.equal(result.kind, 'promotion');
  assert.equal(result.sourceSha, candidate);
  assert.equal(fixture.git(['rev-parse', 'HEAD']), baseline);
  assert.equal(fixture.git(['status', '--porcelain', '--untracked-files=all']), '');
  assert.equal(await readFile(join(fixture.trusted, 'tools', 'branches/check-branch-policy.mjs'), 'utf8'),
    await readFile(join(root, 'tools', 'branches/check-branch-policy.mjs'), 'utf8'));
  assert(commands.every((args) => !['checkout', 'switch', 'reset', 'fetch', 'pull'].includes(args[0])));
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
  const environment = trustedEnvironment();
  assert.equal((await checkBranchPolicy(prEvent('master', 'feat/editor'), environment, () => {
    return { git: fixtureGit(), api: () => assert.fail('development checks must not access the network') };
  })).kind, 'development');
  const result = await checkBranchPolicy(promotionEvent(), environment, {
    git: fixtureGit(), api: async (_, path) => path.includes('/jobs?') ? proofJobs() : runRecord()
  });
  assert.equal(result.sourceSha, source);
  await assert.rejects(checkBranchPolicy(prEvent('master', 'feat/editor'),
    { ...environment, GITHUB_EVENT_NAME: 'workflow_dispatch' }), /only/);
  await assert.rejects(checkBranchPolicy(prEvent('master', 'feat/editor'),
    { ...environment, GITHUB_REPOSITORY: 'fixture/fork' }), /configured repository/);
  await assert.rejects(checkBranchPolicy({
    repository: { full_name: BRANCH_REPOSITORY }, ref: 'refs/heads/master', after: source
  }, { ...environment, GITHUB_EVENT_NAME: 'push' }), /trusted pull_request_target/);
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
    await assert.rejects(checkBranchPolicy(event, trustedEnvironment(), {
      git: (args) => {
        assert(['rev-parse', 'status'].includes(args[0]), 'substituted plans must fail before candidate Git checks');
        return fixtureGit()(args);
      },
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
    await assert.rejects(checkBranchPolicy(promotionEvent(), trustedEnvironment(),
      { git, api: async (_, path) => path.includes('/jobs?') ? proofJobs() : runRecord() }));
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
    } else {
      for (const mutate of [
        (w) => { w.on = { pull_request: w.on.pull_request_target }; },
        (w) => { delete w.jobs.verify.steps[0].with.ref; },
        (w) => { w.jobs.verify.steps[0].with.ref = '${{ github.event.pull_request.head.sha }}'; },
        (w) => { w.jobs.verify.steps[0].with.repository = '${{ github.event.pull_request.head.repo.full_name }}'; },
        (w) => { w.jobs.verify.steps[2].run = 'npm run check:branch-policy'; },
        (w) => { w.jobs.verify.steps.push({ run: 'npm ci' }); },
        (w) => { w.jobs.verify.steps.push({ run: 'npm run test:branch-workflow' }); }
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

test('trusted policy admission preserves PR-scoped superseded-run cancellation', async () => {
  const content = await readFile(join(root, '.github', 'workflows', 'branch-policy.yml'), 'utf8');
  const original = JSON.parse(content);
  assert.deepEqual(original.concurrency, {
    group: '${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}',
    'cancel-in-progress': true
  });
  assert.equal(branchWorkflowViolation('branch-policy.yml', content), null);
  for (const mutate of [
    (workflow) => { delete workflow.concurrency; },
    (workflow) => { workflow.concurrency.group = '${{ github.ref }}'; },
    (workflow) => { workflow.concurrency.group = 'all-checks'; },
    (workflow) => { workflow.concurrency.group += '-${{ github.sha }}'; },
    (workflow) => { workflow.concurrency['cancel-in-progress'] = false; },
    (workflow) => { workflow.jobs.verify['timeout-minutes'] = 0; }
  ]) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.notEqual(branchWorkflowViolation('branch-policy.yml', JSON.stringify(changed, null, 2)), null);
  }
});

test('event readers and CLI accept real workflow input but fail closed on invalid invocations', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-branch-event-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'input'));
  const path = join(directory, 'input', 'event.json');
  await writeFile(path, JSON.stringify(prEvent('master', 'feat/editor')));
  assert.equal((await readBranchEvent({ GITHUB_EVENT_PATH: path })).pull_request.base.ref, 'master');
  await assert.rejects(readBranchEvent({ GITHUB_EVENT_PATH: 'relative.json' }), /absolute/);
  const fixture = await policyCheckoutFixture(t);
  const environment = { ...process.env, ...trustedEnvironment(fixture.trustedSha), GITHUB_EVENT_PATH: path };
  for (const name of ['GH_TOKEN', 'PROMOTION_PREFLIGHT_TOKEN', 'NODE_OPTIONS']) delete environment[name];
  const cli = join(root, 'tools', 'branches/check-branch-policy.mjs');
  const good = spawnSync(process.execPath, [cli], { cwd: fixture.trusted, env: environment, encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /passed: development/);
  assert(good.stdout.includes(`Head: ${source}\nBase: ${base}\nPolicy: ${fixture.trustedSha}`));
  const bad = spawnSync(process.execPath, [cli, '--unexpected'], {
    cwd: fixture.trusted, env: environment, encoding: 'utf8'
  });
  assert.equal(bad.status, 1);
  await writeFile(path, '{"duplicate":1,"duplicate":2}');
  await assert.rejects(readBranchEvent({ GITHUB_EVENT_PATH: path }), /duplicate JSON field/);
});

function inputs(channel = 'stage') { return { channel, version: '1.2.0', source_sha: source }; }
function prEvent(target, head) {
  return { repository: { full_name: BRANCH_REPOSITORY, default_branch: 'master' }, pull_request: {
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
    if (args[0] === 'status') return '';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return source;
    if (args[0] === 'merge-base') return '';
    if (args[0] === 'hash-object') return head;
    if (args[0] === 'show') return '1700000000';
    if (args[0] === 'merge-tree' || [source, head].some((sha) => args[1] === `${sha}^{tree}`)) {
      return 'c'.repeat(40);
    }
    return 'd'.repeat(40);
  };
}

function trustedEnvironment(sha = source) {
  return {
    GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REPOSITORY: BRANCH_REPOSITORY,
    GITHUB_REF: 'refs/heads/master', GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha,
    GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/heads/master`
  };
}

async function policyCheckoutFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-policy-checkout-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const trusted = join(directory, 'trusted');
  const candidate = join(directory, 'candidate');
  await mkdir(join(trusted, 'tools'), { recursive: true });
  await mkdir(join(trusted, '.github', 'workflows'), { recursive: true });
  for (const name of [
    'branches/branch-policy.mjs', 'branches/check-branch-policy.mjs',
    'shared/release-io.mjs', 'release/release-version.mjs'
  ]) {
    const target = join(trusted, 'tools', name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await readFile(join(root, 'tools', name)));
  }
  const workflow = await readFile(join(root, '.github', 'workflows', 'branch-policy.yml'), 'utf8');
  await writeFile(join(trusted, '.github', 'workflows', 'branch-policy.yml'), workflow);
  await writeFile(join(trusted, 'package.json'), await readFile(join(root, 'package.json')));
  const git = (args, input) => execFileSync('git', ['--no-pager', ...args], {
    cwd: trusted, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input
  }).trim();
  git(['init', '--quiet', '--initial-branch=master']);
  git(['config', 'core.autocrlf', 'false']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'trusted policy']);
  const trustedSha = git(['rev-parse', 'HEAD']);
  git(['clone', '--quiet', '--no-hardlinks', trusted, candidate]);
  return { directory, trusted, candidate, trustedSha, git, workflow };
}

async function runPolicyWorkflow(fixture, event) {
  const trustedWorkflow = JSON.parse(fixture.workflow);
  const trustedEvent = Object.hasOwn(trustedWorkflow.on, 'pull_request_target');
  const workflow = trustedEvent ? trustedWorkflow :
    JSON.parse(await readFile(join(fixture.candidate, '.github', 'workflows', 'branch-policy.yml'), 'utf8'));
  const checkout = workflow.jobs.verify.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  const trustedCheckout = trustedEvent && checkout?.with?.ref === '${{ github.workflow_sha }}';
  const path = join(fixture.directory, 'event.json');
  await writeFile(path, JSON.stringify(event));
  const environment = { ...process.env, ...trustedEnvironment(fixture.trustedSha), GITHUB_EVENT_PATH: path };
  environment.GITHUB_EVENT_NAME = trustedEvent ? 'pull_request_target' : 'pull_request';
  for (const name of ['GH_TOKEN', 'PROMOTION_PREFLIGHT_TOKEN', 'NODE_OPTIONS']) delete environment[name];
  let result;
  for (const step of workflow.jobs.verify.steps.filter((step) => typeof step.run === 'string')) {
    result = spawnSync(step.run, {
      cwd: trustedCheckout ? fixture.trusted : fixture.candidate, env: environment,
      shell: true, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true
    });
    if (result.status !== 0) break;
  }
  assert(result, 'the actual workflow must execute its policy command');
  return result;
}
