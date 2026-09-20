import { spawnSync } from 'node:child_process';

export const RELEASE_ENABLEMENT = Object.freeze({
  signingVariable: 'RELEASE_SIGNING_ENABLED',
  appGalleryVariable: 'RELEASE_AGC_ENABLED',
  enabledValue: 'true'
});

const OPERATION_VARIABLES = new Map([
  ['hostedCiReady', null],
  ['harReleaseReady', null],
  ['tagVersionReady', null],
  ['signingReady', RELEASE_ENABLEMENT.signingVariable],
  ['fallbackReady', RELEASE_ENABLEMENT.signingVariable],
  ['appGalleryReady', RELEASE_ENABLEMENT.appGalleryVariable]
]);
const COMMENT_ONLY = /^(?:\s|\/\/[^\r\n\u2028\u2029]*|\/\*(?:[^*]|\*(?!\/))*\*\/)*$/u;

export function defineReleaseOperation(capability, execute) {
  if (!OPERATION_VARIABLES.has(capability)) {
    throw new Error(`unknown release capability ${capability}`);
  }
  if (typeof execute !== 'function') {
    throw new TypeError('release operation must be a function');
  }

  return async function run({ root, environment = {} } = {}, adapter) {
    const variable = OPERATION_VARIABLES.get(capability);
    if (variable !== null && environment?.[variable] !== RELEASE_ENABLEMENT.enabledValue) {
      throw new Error(`${variable} must equal the exact string "true" for release activation`);
    }

    // Load only non-secret repository policy, after the enablement check.
    const { releaseConfigurationReadiness } = await import('./check-release-readiness.mjs');
    const readiness = await releaseConfigurationReadiness(root);
    if (readiness.violations.length > 0) {
      throw new Error(`Release activation failed:\n${readiness.violations.join('\n')}`);
    }
    const ready = capability === 'tagVersionReady'
      ? readiness.tagVersionReady
      : readiness.capabilities[capability];
    if (ready !== true) {
      throw new Error(`${capability} is required for release activation`);
    }
    return execute(adapter);
  };
}

export function releaseSourceViolation(content, capability) {
  if (COMMENT_ONLY.test(content)) {
    return null;
  }
  const prefix = "import { defineReleaseOperation } from './release-policy.mjs';\n\n" +
    `export const run = defineReleaseOperation('${capability}', async (adapter) => {\n`;
  const suffix = '\n});';
  const source = content.replaceAll('\r\n', '\n').trim();
  if (!source.startsWith(prefix) || !source.endsWith(suffix)) {
    return `must be inert comments or an import-safe defineReleaseOperation('${capability}', ...) declaration`;
  }
  const sourceViolation = moduleSyntaxViolation(source, 'ES module');
  if (sourceViolation !== null) {
    return sourceViolation;
  }
  const body = source.slice(prefix.length, -suffix.length);
  // A declaration cannot accept the call-closing ")" or argument "," of a wrapper breakout.
  return moduleSyntaxViolation(
    `async function releaseOperation(adapter) {\n${body}\n}\n`, 'guarded operation body');
}

function moduleSyntaxViolation(source, label) {
  const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: source,
    encoding: 'utf8',
    env: {},
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true
  });
  if (result.error !== undefined || result.signal !== null || result.status === null) {
    return `could not complete its bounded ${label} syntax check`;
  }
  return result.status === 0 ? null : `must contain valid ${label} syntax`;
}

export function isDormantReleaseWorkflow(content) {
  const source = content.replaceAll('\r\n', '\n').trim();
  let workflow;
  try {
    workflow = JSON.parse(source);
  } catch {
    return false;
  }
  // Canonical JSON is a deliberately narrow YAML subset: no aliases or duplicate keys.
  if (JSON.stringify(workflow, null, 2) !== source || !isObject(workflow) ||
    source.includes('${{') ||
    Object.keys(workflow).some((key) => !['name', 'on', 'permissions', 'jobs'].includes(key))) {
    return false;
  }
  if (!isObject(workflow.on) ||
    Object.keys(workflow.on).length !== 1 ||
    !Object.hasOwn(workflow.on, 'workflow_dispatch') ||
    (workflow.on.workflow_dispatch !== null && !emptyObject(workflow.on.workflow_dispatch)) ||
    !emptyObject(workflow.permissions) ||
    !isObject(workflow.jobs) || Object.keys(workflow.jobs).length === 0) {
    return false;
  }
  return Object.values(workflow.jobs).every((job) =>
    isObject(job) && job.if === false &&
    !Object.hasOwn(job, 'secrets') && !Object.hasOwn(job, 'environment') &&
    (!Object.hasOwn(job, 'permissions') || emptyObject(job.permissions)));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emptyObject(value) {
  return isObject(value) && Object.keys(value).length === 0;
}
