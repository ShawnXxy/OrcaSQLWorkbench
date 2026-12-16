import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';
import { BRANCH_CHECK, BRANCH_REPOSITORY } from './branch-policy.mjs';
import { readFileForReplacement } from '../shared/release-io.mjs';

const PREFIX = `repos/${BRANCH_REPOSITORY}`;

export async function protectedBranches(api, names, requireBypassCheck) {
  const branches = new Map();
  const rulesetIds = new Set();
  for (const name of names) {
    const branch = await api('GET', `${PREFIX}/branches/${encodeURIComponent(name)}`);
    if (branch.name !== name || branch.protected !== true || !/^[0-9a-f]{40}$/.test(branch.commit?.sha ?? '')) {
      throw new Error(`Protected branch ${name} must already exist; initialization is an owner operation.`);
    }
    const rules = await api('GET', `${PREFIX}/rules/branches/${encodeURIComponent(name)}`);
    if (!Array.isArray(rules) || !['pull_request', 'non_fast_forward', 'deletion']
      .every(type => rules.some(rule => rule.type === type)) ||
        !rules.some(rule => rule.type === 'required_status_checks' &&
          rule.parameters?.strict_required_status_checks_policy === true &&
          rule.parameters.required_status_checks?.some(check => check.context === BRANCH_CHECK))) {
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

export async function writePermissions(api, writer) {
  const permissions = await api('GET', `${PREFIX}/actions/permissions/workflow`);
  // Ignore GET /repos permissions.push (false for job-scoped GITHUB_TOKEN); workflow policy and GitHub enforce write scopes.
  const writerRepository = await writer('GET', PREFIX);
  if (permissions.can_approve_pull_request_reviews !== true ||
      writerRepository.full_name !== BRANCH_REPOSITORY) {
    throw new Error('Actions PR creation and the job write permissions must be ready before any branch/PR write.');
  }
}

export async function writeWorkflowOutputs(contents, environment) {
  const path = environment.GITHUB_OUTPUT;
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('GITHUB_OUTPUT must identify the runner output file for the prepared promotion plan.');
  }
  const snapshot = await readFileForReplacement(dirname(path), basename(path), 64 * 1024);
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
