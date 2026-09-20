import { spawnSync } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EVIDENCE_CHECKER = fileURLToPath(new URL('./check-mysql-v1-evidence.mjs', import.meta.url));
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
  'tools/set-app-version.mjs',
  'tools/materialize-signing.mjs',
  'tools/run-fallback-signing.mjs',
  'tools/agc-publish.mjs'
];
export async function deliveryReadiness(
  root,
  capabilities,
  configurationViolations = [],
  validateCertification = certificationViolations
) {
  const repositoryRoot = resolve(root);
  const implementationBlockers = [];
  for (const path of DELIVERY_SOURCES) {
    try {
      const metadata = await lstat(join(repositoryRoot, ...path.split('/')));
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size === 0) {
        implementationBlockers.push(`${path}: delivery source must be a non-empty regular file`);
      }
    } catch (error) {
      implementationBlockers.push(error.code === 'ENOENT'
        ? `${path}: delivery source is missing`
        : `${path}: cannot inspect delivery source: ${error.message}`);
    }
  }
  // Source availability is not behavioral correctness; executed evidence is a
  // separate mandatory gate and cannot be replaced with approvals or placeholders.
  const implementationAvailable = implementationBlockers.length === 0;
  const certificationBlockers = await validateCertification(repositoryRoot);
  const configurationReady = configurationViolations.length === 0 &&
    DELIVERY_CAPABILITIES.every((capability) => capabilities[capability] === true);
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

export function certificationViolations(root, runChecker = spawnSync) {
  // Invoke the trusted checker, not code supplied by --root. Its CLI also binds
  // evidence to the campaign commit and the peeled annotated MYSQL_V1_TAG.
  const result = runChecker(process.execPath, [
    EVIDENCE_CHECKER,
    '--root', root,
    '--require-executed',
    '--require-signed-smoke',
    '--require-appgallery-publication'
  ], {
    encoding: 'utf8',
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
