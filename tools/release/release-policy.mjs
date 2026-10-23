import { spawnSync } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const RELEASE_ENABLEMENT = Object.freeze({
  signingVariable: 'RELEASE_SIGNING_ENABLED',
  appGalleryVariable: 'RELEASE_AGC_ENABLED',
  enabledValue: 'true'
});

const OPERATION_VARIABLES = new Map([
  ['appBuildReady', null],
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

  return async function run({ root = DEFAULT_ROOT, environment = {} } = {}, adapter) {
    const variable = OPERATION_VARIABLES.get(capability);
    if (variable !== null && environment?.[variable] !== RELEASE_ENABLEMENT.enabledValue) {
      throw new Error(`${variable} must equal the exact string "true" for release activation`);
    }

    // Load only non-secret repository policy, after the enablement check.
    const { releaseConfigurationReadiness } = await import('./check-release-readiness.mjs');
    const admittedRoot = resolve(root);
    const identity = await releaseRootIdentity(admittedRoot);
    let verifyPolicy;
    const verifyAdmission = async (check) => {
      await releaseRootIdentity(admittedRoot, identity);
      if (check !== undefined) {
        try {
          await check();
        } catch {
          throw policyChanged();
        }
      }
    };
    const verifyRoot = () => verifyAdmission(verifyPolicy);
    const readiness = await releaseConfigurationReadiness(admittedRoot);
    await verifyRoot();
    if (readiness.violations.length > 0) {
      throw new Error(`Release activation failed:\n${readiness.violations.join('\n')}`);
    }
    const ready = capability === 'tagVersionReady'
      ? readiness.tagVersionReady
      : readiness.capabilities[capability];
    if (ready !== true) {
      throw new Error(`${capability} is required for release activation`);
    }
    if (typeof readiness.verifyPolicy !== 'function') throw policyChanged();
    verifyPolicy = readiness.verifyPolicy;
    const versionOperations = {};
    if (capability === 'tagVersionReady') {
      let profile = readiness.appProfileSnapshot;
      verifyPolicy = async () => {
        await readiness.verifyVersionPolicy();
        await profile.verifyUnchanged();
      };
      versionOperations.readAppProfile = {
        value: async () => {
          await verifyRoot();
          return {
            path: profile.path, bytes: Buffer.from(profile.bytes), mode: profile.mode,
            identity: profile.identity, verifyParents: profile.verifyParents
          };
        }
      };
      versionOperations.replaceVersionFiles = {
        value: async (changes, rename) => {
          await verifyRoot();
          const appChange = changes.find((item) => item.path === 'AppScope/app.json5');
          if (appChange !== undefined &&
            (appChange.identity?.ino !== profile.identity.ino ||
              appChange.identity?.dev !== profile.identity.dev ||
              appChange.mode !== profile.mode || !appChange.before.equals(profile.bytes))) {
            throw policyChanged();
          }
          const { replaceFiles } = await import('../shared/release-io.mjs');
          // The transaction owns mutable profile checks; other admitted inputs stay immutable.
          const snapshots = await replaceFiles(admittedRoot, changes, rename,
            () => verifyAdmission(readiness.verifyVersionPolicy));
          const replacement = snapshots.find((item) => item.path === 'AppScope/app.json5');
          if (replacement !== undefined) profile = replacement.snapshot;
          await verifyRoot();
        }
      };
    }
    await verifyRoot();
    const result = await execute(typeof adapter === 'function'
      ? async () => {
        await verifyRoot();
        return bindAdapterRoot(admittedRoot, await adapter(), verifyRoot, versionOperations);
      }
      : await bindAdapterRoot(admittedRoot, adapter, verifyRoot, versionOperations));
    await verifyRoot();
    return result;
  };
}

export async function releaseRootIdentity(root, expected) {
  try {
    const metadata = await lstat(root, { bigint: true });
    if (!metadata.isDirectory() || metadata.isSymbolicLink() ||
      relative(root, await realpath(root)) !== '' ||
      (expected && (metadata.ino !== expected.ino || metadata.dev !== expected.dev))) {
      throw new Error('release root identity changed');
    }
    return Object.freeze({ ino: metadata.ino, dev: metadata.dev });
  } catch {
    throw rootMismatch();
  }
}

async function bindAdapterRoot(root, adapter, verifyRoot, versionOperations) {
  let bound;
  try {
    if (adapter === null || typeof adapter !== 'object' || Array.isArray(adapter)) {
      throw new Error('invalid adapter');
    }
    const adapterRoot = adapter.root;
    if (typeof adapterRoot !== 'string' || !isAbsolute(adapterRoot) ||
      relative(root, resolve(adapterRoot)) !== '') {
      throw new Error('different adapter root');
    }
    // Pin the admitted root without evaluating unrelated lazy adapter properties.
    bound = Object.create(Object.getPrototypeOf(adapter), {
      ...Object.getOwnPropertyDescriptors(adapter),
      root: { value: root, enumerable: true },
      verifyRoot: { value: verifyRoot },
      ...versionOperations
    });
  } catch {
    throw rootMismatch();
  }
  await verifyRoot();
  return bound;
}

function policyChanged() {
  const error = new Error('Release approval policy changed after admission');
  error.code = 'RELEASE_POLICY_CHANGED';
  return error;
}

function rootMismatch() {
  const error = new Error('Release adapter root must match the admitted repository');
  error.code = 'RELEASE_ROOT_MISMATCH';
  return error;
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

export function isGuardedUnsignedWorkflow(content) {
  const source = content.replaceAll('\r\n', '\n').trim();
  let workflow;
  try { workflow = JSON.parse(source); } catch { return false; }
  if (JSON.stringify(workflow, null, 2) !== source || !isObject(workflow) ||
      Object.keys(workflow).some((key) => !['name', 'on', 'permissions', 'jobs'].includes(key)) ||
      JSON.stringify(workflow.on) !== '{"workflow_dispatch":null}' ||
      JSON.stringify(workflow.permissions) !== '{"contents":"read"}' ||
      !isObject(workflow.jobs) || Object.keys(workflow.jobs).join() !== 'unsigned-build') return false;
  const job = workflow.jobs['unsigned-build'];
  if (!isObject(job) || Object.keys(job).some((key) =>
    !['if', 'runs-on', 'timeout-minutes', 'steps'].includes(key)) ||
      job.if !== "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master'" ||
      job['runs-on'] !== 'windows-2022' || job['timeout-minutes'] !== 60 ||
      !Array.isArray(job.steps)) return false;
  const expected = [
    { uses: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      with: { 'persist-credentials': false } },
    { uses: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
      with: { 'node-version': 22 } },
    { name: 'Require approved toolchain acquisition before setup',
      shell: 'pwsh', run: 'node tools/release/check-release-readiness.mjs --require-hosted-ci-ready' },
    { name: 'Restore locked tooling without lifecycle scripts',
      shell: 'pwsh', run: 'npm ci --ignore-scripts --no-audit --no-fund' },
    { uses: 'actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3',
      with: { distribution: 'temurin', 'java-version': '21.0.8+9' } },
    { name: 'Build unsigned HAP with pinned ArkDB HAR', shell: 'pwsh', run: 'npm run build:unsigned-ci' },
    { uses: 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
      with: { name: 'orcasql-unsigned',
        path: 'build/ci-unsigned/arkdb-mysql-1.0.1.har\nbuild/ci-unsigned/entry-default-unsigned.hap\nbuild/ci-unsigned/manifest.json',
        'if-no-files-found': 'error', 'retention-days': 7 } }
  ];
  return JSON.stringify(job.steps) === JSON.stringify(expected);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emptyObject(value) {
  return isObject(value) && Object.keys(value).length === 0;
}
