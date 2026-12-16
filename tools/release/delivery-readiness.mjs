import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseRootIdentity } from './release-policy.mjs';
import { readFileForReplacement } from '../shared/release-io.mjs';

const EVIDENCE_CHECKER = fileURLToPath(new URL('../evidence/check-mysql-v1-evidence.mjs', import.meta.url));
const DELIVERY_CAPABILITIES = [
  'hostedCiReady',
  'harReleaseReady',
  'signingReady',
  'fallbackReady',
  'appGalleryReady'
];
const DELIVERY_SOURCES = [
  '.github/workflows/build.yml',
  '.github/workflows/release.yml',
  '.github/workflows/version-preparation.yml',
  '.github/actions/setup-harmonyos/action.yml',
  'tools/release/release-cli.mjs',
  'tools/release/release-policy.mjs',
  'tools/branches/branch-policy.mjs',
  'tools/branches/branch-workflow.mjs',
  'tools/release/release-version.mjs',
  'tools/release/prepare-release-version.mjs',
  'tools/shared/release-io.mjs',
  'tools/release/release-credentials.mjs',
  'tools/release/sdk-signing-provider.mjs',
  'tools/release/setup-harmonyos.mjs',
  'tools/release/build-unsigned.mjs',
  'tools/release/build-app.mjs',
  'tools/release/app-release-artifact.mjs',
  'tools/release/invoke-local-app-release.ps1',
  'tools/release/toolchain-zip.mjs',
  'tools/harmonyos/run-hvigor.mjs',
  'tools/checks/check-arkdb-driver.mjs',
  'tools/release/set-app-version.mjs',
  'tools/release/release-har.mjs',
  'tools/release/materialize-signing.mjs',
  'tools/release/run-fallback-signing.mjs',
  'tools/release/agc-publish.mjs',
  'tools/release/check-release-readiness.mjs',
  'tools/release/delivery-readiness.mjs',
  'tools/shared/source-fingerprint.mjs',
  'tools/evidence/check-mysql-v1-evidence.mjs',
  'tools/evidence/mysql-v1-evidence-input.mjs'
];
export async function deliveryReadiness(
  root,
  capabilities,
  configurationViolations = [],
  validateCertification = (root, tag, tagObject) =>
    certificationViolations(root, spawnSync, tag, tagObject),
  releaseTag = process.env.MYSQL_V1_TAG
) {
  const repositoryRoot = resolve(root);
  const configurationReady = configurationViolations.length === 0 &&
    DELIVERY_CAPABILITIES.every((capability) => capabilities[capability] === true);
  let rootIdentity;
  try {
    rootIdentity = await releaseRootIdentity(repositoryRoot);
  } catch {
    return {
      configurationReady, implementationAvailable: false, certificationComplete: false,
      deliveryReady: false,
      implementationBlockers: [
        'canonical repository root: every ancestor must be a real directory without symbolic links'
      ],
      certificationBlockers: ['certification requires a verified canonical repository root']
    };
  }
  const implementationBlockers = [];
  const sourceSnapshots = [];
  for (const path of DELIVERY_SOURCES) {
    try {
      const snapshot = await readFileForReplacement(repositoryRoot, path);
      if (snapshot.bytes.length === 0) {
        implementationBlockers.push(`${path}: delivery source must be a non-empty single-link regular file`);
      } else {
        sourceSnapshots.push({ path, snapshot });
      }
    } catch (error) {
      implementationBlockers.push(error.code === 'ENOENT'
        ? `${path}: delivery source is missing`
        : `${path}: cannot inspect delivery source: ${error.message}`);
    }
  }
  let tagObject;
  try {
    await releaseRootIdentity(repositoryRoot, rootIdentity);
    tagObject = annotatedTagObject(repositoryRoot, releaseTag);
    const commit = gitOutput(repositoryRoot, ['rev-parse', '--verify', `${tagObject}^{commit}`]);
    const entries = gitOutput(repositoryRoot, [
      'ls-tree', '-l', '-z', commit, '--', ...DELIVERY_SOURCES
    ]).split('\0');
    const blobs = new Map(entries.map((entry) => {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\s+(-|\d+)\t(.+)$/.exec(entry);
      return match ? [match[5], match] : [null, null];
    }));
    for (const path of DELIVERY_SOURCES) {
      const blob = blobs.get(path);
      if (!blob) {
        implementationBlockers.push(`${path}: delivery source is missing from the certified tag`);
      } else if (!['100644', '100755'].includes(blob[1]) ||
        blob[2] !== 'blob' || !(Number(blob[4]) > 0)) {
        implementationBlockers.push(
          `${path}: certified delivery source must be a non-empty regular Git blob`);
      }
    }
  } catch (error) {
    implementationBlockers.push(`tagged delivery sources: ${error.message}`);
  }
  // Source availability is not behavioral correctness; executed evidence is a
  // separate mandatory gate and cannot be replaced with approvals or placeholders.
  let certificationBlockers;
  try {
    await releaseRootIdentity(repositoryRoot, rootIdentity);
    const changedSources = await sourceCustodyViolations(sourceSnapshots);
    if (changedSources.length > 0) {
      implementationBlockers.push(...changedSources);
      certificationBlockers = ['certification requires unchanged delivery source custody'];
    }
  } catch {
    implementationBlockers.push('repository root changed before delivery certification');
    certificationBlockers = ['certification requires an unchanged canonical repository root'];
  }
  if (certificationBlockers === undefined) {
    certificationBlockers = await validateCertification(repositoryRoot, releaseTag, tagObject);
  }
  let rootUnchanged = true;
  try {
    await releaseRootIdentity(repositoryRoot, rootIdentity);
  } catch {
    rootUnchanged = false;
    implementationBlockers.push('repository root changed during delivery certification');
    certificationBlockers = [...certificationBlockers, 'repository root changed during delivery certification'];
  }
  if (tagObject && rootUnchanged) {
    try {
      if (annotatedTagObject(repositoryRoot, releaseTag) !== tagObject) {
        implementationBlockers.push('release tag changed during delivery certification');
      }
    } catch (error) {
      implementationBlockers.push(`release tag changed during delivery certification: ${error.message}`);
    }
  }
  if (rootUnchanged) {
    const changedSources = await sourceCustodyViolations(sourceSnapshots);
    if (changedSources.length > 0) {
      implementationBlockers.push(...changedSources);
      certificationBlockers = [...certificationBlockers,
        'delivery source custody changed during certification'];
    }
  }
  const implementationAvailable = implementationBlockers.length === 0;
  const certificationComplete = certificationBlockers.length === 0;
  return {
    configurationReady,
    implementationAvailable,
    certificationComplete,
    deliveryReady: configurationReady && implementationAvailable && certificationComplete,
    implementationBlockers,
    certificationBlockers
  };
}

