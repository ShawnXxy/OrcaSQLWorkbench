#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { BRANCH_REPOSITORY, branchGit, branchGithub, readBranchEvent } from '../branches/branch-policy.mjs';
import { protectedBranches, writePermissions, writeWorkflowOutputs } from '../branches/branch-workflow.mjs';
import { integer, object, parseJsonDocument } from '../shared/release-io.mjs';
import {
  VERSION_FILES, VERSION_LEDGER_BRANCH, VERSION_PREPARE_JOB, VERSION_WORKFLOW,
  planReleaseVersion, renderReleaseVersionFiles, validateVersionLedger, versionChannel,
  versionPreparationDigest, versionPreparationJob, versionPreparationReceipt
} from './release-version.mjs';

const PREFIX = `repos/${BRANCH_REPOSITORY}`;
const SHA = /^[0-9a-f]{40}$/;
const CONFIG = 'release/config/version-automation.json';
const MAX_VERSION_TEXT_BYTES = 1024 * 1024;
const PRODUCER_WAIT_MS = 120000;
const PRODUCER_POLL_MS = 2000;

function policyDocument(git, sha) {
  const policy = parseJsonDocument(gitText(git, sha, CONFIG), 'version automation policy');
  if (Object.keys(policy).sort().join() !==
      'approved,breakingChange,ledgerBranch,nonConventionalCommits,schemaVersion' ||
      policy.schemaVersion !== 1 || policy.approved !== true ||
      policy.ledgerBranch !== VERSION_LEDGER_BRANCH || policy.breakingChange !== 'major' ||
      policy.nonConventionalCommits !== 'patch-with-warning') {
    throw new Error('version preparation requires the explicitly approved version automation policy');
  }
}

function gitText(git, commit, path) {
  if (!SHA.test(commit)) throw new Error('version files require an immutable Git commit');
  const entry = git(['ls-tree', '-z', commit, '--', path], undefined, true);
  const match = /^100644 blob ([0-9a-f]{40})\t([^\0]+)\0$/.exec(entry);
  if (!match || match[2] !== path) throw new Error(`version source ${path} must be a regular Git file`);
  const text = git(['cat-file', 'blob', match[1]], undefined, true);
  if (Buffer.byteLength(text) > MAX_VERSION_TEXT_BYTES || text.includes('\ufffd') || text.includes('\u0000')) {
    throw new Error(`version source ${path} must be bounded UTF-8`);
  }
  return text;
}

function ledgerDocument(git, sha) {
  if (git(['ls-tree', '-z', sha], undefined, true) !==
      `100644 blob ${git(['rev-parse', `${sha}:ledger.json`])}\tledger.json\0`) {
    throw new Error('the allocation branch must contain only ledger.json');
  }
  return validateVersionLedger(parseJsonDocument(gitText(git, sha, 'ledger.json'), 'version ledger'));
}

function appendOnlyLedger(git, beforeSha, afterSha) {
  const before = ledgerDocument(git, beforeSha);
  const after = ledgerDocument(git, afterSha);
  if (git(['merge-base', beforeSha, afterSha]) !== beforeSha ||
      before.floor !== after.floor || before.reservations.length > after.reservations.length ||
      JSON.stringify(before.reservations) !== JSON.stringify(after.reservations.slice(0, before.reservations.length))) {
    throw new Error('version ledger history must remain append-only');
  }
  return after;
}

function sourceHistory(git, baselineSha, sourceSha) {
  const records = git(['log', '--no-merges', '--format=%H%x00%B%x00',
    `${baselineSha}..${sourceSha}`], undefined, true).split('\0');
  if (records.pop().trim() !== '' || records.length % 2 !== 0 || records.length > 4000) {
    throw new Error('version history is malformed or exceeds 2000 commits');
  }
  const commits = [];
  for (let index = 0; index < records.length; index += 2) {
    commits.push({ sha: records[index].trim(), message: records[index + 1] });
  }
  return commits;
}

function appReleaseTags(git) {
  const tags = git(['for-each-ref', '--format=%(refname:strip=2)', 'refs/tags']).split('\n').filter(Boolean);
  if (tags.length > 10000) throw new Error('version tag inventory exceeds its bound');
  const releases = [];
  for (const tag of tags) {
    const match = /^v((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))(-rc\.[1-9]\d{0,8})?$/.exec(tag);
    if (!match) continue;
    if (git(['cat-file', '-t', `refs/tags/${tag}`]) !== 'tag' ||
        git(['cat-file', '-t', `refs/tags/${tag}^{}`]) !== 'commit') {
      throw new Error('APP releases require annotated commit tags');
    }
    releases.push({ tag, sha: git(['rev-parse', `refs/tags/${tag}^{commit}`]),
      versionName: match[1], prerelease: Boolean(match[2]) });
  }
  return releases;
}

