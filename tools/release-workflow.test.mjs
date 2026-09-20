import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJson5Document, releaseReadiness } from './check-release-readiness.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const checkerPath = join(repoRoot, 'tools', 'check-release-readiness.mjs');

test('accepts the repository while unsupported release paths remain absent', () => {
  const result = runChecker(repoRoot, join(repoRoot, 'docs'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Release automation remains safely blocked\./);
});

test('keeps every current delivery requirement fail-closed', () => {
  const requirements = [
    ['--require-hosted-ci-ready', 'hostedCiReady'],
    ['--require-har-release-ready', 'harReleaseReady'],
    ['--require-signing-ready', 'signingReady'],
    ['--require-fallback-ready', 'fallbackReady'],
    ['--require-appgallery-ready', 'appGalleryReady'],
    ['--require-delivery-ready', 'deliveryReady']
  ];

  for (const [flag, capability] of requirements) {
    const result = runChecker(repoRoot, repoRoot, [flag]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${capability} is required`));
  }
});

test('exposes the exact delivery-ready package script', async () => {
  const packageJson = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['check:mysql-v1-delivery-ready'],
    'node tools/check-release-readiness.mjs --require-delivery-ready'
  );
});

test('runs the fast CI gate when release evidence changes', async () => {
  const workflow = await readFile(
    join(repoRoot, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  for (const path of [
    '.github/workflows/**',
    'AppScope/app.json5',
    'build-profile.json5',
    'docs/release/**'
  ]) {
    assert.equal(workflowPathCount(workflow, path), 2);
  }
  assert.match(workflow, /run: npm run check:sql-editor/);
});

test('matches equivalent YAML quoting styles for workflow paths', () => {
  const workflow = [
    "      - 'docs/release/**'",
    '      - "docs/release/**"',
    '      - docs/release/**'
  ].join('\n');
  assert.equal(workflowPathCount(workflow, 'docs/release/**'), 3);
});

test('allows build.yml when hosted CI is ready and later lanes remain blocked', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  await writeFixture(root, '.github/workflows/build.yml', 'name: build\n');

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
});

test('rejects build.yml before hosted CI is ready', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, '.github/workflows/build.yml', 'name: build\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /build\.yml requires hosted CI readiness/);
});

test('rejects a release workflow before HAR release readiness',
  async (t) => {
    const root = await createBlockedFixture(t);
    await writeFixture(root, '.github/workflows/release.yml', 'name: release\n');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /release\.yml requires HAR release readiness/);
  });

test('rejects an alternate workflow filename while release prerequisites are blocked',
  async (t) => {
    const root = await createBlockedFixture(t);
    await writeFixture(root, '.github/workflows/publish.yml', 'name: publish\n');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unexpected workflow publish\.yml/);
  });

test('rejects a release workflow before the GitHub Release contract is approved', async (t) => {
  const root = await createBlockedFixture(t);
  const toolchainPath = join(root, 'docs', 'release', 'toolchain-evidence.json');
  await writeFile(toolchainPath,
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: true }, null, 2) + '\n',
    'utf8');
  const prerequisitesPath = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(prerequisitesPath, 'utf8'));
  prerequisites.tagVersionPolicy = {
    approved: true,
    tagPattern: '^test-only$',
    versionNameMapping: 'test-only',
    versionCodeMapping: 'test-only',
    maximumVersionCode: 1,
    preReleasePolicy: 'test-only',
    updateCorePackageVersion: false,
    references: ['test-only']
  };
  await writeFile(prerequisitesPath, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
  await writeFixture(root, '.github/workflows/release.yml', 'name: release\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release\.yml requires HAR release readiness/);
});

test('allows release.yml when the draft release contract is approved', async (t) => {
  const root = await createBlockedFixture(t);
  await approveDraftRelease(root);
  await writeFixture(root, '.github/workflows/release.yml', 'name: release\n');

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
});

test('rejects additional workflows while later release prerequisites remain blocked',
  async (t) => {
    const root = await createBlockedFixture(t);
    await approveDraftRelease(root);
    await writeFixture(root, '.github/workflows/release.yml', 'name: release\n');
    await writeFixture(root, '.github/workflows/publish.yml', 'name: publish\n');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unexpected workflow publish\.yml/);
  });

test('rejects a version tool before the tag and version policy is approved', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/set-app-version.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /set-app-version\.mjs requires an approved tag\/version policy/);
});

test('rejects signing configuration and tooling before signing is approved', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5',
    '{ "app": { "signingConfigs": [{ "name": "configured" }] } }\n');
  await writeFixture(root, 'tools/materialize-signing.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signingConfigs must remain empty until signing is approved/);
  assert.match(result.stderr, /materialize-signing\.mjs requires approved signing inputs/);
});

test('rejects partially configured fallback details', async (t) => {
  const root = await createBlockedFixture(t);
  const prerequisitesPath = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(prerequisitesPath, 'utf8'));
  prerequisites.signing = {
    approved: true,
    configurationFields: ['test-only'],
    fileTypes: ['test-only'],
    secretNames: ['test-only'],
    encoding: 'test-only',
    materializationProcedure: 'test-only',
    cleanupProcedure: 'test-only',
    verificationCommand: 'test-only',
    primaryMechanism: 'test-only',
    fallbackMechanism: 'test-only',
    fallbackTrigger: null,
    references: ['test-only']
  };
  await writeFile(prerequisitesPath, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /signing contract: fallbackTrigger must be a non-empty string when approved/);
});

test('does not make primary signing readiness imply fallback readiness', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { fallback: false });
  await writeFixture(root, 'tools/materialize-signing.mjs', '');

  const generic = runChecker(root);
  assert.equal(generic.status, 0, generic.stderr);
  assert.equal(runChecker(root, root, ['--require-signing-ready']).status, 0);
  const fallback = runChecker(root, root, ['--require-fallback-ready']);
  assert.equal(fallback.status, 1);
  assert.match(fallback.stderr, /fallbackReady is required/);
});

test('does not make fallback readiness imply primary signing readiness', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { primary: false });
  await writeFixture(root, 'tools/run-fallback-signing.mjs', '');

  const generic = runChecker(root);
  assert.equal(generic.status, 0, generic.stderr);
  assert.equal(runChecker(root, root, ['--require-fallback-ready']).status, 0);
  const signing = runChecker(root, root, ['--require-signing-ready']);
  assert.equal(signing.status, 1);
  assert.match(signing.stderr, /signingReady is required/);
});

test('requires reference evidence for fallback readiness', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { primary: false, references: false });
  await writeFixture(root, 'tools/run-fallback-signing.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /fallback signing contract: references must be a non-empty string array when approved/);
  assert.match(result.stderr,
    /run-fallback-signing\.mjs requires an approved signing contract with fallback fields/);
});

test('rejects fallback and AppGallery clients before their contracts are approved', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/run-fallback-signing.mjs', '');
  await writeFixture(root, 'tools/run-fallback-signing.test.mjs', '');
  await writeFixture(root, 'tools/agc-publish.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /run-fallback-signing\.mjs requires an approved signing contract with fallback fields/);
  assert.match(result.stderr,
    /run-fallback-signing\.test\.mjs requires an approved signing contract with fallback fields/);
  assert.match(result.stderr, /agc-publish\.mjs requires an approved AppGallery contract/);
});

test('requires an exact AppGallery success status when publication is approved', async (t) => {
  const root = await createBlockedFixture(t);
  const path = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.appGallery = {
    approved: true,
    applicationId: 'test-application',
    vendor: 'test-vendor',
    destination: 'appgallery-production',
    acceptedArtifactType: 'hap',
    secretNames: ['AGC_CLIENT_SECRET'],
    clientIdentity: 'test-client',
    authenticationProcedure: 'test-authentication',
    endpoints: ['appgallery-api'],
    artifactSizeLimitBytes: 1000000,
    retryableStatuses: [429, 503],
    maximumRetries: 3,
    idempotencyRule: 'one publication per release tag',
    successStatus: null,
    successVerification: 'verify the published terminal state',
    references: ['internal-appgallery-contract']
  };
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /AppGallery contract: successStatus must be a non-empty string when approved/
  );
});

test('rejects alternate release tool filenames while their prerequisites are blocked',
  async (t) => {
    const root = await createBlockedFixture(t);
    await writeFixture(root, 'tools/publish-helper.mjs', '');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unlisted executable tool tools\/publish-helper\.mjs/);
  });

test('allows only the MySQL v1 evidence checker, projector, fingerprint, and their tests',
  async (t) => {
    const root = await createBlockedFixture(t);
    for (const path of [
      'tools/check-mysql-v1-evidence.mjs',
      'tools/check-mysql-v1-evidence.test.mjs',
      'tools/project-mysql-v1-evidence.mjs',
      'tools/project-mysql-v1-evidence.test.mjs',
      'tools/source-fingerprint.mjs',
      'tools/source-fingerprint.test.mjs'
    ]) {
      await writeFixture(root, path, '');
    }

    const result = runChecker(root);
    assert.equal(result.status, 0, result.stderr);
  });

test('rejects unlisted top-level and nested executable tools while release is blocked',
  async (t) => {
    const root = await createBlockedFixture(t);
    await writeFixture(root, 'tools/deploy.mjs', '');
    await writeFixture(root, 'tools/release/upload.mjs', '');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr,
      /unlisted executable tool tools\/deploy\.mjs/);
    assert.match(result.stderr,
      /unlisted executable tool tools\/release\/upload\.mjs/);
  });

test('rejects executable tools under temporary-looking directories', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/.tmp-release/upload.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /unlisted executable tool tools\/\.tmp-release\/upload\.mjs/);
});

test('rejects unknown workflows and executable tools even when configuration is approved', async (t) => {
  const root = await createBlockedFixture(t);
  await approveDelivery(root);
  await writeFixture(root, '.github/workflows/publish.yml', 'name: publish\n');
  await writeFixture(root, 'tools/publish-helper.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected workflow publish\.yml/);
  assert.match(result.stderr, /unlisted executable tool tools\/publish-helper\.mjs/);
});

test('approved configuration permits each lane but cannot prove delivery', async (t) => {
  const root = await createBlockedFixture(t);
  await approveDelivery(root);

  for (const flag of [
    '--require-hosted-ci-ready',
    '--require-har-release-ready',
    '--require-signing-ready',
    '--require-fallback-ready',
    '--require-appgallery-ready'
  ]) {
    const result = runChecker(root, root, [flag]);
    assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
    assert.match(result.stdout, /configuration is approved; delivery .* remains blocked/);
  }

  const readiness = await releaseReadiness(root);
  assert.deepEqual(readiness.violations, []);
  assert.ok(Object.values(readiness.capabilities).every((value) => value === true));
  assert.equal(readiness.delivery.configurationReady, true);
  assert.equal(readiness.delivery.implementationAvailable, false);
  assert.equal(readiness.delivery.certificationComplete, false);
  assert.equal(readiness.delivery.deliveryReady, false);
  const delivery = runChecker(root, root, ['--require-delivery-ready']);
  assert.equal(delivery.status, 1);
  assert.match(delivery.stderr, /deliveryReady is required/);
  assert.match(delivery.stderr, /build\.yml: delivery source is missing/);
  assert.match(delivery.stderr, /executed certification is required/);
});

test('rejects replacing the placeholder vendor before AppGallery ownership is approved',
  async (t) => {
    const root = await createBlockedFixture(t);
    await writeFixture(root, 'AppScope/app.json5',
      '{ "app": { "vendor": "unapproved-owner" } }\n');

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr,
      /vendor must remain "example" until the AppGallery owner value is approved/);
  });

test('does not accept blocked values that appear only in JSON5 comments', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5', `{
    "app": {
      // "signingConfigs": []
      "signingConfigs": [{ "name": "configured" }]
    }
  }\n`);
  await writeFixture(root, 'AppScope/app.json5', `{
    "app": {
      /* "vendor": "example" */
      "vendor": "unapproved-owner"
    }
  }\n`);

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signingConfigs must remain empty until signing is approved/);
  assert.match(result.stderr,
    /vendor must remain "example" until the AppGallery owner value is approved/);
});

test('does not accept blocked values spoofed inside JSON5 strings', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5', `{
    "app": {
      "signingConfigs": [{ "name": "configured" }],
      "note": '"signingConfigs": []'
    }
  }\n`);
  await writeFixture(root, 'AppScope/app.json5', `{
    "app": {
      "vendor": "unapproved-owner",
      "note": '"vendor": "example"'
    }
  }\n`);

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signingConfigs must remain empty until signing is approved/);
  assert.match(result.stderr,
    /vendor must remain "example" until the AppGallery owner value is approved/);
});

test('does not accept blocked values masked by nested JSON5 properties', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5', `{
    "app": {
      "signingConfigs": [{ "name": "configured" }],
      "nested": { "signingConfigs": [] }
    }
  }\n`);
  await writeFixture(root, 'AppScope/app.json5', `{
    "app": {
      "vendor": "unapproved-owner",
      "nested": { "vendor": "example" }
    }
  }\n`);

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signingConfigs must remain empty until signing is approved/);
  assert.match(result.stderr,
    /vendor must remain "example" until the AppGallery owner value is approved/);
});

test('rejects unsupported toolchain evidence schema versions', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'docs/release/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 2, hostedConfigurationReady: false }, null, 2) + '\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /toolchain evidence: schemaVersion must equal 1/);
});

test('rejects an unterminated JSON5 block comment', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5',
    '{ "app": { "signingConfigs": [] } }\n/* unterminated');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /build-profile\.json5: invalid JSON5: unterminated block comment/);
});

test('rejects unterminated JSON5 strings and trailing escapes', async (t) => {
  const unterminatedRoot = await createBlockedFixture(t);
  await writeFixture(unterminatedRoot, 'AppScope/app.json5',
    '{ "app": { "vendor": "example", "note": "unterminated } }');

  const unterminated = runChecker(unterminatedRoot);
  assert.equal(unterminated.status, 1);
  assert.match(unterminated.stderr,
    /AppScope\/app\.json5: invalid JSON5: unterminated string/);

  const trailingEscapeRoot = await createBlockedFixture(t);
  await writeFixture(trailingEscapeRoot, 'AppScope/app.json5',
    '{ "app": { "vendor": "example", "note": "trailing' + '\\');

  const trailingEscape = runChecker(trailingEscapeRoot);
  assert.equal(trailingEscape.status, 1);
  assert.match(trailingEscape.stderr,
    /AppScope\/app\.json5: invalid JSON5: unterminated escape sequence/);
});

test('rejects unescaped JSON5 line terminators inside strings', async (t) => {
  for (const terminator of ['\n', '\r', '\u2028', '\u2029']) {
    const root = await createBlockedFixture(t);
    await writeFixture(root, 'AppScope/app.json5',
      `{ "app": { "vendor": "example", "note": "line${terminator}break" } }`);

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr,
      /AppScope\/app\.json5: invalid JSON5: unescaped line terminator in string/);
  }
});

test('rejects unknown bare JSON5 identifier values', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'AppScope/app.json5',
    '{ app: { vendor: example } }\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /AppScope\/app\.json5: invalid JSON5: unexpected identifier example/);
});

test('rejects invalid bare JSON5 literals', async (t) => {
  for (const value of ['@invalid', '0b10', '0o10', '01']) {
    const root = await createBlockedFixture(t);
    await writeFixture(root, 'AppScope/app.json5',
      `{ app: { vendor: 'example', invalid: ${value} } }\n`);

    const result = runChecker(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr,
      new RegExp(`AppScope/app\\.json5: invalid JSON5: unexpected literal ${value}`));
  }
});

test('accepts valid JSON5 special numeric values', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'AppScope/app.json5',
    `{ app: {
      vendor: 'example',
      values: [
        Infinity, +Infinity, -Infinity, NaN, +NaN, -NaN,
        0, -0, +1, 1.5, .5, 5., 1e2, 1E-2, 0xdecaf, +0Xf, -0xC0FFEE
      ]
    } }\n`);

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
});

test('decodes JSON5 unicode and hexadecimal string escapes', () => {
  const document = parseJson5Document(
    String.raw`{ unicode: "\u0061", hexadecimal: "\x61", literal: "u0061" }`
  );
  assert.equal(document.unicode, 'a');
  assert.equal(document.hexadecimal, 'a');
  assert.equal(document.literal, 'u0061');
  assert.notEqual(document.unicode, document.literal);
  assert.throws(
    () => parseJson5Document(String.raw`{ value: "\u00xz" }`),
    /invalid Unicode escape/
  );
  assert.throws(
    () => parseJson5Document(String.raw`{ value: "\x0z" }`),
    /invalid hexadecimal escape/
  );
});

test('rejects drift from the specified enablement variables and exact enabled value', async (t) => {
  const root = await createBlockedFixture(t);
  const path = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.enablement = {
    signingVariable: 'SIGNING_ENABLED',
    appGalleryVariable: 'AGC_ENABLED',
    enabledValue: '1'
  };
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signing enablement variable must be RELEASE_SIGNING_ENABLED/);
  assert.match(result.stderr, /AppGallery enablement variable must be RELEASE_AGC_ENABLED/);
  assert.match(result.stderr, /enabled value must be the exact string "true"/);
});

async function createBlockedFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-release-readiness-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFixture(root, 'docs/release/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false }, null, 2) + '\n');
  const prerequisites = await readFile(
    join(repoRoot, 'docs', 'release', 'release-prerequisites.json'), 'utf8');
  await writeFixture(root, 'docs/release/release-prerequisites.json', prerequisites);
  await writeFixture(root, 'AppScope/app.json5',
    '{ "app": { "vendor": "example" } }\n');
  await writeFixture(root, 'build-profile.json5',
    '{ "app": { "signingConfigs": [] } }\n');
  return root;
}

async function approveDraftRelease(root) {
  await approveHostedCi(root);
  const prerequisitesPath = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(prerequisitesPath, 'utf8'));
  prerequisites.tagVersionPolicy = {
    approved: true,
    tagPattern: '^test-only$',
    versionNameMapping: 'test-only',
    versionCodeMapping: 'test-only',
    maximumVersionCode: 1,
    preReleasePolicy: 'test-only',
    updateCorePackageVersion: false,
    references: ['test-only']
  };
  prerequisites.githubRelease = {
    approved: true,
    idempotencyRule: 'test-only',
    references: ['test-only']
  };
  await writeFile(prerequisitesPath, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
}

async function approveHostedCi(root) {
  await writeFixture(root, 'docs/release/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: true }, null, 2) + '\n');
}

async function approveSigning(root, {
  primary = true,
  fallback = true,
  references = true
} = {}) {
  const path = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.signing = {
    approved: true,
    configurationFields: primary ? ['test-only'] : [],
    fileTypes: primary ? ['test-only'] : [],
    secretNames: primary ? ['test-only'] : [],
    encoding: primary ? 'test-only' : null,
    materializationProcedure: primary ? 'test-only' : null,
    cleanupProcedure: primary ? 'test-only' : null,
    verificationCommand: primary ? 'test-only' : null,
    primaryMechanism: primary ? 'test-only' : null,
    fallbackMechanism: fallback ? 'test-only' : null,
    fallbackTrigger: fallback ? 'test-only' : null,
    references: references && (primary || fallback) ? ['test-only'] : []
  };
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
}

async function approveAppGallery(root) {
  const path = join(root, 'docs', 'release', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.appGallery = {
    approved: true,
    applicationId: 'test-application',
    vendor: 'test-vendor',
    destination: 'appgallery-production',
    acceptedArtifactType: 'hap',
    secretNames: ['AGC_CLIENT_SECRET'],
    clientIdentity: 'test-client',
    authenticationProcedure: 'test-authentication',
    endpoints: ['appgallery-api'],
    artifactSizeLimitBytes: 1000000,
    retryableStatuses: [429, 503],
    maximumRetries: 3,
    idempotencyRule: 'one publication per release tag',
    successStatus: 'published',
    successVerification: 'verify the published terminal state',
    references: ['internal-appgallery-contract']
  };
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
  await writeFixture(root, 'AppScope/app.json5',
    '{ "app": { "vendor": "test-vendor" } }\n');
}

async function approveDelivery(root) {
  await approveDraftRelease(root);
  await approveSigning(root);
  await approveAppGallery(root);
}

async function writeFixture(root, relativePath, content) {
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}

function runChecker(root, cwd = root, args = []) {
  return spawnSync(process.execPath, [checkerPath, '--root', root, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function workflowPathCount(workflow, path) {
  const escaped = escapeRegex(path);
  const pattern = new RegExp(
    `^\\s*-\\s*(?:'${escaped}'|"${escaped}"|${escaped})\\s*$`,
    'gm'
  );
  return workflow.match(pattern)?.length ?? 0;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
