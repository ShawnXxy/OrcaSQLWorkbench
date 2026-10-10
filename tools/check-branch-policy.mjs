#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BRANCH_REPOSITORY, branchGit, branchGithub, pullRequestRoute, pushRoute,
  readBranchEvent, validatePromotionRun, verifyPromotionHead
} from './branch-policy.mjs';

export async function checkBranchPolicy(event, environment, adapters) {
  if (environment.GITHUB_REPOSITORY !== BRANCH_REPOSITORY) {
    throw new Error('Branch policy must run in the configured repository.');
  }
  if (environment.GITHUB_EVENT_NAME === 'push') return pushRoute(event);
  if (environment.GITHUB_EVENT_NAME !== 'pull_request') {
    throw new Error('Branch policy accepts only pull_request and lifecycle push events.');
  }
  const route = pullRequestRoute(event);
  if (route.kind === 'promotion') {
    const operations = typeof adapters === 'function' ? adapters() : adapters;
    await validatePromotionRun(operations.api, route, route.receipt, true);
    verifyPromotionHead(operations.git, route, route.receipt);
  }
  return route;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 2) throw new Error('Branch policy takes its input only from the GitHub event.');
    const result = await checkBranchPolicy(await readBranchEvent(process.env), process.env, () => ({
      git: branchGit(process.cwd(), process.env), api: branchGithub(process.env)
    }));
    console.log(`Branch policy passed: ${result.kind}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