function baselineVersion(git, sourceSha, branch, releases) {
  const stable = [];
  for (const release of releases.filter(item => !item.prerelease)) {
    const { tag } = release;
    if (branch.startsWith('release/')) {
      const compared = compareVersions(tag.slice(1), branch.slice(8));
      if (compared === 0) throw new Error('stable release version is already tagged; use a new patch lane');
      if (compared > 0) continue;
    }
    stable.push(release);
  }
  stable.sort((left, right) => compareVersions(right.tag.slice(1), left.tag.slice(1)));
  if (stable.length === 0 || !SHA.test(git(['merge-base', stable[0].sha, sourceSha]))) {
    throw new Error('version preparation requires a related annotated stable baseline');
  }
  return stable[0];
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

async function planFromSource(git, branch, sourceSha, ledgerSha, selectedBaseline) {
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const ledger = ledgerDocument(git, ledgerSha);
  const reserved = ledger.reservations.find(entry => entry.branch === branch && entry.sourceSha === sourceSha);
  const releases = appReleaseTags(git);
  const baseline = selectedBaseline ?? (reserved
    ? { tag: reserved.baselineTag, sha: reserved.baselineSha }
    : baselineVersion(git, sourceSha, branch, releases));
  if (git(['cat-file', '-t', `refs/tags/${baseline.tag}`]) !== 'tag' ||
      git(['rev-parse', `refs/tags/${baseline.tag}^{commit}`]) !== baseline.sha ||
      !SHA.test(git(['merge-base', sourceSha, baseline.sha]))) {
    throw new Error('the annotated version baseline changed or has unrelated history');
  }
  const prerequisites = parseJsonDocument(gitText(git, sourceSha, VERSION_FILES[1]), 'release prerequisites');
  const app = parseJson5Document(gitText(git, sourceSha, VERSION_FILES[0])).app;
  let releasedCode = 0;
  for (const release of releases) {
    const releasedApp = parseJson5Document(gitText(git, release.sha, VERSION_FILES[0])).app;
    if (![release.versionName, release.tag.slice(1)].includes(releasedApp?.versionName)) {
      throw new Error('released APP version differs from its tag');
    }
    releasedCode = Math.max(releasedCode, integer(releasedApp?.versionCode, 'released versionCode', 2147483647));
  }
  const mapping = parseJsonDocument(prerequisites.tagVersionPolicy?.versionCodeMapping, 'versionCodeMapping');
  if (Object.keys(mapping).join() !== 'values') throw new Error('automatic versioning requires an explicit code mapping table');
  const values = object(mapping.values, 'versionCode mappings');
  const mappedCodes = Object.values(values).map(code => {
    if (typeof code === 'string') {
      if (!/^[1-9]\d{0,15}$/.test(code)) throw new Error('mapped versionCode must contain canonical digits');
      code = Number(code);
    }
    return integer(code, 'mapped versionCode', prerequisites.tagVersionPolicy.maximumVersionCode);
  });
  const currentVersionCode = Math.max(
    integer(app?.versionCode, 'candidate versionCode', 2147483647),
    releasedCode, ...mappedCodes);
  return planReleaseVersion({
    branch, sourceSha, baselineTag: baseline.tag, baselineSha: baseline.sha,
    commits: sourceHistory(git, baseline.sha, sourceSha), ledger,
    currentVersionCode, maximumVersionCode: prerequisites.tagVersionPolicy?.maximumVersionCode,
    knownTags: [...new Set([...releases.map(release => release.tag), ...Object.keys(values)])]
  });
}

function gitObjects(git, parent, files, message) {
  const objects = new Map();
  let tree = parent ? git(['rev-parse', `${parent}^{tree}`]) : null;
  for (const file of files) {
    const blob = git(['hash-object', '-w', '--stdin'], file.text);
    objects.set(blob, { kind: 'blobs', sha: blob,
      body: { content: Buffer.from(file.text).toString('base64'), encoding: 'base64' } });
    tree = replaceTree(tree, file.path.split('/'), blob);
  }
  const timestamp = parent ? Number(git(['show', '--no-patch', '--format=%ct', parent])) : 0;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 253402300799) {
    throw new Error('version commit timestamp is invalid');
  }
  const identity = { name: 'OrcaSQL Versioning', email: 'versioning@orcasql.invalid',
    date: new Date(timestamp * 1000).toISOString().replace('.000Z', 'Z') };
  const person = `${identity.name} <${identity.email}> ${timestamp} +0000`;
  const raw = `tree ${tree}\n${parent ? `parent ${parent}\n` : ''}author ${person}\ncommitter ${person}\n\n${message}`;
  const headSha = git(['hash-object', '-t', 'commit', '-w', '--stdin'], raw);
  objects.set(headSha, { kind: 'commits', sha: headSha, body: {
    tree, parents: parent ? [parent] : [], message, author: identity, committer: { ...identity }
  } });
  return { headSha, objects: [...objects.values()] };

  function replaceTree(baseTree, parts, blob) {
    const entries = baseTree ? git(['ls-tree', '-z', baseTree], undefined, true).split('\0').filter(Boolean).map(line => {
      const match = /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
      if (!match) throw new Error('malformed version source tree');
      return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
    }) : [];
    if (entries.length > 10000) throw new Error('version source tree exceeds its entry bound');
    const entry = entries.find(item => item.path === parts[0]);
    if (parts.length === 1) {
      if (baseTree && (!entry || entry.mode !== '100644' || entry.type !== 'blob')) {
        throw new Error('automatic versioning only replaces existing regular version files');
      }
      if (entry) entry.sha = blob;
      else entries.push({ mode: '100644', type: 'blob', sha: blob, path: parts[0] });
    } else {
      if (!entry || entry.type !== 'tree' || entry.mode !== '040000') throw new Error('version parent must be a Git tree');
      entry.sha = replaceTree(entry.sha, parts.slice(1), blob);
    }
    const sha = git(['mktree', '-z'], entries.map(item => `${item.mode} ${item.type} ${item.sha}\t${item.path}\0`).join(''));
    objects.set(sha, { kind: 'trees', sha, body: { tree: entries } });
    return sha;
  }
}

