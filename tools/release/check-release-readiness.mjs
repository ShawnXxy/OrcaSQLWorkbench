#!/usr/bin/env node
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deliveryReadiness } from './delivery-readiness.mjs';
import { parseJsonDocument, readFileForReplacement, readFileWithin } from '../shared/release-io.mjs';
import { branchWorkflowViolation } from '../branches/branch-policy.mjs';
import {
  isDormantReleaseWorkflow,
  isGuardedUnsignedWorkflow,
  RELEASE_ENABLEMENT,
  releaseSourceViolation
} from './release-policy.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EXPECTED_SIGNING_VARIABLE = RELEASE_ENABLEMENT.signingVariable;
const EXPECTED_AGC_VARIABLE = RELEASE_ENABLEMENT.appGalleryVariable;
const EXPECTED_ENABLED_VALUE = RELEASE_ENABLEMENT.enabledValue;
const BASELINE_WORKFLOWS = new Set([
  'copilot-pr-review.yml',
  'privacy-policy-sync.yml',
  'signing-secrets.yml',
  'sql-editor-checks.yml'
]);
const PLANNED_WORKFLOWS = new Map([
  ['build.yml', {
    readiness: 'hostedCiReady',
    message: 'build.yml requires hosted CI readiness'
  }],
  ['release.yml', {
    readiness: 'harReleaseReady',
    message: 'release.yml requires HAR release readiness'
  }]
]);
const BASELINE_TOOL_PATHS = new Set([
  'checks/check-architecture.mjs',
  'checks/check-architecture.test.mjs',
  'checks/check-app-theme.test.mjs',
  'evidence/check-connector-evidence.mjs',
  'evidence/check-connector-evidence.test.mjs',
  'evidence/check-editor-device-evidence.mjs',
  'evidence/check-editor-device-evidence.test.mjs',
  'checks/check-localization.test.mjs',
  'evidence/check-mysql-v1-code-complete.mjs',
  'evidence/check-mysql-v1-code-complete.test.mjs',
  'evidence/check-mysql-v1-evidence.mjs',
  'evidence/check-mysql-v1-evidence.test.mjs',
  'checks/check-ohos-test-layout.mjs',
  'checks/check-ohos-test-layout.test.mjs',
  'release/check-release-readiness.mjs',
  'checks/check-signing-secrets.mjs',
  'checks/check-signing-secrets.test.mjs',
  'release/delivery-readiness.mjs',
  'release/delivery-readiness.test.mjs',
  'evidence/project-mysql-v1-evidence.mjs',
  'evidence/project-mysql-v1-evidence.test.mjs',
  'release/release-policy.mjs',
  'release/release-workflow.test.mjs',
  'harmonyos/run-hvigor.mjs',
  'harmonyos/run-hvigor.test.mjs',
  'harmonyos/run-ohos-tests.mjs',
  'harmonyos/run-ohos-tests.test.mjs',
  'shared/source-fingerprint.mjs',
  'shared/source-fingerprint.test.mjs',
  'sql-editor-web/scripts/build-lib.mjs',
  'sql-editor-web/scripts/build.mjs',
  'sql-editor-web/scripts/check-generated.mjs',
  'sql-editor-web/scripts/test.mjs'
]);
const REVIEWED_TOOL_PATHS = new Set([
  'checks/check-arkdb-driver.mjs',
  'checks/check-arkdb-driver.test.mjs',
  'resources/sync-privacy-policy.mjs',
  'resources/sync-privacy-policy.test.mjs',
  'resources/export-appgallery-icon.mjs',
  'resources/export-appgallery-icon.test.mjs',
  'branches/branch-policy.mjs',
  'branches/branch-policy.test.mjs',
  'branches/branch-workflow.mjs',
  'branches/check-branch-policy.mjs',
  'branches/promote-branch.mjs',
  'branches/promote-branch.test.mjs',
  'release/release-version.mjs',
  'release/release-version.test.mjs',
  'release/prepare-release-version.mjs',
  'release/prepare-release-version.test.mjs',
  'release/app-release-artifact.mjs',
  'release/app-release-artifact.test.mjs',
  'release/invoke-local-app-release.ps1',
  'release/invoke-local-app-release.test.mjs',
  'evidence/audit-mysql-v1-logs.mjs',
  'evidence/audit-mysql-v1-logs.test.mjs',
  'evidence/mysql-v1-campaign.mjs',
  'evidence/mysql-v1-campaign.test.mjs',
  'test-fixtures/mysql-v1-campaign-fixtures.mjs',
  'evidence/mysql-v1-evidence-input.mjs',
  'evidence/mysql-v1-evidence-input.test.mjs',
  'evidence/mysql-v1-hdc-install.mjs',
  'evidence/mysql-v1-hdc-install.test.mjs',
  'test-fixtures/mysql-v1-verifier-test-fixtures.mjs',
  'release/release-cli.mjs',
  'release/release-cli.test.mjs',
  'release/release-credentials.mjs',
  'release/release-credentials.test.mjs',
  'shared/release-io.mjs',
  'shared/release-io.test.mjs',
  'release/sdk-signing-provider.mjs',
  'release/sdk-signing-provider.test.mjs',
  'release/toolchain-zip.mjs',
  'release/toolchain-zip.test.mjs',
  'test-fixtures/toolchain-test-fixtures.mjs',
  'evidence/verify-mysql-v1-migration.mjs',
  'evidence/verify-mysql-v1-migration.test.mjs'
]);
const PLANNED_RELEASE_TOOLS = new Map([
  ['release/build-app.mjs', {
    kind: 'guarded-source',
    capability: 'appBuildReady'
  }],
  ['release/build-app.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/build-unsigned.mjs', {
    kind: 'guarded-source',
    capability: 'hostedCiReady'
  }],
  ['release/build-unsigned.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/agc-publish.mjs', {
    kind: 'guarded-source',
    capability: 'appGalleryReady'
  }],
  ['release/agc-publish.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/materialize-signing.mjs', {
    kind: 'guarded-source',
    capability: 'signingReady'
  }],
  ['release/materialize-signing.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/run-fallback-signing.mjs', {
    kind: 'guarded-source',
    capability: 'fallbackReady'
  }],
  ['release/run-fallback-signing.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/setup-harmonyos.mjs', {
    kind: 'guarded-source',
    capability: 'hostedCiReady'
  }],
  ['release/setup-harmonyos.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/release-har.mjs', {
    kind: 'guarded-source',
    capability: 'harReleaseReady'
  }],
  ['release/release-har.test.mjs', {
    kind: 'offline-test'
  }],
  ['release/set-app-version.mjs', {
    kind: 'guarded-source',
    capability: 'tagVersionReady'
  }],
  ['release/set-app-version.test.mjs', {
    kind: 'offline-test'
  }]
]);
const IGNORED_TOOL_DIRECTORIES = new Set(['build', 'coverage', 'dist', 'node_modules']);
const REQUIREMENT_FLAGS = new Map([
  ['--require-app-build-ready', 'appBuildReady'],
  ['--require-hosted-ci-ready', 'hostedCiReady'],
  ['--require-har-release-ready', 'harReleaseReady'],
  ['--require-signing-ready', 'signingReady'],
  ['--require-fallback-ready', 'fallbackReady'],
  ['--require-appgallery-ready', 'appGalleryReady']
]);
const DELIVERY_CAPABILITIES = [
  'hostedCiReady',
  'harReleaseReady',
  'signingReady',
  'fallbackReady',
  'appGalleryReady'
];

