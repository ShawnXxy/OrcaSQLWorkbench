import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { certificationViolations, deliveryReadiness } from './delivery-readiness.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const approvedCapabilities = {
  hostedCiReady: true,
  harReleaseReady: true,
  signingReady: true,
  fallbackReady: true,
  appGalleryReady: true
};
const sources = new Map([
  ['.github/workflows/build.yml',
    'name: build\non: workflow_dispatch\njobs:\n  build:\n    runs-on: ubuntu-latest\n' +
    '    steps:\n      - run: npm run build:core\n'],
  ['.github/workflows/release.yml',
    'name: release\non: workflow_dispatch\njobs:\n  release:\n    runs-on: ubuntu-latest\n' +
    '    steps:\n      - run: node tools/set-app-version.mjs\n'],
  ...[
    ['set-app-version', 'tagVersionReady'],
    ['materialize-signing', 'signingReady'],
    ['run-fallback-signing', 'fallbackReady'],
    ['agc-publish', 'appGalleryReady']
  ].map(([name, capability]) => [
    `tools/${name}.mjs`,
    "import { defineReleaseOperation } from './release-policy.mjs';\n" +
    `export const run = defineReleaseOperation('${capability}',\n` +
    '  async (adapter) => adapter.execute());\n'
  ])
]);

test('the repository has missing implementation and certification, independently of approvals',
  async () => {
    const result = await deliveryReadiness(repoRoot, approvedCapabilities);
    assert.equal(result.configurationReady, true);
    assert.equal(result.implementationAvailable, false);
    assert.equal(result.certificationComplete, false);
    assert.equal(result.deliveryReady, false);
    for (const path of sources.keys()) {
      assert.ok(result.implementationBlockers.includes(`${path}: delivery source is missing`));
    }
    assert.match(result.certificationBlockers.join('\n'), /AppGallery publication evidence is required/);
    assert.match(result.certificationBlockers.join('\n'), /signed-HAP smoke/);
  });

test('availability plus a successful certification validator permits aggregate readiness',
  async (t) => {
    const root = await fixture(t);
    await writeSources(root);
    let certifiedRoot;
    const validateCertification = (value) => {
      certifiedRoot = value;
      return [];
    };
    // Only the validator boundary is stubbed, not a repository "passed" record.
    const result = await deliveryReadiness(root, approvedCapabilities, [], validateCertification);
    assert.equal(certifiedRoot, root);
    assert.deepEqual(result, {
      configurationReady: true,
      implementationAvailable: true,
      certificationComplete: true,
      deliveryReady: true,
      implementationBlockers: [],
      certificationBlockers: []
    });

    const uncertified = await deliveryReadiness(root, approvedCapabilities);
    assert.equal(uncertified.implementationAvailable, true);
    assert.equal(uncertified.certificationComplete, false);
    assert.equal(uncertified.deliveryReady, false);
    assert.match(uncertified.certificationBlockers.join('\n'), /campaign/);
  });

test('each missing entry point independently blocks delivery even with certification',
  async (t) => {
    const root = await fixture(t);
    for (const path of sources.keys()) {
      await writeSources(root);
      await rm(join(root, ...path.split('/')));
      const result = await deliveryReadiness(root, approvedCapabilities, [], () => []);
      assert.equal(result.certificationComplete, true);
      assert.equal(result.deliveryReady, false);
      assert.deepEqual(result.implementationBlockers, [`${path}: delivery source is missing`]);
    }
  });

test('empty files and directories cannot count as available delivery sources', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await write(root, 'tools/agc-publish.mjs', '');
  await rm(join(root, 'tools', 'materialize-signing.mjs'));
  await mkdir(join(root, 'tools', 'materialize-signing.mjs'));
  const result = await deliveryReadiness(root, approvedCapabilities, [], () => []);
  assert.equal(result.deliveryReady, false);
  assert.equal(result.implementationBlockers.length, 2);
  assert.ok(result.implementationBlockers.every((value) => /non-empty regular file/.test(value)));
});

test('comment-only sources, approvals and a fake passed flag cannot certify delivery', async (t) => {
  const root = await fixture(t);
  for (const path of sources.keys()) {
    await write(root, path, path.endsWith('.mjs') ? '// approved implementation\n' : '# approved\n');
  }
  await write(root, 'docs/release/mysql-v1-evidence/campaign.json',
    JSON.stringify({ passed: true, status: 'executed' }));
  await write(root, 'tools/check-mysql-v1-evidence.mjs', 'process.exit(0);\n');
  const result = await deliveryReadiness(root, approvedCapabilities);
  assert.equal(result.implementationAvailable, true);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.certificationBlockers.join('\n'), /unable to fingerprint campaign commit/);
});