async function versionCommit(git, plan) {
  const files = await renderReleaseVersionFiles(gitText(git, plan.sourceSha, VERSION_FILES[1]),
    gitText(git, plan.sourceSha, VERSION_FILES[0]), plan);
  return gitObjects(git, plan.sourceSha, files,
    `chore(release): prepare ${plan.tag}\n\nSource: ${plan.sourceSha}\nVersion code: ${plan.versionCode}\n`);
}

async function preparedVersionAt(git, branch, commit, ledger) {
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const code = parseJson5Document(gitText(git, commit, VERSION_FILES[0])).app?.versionCode;
  for (const entry of ledger.reservations.filter(item => item.branch === branch && item.versionCode === code)) {
    if ((await versionCommit(git, entry)).headSha !== entry.headSha) {
      throw new Error('reserved version commit differs from its generated metadata');
    }
    if (git(['rev-list', '--max-count=1', `${commit}..${entry.sourceSha}`]) === '' &&
        git(['rev-parse', `${commit}^{tree}`]) === git(['rev-parse', `${entry.headSha}^{tree}`])) return entry;
  }
  return null;
}

export async function promotionVersionMetadata(api, git, plan, baseSha) {
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const ledger = ledgerDocument(git, await protectedLedger(api));
  if (await preparedVersionAt(git, plan.targetBranch, baseSha, ledger) === null) {
    throw new Error('target metadata needs an exact durable version reservation; backport target changes');
  }
  const ancestor = git(['merge-base', baseSha, plan.sourceSha]);
  const files = [];
  let hasNonVersionChanges = false;
  for (const path of VERSION_FILES) {
    const original = projection(gitText(git, ancestor, path), path);
    const target = projection(gitText(git, baseSha, path), path);
    const sourceText = gitText(git, plan.sourceSha, path);
    const source = projection(sourceText, path);
    if (!containsTargetChanges(original, target, source)) {
      throw new Error(`target configuration in ${path} needs a specific backport before promotion`);
    }
    hasNonVersionChanges ||= !isDeepStrictEqual(target, source);
    files.push({ path, text: sourceText });
  }
  return { baseSha, normalizedSha: gitObjects(git, baseSha, files,
    'Normalize ledger-proven version metadata for promotion\n').headSha, hasNonVersionChanges };

  function projection(text, path) {
    if (path === VERSION_FILES[0]) {
      const document = parseJson5Document(text);
      object(document.app, 'promotion APP metadata');
      delete document.app.versionName;
      delete document.app.versionCode;
      return document;
    }
    const document = parseJsonDocument(text, 'promotion release configuration');
    const policy = object(document.tagVersionPolicy, 'promotion tag policy');
    const mapping = parseJsonDocument(policy.versionCodeMapping, 'promotion version mapping');
    if (Object.keys(mapping).join() !== 'values') throw new Error('generated promotion metadata requires explicit code mappings');
    object(mapping.values, 'promotion mapping values');
    for (const entry of ledger.reservations) {
      if (String(mapping.values[entry.tag]) === String(entry.versionCode)) delete mapping.values[entry.tag];
    }
    policy.versionCodeMapping = mapping;
    return document;
  }
}

