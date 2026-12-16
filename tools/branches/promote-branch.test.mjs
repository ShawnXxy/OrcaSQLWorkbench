import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BRANCH_CHECK, BRANCH_REPOSITORY, PROMOTION_WORKFLOW, PROMOTION_PREPARATION_JOB,
  branchGit, promotionBranch, promotionDigest, promotionValidationJob
} from './branch-policy.mjs';
import { promoteBranch, writePromotionOutputs } from './promote-branch.mjs';
import { checkBranchPolicy } from './check-branch-policy.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const source = 'a'.repeat(40);
const base = 'b'.repeat(40);
const head = 'f'.repeat(40);
const prefix = `repos/${BRANCH_REPOSITORY}`;

test('disabled and malformed requests fail before constructing any credential or API adapter', async () => {
  const f = fixture();
  for (const enabled of [undefined, false, 'TRUE', '1', 'false']) {
    await assert.rejects(promoteBranch(f.event, { ...f.environment, BRANCH_PROMOTION_ENABLED: enabled },
      '--create', () => assert.fail('disabled adapter accessed')), /must equal/);
  }
  for (const environment of [
    { ...f.environment, GITHUB_EVENT_NAME: 'push' },
    { ...f.environment, GITHUB_REPOSITORY: 'fixture/fork' },
    { ...f.environment, GITHUB_RUN_ID: 'invalid' },
    { ...f.environment, GITHUB_RUN_ID: '9999999999999999' },
    { ...f.environment, GITHUB_RUN_ATTEMPT: undefined },
    { ...f.environment, GITHUB_RUN_ATTEMPT: '0' },
    { ...f.environment, GITHUB_REF: 'refs/heads/feat/unsafe' },
    { ...f.environment, GITHUB_SHA: base }
  ]) await assert.rejects(promoteBranch(f.event, environment, '--create', () => assert.fail('invalid adapter accessed')));
  await assert.rejects(promoteBranch(f.event, f.environment, '--merge', () => assert.fail('merge is not supported')));
});

test('check mode is read-only and creation opens only a frozen branch and a manual PR', async () => {
  for (const channel of ['stage', 'release']) {
    const f = fixture(channel);
    const checked = await f.run('--check');
    assert.equal(checked.sourceSha, source);
    assert.equal(checked.baseSha, base);
    assert.equal(f.writes.length, 0);
    const created = await f.run('--create');
    assert.equal(created.status, 'created-pr');
    assert.equal(created.sourceSha, source);
    assert.deepEqual(f.writes.map((call) => [call.method, call.path]), [
      ['POST', `${prefix}/git/commits`],
      ['POST', `${prefix}/git/refs`], ['POST', `${prefix}/pulls`]
    ]);
    assert.deepEqual(f.writes[0].body.parents, [base, source]);
    assert.equal(f.writes[1].body.sha, created.headSha);
    assert.notEqual(created.headSha, source);
    assert.equal(f.writes[2].body.maintainer_can_modify, false);
    assert.match(f.writes[2].body.body, /does not approve.*signing, or publication/);
    assert(f.reads.indexOf(`${prefix}/actions/permissions/workflow`) <
      f.reads.indexOf(`${prefix}/actions/runs/91`));
    const count = f.writes.length;
    assert.equal((await f.run('--create')).status, 'existing-pr');
    assert.equal(f.writes.length, count);
  }
});

test('master may advance without replacing the selected source, but stage changes invalidate release selection', async () => {
  const f = fixture();
  f.state.sourceHead = 'c'.repeat(40);
  assert.equal((await f.run('--create')).sourceSha, source);
  assert.equal(f.writes[0].body.parents[1], source);
  const release = fixture('release');
  release.state.sourceHead = 'c'.repeat(40);
  await assert.rejects(release.run('--create'), /stage candidate changed/);
  assert.equal(release.writes.length, 0);
});

test('creation retains the target base admitted by the validation job', async () => {
  for (const channel of ['stage', 'release']) {
    const f = fixture(channel);
    assert.equal((await f.run('--check')).baseSha, base);
    f.state.baseSha = 'e'.repeat(40);
    await assert.rejects(f.run('--check'), /target changed/i);
    await assert.rejects(f.run('--create'), /target changed/i);
    assert.equal(f.writes.length, 0);
  }
});

