import { execFileSync } from 'node:child_process';
import { dirname, basename, isAbsolute, resolve } from 'node:path';
import { parseJsonDocument, readFileWithin, sha256 } from '../shared/release-io.mjs';
import { VERSION_FILES, VERSION_LEDGER_BRANCH, versionPreparationReceipt } from '../release/release-version.mjs';

export const BRANCH_REPOSITORY = 'ShawnXxy/OrcaSQLWorkbench';
export const BRANCH_CHECK = 'Branch policy';
export const PROMOTION_WORKFLOW = '.github/workflows/branch-promotion.yml';
export const PROMOTION_PREPARATION_JOB = 'Prepare promotion plan';
export const PROMOTION_VALIDATION_JOB = 'Validate promotion candidate';
const SHA = /^[0-9a-f]{40}$/;
const VERSION = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
const RECEIPT = /<!-- orcasql-promotion:([^\r\n]*?) -->/g;

export function promotionPlan(inputs) {
  if (!inputs || Object.keys(inputs).sort().join() !== 'channel,source_sha,version' ||
      !['stage', 'release'].includes(inputs.channel) ||
      typeof inputs.version !== 'string' || !VERSION.test(inputs.version) ||
      typeof inputs.source_sha !== 'string' || !SHA.test(inputs.source_sha)) {
    throw new Error('Promotion requires channel stage/release, a stable version, and a full lowercase commit SHA.');
  }
  return {
    channel: inputs.channel,
    version: inputs.version,
    sourceSha: inputs.source_sha,
    sourceBranch: inputs.channel === 'stage' ? 'master' : 'stage',
    targetBranch: inputs.channel === 'stage' ? 'stage' : `release/${inputs.version}`,
    headBranch: `promote/${inputs.channel}/${inputs.version}/${inputs.source_sha}`
  };
}

export function promotionReceipt(value) {
  if (!value || Object.keys(value).sort().join() !==
      'baseSha,channel,headSha,runAttempt,runId,schemaVersion,sourceSha,version' ||
      value.schemaVersion !== 2 || typeof value.sourceSha !== 'string' || !SHA.test(value.sourceSha) ||
      typeof value.baseSha !== 'string' || !SHA.test(value.baseSha) ||
      typeof value.headSha !== 'string' || !SHA.test(value.headSha) ||
      !Number.isSafeInteger(value.runId) || value.runId < 1 ||
      !Number.isSafeInteger(value.runAttempt) || value.runAttempt < 1) {
    throw new Error('Promotion requires an intact version-2 validated plan with source, base, head and run attempt.');
  }
  const plan = promotionPlan({ channel: value.channel, version: value.version, source_sha: value.sourceSha });
  return { schemaVersion: 2, channel: plan.channel, version: plan.version,
    sourceSha: plan.sourceSha, baseSha: value.baseSha, headSha: value.headSha,
    runId: value.runId, runAttempt: value.runAttempt };
}

export function promotionBranch(value) {
  const receipt = promotionReceipt(value);
  return `${promotionPlan({ channel: receipt.channel, version: receipt.version,
    source_sha: receipt.sourceSha }).headBranch}/${receipt.runId}-${receipt.runAttempt}`;
}

export function promotionDigest(value) {
  return sha256(Buffer.from(JSON.stringify(promotionReceipt(value))));
}

export function promotionValidationJob(value) {
  return `${PROMOTION_VALIDATION_JOB} (${promotionDigest(value)})`;
}

