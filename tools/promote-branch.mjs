#!/usr/bin/env node
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BRANCH_CHECK, BRANCH_REPOSITORY, branchGit, branchGithub, preparePromotionHead,
  promotionBranch, promotionDigest, promotionPlan, promotionReceipt,
  readBranchEvent, validatePromotionRun, verifyPromotionHead
} from './branch-policy.mjs';
import { parseJsonDocument, readFileForReplacement } from './release-io.mjs';

const PREFIX = `repos/${BRANCH_REPOSITORY}`;

export async function promoteBranch(event, environment, mode, adapters) {
  if (environment.BRANCH_PROMOTION_ENABLED !== 'true') {
    throw new Error('BRANCH_PROMOTION_ENABLED must equal "true"; branch promotion remains disabled.');
  }
  if (!['--check', '--create'].includes(mode) ||
      environment.GITHUB_REPOSITORY !== BRANCH_REPOSITORY ||
      environment.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      !/^[1-9]\d{0,15}$/.test(environment.GITHUB_RUN_ID ?? '') ||
      !/^[1-9]\d{0,15}$/.test(environment.GITHUB_RUN_ATTEMPT ?? '')) {
    throw new Error('Promotion requires the reviewed manual workflow and an exact run identity.');
  }
  const plan = promotionPlan(event?.inputs);
  const runId = Number(environment.GITHUB_RUN_ID);
  const runAttempt = Number(environment.GITHUB_RUN_ATTEMPT);
  if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(runAttempt) ||
      event.repository?.full_name !== BRANCH_REPOSITORY ||
      environment.GITHUB_REF !== `refs/heads/${plan.sourceBranch}` ||
      environment.GITHUB_SHA !== plan.sourceSha) {
    throw new Error('Dispatch from the source branch at the exact selected SHA; moving heads are not substituted.');
  }
  let bound;
  if (environment.PROMOTION_PLAN !== undefined) {
    if (typeof environment.PROMOTION_PLAN !== 'string' || environment.PROMOTION_PLAN.length > 4096) {
      throw new Error('PROMOTION_PLAN must be a bounded prepared validated plan.');
    }
    bound = promotionReceipt(parseJsonDocument(environment.PROMOTION_PLAN, 'prepared promotion plan'));
    if (bound.channel !== plan.channel || bound.version !== plan.version || bound.sourceSha !== plan.sourceSha ||
        bound.runId !== runId || bound.runAttempt !== runAttempt) {
      throw new Error('The prepared validated plan differs from this dispatch/attempt; rerun all jobs.');
    }
  }
  if (mode === '--create' && !bound) {
    throw new Error('Creation requires the prepared validated plan from this workflow attempt.');
  }
  const operations = typeof adapters === 'function' ? adapters(mode) : adapters;
  const { api, git } = operations;
  if (git(['rev-parse', 'HEAD']) !== plan.sourceSha || git(['status', '--porcelain']).length !== 0) {
    throw new Error('Promotion requires the clean checked-out candidate.');
  }
  const repository = await api('GET', PREFIX);
  if (repository.full_name !== BRANCH_REPOSITORY || repository.private !== true ||
      repository.default_branch !== 'master') {
    throw new Error('Promotion requires the unchanged private repository and master development branch.');
  }
  const names = [...new Set(['master', plan.sourceBranch, plan.targetBranch])];
  const branches = await protectedBranches(api, names, mode === '--create');
  const sourceHead = branches.get(plan.sourceBranch);
  if (plan.channel === 'release' && sourceHead !== plan.sourceSha) {
    throw new Error('The stage candidate changed; select and validate its new SHA explicitly.');
  }
  await verifyAncestry(api, plan, sourceHead);
  const baseSha = branches.get(plan.targetBranch);
  if (bound && bound.baseSha !== baseSha) {
    throw new Error('Promotion target changed since the validated plan was prepared; rerun all jobs against the new base.');
  }
  const prepared = bound ? verifyPromotionHead(git, plan, bound)
    : preparePromotionHead(git, plan, baseSha, runId, runAttempt);
  const { receipt, commit } = prepared;
  const headBranch = promotionBranch(receipt);
  const result = { ...plan, headBranch, baseSha, headSha: receipt.headSha, runId, runAttempt, receipt };
  if (mode === '--check') return { status: 'validated-input', ...result };

  const writer = operations.writer;
  await writePermissions(api, writer);
  await validatePromotionRun(api, plan, receipt);
  const body = `Frozen ${plan.channel} candidate ${plan.version}.\n\n` +
    `Source: \`${plan.sourceBranch}\` at \`${plan.sourceSha}\`.\n` +
    `Target base: \`${baseSha}\`. Promotion head: \`${receipt.headSha}\`.\n` +
    `Validation run: ${runId}, attempt: ${runAttempt}.\n\n` +
    'Merge is manual. This PR does not approve a version mapping, device acceptance, signing, or publication.\n\n' +
    `<!-- orcasql-promotion:${JSON.stringify(receipt)} -->`;
  const pulls = await api('GET', `${PREFIX}/pulls?state=all&per_page=100&head=` +
    `${encodeURIComponent(`ShawnXxy:${headBranch}`)}&base=${encodeURIComponent(plan.targetBranch)}`);
  if (!Array.isArray(pulls) || pulls.length > 1) {
    throw new Error('Promotion PR inventory is ambiguous; inspect it without overwriting existing work.');
  }
  const headPath = `${PREFIX}/git/ref/heads/${headBranch}`;
  let head;
  try {
    head = await api('GET', headPath);
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  if (head && (head.ref !== `refs/heads/${headBranch}` || head.object?.type !== 'commit' ||
      head.object.sha !== receipt.headSha)) {
    throw new Error('Existing promotion branch changed; it will not be overwritten.');
  }
  if (pulls.length === 1) {
    const pr = pulls[0];
    if (!head || pr.state !== 'open' || pr.merged_at !== null || pr.body !== body ||
        pr.head?.sha !== receipt.headSha || pr.head?.ref !== headBranch ||
        pr.head?.repo?.full_name !== BRANCH_REPOSITORY || pr.base?.ref !== plan.targetBranch ||
        pr.base?.sha !== baseSha || pr.auto_merge !== null) {
      throw new Error('Existing promotion PR differs or is closed; no content is overwritten.');
    }
    await verifyTarget(api, writer, plan, receipt);
    return { status: 'existing-pr', url: prUrl(pr), ...result };
  }
  await verifyTarget(api, writer, plan, receipt);
  if (!head) {
    const object = await writer('POST', `${PREFIX}/git/commits`, commit);
    if (object.sha !== receipt.headSha || object.tree?.sha !== commit.tree ||
        JSON.stringify(object.parents?.map((parent) => parent.sha)) !== JSON.stringify(commit.parents)) {
      throw new Error('Promotion commit creation returned an unexpected identity; no branch was created.');
    }
    await verifyTarget(api, writer, plan, receipt);
    const created = await writer('POST', `${PREFIX}/git/refs`, {
      ref: `refs/heads/${headBranch}`, sha: receipt.headSha
    });
    if (created.ref !== `refs/heads/${headBranch}` || created.object?.type !== 'commit' ||
        created.object.sha !== receipt.headSha) {
      throw new Error('Promotion branch creation returned an unexpected identity; inspect the retained branch.');
    }
  }
  await verifyTarget(api, writer, plan, receipt);
  const frozen = await api('GET', headPath);
  if (frozen.ref !== `refs/heads/${headBranch}` || frozen.object?.type !== 'commit' ||
      frozen.object.sha !== receipt.headSha) {
    throw new Error('Frozen branch changed before PR creation; no PR was opened.');
  }
  const pr = await writer('POST', `${PREFIX}/pulls`, {
    title: `Promote ${plan.version} to ${plan.targetBranch}`,
    body, head: headBranch, base: plan.targetBranch, draft: false, maintainer_can_modify: false
  });
  if (pr.head?.sha !== receipt.headSha || pr.head?.ref !== headBranch ||
      pr.head?.repo?.full_name !== BRANCH_REPOSITORY || pr.base?.ref !== plan.targetBranch ||
      pr.base?.sha !== baseSha || pr.state !== 'open' || pr.auto_merge !== null || pr.body !== body ||
      pr.merged_at !== null || pr.draft !== false || pr.maintainer_can_modify !== false) {
    throw new Error('Created PR identity differs; inspect the retained PR before taking further action.');
  }
  return { status: 'created-pr', url: prUrl(pr), ...result };
}