export async function releaseReadinessViolations(root = DEFAULT_ROOT) {
  return (await releaseConfigurationReadiness(root)).violations;
}

export async function releaseReadiness(root = DEFAULT_ROOT) {
  const configuration = await releaseConfigurationReadiness(root);
  const delivery = await deliveryReadiness(root, configuration.capabilities, configuration.violations);
  try {
    await configuration.verifyPolicy?.();
  } catch {
    configuration.violations.push('release approval policy changed during readiness verification');
    delivery.configurationReady = false;
    delivery.deliveryReady = false;
  }
  return { ...configuration, delivery };
}

export async function releaseConfigurationReadiness(root = DEFAULT_ROOT) {
  const repositoryRoot = resolve(root);
  const violations = [];
  const policySnapshots = [];
  const profileSnapshots = [];
  const directorySnapshots = [];
  const blockedCapabilities = {
    appBuildReady: false,
    hostedCiReady: false,
    harReleaseReady: false,
    signingReady: false,
    fallbackReady: false,
    appGalleryReady: false
  };
  const prerequisites = await readJson(
    repositoryRoot, 'release/config/release-prerequisites.json',
    'release prerequisites',
    violations, policySnapshots
  );
  const toolchain = await readJson(
    repositoryRoot, 'release/config/toolchain-evidence.json',
    'toolchain evidence',
    violations, policySnapshots
  );
  const appProfile = await readText(
    repositoryRoot, 'AppScope/app.json5',
    'application profile',
    violations, profileSnapshots
  );
  const buildProfile = await readText(
    repositoryRoot, 'build-profile.json5',
    'build profile',
    violations, policySnapshots
  );

  if (prerequisites === null || toolchain === null ||
    appProfile === null || buildProfile === null) {
    return { capabilities: blockedCapabilities, tagVersionReady: false, violations };
  }

  if (prerequisites.schemaVersion !== 1) {
    violations.push('release prerequisites: schemaVersion must equal 1');
  }
  if (toolchain.schemaVersion !== 1) {
    violations.push('toolchain evidence: schemaVersion must equal 1');
  }
  const appProfileValues = parseJson5App(
    appProfile,
    'AppScope/app.json5',
    violations
  );
  const buildProfileValues = parseJson5App(
    buildProfile,
    'build-profile.json5',
    violations
  );

  const enablement = objectValue(prerequisites.enablement);
  if (enablement.signingVariable !== EXPECTED_SIGNING_VARIABLE) {
    violations.push(
      `signing enablement variable must be ${EXPECTED_SIGNING_VARIABLE}`);
  }
  if (enablement.appGalleryVariable !== EXPECTED_AGC_VARIABLE) {
    violations.push(
      `AppGallery enablement variable must be ${EXPECTED_AGC_VARIABLE}`);
  }
  if (enablement.enabledValue !== EXPECTED_ENABLED_VALUE) {
    violations.push('enabled value must be the exact string "true"');
  }

  const tagVersionPolicy = objectValue(prerequisites.tagVersionPolicy);
  const tagVersionReady = approvedSectionReady(
    tagVersionPolicy,
    [
      ['tagPattern', 'non-empty string'],
      ['versionNameMapping', 'non-empty string'],
      ['versionCodeMapping', 'non-empty string'],
      ['maximumVersionCode', 'positive integer'],
      ['preReleasePolicy', 'non-empty string'],
      ['updateCorePackageVersion', 'boolean'],
      ['references', 'non-empty string array']
    ],
    'tag/version policy',
    violations
  );

  const githubRelease = objectValue(prerequisites.githubRelease);
  const githubReleaseReady = approvedSectionReady(
    githubRelease,
    [
      ['idempotencyRule', 'non-empty string'],
      ['references', 'non-empty string array']
    ],
    'GitHub Release contract',
    violations
  );

  const signing = objectValue(prerequisites.signing);
  const signingReady = approvedLaneReady(
    signing,
    [
      ['configurationFields', 'non-empty string array'],
      ['fileTypes', 'non-empty string array'],
      ['secretNames', 'non-empty string array'],
      ['encoding', 'non-empty string'],
      ['materializationProcedure', 'non-empty string'],
      ['cleanupProcedure', 'non-empty string'],
      ['verificationCommand', 'non-empty string'],
      ['references', 'non-empty string array'],
      ['primaryMechanism', 'non-empty string'],
    ],
    [
      'configurationFields',
      'fileTypes',
      'secretNames',
      'encoding',
      'materializationProcedure',
      'cleanupProcedure',
      'verificationCommand',
      'primaryMechanism'
    ],
    'primary signing contract',
    violations
  );
  const fallbackReady = approvedLaneReady(
    signing,
    [
      ['fallbackMechanism', 'non-empty string'],
      ['fallbackTrigger', 'non-empty string'],
      ['references', 'non-empty string array']
    ],
    ['fallbackMechanism', 'fallbackTrigger'],
    'fallback signing contract',
    violations
  );

  const appGallery = objectValue(prerequisites.appGallery);
  const appGalleryReady = approvedSectionReady(
    appGallery,
    [
      ['applicationId', 'non-empty string'],
      ['vendor', 'non-empty string'],
      ['destination', 'non-empty string'],
      ['acceptedArtifactType', 'non-empty string'],
      ['secretNames', 'non-empty string array'],
      ['clientIdentity', 'non-empty string'],
      ['authenticationProcedure', 'non-empty string'],
      ['endpoints', 'non-empty string array'],
      ['artifactSizeLimitBytes', 'positive integer'],
      ['retryableStatuses', 'non-empty array'],
      ['maximumRetries', 'positive integer'],
      ['idempotencyRule', 'non-empty string'],
      ['successStatus', 'non-empty string'],
      ['successVerification', 'non-empty string'],
      ['references', 'non-empty string array']
    ],
    'AppGallery contract',
    violations
  );

  const applicationIdentity = objectValue(prerequisites.applicationIdentity);
  let applicationIdentityReady = approvedSectionReady(applicationIdentity, [
    ['bundleName', 'non-empty string'], ['vendor', 'non-empty string'],
    ['artifactType', 'non-empty string'], ['references', 'non-empty string array']
  ], 'application identity', violations);
  if (applicationIdentityReady && (applicationIdentity.artifactType !== 'app' ||
      !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(applicationIdentity.bundleName) ||
      applicationIdentity.bundleName.length > 128 || applicationIdentity.vendor.length > 128 ||
      /[\u0000-\u001f\u007f]/u.test(applicationIdentity.vendor))) {
    violations.push('application identity: a supported bundleName, vendor and app artifactType are required');
    applicationIdentityReady = false;
  }
  if (applicationIdentityReady && (appProfileValues?.bundleName !== applicationIdentity.bundleName ||
      appProfileValues?.vendor !== applicationIdentity.vendor)) {
    violations.push('application identity: AppScope/app.json5 must match the approved bundleName and vendor');
    applicationIdentityReady = false;
  }
  if (applicationIdentity.approved === true && appGalleryReady &&
      (appGallery.vendor !== applicationIdentity.vendor ||
        appGallery.acceptedArtifactType !== applicationIdentity.artifactType)) {
    violations.push('AppGallery contract must agree with the approved application identity');
  }
  const localAppBuild = objectValue(prerequisites.localAppBuild);
  let localAppBuildReady = approvedSectionReady(localAppBuild, [
    ['source', 'non-empty string'], ['platform', 'non-empty string'],
    ['sdkVersion', 'non-empty string'], ['apiLevel', 'positive integer'],
    ['product', 'non-empty string'], ['buildMode', 'non-empty string'],
    ['references', 'non-empty string array']
  ], 'local APP build', violations);
  if (localAppBuildReady && (localAppBuild.source !== 'installed-deveco' ||
      localAppBuild.platform !== 'win32' || localAppBuild.sdkVersion !== '26.0.0.105' ||
      localAppBuild.apiLevel !== 26 || localAppBuild.product !== 'default' ||
      localAppBuild.buildMode !== 'release')) {
    violations.push('local APP build: the inspected Windows API-26 default release contract is required');
    localAppBuildReady = false;
  }
  const unsignedProfileReady = Array.isArray(buildProfileValues?.signingConfigs) &&
    buildProfileValues.signingConfigs.length === 0;
  const appBuildReady = applicationIdentityReady && localAppBuildReady && tagVersionReady && unsignedProfileReady;
  const hostedCiReady = toolchain.hostedConfigurationReady === true;
  const harReleaseReady =
    hostedCiReady && tagVersionReady && githubReleaseReady;
  const capabilities = {
    appBuildReady,
    hostedCiReady,
    harReleaseReady,
    signingReady,
    fallbackReady,
    appGalleryReady
  };
  const workflowNames = await directoryFileNames(
    join(repositoryRoot, '.github', 'workflows'),
    'workflow directory',
    violations, directorySnapshots
  );
  for (const name of workflowNames) {
    const content = await readText(
      repositoryRoot, `.github/workflows/${name}`, name, violations, policySnapshots);
    if (name === 'branch-policy.yml' || name === 'branch-promotion.yml' || name === 'version-preparation.yml') {
      if (content !== null) {
        const violation = branchWorkflowViolation(name, content);
        if (violation !== null) violations.push(`${name} ${violation}`);
      }
      continue;
    }
    if (BASELINE_WORKFLOWS.has(name)) {
      continue;
    }
    const planned = PLANNED_WORKFLOWS.get(name);
    if (planned !== undefined) {
      if (!capabilities[planned.readiness]) {
        if (content !== null && !isDormantReleaseWorkflow(content) &&
            !(name === 'build.yml' && isGuardedUnsignedWorkflow(content))) {
          violations.push(`${planned.message} unless explicitly dormant ` +
            '(canonical JSON, manual trigger, no credentials/expressions, all jobs if: false)');
        }
      }
      continue;
    }
    if (/\.ya?ml$/i.test(name)) {
      violations.push(`unexpected workflow ${name}`);
    }
  }

  if (!signingReady && buildProfileValues !== null) {
    if (!Array.isArray(buildProfileValues.signingConfigs) ||
      buildProfileValues.signingConfigs.length !== 0) {
      violations.push(
        'build-profile.json5 signingConfigs must remain empty until signing is approved');
    }
  }

  const toolPaths = await recursiveFilePaths(
    join(repositoryRoot, 'tools'),
    'tools directory',
    violations, directorySnapshots
  );
  for (const path of toolPaths) {
    if (!/\.mjs$/i.test(path)) {
      continue;
    }
    if (BASELINE_TOOL_PATHS.has(path) || REVIEWED_TOOL_PATHS.has(path)) {
      if (!path.endsWith('.test.mjs')) {
        await readText(repositoryRoot, `tools/${path}`, `tools/${path}`, violations, policySnapshots);
      }
      continue;
    }
    const planned = PLANNED_RELEASE_TOOLS.get(path);
    if (planned?.kind === 'offline-test') {
      continue;
    }
    if (planned?.kind === 'guarded-source') {
      const content = await readText(
        repositoryRoot, `tools/${path}`, `tools/${path}`, violations, policySnapshots);
      if (content !== null) {
        const violation = releaseSourceViolation(content, planned.capability);
        if (violation !== null) {
          violations.push(`tools/${path} ${violation}`);
        }
      }
      continue;
    }
    violations.push(`unlisted executable tool tools/${path}`);
  }

  if (appProfileValues !== null) {
    const vendor = appProfileValues.vendor;
    if (!applicationIdentityReady && !appGalleryReady && vendor !== 'example') {
      violations.push(
        'AppScope/app.json5 vendor must remain "example" until the AppGallery owner value is approved');
    } else if (appGalleryReady && vendor !== appGallery.vendor) {
      violations.push(
        'AppScope/app.json5 vendor must match the approved AppGallery owner value');
    }
  }

  const appProfileSnapshot = profileSnapshots[0].snapshot;
  const verifyVersionPolicy = async () => {
    for (const snapshot of directorySnapshots) {
      if (snapshot.identity === null) {
        try {
          await lstat(snapshot.path);
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        throw new Error('release directory inventory changed');
      }
      const current = await lstat(snapshot.path, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() ||
        current.ino !== snapshot.identity.ino || current.dev !== snapshot.identity.dev) {
        throw new Error('release directory inventory identity changed');
      }
      const entries = await inventoryEntries(snapshot.path,
        await readdir(snapshot.path, { withFileTypes: true }), snapshot.ignoreGenerated);
      if (entries.length !== snapshot.entries.length ||
        entries.some((entry, index) => entry !== snapshot.entries[index])) {
        throw new Error('release directory inventory changed');
      }
    }
    for (const { snapshot } of policySnapshots) {
      try {
        await snapshot.verifyUnchanged();
      } catch {
        throw new Error('release approval policy or reviewed source changed');
      }
    }
  };
  const verifyPolicy = async () => {
    await verifyVersionPolicy();
    await appProfileSnapshot.verifyUnchanged();
  };
  try {
    await verifyPolicy();
  } catch {
    violations.push('release approval policy changed during readiness verification');
  }
  return Object.defineProperties({ capabilities, tagVersionReady, violations }, {
    verifyPolicy: { value: verifyPolicy },
    verifyVersionPolicy: { value: verifyVersionPolicy },
    appProfileSnapshot: { value: appProfileSnapshot }
  });
}

function approvedSectionReady(section, requirements, label, violations) {
  if (section.approved !== true) {
    return false;
  }

  let ready = true;
  for (const [field, type] of requirements) {
    if (!matchesRequirement(section[field], type)) {
      violations.push(`${label}: ${field} must be a ${type} when approved`);
      ready = false;
    }
  }
  return ready;
}

function approvedLaneReady(section, requirements, activationFields, label, violations) {
  if (section.approved !== true) {
    return false;
  }
  if (activationFields.every((field) => !configuredValue(section[field]))) {
    return false;
  }
  return approvedSectionReady(section, requirements, label, violations);
}

function configuredValue(value) {
  if (value === null || value === undefined) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === 'string') {
    return value.length > 0;
  }
  return true;
}