export function pullRequestRoute(event) {
  const pr = event?.pull_request;
  if (event?.repository?.full_name !== BRANCH_REPOSITORY ||
      pr?.base?.repo?.full_name !== BRANCH_REPOSITORY ||
      !safeBranch(pr?.base?.ref) || !safeBranch(pr?.head?.ref) ||
      !SHA.test(pr?.head?.sha ?? '') || !SHA.test(pr?.base?.sha ?? '') ||
      typeof pr?.head?.repo?.full_name !== 'string') {
    throw new Error('PR routing requires an intact repository, branch, and commit identity.');
  }
  const base = pr.base.ref;
  const head = pr.head.ref;
  if (head === base && pr.head.repo.full_name === BRANCH_REPOSITORY) {
    throw new Error('A PR cannot promote a branch into itself.');
  }
  if (base === 'master') {
    if (/^(?:master|stage|test|release|version|release-version-ledger)(?:\/|$)/.test(head) || head.startsWith('promote/')) {
      throw new Error('Development and backport PRs target master from a dedicated development/fix branch.');
    }
    return { kind: 'development', base, head };
  }
  if (pr.head.repo.full_name !== BRANCH_REPOSITORY) {
    throw new Error('Frozen candidate branches accept only same-repository PRs.');
  }
  if (/^version\/[1-9]\d*$/.test(head)) {
    const markers = [...(pr.body ?? '').matchAll(/<!-- orcasql-version:([^\r\n]*?) -->/g)];
    if (markers.length !== 1) throw new Error('Version preparation PR requires exactly one validated receipt.');
    const receipt = versionPreparationReceipt(parseJsonDocument(markers[0][1], 'version receipt'));
    if (base !== receipt.branch || head !== `version/${receipt.versionCode}` ||
        pr.base.sha !== receipt.sourceSha || pr.head.sha !== receipt.headSha) {
      throw new Error('Version preparation receipt does not match its base, source, head or lane.');
    }
    return { kind: 'version-preparation', base, head, receipt };
  }
  if (base === 'stage' && /^fix\/stage\/.+/.test(head)) {
    return { kind: 'stage-fix', base, head };
  }
  const releaseVersion = base.startsWith('release/') ? base.slice(8) : null;
  if (releaseVersion !== null && VERSION.test(releaseVersion) &&
      head.startsWith(`fix/release/${releaseVersion}/`)) {
    return { kind: 'release-fix', base, head };
  }
  const match = /^promote\/(stage|release)\/([^/]+)\/([0-9a-f]{40})\/([1-9]\d{0,15})-([1-9]\d{0,15})$/.exec(head);
  if (!match) throw new Error('Stage/release PRs require a frozen promotion branch or a scoped fix branch.');
  const plan = promotionPlan({ channel: match[1], version: match[2], source_sha: match[3] });
  const receipts = [...(pr.body ?? '').matchAll(RECEIPT)];
  if (receipts.length !== 1) throw new Error('Promotion PR requires exactly one validation receipt.');
  const receipt = promotionReceipt(parseJsonDocument(receipts[0][1], 'promotion receipt'));
  if (base !== plan.targetBranch || head !== promotionBranch(receipt) ||
      pr.head.sha !== receipt.headSha || receipt.channel !== plan.channel ||
      receipt.version !== plan.version || receipt.sourceSha !== plan.sourceSha ||
      pr.base.sha !== receipt.baseSha) {
    throw new Error('Promotion receipt is stale or does not match the PR candidate/base/head/preparation.');
  }
  return { kind: 'promotion', base, head, ...plan, headBranch: head, receipt };
}

export function pushRoute(event) {
  const branch = event?.ref?.startsWith('refs/heads/') ? event.ref.slice(11) : '';
  if (event?.repository?.full_name !== BRANCH_REPOSITORY || event.deleted === true ||
      !SHA.test(event.after ?? '') ||
      !(branch === 'master' || branch === 'stage' ||
        (branch.startsWith('release/') && VERSION.test(branch.slice(8))))) {
    throw new Error('Push validation requires master, stage, or a versioned release branch.');
  }
  return { kind: 'push', branch };
}

export async function readBranchEvent(environment) {
  const path = environment.GITHUB_EVENT_PATH;
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('GITHUB_EVENT_PATH must identify an absolute workflow event file.');
  }
  const { bytes } = await readFileWithin(dirname(path), basename(path), 4 * 1024 * 1024);
  return parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'workflow event');
}

export function branchGit(root, environment) {
  const childEnvironment = { ...commandEnvironment(environment), GIT_NO_REPLACE_OBJECTS: '1' };
  return (args, input, raw = false) => {
    try {
      const result = execFileSync('git', ['--no-pager', ...args], {
        cwd: resolve(root), env: childEnvironment, encoding: 'utf8', input,
        timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true
      });
      return raw ? result : result.trim();
    } catch {
      throw new Error('Git candidate verification failed; check ancestry, conflicts, and checkout identity.');
    }
  };
}