test('creation rejects missing, altered or wrong-attempt prepared plans before adapter construction', async () => {
  const f = fixture();
  for (const value of [
    undefined, '', 'x'.repeat(4097), false,
    JSON.stringify({ ...f.state.receipt, version: '9.9.9' }),
    JSON.stringify({ ...f.state.receipt, runId: 92 }),
    JSON.stringify({ ...f.state.receipt, runAttempt: 2 }),
    JSON.stringify({ ...f.state.receipt, schemaVersion: 1 }),
    JSON.stringify(f.state.receipt).replace('"runAttempt":1', '"runAttempt":1,"runAttempt":1')
  ]) await assert.rejects(promoteBranch(f.event, { ...f.environment, PROMOTION_PLAN: value },
    '--create', () => assert.fail('invalid prepared plans must not construct credential adapters')));
  const changed = fixture();
  changed.environment.PROMOTION_PLAN = JSON.stringify({ ...changed.state.receipt, baseSha: 'e'.repeat(40) });
  await assert.rejects(changed.run('--create'), /target changed/);
  assert.equal(changed.writes.length, 0);
});

test('successive promotions include the current target history without changing candidate content', async (t) => {
  const workflow = JSON.parse(await readFile(join(root, '.github', 'workflows', 'branch-promotion.yml'), 'utf8'));
  for (const channel of ['stage', 'release']) {
    await t.test(channel, async (subtest) => {
      const directory = await mkdtemp(join(tmpdir(), 'orcasql-repeat-promotion-'));
      subtest.after(() => rm(directory, { recursive: true, force: true }));
      const git = (args, input) => execFileSync('git', ['--no-pager', ...args], {
        cwd: directory, encoding: 'utf8', stdio: 'pipe', input
      }).trim();
      const sourceBranch = channel === 'stage' ? 'master' : 'stage';
      const targetBranch = channel === 'stage' ? 'stage' : 'release/1.2.0';
      git(['init', '--quiet', `--initial-branch=${sourceBranch}`]);
      git(['config', 'user.name', 'Fixture']);
      git(['config', 'user.email', 'fixture@example.invalid']);
      await writeFile(join(directory, 'fixture.txt'), 'base\n');
      git(['add', 'fixture.txt']);
      git(['commit', '--quiet', '-m', 'baseline']);
      const trustedSha = git(['rev-parse', 'HEAD']);
      if (sourceBranch !== 'master') git(['branch', 'master', trustedSha]);
      git(['branch', targetBranch]);
      await writeFile(join(directory, 'fixture.txt'), 'first candidate\n');
      git(['commit', '--quiet', '-am', 'first candidate']);
      git(['checkout', '--quiet', targetBranch]);
      git(['merge', '--quiet', '--no-ff', sourceBranch, '-m', 'first promotion']);
      const target = git(['rev-parse', 'HEAD']);
      git(['checkout', '--quiet', sourceBranch]);
      await writeFile(join(directory, 'fixture.txt'), 'second candidate\n');
      git(['commit', '--quiet', '-am', 'second candidate']);
      const candidate = git(['rev-parse', 'HEAD']);
      git(['update-ref', `refs/remotes/origin/${sourceBranch}`, candidate]);
      const f = fixture(channel, { source: candidate, base: target });
      f.adapters.git = branchGit(directory, process.env);
      delete f.environment.PROMOTION_PLAN;
      const checked = await f.run('--check');
      const output = join(directory, '.git', 'runner-output');
      await writeFile(output, '');
      await writePromotionOutputs(checked.receipt, { GITHUB_OUTPUT: output });
      const values = Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      f.environment.PROMOTION_PLAN = values.plan;
      f.state.job.name = workflow.jobs.validate.name.replace('${{ needs.prepare.outputs.plan_digest }}', values.plan_digest);
      assert.equal(f.state.job.name, promotionValidationJob(checked.receipt));
      const retry = await promoteBranch(f.event, { ...f.environment, GITHUB_RUN_ID: '92', PROMOTION_PLAN: undefined },
        '--check', f.adapters);
      assert.notEqual(retry.headSha, checked.headSha);
      assert.notEqual(retry.headBranch, checked.headBranch);
      const writer = f.adapters.writer;
      f.adapters.writer = async (method, path, body) => {
        const value = await writer(method, path, body);
        if (method === 'POST' && path.endsWith('/git/commits')) {
          const person = (identity) => `${identity.name} <${identity.email}> ${Date.parse(identity.date) / 1000} +0000`;
          const raw = `tree ${body.tree}\n` + body.parents.map((sha) => `parent ${sha}\n`).join('') +
            `author ${person(body.author)}\ncommitter ${person(body.committer)}\n\n${body.message}`;
          value.sha = git(['hash-object', '-t', 'commit', '-w', '--stdin'], raw);
        }
        return value;
      };
      await f.run('--create');
      const head = f.state.head.object.sha;
      assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', target, head]),
        'a promotion head must include its target base for strict up-to-date checks');
      assert.equal(git(['show', '--no-patch', '--format=%P', head]), `${target} ${candidate}`);
      assert.equal(git(['rev-parse', `${head}^{tree}`]), git(['rev-parse', `${candidate}^{tree}`]));
      assert.equal(git(['rev-parse', sourceBranch]), candidate);
      assert.equal(git(['rev-parse', targetBranch]), target);
      f.state.run.status = 'completed';
      f.state.run.conclusion = 'success';
      const pr = structuredClone(f.state.pulls[0]);
      pr.base.repo = { full_name: BRANCH_REPOSITORY };
      git(['checkout', '--quiet', '--detach', trustedSha]);
      const route = await checkBranchPolicy({
        repository: { full_name: BRANCH_REPOSITORY, default_branch: 'master' }, pull_request: pr
      }, {
        GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REPOSITORY: BRANCH_REPOSITORY,
        GITHUB_REF: 'refs/heads/master', GITHUB_WORKFLOW_SHA: trustedSha,
        GITHUB_WORKFLOW_REF: `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/heads/master`
      }, f.adapters);
      assert.deepEqual(route.receipt, JSON.parse(values.plan));
      assert.equal(git(['rev-parse', 'HEAD']), trustedSha);
    });
  }
});

