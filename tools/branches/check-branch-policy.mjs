#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BRANCH_REPOSITORY, branchGit, branchGithub, pullRequestRoute,
  preparePromotionCandidate, readBranchEvent, validatePromotionRun
} from './branch-policy.mjs';

export async function checkBranchPolicy(event, environment, adapters) {
  if (environment.GITHUB_REPOSITORY !== BRANCH_REPOSITORY) {
    throw new Error('Branch policy must run in the configured repository.');
  }
  if (environment.GITHUB_EVENT_NAME !== 'pull_request_target' ||
      environment.GITHUB_REF !== 'refs/heads/master' ||
      environment.GITHUB_WORKFLOW_REF !==
        `${BRANCH_REPOSITORY}/.github/workflows/branch-policy.yml@refs/heads/master` ||
      event?.repository?.default_branch !== 'master' ||
      typeof environment.GITHUB_WORKFLOW_SHA !== 'string' ||
      !/^[0-9a-f]{40}$/.test(environment.GITHUB_WORKFLOW_SHA)) {
    throw new Error('Branch policy accepts only trusted pull_request_target events from the master workflow.');
  }
  const route = pullRequestRoute(event);
  const operations = typeof adapters === 'function' ? adapters() : adapters;
  if (operations.git(['rev-parse', 'HEAD']) !== environment.GITHUB_WORKFLOW_SHA ||
      operations.git(['status', '--porcelain', '--untracked-files=all']) !== '') {
    throw new Error('Branch policy requires a clean checkout of the trusted workflow commit.');
  }
  if (route.kind === 'promotion') {
    await validatePromotionRun(operations.api, route, route.receipt, true);
    await preparePromotionCandidate(operations, route, route.receipt.baseSha,
      route.receipt.runId, route.receipt.runAttempt, route.receipt);
  }
  if (route.kind === 'version-preparation') {
    const { waitForVersionProducer, verifyVersionPreparation } = await import('../release/prepare-release-version.mjs');
    await waitForVersionProducer(operations.api, route.receipt, operations);
    await verifyVersionPreparation(route.receipt, operations);
  }
  return route;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 2) throw new Error('Branch policy takes its input only from the GitHub event.');
    const event = await readBranchEvent(process.env);
    const result = await checkBranchPolicy(event, process.env, () => ({
      git: branchGit(process.cwd(), process.env),
      api: (...args) => branchGithub(process.env)(...args)
    }));
    console.log(`Branch policy passed: ${result.kind}.`);
    console.log(`Head: ${event.pull_request.head.sha}\nBase: ${event.pull_request.base.sha}\n` +
      `Policy: ${process.env.GITHUB_WORKFLOW_SHA}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