export function branchGithub(environment, tokenName = 'GH_TOKEN') {
  const token = environment[tokenName];
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error(`${tokenName} is required; promotion credentials are not provisioned automatically.`);
  }
  const childEnvironment = { ...commandEnvironment(environment), GH_TOKEN: token, GH_PROMPT_DISABLED: '1' };
  return async (method, path, body) => {
    if (path !== `repos/${BRANCH_REPOSITORY}` && !path.startsWith(`repos/${BRANCH_REPOSITORY}/`)) {
      throw new Error('Branch automation only accesses this repository on github.com.');
    }
    try {
      const args = ['api', '--hostname', 'github.com', '--method', method, path];
      if (body !== undefined) args.push('--input', '-');
      const output = execFileSync('gh', args, {
        input: body === undefined ? undefined : JSON.stringify(body),
        env: childEnvironment, encoding: 'utf8', timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
      });
      return parseJsonDocument(output, 'GitHub response');
    } catch (cause) {
      const status = /\(HTTP (\d{3})\)/.exec(String(cause.stderr ?? ''))?.[1];
      const error = new Error(`GitHub ${method} failed${status ? ` (HTTP ${status})` : ''}; verify access and repository readiness.`);
      error.status = status ? Number(status) : null;
      throw error;
    }
  };
}

export async function validatePromotionRun(api, plan, value, completed = false) {
  const receipt = promotionReceipt(value);
  if (receipt.channel !== plan.channel || receipt.version !== plan.version || receipt.sourceSha !== plan.sourceSha) {
    throw new Error('The validated plan does not match the selected promotion.');
  }
  const prefix = `repos/${BRANCH_REPOSITORY}/actions/runs/${receipt.runId}`;
  const matchesRun = (run) => run.id === receipt.runId && run.run_attempt === receipt.runAttempt &&
      run.path === PROMOTION_WORKFLOW && run.event === 'workflow_dispatch' &&
      run.repository?.full_name === BRANCH_REPOSITORY &&
      run.head_repository?.full_name === BRANCH_REPOSITORY &&
      run.head_branch === plan.sourceBranch && run.head_sha === plan.sourceSha &&
      (completed ? run.status === 'completed' && run.conclusion === 'success'
        : run.status === 'in_progress' && run.conclusion === null);
  if (!matchesRun(await api('GET', prefix))) {
    throw new Error('Promotion validation run does not certify this plan/attempt; PR checks require a completed successful run.');
  }
  const jobs = await api('GET', `${prefix}/attempts/${receipt.runAttempt}/jobs?per_page=100`);
  if (!Array.isArray(jobs.jobs) || !Number.isSafeInteger(jobs.total_count) ||
      jobs.total_count !== jobs.jobs.length || jobs.total_count > 100) {
    throw new Error('Promotion validation job inventory is missing or exceeds its bound.');
  }
  const preparations = jobs.jobs.filter((job) => job?.name === PROMOTION_PREPARATION_JOB);
  const validations = jobs.jobs.filter((job) =>
    typeof job?.name === 'string' && job.name.startsWith(PROMOTION_VALIDATION_JOB));
  const passed = (job) => job.run_id === receipt.runId && job.run_attempt === receipt.runAttempt &&
    job.head_sha === plan.sourceSha && job.status === 'completed' && job.conclusion === 'success';
  if (preparations.length !== 1 || !passed(preparations[0]) ||
      validations.length !== 1 || validations[0].name !== promotionValidationJob(receipt) ||
      !passed(validations[0])) {
    throw new Error('The exact prepared validated plan must have one successful digest-bound candidate job in this attempt.');
  }
  if (!matchesRun(await api('GET', prefix))) {
    throw new Error('Promotion validation run changed while checking the validated plan.');
  }
}