test('a valid blocked campaign cannot become certified by changing only its status', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  for (const path of [
    'docs/release/mysql-v1-acceptance.json',
    'docs/release/artifact-storage.json',
    'docs/release/release-prerequisites.json',
    'docs/connector/evidence/required-cases.json'
  ]) {
    await write(root, path, await readFile(join(repoRoot, ...path.split('/')), 'utf8'));
  }
  const campaign = JSON.parse(await readFile(
    join(repoRoot, 'docs', 'release', 'mysql-v1-evidence', 'campaign.json'), 'utf8'));
  const campaignPath = 'docs/release/mysql-v1-evidence/campaign.json';
  await write(root, campaignPath, JSON.stringify(campaign));
  const blocked = await deliveryReadiness(root, approvedCapabilities);
  assert.equal(blocked.certificationComplete, false);
  assert.match(blocked.certificationBlockers.join('\n'), /campaign status executed/);

  campaign.status = 'executed';
  await write(root, campaignPath, JSON.stringify(campaign));
  const forged = await deliveryReadiness(root, approvedCapabilities);
  assert.equal(forged.deliveryReady, false);
  assert.match(forged.certificationBlockers.join('\n'), /unable to fingerprint campaign commit/);
});

test('configuration consistency and every approval remain mandatory after certification',
  async (t) => {
    const root = await fixture(t);
    await writeSources(root);
    for (const capability of Object.keys(approvedCapabilities)) {
      const result = await deliveryReadiness(root,
        { ...approvedCapabilities, [capability]: false }, [], () => []);
      assert.equal(result.configurationReady, false);
      assert.equal(result.implementationAvailable, true);
      assert.equal(result.certificationComplete, true);
      assert.equal(result.deliveryReady, false);
    }
    const inconsistent = await deliveryReadiness(root, approvedCapabilities,
      ['vendor does not match approval'], () => []);
    assert.equal(inconsistent.configurationReady, false);
    assert.equal(inconsistent.deliveryReady, false);
  });

test('certification diagnostics are retained rather than converted into a ready flag', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  const blockers = ['annotated release tag is required', 'signed artifact hash mismatch'];
  const result = await deliveryReadiness(root, approvedCapabilities, [], () => blockers);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.deliveryReady, false);
  assert.deepEqual(result.certificationBlockers, blockers);
});

test('certification invokes the trusted CLI with every final evidence gate and bounded execution',
  () => {
    const blockers = certificationViolations(repoRoot, (command, args, options) => {
      assert.equal(command, process.execPath);
      assert.deepEqual(args, [
        join(repoRoot, 'tools', 'check-mysql-v1-evidence.mjs'),
        '--root', repoRoot,
        '--require-executed',
        '--require-signed-smoke',
        '--require-appgallery-publication'
      ]);
      assert.equal(options.timeout, 30_000);
      assert.equal(options.maxBuffer, 1024 * 1024);
      assert.equal(options.env, undefined, 'inherit MYSQL_V1_TAG for the exact-tag proof');
      return { status: 0, stderr: '', signal: null };
    });
    assert.deepEqual(blockers, []);
  });

test('invocation errors, timeouts, signals and silent nonzero exits all fail certification', () => {
  for (const result of [
    { error: new Error('spawn failed') },
    { error: new Error('spawn ETIMEDOUT') },
    { status: null, signal: 'SIGTERM', stderr: '' },
    { status: 1, stderr: '' }
  ]) {
    const blockers = certificationViolations(repoRoot, () => result);
    assert.equal(blockers.length, 1);
    assert.match(blockers[0], /could not complete|executed certification is required/);
  }
  const blockers = certificationViolations(repoRoot, () => ({
    status: 1, stderr: 'signed artifact hash mismatch'
  }));
  assert.match(blockers[0], /signed artifact hash mismatch/);
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'orcasql-delivery-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function write(root, path, content) {
  const absolutePath = join(root, ...path.split('/'));
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, 'utf8');
}

async function writeSources(root) {
  for (const [path, content] of sources) {
    await write(root, path, content);
  }
}