function containsTargetChanges(original, target, source) {
  if (isDeepStrictEqual(original, target)) return true;
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!plain(original) || !plain(target) || !plain(source)) return isDeepStrictEqual(target, source);
  for (const key of new Set([...Object.keys(original), ...Object.keys(target)])) {
    const before = Object.hasOwn(original, key);
    const after = Object.hasOwn(target, key);
    if (before !== after) {
      if (Object.hasOwn(source, key) !== after || after && !isDeepStrictEqual(target[key], source[key])) return false;
    } else if (after && !containsTargetChanges(original[key], target[key], source[key])) return false;
  }
  return true;
}

async function ledgerHead(api) {
  const ref = await api('GET', `${PREFIX}/git/ref/heads/${VERSION_LEDGER_BRANCH}`);
  if (ref.ref !== `refs/heads/${VERSION_LEDGER_BRANCH}` || ref.object?.type !== 'commit' || !SHA.test(ref.object.sha)) {
    throw new Error('the dedicated version ledger must already exist at a commit');
  }
  return ref.object.sha;
}

async function protectedLedger(api, requireBypassCheck = false) {
  const branch = await api('GET', `${PREFIX}/branches/${VERSION_LEDGER_BRANCH}`);
  const rules = await api('GET', `${PREFIX}/rules/branches/${VERSION_LEDGER_BRANCH}`);
  if (branch.name !== VERSION_LEDGER_BRANCH || branch.protected !== true || !SHA.test(branch.commit?.sha ?? '') ||
      !Array.isArray(rules) || !['non_fast_forward', 'deletion'].every(type => rules.some(rule => rule.type === type))) {
    throw new Error('version allocation requires an existing protected no-force-push/no-deletion ledger branch');
  }
  for (const id of new Set(rules.map(rule => rule.ruleset_id))) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('version ledger ruleset identity is invalid');
    if (requireBypassCheck) {
      const rule = await api('GET', `${PREFIX}/rulesets/${id}`);
      if (rule.id !== id || rule.enforcement !== 'active' || !Array.isArray(rule.bypass_actors) || rule.bypass_actors.length !== 0) {
        throw new Error('version ledger requires active rulesets without bypass actors');
      }
    }
  }
  if (await ledgerHead(api) !== branch.commit.sha) throw new Error('version ledger changed during protection inspection');
  return branch.commit.sha;
}

function cleanPolicyCheckout(git, sha) {
  if (git(['rev-parse', 'HEAD']) !== sha || git(['status', '--porcelain', '--untracked-files=all']) !== '') {
    throw new Error('version preparation requires a clean checkout of the trusted workflow commit');
  }
}

function matchesVersionProducerRun(run, receipt) {
  return run?.id === receipt.runId && run.run_attempt === receipt.runAttempt &&
    run.path === VERSION_WORKFLOW && run.event === 'workflow_run' && run.head_branch === 'master' &&
    run.head_sha === receipt.policySha && run.repository?.full_name === BRANCH_REPOSITORY &&
    run.head_repository?.full_name === BRANCH_REPOSITORY;
}

export async function waitForVersionProducer(api, value, timing = {}) {
  const receipt = versionPreparationReceipt(value);
  const monotonicNow = timing.monotonicNow ?? (() => performance.now());
  const sleep = timing.sleep ?? (milliseconds => new Promise(done => setTimeout(done, milliseconds)));
  if (typeof monotonicNow !== 'function' || typeof sleep !== 'function') {
    throw new Error('version producer polling requires a monotonic clock and delay function');
  }
  let lastTime = 0;
  const now = () => {
    const time = monotonicNow();
    if (!Number.isFinite(time) || time < lastTime) {
      throw new Error('version producer polling clock must be finite, nonnegative, and nondecreasing');
    }
    lastTime = time;
    return time;
  };
  const started = now();
  const deadline = started + PRODUCER_WAIT_MS;
  if (!Number.isFinite(deadline) || deadline <= started) {
    throw new Error('version producer polling clock cannot represent the wait bound');
  }
  const path = `${PREFIX}/actions/runs/${receipt.runId}`;
  for (let poll = 0; ; poll++) {
    const run = await api('GET', path);
    if (!matchesVersionProducerRun(run, receipt)) {
      throw new Error('version producer does not certify this trusted plan/attempt');
    }
    const remaining = deadline - now();
    if (run.status === 'completed') {
      if (run.conclusion !== 'success') throw new Error('version producer did not complete successfully');
      if (remaining < 0) throw new Error('version producer exceeded the bounded wait');
      return receipt;
    }
    if (run.status !== 'in_progress' || run.conclusion !== null) {
      throw new Error('version producer is not a pending trusted attempt');
    }
    if (remaining <= 0 || poll >= Math.ceil(PRODUCER_WAIT_MS / PRODUCER_POLL_MS)) {
      throw new Error('version producer did not complete within the bounded wait');
    }
    await sleep(Math.min(PRODUCER_POLL_MS, remaining));
  }
}