export function preparePromotionHead(git, plan, baseSha, runId, runAttempt, metadata) {
  const tree = verifyPromotionTree(git, plan, baseSha, metadata);
  const times = [baseSha, plan.sourceSha].map((sha) => git(['show', '--no-patch', '--format=%ct', sha]));
  if (times.some((time) => !/^\d{1,12}$/.test(time) || Number(time) > 253402300799)) {
    throw new Error('Promotion parent timestamps must be intact Git commit identities.');
  }
  const timestamp = Math.max(...times.map(Number));
  const identity = { name: 'OrcaSQL Promotion', email: 'promotion@orcasql.invalid',
    date: new Date(timestamp * 1000).toISOString().replace('.000Z', 'Z') };
  const message = `Promote ${plan.version} to ${plan.targetBranch}\n\n` +
    `Source: ${plan.sourceSha}\nTarget base: ${baseSha}\nValidation run: ${runId}, attempt: ${runAttempt}\n`;
  const author = `${identity.name} <${identity.email}> ${timestamp} +0000`;
  const raw = `tree ${tree}\nparent ${baseSha}\nparent ${plan.sourceSha}\n` +
    `author ${author}\ncommitter ${author}\n\n${message}`;
  const headSha = git(['hash-object', '-t', 'commit', '-w', '--stdin'], raw);
  const receipt = promotionReceipt({ schemaVersion: 2, channel: plan.channel, version: plan.version,
    sourceSha: plan.sourceSha, baseSha, headSha, runId, runAttempt });
  return { receipt, commit: { message, tree, parents: [baseSha, plan.sourceSha],
    author: identity, committer: { ...identity } } };
}

export function verifyPromotionHead(git, plan, value, metadata) {
  const receipt = promotionReceipt(value);
  const prepared = preparePromotionHead(git, plan, receipt.baseSha, receipt.runId, receipt.runAttempt, metadata);
  if (prepared.receipt.headSha !== receipt.headSha) {
    throw new Error('The frozen promotion head differs from the validated source/base/plan.');
  }
  git(['merge-base', '--is-ancestor', receipt.baseSha, receipt.headSha]);
  git(['merge-base', '--is-ancestor', plan.sourceSha, receipt.headSha]);
  if (git(['rev-parse', `${receipt.headSha}^{tree}`]) !== prepared.commit.tree) {
    throw new Error('The frozen promotion head changed the validated candidate content.');
  }
  return prepared;
}

export async function preparePromotionCandidate(operations, plan, baseSha, runId, runAttempt, receipt) {
  const prepare = metadata => receipt ? verifyPromotionHead(operations.git, plan, receipt, metadata)
    : preparePromotionHead(operations.git, plan, baseSha, runId, runAttempt, metadata);
  try {
    return prepare();
  } catch (error) {
    if (!['PROMOTION_VERSION_METADATA_REQUIRED', 'PROMOTION_TREE_MERGE_FAILED'].includes(error.code) ||
        operations.git(['for-each-ref', '--format=%(objectname)', `refs/remotes/origin/${VERSION_LEDGER_BRANCH}`]) === '') {
      throw error;
    }
  }
  const { promotionVersionMetadata } = await import('../release/prepare-release-version.mjs');
  return prepare(await promotionVersionMetadata(operations.api, operations.git, plan, baseSha));
}

export function verifyPromotionTree(git, plan, baseSha, metadata) {
  git(['merge-base', '--is-ancestor', plan.sourceSha, `refs/remotes/origin/${plan.sourceBranch}`]);
  let target = baseSha;
  if (metadata !== undefined) {
    if (metadata.baseSha !== baseSha || typeof metadata.hasNonVersionChanges !== 'boolean' ||
        typeof metadata.normalizedSha !== 'string' ||
        !SHA.test(metadata.normalizedSha) ||
        git(['show', '--no-patch', '--format=%P', metadata.normalizedSha]) !== baseSha ||
        git(['diff', '--name-only', '-z', baseSha, metadata.normalizedSha], undefined, true)
          .split('\0').filter(Boolean).some(path => !VERSION_FILES.includes(path)) ||
        VERSION_FILES.some(path => git(['rev-parse', `${metadata.normalizedSha}:${path}`]) !==
          git(['rev-parse', `${plan.sourceSha}:${path}`]))) {
      throw new Error('Promotion metadata normalization differs from its proven target/source.');
    }
    target = metadata.normalizedSha;
  }
  let merged;
  try {
    merged = git(['merge-tree', '--write-tree', target, plan.sourceSha]).split(/\r?\n/)[0];
  } catch (cause) {
    throw Object.assign(new Error(cause.message, { cause }), { code: 'PROMOTION_TREE_MERGE_FAILED' });
  }
  const sourceTree = git(['rev-parse', `${plan.sourceSha}^{tree}`]);
  if (!SHA.test(merged) || merged !== sourceTree) {
    const error = new Error('Target changes are absent from the frozen candidate; backport fixes before promotion.');
    if (SHA.test(merged) && git(['diff', '--name-only', '-z', sourceTree, merged], undefined, true)
      .split('\0').filter(Boolean).every(path => VERSION_FILES.includes(path))) {
      error.code = 'PROMOTION_VERSION_METADATA_REQUIRED';
    }
    throw error;
  }
  if (git(['rev-parse', `${target}^{tree}`]) === merged && metadata?.hasNonVersionChanges !== true) {
    throw new Error('Candidate has no content changes against the target; do not manufacture an empty promotion PR.');
  }
  return merged;
}