async function protectedBranches(api, names, requireBypassCheck) {
  const branches = new Map();
  const rulesetIds = new Set();
  for (const name of names) {
    const branch = await api('GET', `${PREFIX}/branches/${encodeURIComponent(name)}`);
    if (branch.name !== name || branch.protected !== true || !/^[0-9a-f]{40}$/.test(branch.commit?.sha ?? '')) {
      throw new Error(`Protected branch ${name} must already exist; initialization is an owner operation.`);
    }
    const rules = await api('GET', `${PREFIX}/rules/branches/${encodeURIComponent(name)}`);
    if (!Array.isArray(rules) || !['pull_request', 'non_fast_forward', 'deletion']
      .every((type) => rules.some((rule) => rule.type === type)) ||
        !rules.some((rule) => rule.type === 'required_status_checks' &&
          rule.parameters?.strict_required_status_checks_policy === true &&
          rule.parameters.required_status_checks?.some((check) => check.context === BRANCH_CHECK))) {
      throw new Error(`Branch ${name} requires active PR, strict Branch policy, no-force-push, and no-deletion rulesets.`);
    }
    for (const rule of rules) {
      if (!Number.isSafeInteger(rule.ruleset_id) || rule.ruleset_id < 1) {
        throw new Error('Branch controls require verifiable active ruleset identities.');
      }
      rulesetIds.add(rule.ruleset_id);
    }
    branches.set(name, branch.commit.sha);
  }
  for (const id of requireBypassCheck ? rulesetIds : []) {
    const ruleset = await api('GET', `${PREFIX}/rulesets/${id}`);
    if (ruleset.id !== id || ruleset.enforcement !== 'active' ||
        !Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length !== 0) {
      throw new Error('Promotion requires active rulesets without bypass actors.');
    }
  }
  return branches;
}