export async function validateVersionProducer(api, value, completed = true) {
  const receipt = versionPreparationReceipt(value);
  const path = `${PREFIX}/actions/runs/${receipt.runId}`;
  const matches = run => matchesVersionProducerRun(run, receipt) &&
    (run.status === 'completed' && run.conclusion === 'success' || !completed && run.status === 'in_progress' && run.conclusion === null);
  if (!matches(await api('GET', path))) throw new Error('version producer does not certify this trusted plan/attempt');
  const inventory = await api('GET', `${path}/attempts/${receipt.runAttempt}/jobs?per_page=100`);
  if (!Array.isArray(inventory.jobs) || inventory.total_count !== inventory.jobs.length || inventory.jobs.length > 100) {
    throw new Error('version producer job inventory is missing or unbounded');
  }
  for (const [name, preparing] of [[VERSION_PREPARE_JOB, true], [versionPreparationJob(receipt), false]]) {
    const jobs = inventory.jobs.filter(job => job.name === name);
    if (jobs.length !== 1 || jobs[0].run_id !== receipt.runId || jobs[0].run_attempt !== receipt.runAttempt ||
        jobs[0].head_sha !== receipt.policySha ||
        !(jobs[0].status === 'completed' && jobs[0].conclusion === 'success' ||
          !completed && !preparing && jobs[0].status === 'in_progress' && jobs[0].conclusion === null)) {
      throw new Error('version producer requires the exact successful digest-bound preparation/create jobs');
    }
  }
  if (!matches(await api('GET', path))) throw new Error('version producer changed during verification');
}

export async function verifyVersionPreparation(value, { api, git }, completed = true) {
  const receipt = versionPreparationReceipt(value);
  policyDocument(git, receipt.policySha);
  const currentLedgerSha = await protectedLedger(api);
  const ledger = appendOnlyLedger(git, receipt.ledgerSha, currentLedgerSha);
  const reservation = ledger.reservations.find(entry => entry.branch === receipt.branch && entry.sourceSha === receipt.sourceSha);
  if (!reservation || ['baselineTag', 'baselineSha', 'tag', 'versionName', 'versionCode', 'headSha']
    .some(key => reservation[key] !== receipt[key])) {
    throw new Error('version receipt does not match its durable reservation');
  }
  const plan = await planFromSource(git, receipt.branch, receipt.sourceSha, currentLedgerSha,
    { tag: receipt.baselineTag, sha: receipt.baselineSha });
  if (['tag', 'versionName', 'versionCode'].some(key => plan[key] !== receipt[key]) ||
      (await versionCommit(git, plan)).headSha !== receipt.headSha) {
    throw new Error('version preparation changed its source or permitted metadata');
  }
  await validateVersionProducer(api, receipt, completed);
  return receipt;
}