export function branchWorkflowViolation(name, content) {
  const checkout = { uses: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    with: { 'fetch-depth': 0, 'persist-credentials': false } };
  const node = { uses: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
    with: { 'node-version': 22 } };
  const expected = name === 'branch-policy.yml' ? {
    name: 'Branch policy',
    on: {
      pull_request_target: { types: ['opened', 'reopened', 'synchronize', 'edited', 'ready_for_review'] }
    },
    permissions: { contents: 'read', actions: 'read' },
    concurrency: {
      group: '${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}',
      'cancel-in-progress': true
    },
    jobs: { verify: {
      name: BRANCH_CHECK, 'runs-on': 'ubuntu-latest', 'timeout-minutes': 10,
      steps: [{ ...checkout, with: { ...checkout.with, ref: '${{ github.workflow_sha }}' } }, node,
        { run: 'node tools/branches/check-branch-policy.mjs', env: { GH_TOKEN: '${{ github.token }}' } }]
    } }
  } : name === 'branch-promotion.yml' ? {
    name: 'Manual branch promotion',
    on: { workflow_dispatch: { inputs: {
      channel: { description: 'Target lane', required: true, type: 'choice', options: ['stage', 'release'] },
      version: { description: 'Planned stable version; does not change app version approval', required: true, type: 'string' },
      source_sha: { description: 'Full SHA at dispatch: master for stage, stage for release', required: true, type: 'string' }
    } } },
    permissions: { contents: 'read', actions: 'read' },
    concurrency: { group: 'branch-promotion-${{ inputs.channel }}', 'cancel-in-progress': false },
    jobs: {
      prepare: {
        name: PROMOTION_PREPARATION_JOB, 'runs-on': 'ubuntu-latest', 'timeout-minutes': 10,
        outputs: { plan: '${{ steps.plan.outputs.plan }}', plan_digest: '${{ steps.plan.outputs.plan_digest }}' },
        steps: [checkout, node,
          { id: 'plan', name: 'Require explicit activation and protected frozen input',
            run: 'npm run promote:branch -- --check',
            env: { GH_TOKEN: '${{ github.token }}', BRANCH_PROMOTION_ENABLED: '${{ vars.BRANCH_PROMOTION_ENABLED }}' } }]
      },
      validate: {
        name: `${PROMOTION_VALIDATION_JOB} (` + '${{ needs.prepare.outputs.plan_digest }}' + ')',
        needs: ['prepare'], 'runs-on': 'ubuntu-latest', 'timeout-minutes': 60,
        steps: [checkout, node,
          { name: 'Recheck the prepared source, target base and promotion head', run: 'npm run promote:branch -- --check',
            env: { GH_TOKEN: '${{ github.token }}', BRANCH_PROMOTION_ENABLED: '${{ vars.BRANCH_PROMOTION_ENABLED }}',
              PROMOTION_PLAN: '${{ needs.prepare.outputs.plan }}' } },
          { run: 'npm ci --ignore-scripts --no-audit --no-fund' },
          { run: 'npm ci --prefix tools/sql-editor-web' },
          { run: 'npm --prefix tools/sql-editor-web run install:browser -- --with-deps' },
          { run: 'npm run check:sql-editor' }]
      },
      create: {
        name: 'Open frozen promotion PR', needs: ['prepare', 'validate'],
        if: "github.ref == 'refs/heads/master' || github.ref == 'refs/heads/stage'",
        'runs-on': 'ubuntu-latest', 'timeout-minutes': 10,
        permissions: { contents: 'write', 'pull-requests': 'write', actions: 'read' },
        steps: [checkout, node,
          { run: 'npm run promote:branch -- --create', env: {
            GH_TOKEN: '${{ github.token }}',
            PROMOTION_PREFLIGHT_TOKEN: '${{ secrets.PROMOTION_PREFLIGHT_TOKEN }}',
            BRANCH_PROMOTION_ENABLED: '${{ vars.BRANCH_PROMOTION_ENABLED }}',
            PROMOTION_PLAN: '${{ needs.prepare.outputs.plan }}'
          } }]
      }
    }
  } : name === 'version-preparation.yml' ? versionPreparationWorkflow() : null;
  let document;
  if (typeof content !== 'string') return 'must use the exact reviewed canonical JSON workflow';
  const source = content.replaceAll('\r\n', '\n').trim();
  try { document = parseJsonDocument(source, 'branch workflow'); } catch {
    return 'must use the exact reviewed canonical JSON workflow';
  }
  return expected !== null && JSON.stringify(document, null, 2) === source &&
    JSON.stringify(document) === JSON.stringify(expected)
    ? null : 'must use the exact reviewed branch workflow without skipped validation or extra authority';
}