test('prepared plan outputs preserve runner content and reject unbounded or aliased files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-promotion-outputs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'output');
  const receipt = fixture().state.receipt;
  await writeFile(output, 'existing=value\n');
  await writePromotionOutputs(receipt, { GITHUB_OUTPUT: output });
  assert.equal(await readFile(output, 'utf8'),
    `existing=value\nplan=${JSON.stringify(receipt)}\nplan_digest=${promotionDigest(receipt)}\n`);
  for (const path of [undefined, 'relative-output', join(directory, 'missing')]) {
    await assert.rejects(writePromotionOutputs(receipt, { GITHUB_OUTPUT: path }));
  }
  const alias = join(directory, 'alias');
  await link(output, alias);
  await assert.rejects(writePromotionOutputs(receipt, { GITHUB_OUTPUT: output }), /single-link/);
  await rm(alias);
  await symlink(output, alias, 'file');
  await assert.rejects(writePromotionOutputs(receipt, { GITHUB_OUTPUT: alias }), /links/);
  await writeFile(output, 'x'.repeat(64 * 1024));
  await assert.rejects(writePromotionOutputs(receipt, { GITHUB_OUTPUT: output }), /bounded runner output/);
  assert.equal((await readFile(output)).length, 64 * 1024);
});

test('public/default-branch, checkout, ancestry and protected target identity are mandatory', async () => {
  for (const change of [
    { private: true }, { default_branch: 'test' }, { full_name: 'fixture/other' }
  ]) {
    const f = fixture();
    Object.assign(f.state.repository, change);
    await assert.rejects(f.run('--check'), /unchanged public repository/);
    await assert.rejects(f.run('--create'), /unchanged public repository/);
    assert.equal(f.writes.length, 0);
  }
  for (const change of [
    { checkout: base }, { dirty: ' M tools/branches/promote-branch.mjs' },
    { protected: false }, { ancestry: 'diverged' }, { sourceHead: 'invalid' }
  ]) {
    const f = fixture();
    Object.assign(f.state, change);
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
});

test('active strict rules, no force/delete, no bypass, and Actions/job permissions precede every write', async () => {
  const changes = [
    (s) => { s.rules = s.rules.filter((r) => r.type !== 'pull_request'); },
    (s) => { s.rules = s.rules.filter((r) => r.type !== 'non_fast_forward'); },
    (s) => { s.rules = s.rules.filter((r) => r.type !== 'deletion'); },
    (s) => { s.rules[3].parameters.strict_required_status_checks_policy = false; },
    (s) => { s.rules[3].parameters.required_status_checks = [{ context: 'other' }]; },
    (s) => { s.rules[0].ruleset_id = null; },
    (s) => { s.ruleset.enforcement = 'evaluate'; },
    (s) => { s.ruleset.bypass_actors = [{ actor_type: 'RepositoryRole', actor_id: 5 }]; },
    (s) => { s.actionsPr = false; },
    (s) => { s.writerRepository.full_name = 'fixture/other'; },
    (s) => { s.run.head_sha = base; },
    (s) => { s.run.event = 'pull_request'; },
    (s) => { s.job.conclusion = 'skipped'; },
    (s) => { s.job.head_sha = base; }
  ];
  for (const change of changes) {
    const f = fixture();
    change(f.state);
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
  const denied = fixture();
  const original = denied.adapters.api;
  denied.adapters.api = async (method, path, body) => {
    if (path.endsWith('/actions/permissions/workflow')) throw apiError(403);
    return original(method, path, body);
  };
  await assert.rejects(denied.run('--create'), /HTTP 403/);
  assert.equal(denied.writes.length, 0);
});

test('Actions GITHUB_TOKEN repository permissions do not block --create while missing PR approval, mismatched repo, or writer auth errors fail closed', async () => {
  for (const permissions of [{ push: false }, undefined, { push: true }]) {
    const f = fixture();
    if (permissions === undefined) delete f.state.writerRepository.permissions;
    else f.state.writerRepository.permissions = permissions;
    const created = await f.run('--create');
    assert.equal(created.status, 'created-pr');
    assert.equal(f.writes.length, 3);
  }
  for (const mutate of [
    (s) => { s.actionsPr = false; },
    (s) => { s.writerRepository.full_name = 'fixture/other'; }
  ]) {
    const denied = fixture();
    mutate(denied.state);
    await assert.rejects(denied.run('--create'),
      /Actions PR creation and the job write permissions must be ready before any branch\/PR write\./);
    assert.equal(denied.writes.length, 0);
  }
  for (const status of [401, 403]) {
    const denied = fixture();
    const original = denied.adapters.writer;
    denied.adapters.writer = async (method, path, body) => {
      if (method === 'GET' && path === prefix) throw apiError(status);
      return original(method, path, body);
    };
    await assert.rejects(denied.run('--create'), new RegExp(`HTTP ${status}`));
    assert.equal(denied.writes.length, 0);
  }
});

test('foreign, ambiguous and closed heads/PRs are preserved; failed reads are not treated as absence', async () => {
  for (const change of [
    (s) => { s.head = { ref: `refs/heads/${s.headBranch}`, object: { type: 'commit', sha: base } }; },
    (s) => { s.headReadStatus = 500; },
    (s) => { s.pulls = [{ state: 'closed' }]; },
    (s) => { s.pulls = [{}, {}]; }
  ]) {
    const f = fixture();
    change(f.state);
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
  const f = fixture();
  await f.run('--create');
  f.state.pulls[0].body = 'concurrent edit';
  await assert.rejects(f.run('--create'), /differs or is closed/);
  assert.equal(f.writes.length, 3);
});

test('target changes stop writes, and failures after owned head creation retain it for inspection', async () => {
  for (const at of [2, 3, 4]) {
    const f = fixture();
    let reads = 0;
    const original = f.adapters.api;
    f.adapters.api = async (method, path, body) => {
      if (path === `${prefix}/branches/stage` && ++reads === at) f.state.baseSha = 'e'.repeat(40);
      return original(method, path, body);
    };
    await assert.rejects(f.run('--create'), /branches changed/);
    assert.equal(f.writes.length, at - 2);
    assert.equal(f.state.head !== null, at === 4);
  }
  const f = fixture();
  const original = f.adapters.api;
  let headReads = 0;
  f.adapters.api = async (method, path, body) => {
    if (path.includes('/git/ref/heads/') && ++headReads === 2) f.state.head.object.sha = base;
    return original(method, path, body);
  };
  await assert.rejects(f.run('--create'), /Frozen branch changed/);
  assert.equal(f.writes.length, 2);
});

test('permission and ruleset drift are checked again immediately before remote effects', async () => {
  for (const kind of ['actions', 'rule', 'bypass']) {
    const f = fixture();
    const original = f.adapters.api;
    f.adapters.api = async (method, path, body) => {
      const value = await original(method, path, body);
      if (path.includes('/pulls?')) {
        if (kind === 'actions') f.state.actionsPr = false;
        if (kind === 'rule') f.state.rules = f.state.rules.filter((rule) => rule.type !== 'pull_request');
        if (kind === 'bypass') f.state.ruleset.bypass_actors = [{ actor_type: 'Integration', actor_id: 1 }];
      }
      return value;
    };
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
});

test('unexpected server returns cannot become success-shaped branch or PR receipts', async () => {
  for (const field of ['commit', 'tree', 'parents', 'branch', 'pr', 'url']) {
    const f = fixture();
    const original = f.adapters.writer;
    f.adapters.writer = async (method, path, body) => {
      const value = await original(method, path, body);
      if (method === 'POST' && path.endsWith('/git/commits') && field === 'commit') value.sha = base;
      if (method === 'POST' && path.endsWith('/git/commits') && field === 'tree') value.tree.sha = base;
      if (method === 'POST' && path.endsWith('/git/commits') && field === 'parents') value.parents.reverse();
      if (method === 'POST' && path.endsWith('/git/refs') && field === 'branch') value.object.sha = base;
      if (method === 'POST' && path.endsWith('/pulls') && field === 'pr') value.auto_merge = {};
      if (method === 'POST' && path.endsWith('/pulls') && field === 'url') value.html_url = 'https://example.invalid/pull/1';
      return value;
    };
    await assert.rejects(f.run('--create'));
  }
  for (const kind of ['empty', 'target-only', 'conflict']) {
    const f = fixture();
    f.adapters.git = (args) => {
      if (args[0] === 'merge-tree' && kind === 'conflict') throw new Error('conflicting candidate');
      if (args[0] === 'merge-tree' && kind === 'target-only') return 'e'.repeat(40);
      if (args[0] === 'rev-parse' && args[1] === `${base}^{tree}` && kind === 'empty') return 'c'.repeat(40);
      return f.git(args);
    };
    await assert.rejects(f.run('--create'));
    assert.equal(f.writes.length, 0);
  }
});

test('CLI is import-inert, requires exact arguments, and stays disabled without token reads', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-promotion-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'event.json');
  const f = fixture();
  await writeFile(path, JSON.stringify(f.event));
  const cli = join(root, 'tools', 'branches/promote-branch.mjs');
  const environment = { ...process.env, ...f.environment, GITHUB_EVENT_PATH: path };
  delete environment.BRANCH_PROMOTION_ENABLED;
  delete environment.GH_TOKEN;
  delete environment.PROMOTION_PREFLIGHT_TOKEN;
  const disabled = spawnSync(process.execPath, [cli, '--check'], { env: environment, encoding: 'utf8' });
  assert.equal(disabled.status, 1);
  assert.match(disabled.stderr, /promotion remains disabled/);
  const invalid = spawnSync(process.execPath, [cli], { env: environment, encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e',
    `await import(${JSON.stringify(new URL('./promote-branch.mjs', import.meta.url).href)});`],
  { env: environment, encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
});

function fixture(channel = 'stage', identities = {}) {
  const source = identities.source ?? 'a'.repeat(40);
  const base = identities.base ?? 'b'.repeat(40);
  const sourceBranch = channel === 'stage' ? 'master' : 'stage';
  const targetBranch = channel === 'stage' ? 'stage' : 'release/1.2.0';
  const receipt = { schemaVersion: 2, channel, version: '1.2.0',
    sourceSha: source, baseSha: base, headSha: head, runId: 91, runAttempt: 1 };
  const headBranch = promotionBranch(receipt);
  const reads = [];
  const writes = [];
  const state = {
    sourceHead: source, baseSha: base, protected: true, checkout: source, dirty: '', ancestry: 'identical',
    writerRepository: { full_name: BRANCH_REPOSITORY, permissions: { push: true } }, actionsPr: true,
    head: null, headReadStatus: 404, headBranch, pulls: [], receipt,
    repository: { full_name: BRANCH_REPOSITORY, private: false, default_branch: 'master' },
    rules: [
      ...['pull_request', 'non_fast_forward', 'deletion'].map((type) => ({ type, ruleset_id: 7 })),
      { type: 'required_status_checks', ruleset_id: 7, parameters: {
        strict_required_status_checks_policy: true, required_status_checks: [{ context: BRANCH_CHECK }]
      } }
    ],
    ruleset: { id: 7, enforcement: 'active', bypass_actors: [] },
    run: { id: 91, run_attempt: 1, path: PROMOTION_WORKFLOW, event: 'workflow_dispatch',
      repository: { full_name: BRANCH_REPOSITORY }, head_repository: { full_name: BRANCH_REPOSITORY },
      head_branch: sourceBranch, head_sha: source, status: 'in_progress', conclusion: null },
    preparation: { name: PROMOTION_PREPARATION_JOB, run_id: 91, run_attempt: 1,
      head_sha: source, status: 'completed', conclusion: 'success' },
    job: { name: promotionValidationJob(receipt), run_id: 91, run_attempt: 1,
      head_sha: source, status: 'completed', conclusion: 'success' }
  };
  const api = async (method, path) => {
    assert.equal(method, 'GET');
    reads.push(path);
    if (path === prefix) return state.repository;
    if (path.startsWith(`${prefix}/branches/`)) {
      const name = decodeURIComponent(path.slice(`${prefix}/branches/`.length));
      return { name, protected: state.protected,
        commit: { sha: name === targetBranch ? state.baseSha : state.sourceHead } };
    }
    if (path.startsWith(`${prefix}/rules/branches/`)) return state.rules;
    if (path === `${prefix}/rulesets/7`) return state.ruleset;
    if (path.startsWith(`${prefix}/compare/`)) return {
      status: state.sourceHead === source ? state.ancestry : 'ahead',
      base_commit: { sha: source }, merge_base_commit: { sha: source }
    };
    if (path.endsWith('/actions/permissions/workflow')) return { can_approve_pull_request_reviews: state.actionsPr };
    if (path === `${prefix}/actions/runs/91`) return state.run;
    if (path.includes('/jobs?')) return { total_count: 2, jobs: [state.preparation, state.job] };
    if (path.includes('/pulls?')) return state.pulls;
    if (path.includes('/git/ref/heads/')) {
      if (!state.head) throw apiError(state.headReadStatus);
      return state.head;
    }
    throw new Error(`Unexpected fixture API path: ${path}`);
  };
  const writer = async (method, path, body) => {
    if (method === 'GET' && path === prefix) {
      return state.writerRepository;
    }
    writes.push({ method, path, body });
    assert.equal(method, 'POST');
    if (path.endsWith('/git/commits')) {
      return { sha: state.receipt.headSha, tree: { sha: body.tree },
        parents: body.parents.map((sha) => ({ sha })) };
    }
    if (path.endsWith('/git/refs')) {
      state.head = { ref: body.ref, object: { type: 'commit', sha: body.sha } };
      return state.head;
    }
    assert.equal(path, `${prefix}/pulls`);
    const pr = { ...body, state: 'open', merged_at: null, auto_merge: null,
      head: { ref: body.head, sha: state.head.object.sha, repo: { full_name: BRANCH_REPOSITORY } },
      base: { ref: body.base, sha: state.baseSha }, html_url: 'https://github.com/ShawnXxy/OrcaSQLWorkbench/pull/999' };
    state.pulls.push(pr);
    return pr;
  };
  const git = (args) => {
    if (args[0] === 'status') return state.dirty;
    if (args[1] === 'HEAD') return state.checkout;
    if (args[0] === 'merge-base') return '';
    if (args[0] === 'hash-object') return head;
    if (args[0] === 'show') return '1700000000';
    if (args[0] === 'merge-tree' || [source, state.receipt.headSha].some((sha) => args[1] === `${sha}^{tree}`)) {
      return 'c'.repeat(40);
    }
    if (args[1] === `${state.baseSha}^{tree}`) return 'd'.repeat(40);
    throw new Error('Unexpected Git fixture command');
  };
  const event = { repository: { full_name: BRANCH_REPOSITORY },
    inputs: { channel, version: '1.2.0', source_sha: source } };
  const environment = { BRANCH_PROMOTION_ENABLED: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: BRANCH_REPOSITORY, GITHUB_REF: `refs/heads/${sourceBranch}`,
    GITHUB_SHA: source, GITHUB_RUN_ID: '91', GITHUB_RUN_ATTEMPT: '1',
    PROMOTION_PLAN: JSON.stringify(receipt) };
  const adapters = { api, writer, git };
  return { state, event, environment, adapters, reads, writes, git,
    run: async (mode) => {
      const result = await promoteBranch(event, environment, mode, adapters);
      if (mode === '--check') {
        state.receipt = result.receipt;
        state.headBranch = result.headBranch;
        state.job.name = promotionValidationJob(result.receipt);
        environment.PROMOTION_PLAN = JSON.stringify(result.receipt);
      }
      return result;
    } };
}

function apiError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}