export async function prepareReleaseVersion(event, environment, mode, adapters) {
  if (environment.RELEASE_VERSIONING_ENABLED !== 'true') {
    throw new Error('RELEASE_VERSIONING_ENABLED must equal "true"; version preparation remains disabled');
  }
  if (!['--check', '--create'].includes(mode) || environment.GITHUB_REPOSITORY !== BRANCH_REPOSITORY ||
      environment.GITHUB_EVENT_NAME !== 'workflow_run' || environment.GITHUB_REF !== 'refs/heads/master' ||
      environment.GITHUB_WORKFLOW_REF !== `${BRANCH_REPOSITORY}/${VERSION_WORKFLOW}@refs/heads/master` ||
      !SHA.test(environment.GITHUB_WORKFLOW_SHA ?? '') || environment.GITHUB_SHA !== environment.GITHUB_WORKFLOW_SHA ||
      !/^[1-9]\d{0,15}$/.test(environment.GITHUB_RUN_ID ?? '') ||
      !/^[1-9]\d{0,15}$/.test(environment.GITHUB_RUN_ATTEMPT ?? '') ||
      event?.repository?.full_name !== BRANCH_REPOSITORY || event.repository.default_branch !== 'master') {
    throw new Error('version preparation accepts only the trusted default-branch workflow_run');
  }
  const trigger = event.workflow_run;
  if (trigger?.event !== 'push' || trigger.status !== 'completed' || trigger.conclusion !== 'success' ||
      trigger.path !== '.github/workflows/sql-editor-checks.yml' || trigger.name !== 'SQL editor checks' ||
      trigger.head_repository?.full_name !== BRANCH_REPOSITORY || trigger.repository?.full_name !== BRANCH_REPOSITORY ||
      !SHA.test(trigger.head_sha ?? '') || !Number.isSafeInteger(trigger.id) || trigger.id < 1 ||
      !Number.isSafeInteger(trigger.run_attempt) || trigger.run_attempt < 1) {
    throw new Error('version preparation requires successful same-repository lifecycle push checks');
  }
  const channel = versionChannel(trigger.head_branch);
  if (channel !== 'development' && environment.BRANCH_PROMOTION_ENABLED !== 'true') {
    throw new Error('frozen-lane version preparation requires BRANCH_PROMOTION_ENABLED to remain enabled');
  }
  const operations = typeof adapters === 'function' ? adapters(mode) : adapters;
  const { api, git } = operations;
  const policySha = environment.GITHUB_WORKFLOW_SHA;
  cleanPolicyCheckout(git, policySha);
  policyDocument(git, policySha);
  const repository = await api('GET', PREFIX);
  if (repository.full_name !== BRANCH_REPOSITORY || repository.private !== false || repository.default_branch !== 'master') {
    throw new Error('version preparation requires the unchanged public repository and master integration branch');
  }
  const observed = await api('GET', `${PREFIX}/actions/runs/${trigger.id}`);
  if (['id', 'run_attempt', 'event', 'path', 'name', 'status', 'conclusion', 'head_branch', 'head_sha']
    .some(key => observed[key] !== trigger[key]) || observed.head_repository?.full_name !== BRANCH_REPOSITORY ||
      observed.repository?.full_name !== BRANCH_REPOSITORY) {
    throw new Error('triggering source checks changed or do not identify this candidate');
  }
  if (channel !== 'development') {
    const branches = await protectedBranches(api, [...new Set(['master', trigger.head_branch])], mode === '--create');
    if (branches.get(trigger.head_branch) !== trigger.head_sha) throw new Error('version candidate changed; rerun its checks');
  }
  let currentLedgerSha = await protectedLedger(api, mode === '--create');
  const ledger = ledgerDocument(git, currentLedgerSha);
  const already = await preparedVersionAt(git, trigger.head_branch, trigger.head_sha, ledger);
  if (already !== null) return { status: 'already-prepared', plan: already, receipt: null };
  let bound;
  if (environment.VERSION_PLAN !== undefined) {
    if (typeof environment.VERSION_PLAN !== 'string' || Buffer.byteLength(environment.VERSION_PLAN) > 8192) {
      throw new Error('VERSION_PLAN must be a bounded prepared version receipt');
    }
    bound = versionPreparationReceipt(parseJsonDocument(environment.VERSION_PLAN, 'prepared version plan'));
    if (bound.policySha !== policySha || bound.branch !== trigger.head_branch || bound.sourceSha !== trigger.head_sha ||
        bound.runId !== Number(environment.GITHUB_RUN_ID) || bound.runAttempt !== Number(environment.GITHUB_RUN_ATTEMPT)) {
      throw new Error('prepared version plan differs from this source, policy, or workflow attempt');
    }
    appendOnlyLedger(git, bound.ledgerSha, currentLedgerSha);
  }
  const plan = await planFromSource(git, trigger.head_branch, trigger.head_sha, bound?.ledgerSha ?? currentLedgerSha,
    bound ? { tag: bound.baselineTag, sha: bound.baselineSha } : undefined);
  if (plan.status !== 'prepared') return { status: plan.status, plan, receipt: null };
  const prepared = await versionCommit(git, plan);
  const receipt = versionPreparationReceipt({
    schemaVersion: 1, branch: plan.branch, sourceSha: plan.sourceSha,
    baselineTag: plan.baselineTag, baselineSha: plan.baselineSha,
    tag: plan.tag, versionName: plan.versionName, versionCode: plan.versionCode,
    headSha: prepared.headSha, policySha, ledgerSha: bound?.ledgerSha ?? currentLedgerSha,
    runId: Number(environment.GITHUB_RUN_ID), runAttempt: Number(environment.GITHUB_RUN_ATTEMPT)
  });
  if (bound && versionPreparationDigest(bound) !== versionPreparationDigest(receipt)) {
    throw new Error('prepared version content differs from the validated plan');
  }
  const reservation = { branch: plan.branch, sourceSha: plan.sourceSha,
    baselineTag: plan.baselineTag, baselineSha: plan.baselineSha, tag: plan.tag,
    versionName: plan.versionName, versionCode: plan.versionCode, headSha: receipt.headSha };
  const existing = ledger.reservations.find(entry => entry.branch === plan.branch && entry.sourceSha === plan.sourceSha);
  if (existing ? JSON.stringify(existing) !== JSON.stringify(reservation) : currentLedgerSha !== receipt.ledgerSha) {
    throw new Error('version ledger changed since preparation; no allocation is overwritten');
  }
  if (mode === '--check') return { status: 'prepared', plan, receipt };
  if (!bound) throw new Error('creation requires the prepared version plan from this workflow attempt');
  const allocationText = existing ? null : `${JSON.stringify(validateVersionLedger({
    ...ledger, reservations: [...ledger.reservations, reservation]
  }), null, 2)}\n`;
  if (allocationText !== null) {
    if (Buffer.byteLength(allocationText) > MAX_VERSION_TEXT_BYTES) {
      throw new Error('version ledger exceeds its serialized byte limit');
    }
    parseJsonDocument(allocationText, 'version ledger');
  }
  const writer = operations.writer;
  const verifyWrite = async () => {
    cleanPolicyCheckout(git, policySha);
    policyDocument(git, policySha);
    const branches = await protectedBranches(api, [...new Set(['master', plan.branch])], true);
    if (branches.get(plan.branch) !== plan.sourceSha) throw new Error('version candidate changed before writing');
    if (await protectedLedger(api, true) !== currentLedgerSha) throw new Error('version ledger changed before writing');
    await writePermissions(api, writer);
    await validateVersionProducer(api, receipt, false);
  };
  await verifyWrite();
  const headBranch = `version/${plan.versionCode}`;
  const body = `Prepare ${plan.tag} (${plan.versionCode}) from \`${plan.sourceSha}\`.\n\n` +
    `Unclassified commits treated as patch changes: ${plan.unclassified.length}.\n` +
    'Merge is manual. This PR changes version metadata only; it does not tag, sign, or publish.\n\n' +
    `<!-- orcasql-version:${JSON.stringify(receipt)} -->`;
  const pulls = await api('GET', `${PREFIX}/pulls?state=all&per_page=100&head=` +
    `${encodeURIComponent(`ShawnXxy:${headBranch}`)}&base=${encodeURIComponent(plan.branch)}`);
  if (!Array.isArray(pulls) || pulls.length > 1) throw new Error('version preparation PR inventory is ambiguous');
  let head;
  try { head = await api('GET', `${PREFIX}/git/ref/heads/${headBranch}`); } catch (error) {
    if (error.status !== 404) throw error;
  }
  if (head && (head.ref !== `refs/heads/${headBranch}` || head.object?.type !== 'commit' || head.object.sha !== receipt.headSha)) {
    throw new Error('existing version preparation branch changed; it is never overwritten');
  }
  if (pulls.length === 1) {
    const number = integer(pulls[0]?.number, 'existing version PR number', Number.MAX_SAFE_INTEGER);
    const path = `${PREFIX}/pulls/${number}`;
    const assertPull = pr => {
      if (!head || pr?.number !== number || pr.state !== 'open' || pr.merged_at !== null ||
          pr.head?.sha !== receipt.headSha || pr.head.ref !== headBranch ||
          pr.head.repo?.full_name !== BRANCH_REPOSITORY || pr.base?.ref !== plan.branch ||
          pr.base.sha !== plan.sourceSha || pr.base.repo?.full_name !== BRANCH_REPOSITORY ||
          pr.auto_merge !== null || pr.draft !== false || pr.maintainer_can_modify !== false ||
          typeof pr.body !== 'string' ||
          pullUrl(pr) !== `https://github.com/${BRANCH_REPOSITORY}/pull/${number}`) {
        throw new Error('existing version PR differs or is closed; inspect the retained work');
      }
    };
    const prior = await api('GET', path);
    assertPull(prior);
    const markers = [...(prior.body ?? '').matchAll(/<!-- orcasql-version:([^\r\n]*?) -->/g)];
    if (markers.length !== 1) throw new Error('existing version PR must retain exactly one version receipt');
    const previous = versionPreparationReceipt(parseJsonDocument(markers[0][1], 'prior version receipt'));
    if (['branch', 'sourceSha', 'baselineTag', 'baselineSha', 'tag', 'versionName', 'versionCode', 'headSha']
      .some(key => previous[key] !== receipt[key])) {
      throw new Error('existing version PR assignment differs; inspect the retained work');
    }
    appendOnlyLedger(git, previous.ledgerSha, currentLedgerSha);
    await verifyVersionPreparation(receipt, operations, false);
    if (versionPreparationDigest(previous) !== versionPreparationDigest(receipt)) {
      await verifyWrite();
      const current = await api('GET', path);
      assertPull(current);
      if (current.body !== prior.body) {
        throw new Error('existing version PR changed during receipt recovery; inspect the retained work');
      }
      const rebound = prior.body.replace(markers[0][0], `<!-- orcasql-version:${JSON.stringify(receipt)} -->`);
      const updated = await writer('PATCH', path, { body: rebound });
      assertPull(updated);
      if (updated.body !== rebound) {
        throw new Error('version PR receipt update differs; inspect the retained work');
      }
    }
    return { status: 'existing-pr', plan, receipt, url: pullUrl(prior) };
  }
  if (!head) await createObjects(writer, prepared.objects, verifyWrite);
  if (!existing) {
    const allocation = gitObjects(git, currentLedgerSha,
      [{ path: 'ledger.json', text: allocationText }],
      `Reserve ${plan.tag} (${plan.versionCode})\n\nSource: ${plan.sourceSha}\n`);
    await createObjects(writer, allocation.objects, verifyWrite);
    await verifyWrite();
    const advanced = await writer('PATCH', `${PREFIX}/git/refs/heads/${VERSION_LEDGER_BRANCH}`,
      { sha: allocation.headSha, force: false });
    if (advanced.ref !== `refs/heads/${VERSION_LEDGER_BRANCH}` || advanced.object?.type !== 'commit' ||
        advanced.object.sha !== allocation.headSha) throw new Error('ledger advancement returned an unexpected identity; inspect it');
    currentLedgerSha = allocation.headSha;
  }
  await verifyWrite();
  if (!head) {
    const created = await writer('POST', `${PREFIX}/git/refs`, { ref: `refs/heads/${headBranch}`, sha: receipt.headSha });
    if (created.ref !== `refs/heads/${headBranch}` || created.object?.type !== 'commit' ||
        created.object.sha !== receipt.headSha) throw new Error('version branch identity differs; inspect the retained allocation');
  }
  await verifyWrite();
  const frozen = await api('GET', `${PREFIX}/git/ref/heads/${headBranch}`);
  if (frozen.object?.sha !== receipt.headSha || frozen.object.type !== 'commit') throw new Error('version head changed before PR creation');
  const pr = await writer('POST', `${PREFIX}/pulls`, { title: `chore(release): prepare ${plan.tag}`, body,
    head: headBranch, base: plan.branch, draft: false, maintainer_can_modify: false });
  if (pr.state !== 'open' || pr.merged_at !== null || pr.auto_merge !== null || pr.body !== body ||
      pr.head?.sha !== receipt.headSha || pr.head.ref !== headBranch ||
      pr.head.repo?.full_name !== BRANCH_REPOSITORY || pr.base?.ref !== plan.branch ||
      pr.base.sha !== plan.sourceSha || pr.draft !== false || pr.maintainer_can_modify !== false) {
    throw new Error('created version PR identity differs; inspect the retained work');
  }
  return { status: 'created-pr', plan, receipt, url: pullUrl(pr) };
}