async function sourceCustodyViolations(snapshots) {
  const violations = [];
  for (const { path, snapshot } of snapshots) {
    try {
      await snapshot.verifyUnchanged();
    } catch {
      violations.push(`${path}: delivery source custody changed after admission`);
    }
  }
  return violations;
}

function annotatedTagObject(root, tag) {
  if (typeof tag !== 'string' || !/^[A-Za-z0-9._-]+$/.test(tag)) {
    throw new Error('MYSQL_V1_TAG is required and must name an annotated release tag');
  }
  return gitOutput(root, ['rev-parse', '--verify', `refs/tags/${tag}^{tag}`]);
}

function gitOutput(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

export function certificationViolations(
  root,
  runChecker = spawnSync,
  releaseTag = process.env.MYSQL_V1_TAG,
  expectedReleaseTagObject
) {
  // Invoke the trusted checker, not code supplied by --root. Its CLI also binds
  // evidence to the campaign commit and the peeled annotated MYSQL_V1_TAG.
  const result = runChecker(process.execPath, [
    EVIDENCE_CHECKER,
    '--root', root,
    '--require-executed',
    '--require-signed-smoke',
    '--require-appgallery-publication',
    ...(expectedReleaseTagObject
      ? ['--expected-release-tag-object', expectedReleaseTagObject]
      : [])
  ], {
    encoding: 'utf8',
    env: { ...process.env, MYSQL_V1_TAG: releaseTag ?? '' },
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024
  });
  if (result.error) {
    return [`certification checker could not complete: ${result.error.message}`];
  }
  if (result.status !== 0) {
    return [
      `executed certification is required (checker exit ${result.status ?? result.signal}):\n` +
      (result.stderr.trim() || 'evidence checker failed without diagnostics')
    ];
  }
  return [];
}