function matchesRequirement(value, type) {
  if (type === 'non-empty string') {
    return nonEmptyString(value);
  }
  if (type === 'positive integer') {
    return Number.isInteger(value) && value > 0;
  }
  if (type === 'boolean') {
    return typeof value === 'boolean';
  }
  if (type === 'non-empty array') {
    return Array.isArray(value) && value.length > 0;
  }
  if (type === 'non-empty string array') {
    return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
  }
  return false;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function objectValue(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

function parseJson5App(content, label, violations) {
  let document;
  try {
    document = parseJson5Document(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    violations.push(`${label}: invalid JSON5: ${message}`);
    return null;
  }
  if (!plainObject(document) || !plainObject(document.app)) {
    violations.push(`${label}: expected an app object`);
    return null;
  }
  return document.app;
}

export function parseJson5Document(content, { rejectDuplicateKeys = false } = {}) {
  const tokens = json5Tokens(content);
  const state = { index: 0, rejectDuplicateKeys };
  const document = parseJson5Value(tokens, state);
  if (state.index !== tokens.length) {
    throw new Error('unexpected trailing token');
  }
  return document;
}

function parseJson5Value(tokens, state) {
  const token = tokens[state.index];
  if (token === undefined) {
    throw new Error('unexpected end of JSON5 input');
  }

  if (token.type === 'punctuation' && token.value === '{') {
    return parseJson5Object(tokens, state);
  }
  if (token.type === 'punctuation' && token.value === '[') {
    return parseJson5Array(tokens, state);
  }
  state.index += 1;
  if (token.type === 'string') {
    return token.value;
  }
  if (token.type === 'identifier') {
    if (token.value === 'true') {
      return true;
    }
    if (token.value === 'false') {
      return false;
    }
    if (token.value === 'null') {
      return null;
    }
    const number = parseJson5Number(token.value);
    if (number.matched) {
      return number.value;
    }
    throw new Error(`unexpected identifier ${token.value}`);
  }
  if (token.type === 'literal') {
    const number = parseJson5Number(token.value);
    if (number.matched) {
      return number.value;
    }
    throw new Error(`unexpected literal ${token.value}`);
  }
  throw new Error(`unexpected JSON5 token ${token.value}`);
}

function parseJson5Number(value) {
  if (/^[+-]?Infinity$/.test(value)) {
    return {
      matched: true,
      value: value.startsWith('-') ? -Infinity : Infinity
    };
  }
  if (/^[+-]?NaN$/.test(value)) {
    return { matched: true, value: NaN };
  }

  const hexadecimal = value.match(/^([+-]?)(0[xX][0-9a-fA-F]+)$/);
  if (hexadecimal !== null) {
    const magnitude = Number.parseInt(hexadecimal[2].slice(2), 16);
    return {
      matched: true,
      value: hexadecimal[1] === '-' ? -magnitude : magnitude
    };
  }

  const decimal =
    /^[+-]?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
  if (decimal.test(value)) {
    return { matched: true, value: Number(value) };
  }

  return { matched: false, value: undefined };
}

function parseJson5Object(tokens, state) {
  const result = Object.create(null);
  state.index += 1;

  while (!tokenIs(tokens[state.index], '}')) {
    const key = tokens[state.index];
    if (key === undefined || (key.type !== 'string' && key.type !== 'identifier')) {
      throw new Error('expected JSON5 object key');
    }
    if (state.rejectDuplicateKeys && Object.hasOwn(result, key.value)) {
      throw new Error('duplicate JSON5 object key');
    }
    state.index += 1;
    expectToken(tokens, state, ':');
    result[key.value] = parseJson5Value(tokens, state);

    if (tokenIs(tokens[state.index], ',')) {
      state.index += 1;
      continue;
    }
    if (!tokenIs(tokens[state.index], '}')) {
      throw new Error('expected comma or closing brace');
    }
  }

  state.index += 1;
  return result;
}

function parseJson5Array(tokens, state) {
  const result = [];
  state.index += 1;

  while (!tokenIs(tokens[state.index], ']')) {
    result.push(parseJson5Value(tokens, state));
    if (tokenIs(tokens[state.index], ',')) {
      state.index += 1;
      continue;
    }
    if (!tokenIs(tokens[state.index], ']')) {
      throw new Error('expected comma or closing bracket');
    }
  }

  state.index += 1;
  return result;
}

function expectToken(tokens, state, value) {
  if (!tokenIs(tokens[state.index], value)) {
    throw new Error(`expected ${value}`);
  }
  state.index += 1;
}

function tokenIs(token, value) {
  return token?.type === 'punctuation' && token.value === value;
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function json5Tokens(content) {
  const tokens = [];
  let index = 0;

  while (index < content.length) {
    const current = content[index];
    const next = content[index + 1];

    if (/\s/.test(current)) {
      index += 1;
      continue;
    }
    if (current === '/' && next === '/') {
      index += 2;
      while (index < content.length && content[index] !== '\n' &&
        content[index] !== '\r') {
        index += 1;
      }
      continue;
    }
    if (current === '/' && next === '*') {
      index += 2;
      while (index < content.length &&
        !(content[index] === '*' && content[index + 1] === '/')) {
        index += 1;
      }
      if (index >= content.length) {
        throw new Error('unterminated block comment');
      }
      index += 2;
      continue;
    }
    if (current === '"' || current === "'") {
      const string = readJson5String(content, index);
      tokens.push({ type: 'string', value: string.value });
      index = string.nextIndex;
      continue;
    }
    if ('{}[]:,'.includes(current)) {
      tokens.push({ type: 'punctuation', value: current });
      index += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(current)) {
      const start = index;
      index += 1;
      while (index < content.length && /[A-Za-z0-9_$]/.test(content[index])) {
        index += 1;
      }
      tokens.push({ type: 'identifier', value: content.slice(start, index) });
      continue;
    }

    const start = index;
    index += 1;
    while (index < content.length &&
      !/[\s{}\[\]:,]/.test(content[index]) &&
      !(content[index] === '/' &&
        (content[index + 1] === '/' || content[index + 1] === '*'))) {
      index += 1;
    }
    tokens.push({ type: 'literal', value: content.slice(start, index) });
  }

  return tokens;
}

function readJson5String(content, start) {
  const quote = content[start];
  let value = '';
  let index = start + 1;

  while (index < content.length) {
    const current = content[index];
    if (current === quote) {
      return { value, nextIndex: index + 1 };
    }
    if (current !== '\\') {
      if (json5LineTerminator(current)) {
        throw new Error('unescaped line terminator in string');
      }
      value += current;
      index += 1;
      continue;
    }

    index += 1;
    if (index >= content.length) {
      throw new Error('unterminated escape sequence');
    }
    const escaped = content[index];
    if (json5LineTerminator(escaped)) {
      if (escaped === '\r' && content[index + 1] === '\n') {
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }
    if (escaped === 'u') {
      const hex = content.slice(index + 1, index + 5);
      if (hex.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
        throw new Error('invalid Unicode escape');
      }
      value += String.fromCharCode(Number.parseInt(hex, 16));
      index += 5;
      continue;
    }
    if (escaped === 'x') {
      const hex = content.slice(index + 1, index + 3);
      if (hex.length !== 2 || !/^[0-9a-fA-F]{2}$/.test(hex)) {
        throw new Error('invalid hexadecimal escape');
      }
      value += String.fromCharCode(Number.parseInt(hex, 16));
      index += 3;
      continue;
    }
    if (escaped === '0') {
      if (/[0-9]/.test(content[index + 1] ?? '')) {
        throw new Error('invalid null escape');
      }
      value += '\0';
      index += 1;
      continue;
    }
    const replacements = {
      b: '\b',
      f: '\f',
      n: '\n',
      r: '\r',
      t: '\t',
      v: '\v'
    };
    value += replacements[escaped] ?? escaped;
    index += 1;
  }

  throw new Error('unterminated string');
}

function json5LineTerminator(value) {
  return value === '\n' || value === '\r' || value === '\u2028' || value === '\u2029';
}

async function inventoryEntries(path, entries, ignoreGenerated) {
  const inventory = [];
  for (const entry of entries) {
    if (ignoreGenerated && IGNORED_TOOL_DIRECTORIES.has(entry.name) &&
      (entry.isDirectory() || entry.isSymbolicLink())) continue;
    const metadata = await lstat(join(path, entry.name), { bigint: true });
    const kind = metadata.isSymbolicLink() ? 'link' : metadata.isDirectory() ? 'directory' :
      metadata.isFile() ? 'file' : 'other';
    inventory.push(`${entry.name}\0${kind}\0${metadata.dev}\0${metadata.ino}` +
      (metadata.isDirectory() ? '' : `\0${metadata.nlink}\0${metadata.mode}`));
  }
  return inventory.sort();
}

async function directoryFileNames(path, label, violations, snapshots) {
  let directory;
  try {
    directory = await lstat(path, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      snapshots?.push({ path, identity: null });
      return [];
    }
    violations.push(`${label}: ${error.message}`);
    return [];
  }
  try {
    if (!directory.isDirectory() || directory.isSymbolicLink() ||
      relative(path, await realpath(path)) !== '') {
      violations.push(`${label}: must be a canonical directory without linked ancestors`);
      return [];
    }
    const names = [];
    const entries = await readdir(path, { withFileTypes: true });
    snapshots?.push({ path, identity: { ino: directory.ino, dev: directory.dev },
      entries: await inventoryEntries(path, entries, false), ignoreGenerated: false });
    for (const entry of entries) {
      try {
        const metadata = await lstat(join(path, entry.name), { bigint: true });
        if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n) {
          violations.push(`${label}: ${entry.name} must be a regular single-link file`);
        } else {
          names.push(entry.name);
        }
      } catch (error) {
        violations.push(`${label}: ${entry.name}: ${error.message}`);
      }
    }
    const after = await lstat(path, { bigint: true });
    if (!after.isDirectory() || after.isSymbolicLink() ||
      after.ino !== directory.ino || after.dev !== directory.dev) {
      violations.push(`${label}: directory identity changed during discovery`);
      return [];
    }
    return names;
  } catch (error) {
    violations.push(`${label}: ${error.message}`);
    return [];
  }
}

async function recursiveFilePaths(root, label, violations, snapshots) {
  const files = [];

  async function visit(path, prefix) {
    let entries;
    try {
      const directory = await lstat(path, { bigint: true });
      if (directory.isSymbolicLink() || !directory.isDirectory()) {
        violations.push(`${label}: ${prefix || 'root'} must be a directory without symbolic links`);
        return;
      }
      entries = await readdir(path, { withFileTypes: true });
      snapshots?.push({ path, identity: { ino: directory.ino, dev: directory.dev },
        entries: await inventoryEntries(path, entries, true), ignoreGenerated: true });
    } catch (error) {
      if (error.code === 'ENOENT' && prefix.length === 0) {
        snapshots?.push({ path, identity: null });
        return;
      }
      violations.push(`${label}: ${error.message}`);
      return;
    }

    for (const entry of entries) {
      const relativePath = prefix.length === 0
        ? entry.name
        : `${prefix}/${entry.name}`;
      if (IGNORED_TOOL_DIRECTORIES.has(entry.name) &&
        (entry.isDirectory() || entry.isSymbolicLink())) {
        continue;
      }
      const absolutePath = join(path, entry.name);
      let metadata;
      try {
        metadata = await lstat(absolutePath, { bigint: true });
      } catch (error) {
        violations.push(`${label}: ${relativePath}: ${error.message}`);
        continue;
      }
      if (metadata.isSymbolicLink()) {
        violations.push(`${label}: ${relativePath} must not be a symbolic link`);
      } else if (metadata.isDirectory() && !/\.mjs$/i.test(relativePath)) {
        await visit(absolutePath, relativePath);
      } else if (metadata.isFile() && metadata.nlink === 1n) {
        files.push(relativePath);
      } else {
        violations.push(`${label}: ${relativePath} must be a single-link regular file`);
      }
    }
  }

  await visit(root, '');
  return files;
}

async function readJson(root, path, label, violations, policySnapshots) {
  const content = await readText(root, path, label, violations, policySnapshots);
  if (content === null) {
    return null;
  }
  try {
    return parseJsonDocument(content, label);
  } catch (error) {
    violations.push(error instanceof SyntaxError ? error.message : `${label}: expected valid JSON`);
    return null;
  }
}

async function readText(root, path, label, violations, policySnapshots) {
  try {
    const snapshot = policySnapshots === undefined
      ? await readFileWithin(root, path) : await readFileForReplacement(root, path);
    if (policySnapshots !== undefined) policySnapshots.push({ path, snapshot });
    return new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes);
  } catch (error) {
    violations.push(`${label}: ${error.message}`);
    return null;
  }
}

function parseOptions(args) {
  let root = DEFAULT_ROOT;
  let rootSeen = false;
  const requirements = new Set();

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--root') {
      const value = args[index + 1];
      if (rootSeen || !nonEmptyString(value)) {
        throw new Error(usage());
      }
      root = value;
      rootSeen = true;
      index += 1;
      continue;
    }
    if (REQUIREMENT_FLAGS.has(argument) || argument === '--require-delivery-ready') {
      requirements.add(argument);
      continue;
    }
    throw new Error(usage());
  }

  return { requirements, root };
}

function usage() {
  return 'usage: node tools/release/check-release-readiness.mjs ' +
    '[--root PATH] [--require-hosted-ci-ready] [--require-har-release-ready] ' +
    '[--require-signing-ready] [--require-fallback-ready] ' +
    '[--require-appgallery-ready] [--require-delivery-ready]';
}

function requirementViolations({ capabilities, delivery }, requirements) {
  const violations = [];
  for (const requirement of requirements) {
    if (requirement === '--require-delivery-ready') {
      if (!delivery.deliveryReady) {
        violations.push('deliveryReady is required');
        if (!delivery.configurationReady) {
          violations.push('delivery configuration approvals and consistency are required');
        }
        violations.push(...delivery.implementationBlockers, ...delivery.certificationBlockers);
      }
      continue;
    }
    const capability = REQUIREMENT_FLAGS.get(requirement);
    if (!capabilities[capability]) {
      violations.push(`${capability} is required`);
    }
  }
  return violations;
}

async function main(args) {
  let options;
  try {
    options = parseOptions(args);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }

  const result = await releaseReadiness(options.root);
  const violations = [
    ...result.violations,
    ...requirementViolations(result, options.requirements)
  ];
  if (violations.length > 0) {
    process.stderr.write(
      `Release readiness failed:\n${violations.map((value) => `- ${value}`).join('\n')}\n`);
    return 1;
  }

  if (result.delivery.deliveryReady) {
    process.stdout.write('Release delivery sources are available and executed certification passed.\n');
  } else if (DELIVERY_CAPABILITIES.every((capability) => result.capabilities[capability])) {
    process.stdout.write(
      'Release configuration is approved; delivery implementation or certification remains blocked.\n');
  } else {
    process.stdout.write('Release automation remains safely blocked.\n');
  }
  return 0;
}

if (process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