async function createObjects(writer, objects, verifyWrite) {
  for (const object of objects) {
    await verifyWrite();
    const result = await writer('POST', `${PREFIX}/git/${object.kind}`, object.body);
    if (result.sha !== object.sha || object.kind === 'commits' &&
        (result.tree?.sha !== object.body.tree ||
          JSON.stringify(result.parents?.map(parent => parent.sha)) !== JSON.stringify(object.body.parents))) {
      throw new Error('version Git object creation returned an unexpected identity');
    }
  }
}

function pullUrl(pr) {
  if (typeof pr.html_url !== 'string' ||
      !/^https:\/\/github\.com\/ShawnXxy\/OrcaSQLWorkbench\/pull\/[1-9]\d*$/.test(pr.html_url)) {
    throw new Error('GitHub did not return this repository\'s exact version PR URL');
  }
  return pr.html_url;
}

export async function writeVersionOutputs(result, environment) {
  await writeWorkflowOutputs(`plan=${result.receipt ? JSON.stringify(result.receipt) : ''}\n` +
    `plan_digest=${result.receipt ? versionPreparationDigest(result.receipt) : ''}\n` +
    `needed=${result.receipt !== null}\n`, environment);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Use --check or --create with the trusted workflow_run event');
    const result = await prepareReleaseVersion(await readBranchEvent(process.env), process.env, process.argv[2], mode => ({
      git: branchGit(process.cwd(), process.env),
      api: branchGithub(process.env, mode === '--create' ? 'PROMOTION_PREFLIGHT_TOKEN' : 'GH_TOKEN'),
      writer: mode === '--create' ? branchGithub(process.env) : undefined
    }));
    if (process.argv[2] === '--check') await writeVersionOutputs(result, process.env);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