async function verifyAncestry(api, plan, sourceHead) {
  const ancestry = await api('GET', `${PREFIX}/compare/${plan.sourceSha}...${sourceHead}`);
  if (!['ahead', 'identical'].includes(ancestry.status) ||
      ancestry.base_commit?.sha !== plan.sourceSha || ancestry.merge_base_commit?.sha !== plan.sourceSha) {
    throw new Error('Frozen candidate is no longer on the approved source branch.');
  }
}

async function writePermissions(api, writer) {
  const permissions = await api('GET', `${PREFIX}/actions/permissions/workflow`);
  const writerRepository = await writer('GET', PREFIX);
  if (permissions.can_approve_pull_request_reviews !== true ||
      writerRepository.full_name !== BRANCH_REPOSITORY || writerRepository.permissions?.push !== true) {
    throw new Error('Actions PR creation and the job write permissions must be ready before any branch/PR write.');
  }
}

async function verifyTarget(api, writer, plan, receipt) {
  const branches = await protectedBranches(api, [...new Set(['master', plan.sourceBranch, plan.targetBranch])], true);
  if (branches.get(plan.targetBranch) !== receipt.baseSha ||
      (plan.channel === 'release' && branches.get(plan.sourceBranch) !== plan.sourceSha)) {
    throw new Error('Promotion branches changed before writing; rerun validation against the new target.');
  }
  await verifyAncestry(api, plan, branches.get(plan.sourceBranch));
  await writePermissions(api, writer);
  await validatePromotionRun(api, plan, receipt);
}

export async function writePromotionOutputs(value, environment) {
  const receipt = promotionReceipt(value);
  const path = environment.GITHUB_OUTPUT;
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('GITHUB_OUTPUT must identify the runner output file for the prepared promotion plan.');
  }
  const snapshot = await readFileForReplacement(dirname(path), basename(path), 64 * 1024);
  const contents = `plan=${JSON.stringify(receipt)}\nplan_digest=${promotionDigest(receipt)}\n`;
  if (snapshot.bytes.length + Buffer.byteLength(contents) > 64 * 1024) {
    throw new Error('The prepared promotion plan exceeds the bounded runner output file.');
  }
  const handle = await open(snapshot.path, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (info.ino !== snapshot.identity.ino || info.dev !== snapshot.identity.dev || !info.isFile() || info.nlink !== 1n) {
      throw new Error('The runner output file changed before writing the prepared plan.');
    }
    await snapshot.verifyUnchanged();
    await handle.writeFile(contents);
  } finally {
    await handle.close();
  }
}

function prUrl(pr) {
  if (typeof pr.html_url !== 'string' ||
      !/^https:\/\/github\.com\/ShawnXxy\/OrcaSQLWorkbench\/pull\/[1-9]\d*$/.test(pr.html_url)) {
    throw new Error('GitHub did not return this repository\'s exact PR URL.');
  }
  return pr.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Use --check or --create with the manual workflow event.');
    const result = await promoteBranch(await readBranchEvent(process.env), process.env, process.argv[2], (mode) => ({
      git: branchGit(process.cwd(), process.env),
      api: branchGithub(process.env, mode === '--create' ? 'PROMOTION_PREFLIGHT_TOKEN' : 'GH_TOKEN'),
      writer: mode === '--create' ? branchGithub(process.env) : undefined
    }));
    if (process.argv[2] === '--check') await writePromotionOutputs(result.receipt, process.env);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