function versionPreparationWorkflow() {
  const checkout = {
    uses: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    with: { ref: '${{ github.workflow_sha }}', 'fetch-depth': 0, 'persist-credentials': false }
  };
  const node = { uses: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
    with: { 'node-version': 22 } };
  const enablement = {
    RELEASE_VERSIONING_ENABLED: '${{ vars.RELEASE_VERSIONING_ENABLED }}',
    BRANCH_PROMOTION_ENABLED: '${{ vars.BRANCH_PROMOTION_ENABLED }}'
  };
  return {
    name: 'Release version preparation',
    on: { workflow_run: { workflows: ['SQL editor checks'], types: ['completed'] } },
    permissions: { contents: 'read', actions: 'read' },
    concurrency: { group: 'release-version-preparation', 'cancel-in-progress': false, queue: 'max' },
    jobs: {
      prepare: {
        name: 'Prepare release version plan',
        if: "github.event.workflow_run.event == 'push' && github.event.workflow_run.conclusion == 'success' && " +
          "(github.event.workflow_run.head_branch == 'master' || github.event.workflow_run.head_branch == 'stage' || " +
          "startsWith(github.event.workflow_run.head_branch, 'release/')) && vars.RELEASE_VERSIONING_ENABLED == 'true'",
        'runs-on': 'ubuntu-latest', 'timeout-minutes': 10,
        outputs: { plan: '${{ steps.plan.outputs.plan }}', plan_digest: '${{ steps.plan.outputs.plan_digest }}',
          needed: '${{ steps.plan.outputs.needed }}' },
        steps: [checkout, node, { id: 'plan', run: 'node tools/release/prepare-release-version.mjs --check',
          env: { GH_TOKEN: '${{ github.token }}', ...enablement } }]
      },
      create: {
        name: 'Create release version PR (${{ needs.prepare.outputs.plan_digest }})',
        needs: ['prepare'], if: "needs.prepare.outputs.needed == 'true'",
        'runs-on': 'ubuntu-latest', 'timeout-minutes': 10,
        permissions: { contents: 'write', 'pull-requests': 'write', actions: 'read' },
        steps: [checkout, node, { run: 'node tools/release/prepare-release-version.mjs --create', env: {
          GH_TOKEN: '${{ github.token }}', PROMOTION_PREFLIGHT_TOKEN: '${{ secrets.PROMOTION_PREFLIGHT_TOKEN }}',
          ...enablement, VERSION_PLAN: '${{ needs.prepare.outputs.plan }}'
        } }]
      }
    }
  };
}

function safeBranch(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes('..') &&
    !value.includes('//') && !value.endsWith('/') &&
    value.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'));
}

function commandEnvironment(environment) {
  return Object.fromEntries(['PATH', 'SystemRoot', 'ComSpec', 'HOME', 'USERPROFILE', 'TEMP', 'TMP']
    .filter((key) => typeof environment[key] === 'string').map((key) => [key, environment[key]]));
}
