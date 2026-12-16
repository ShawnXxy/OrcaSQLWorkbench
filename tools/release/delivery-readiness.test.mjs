import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as mutableFs } from 'node:fs';
import { cp, link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { certificationViolations, deliveryReadiness } from './delivery-readiness.mjs';
import { releaseConfigurationReadiness } from './check-release-readiness.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const releaseTag = 'delivery-fixture';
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
    '    steps:\n      - run: node tools/release/release-cli.mjs setup-harmonyos\n'],
  ['.github/workflows/release.yml',
    'name: release\non: workflow_dispatch\njobs:\n  release:\n    runs-on: ubuntu-latest\n' +
    '    steps:\n      - run: node tools/release/release-cli.mjs release-har\n'],
  ['.github/workflows/version-preparation.yml',
    'name: version preparation\non: workflow_run\njobs:\n  prepare:\n    runs-on: ubuntu-latest\n' +
    '    steps:\n      - run: node tools/release/prepare-release-version.mjs --check\n'],
  ['.github/actions/setup-harmonyos/action.yml',
    'name: setup\nruns:\n  using: composite\n  steps:\n' +
    '    - run: node tools/release/release-cli.mjs setup-harmonyos\n      shell: bash\n'],
  ...[
    ['setup-harmonyos', 'hostedCiReady'],
    ['build-unsigned', 'hostedCiReady'],
    ['build-app', 'appBuildReady'],
    ['set-app-version', 'tagVersionReady'],
    ['release-har', 'harReleaseReady'],
    ['materialize-signing', 'signingReady'],
    ['run-fallback-signing', 'fallbackReady'],
    ['agc-publish', 'appGalleryReady']
  ].map(([name, capability]) => [
    `tools/release/${name}.mjs`,
    "import { defineReleaseOperation } from './release-policy.mjs';\n" +
    `export const run = defineReleaseOperation('${capability}',\n` +
    '  async (adapter) => adapter.execute());\n'
  ]),
  ...[
    'release/release-cli.mjs', 'release/release-policy.mjs',
    'branches/branch-policy.mjs', 'branches/branch-workflow.mjs',
    'release/release-version.mjs', 'release/prepare-release-version.mjs',
    'shared/release-io.mjs', 'release/release-credentials.mjs',
    'release/sdk-signing-provider.mjs', 'release/toolchain-zip.mjs',
    'release/app-release-artifact.mjs', 'harmonyos/run-hvigor.mjs', 'checks/check-arkdb-driver.mjs',
    'release/check-release-readiness.mjs', 'release/delivery-readiness.mjs',
    'shared/source-fingerprint.mjs', 'evidence/check-mysql-v1-evidence.mjs',
    'evidence/mysql-v1-evidence-input.mjs'
  ].map((name) => [`tools/${name}`, '// Availability fixture, not behavioral proof.\n']),
  ['tools/release/invoke-local-app-release.ps1', '# Availability fixture, not behavioral proof.\n']
]);

test('repository entry points do not supply approvals, tagged availability, or executed certification',
  async () => {
    const configuration = await releaseConfigurationReadiness(repoRoot);
    const result = await deliveryReadiness(
      repoRoot, configuration.capabilities, configuration.violations, undefined, '');
    assert.equal(result.configurationReady, false);
    assert.equal(result.implementationAvailable, false);
    assert.equal(result.certificationComplete, false);
    assert.equal(result.deliveryReady, false);
    for (const path of sources.keys()) {
      const metadata = await lstat(join(repoRoot, ...path.split('/')));
      assert.equal(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size > 0, true, path);
      assert.equal(result.implementationBlockers.includes(`${path}: delivery source is missing`), false);
    }
    assert.match(result.implementationBlockers.join('\n'), /tagged delivery sources:.*MYSQL_V1_TAG/);
    assert.match(result.certificationBlockers.join('\n'), /AppGallery publication evidence is required/);
    assert.match(result.certificationBlockers.join('\n'), /signed-HAP smoke/);

    const approvalsAlone = await deliveryReadiness(repoRoot, approvedCapabilities, [], undefined, '');
    assert.equal(approvalsAlone.configurationReady, true);
    assert.equal(approvalsAlone.certificationComplete, false);
    assert.equal(approvalsAlone.deliveryReady, false);
  });

test('availability plus a successful certification validator permits aggregate readiness',
  async (t) => {
    const root = await fixture(t);
    await writeSources(root);
    await tagSources(root);
    let certifiedRoot;
    const validateCertification = (value, tag, tagObject) => {
      certifiedRoot = value;
      assert.equal(tag, releaseTag);
      assert.equal(tagObject, git(root, ['rev-parse', `refs/tags/${releaseTag}`]));
      return [];
    };
    // Only the validator boundary is stubbed, not a repository "passed" record.
    const result = await deliveryReadiness(
      root, approvedCapabilities, [], validateCertification, releaseTag);
    assert.equal(certifiedRoot, root);
    assert.deepEqual(result, {
      configurationReady: true,
      implementationAvailable: true,
      certificationComplete: true,
      deliveryReady: true,
      implementationBlockers: [],
      certificationBlockers: []
    });

    const uncertified = await deliveryReadiness(root, approvedCapabilities, [], undefined, releaseTag);
    assert.equal(uncertified.implementationAvailable, true);
    assert.equal(uncertified.certificationComplete, false);
    assert.equal(uncertified.deliveryReady, false);
    assert.match(uncertified.certificationBlockers.join('\n'), /campaign/);
  });

test('each missing delivery source independently blocks delivery even with certification',
  async (t) => {
    const root = await fixture(t);
    for (const path of sources.keys()) {
      await writeSources(root);
      await rm(join(root, ...path.split('/')));
      await tagSources(root);
      const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
      assert.equal(result.certificationComplete, true);
      assert.equal(result.deliveryReady, false);
      assert.deepEqual(result.implementationBlockers, [
        `${path}: delivery source is missing`,
        `${path}: delivery source is missing from the certified tag`
      ]);
    }
  });

test('a complete certified tag cannot supply a missing local delivery source', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  for (const [path, content] of sources) {
    await rm(join(root, ...path.split('/')));
    const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
    assert.equal(result.certificationComplete, true);
    assert.equal(result.implementationAvailable, false);
    assert.equal(result.deliveryReady, false);
    assert.deepEqual(result.implementationBlockers, [`${path}: delivery source is missing`]);
    await write(root, path, content);
  }
});

test('a complete certified tag cannot admit a hard-linked local delivery source', async (t) => {
  const root = await fixture(t);
  const outside = await fixture(t);
  const alias = join(outside, 'source-alias');
  await writeSources(root);
  await tagSources(root);
  for (const path of sources.keys()) {
    await link(join(root, ...path.split('/')), alias);
    const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
    assert.equal(result.certificationComplete, true);
    assert.equal(result.implementationAvailable, false, path);
    assert.equal(result.deliveryReady, false, path);
    assert.equal(result.implementationBlockers.length, 1);
    assert.match(result.implementationBlockers[0], /single-link/);
    assert.ok(result.implementationBlockers[0].startsWith(`${path}:`));
    await rm(alias);
  }
  const regular = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
  assert.equal(regular.implementationAvailable, true);
  assert.equal(regular.deliveryReady, true);
});

test('checkout additions cannot supply delivery sources absent from the certified tag', async (t) => {
  const root = await fixture(t);
  for (const [path, content] of sources) {
    await writeSources(root);
    await rm(join(root, ...path.split('/')));
    await tagSources(root);
    await write(root, path, content);
    const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
    assert.equal(result.certificationComplete, true);
    assert.equal(result.implementationAvailable, false);
    assert.equal(result.deliveryReady, false);
    assert.deepEqual(result.implementationBlockers, [
      `${path}: delivery source is missing from the certified tag`
    ]);
  }
});

test('checkout replacements cannot hide empty or symlink blobs in the certified tag', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await write(root, 'tools/release/agc-publish.mjs', '');
  await tagSources(root);
  const blob = git(root, ['hash-object', 'tools/release/set-app-version.mjs']);
  git(root, ['update-index', '--cacheinfo', `120000,${blob},tools/release/materialize-signing.mjs`]);
  git(root, ['-c', 'user.name=Delivery fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Symlink fixture']);
  git(root, ['-c', 'user.name=Delivery fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'tag.gpgsign=false', 'tag', '-f', '-a', releaseTag, '-m', 'Fixture']);
  await writeSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
  assert.equal(result.deliveryReady, false);
  assert.equal(result.implementationBlockers.length, 2);
  assert.ok(result.implementationBlockers.every((value) =>
    value.endsWith('certified delivery source must be a non-empty regular Git blob')));
});

test('a certified Git blob cannot mask linked on-disk delivery ancestors', async (t) => {
  for (const path of ['.github', '.github/actions', '.github/actions/setup-harmonyos', 'tools']) {
    await t.test(path, async (subtest) => {
      const root = await fixture(subtest);
      const foreign = await fixture(subtest);
      await writeSources(root);
      await tagSources(root);
      const localPath = join(root, ...path.split('/'));
      const foreignPath = join(foreign, 'tree');
      await rename(localPath, foreignPath);
      await symlink(foreignPath, localPath, process.platform === 'win32' ? 'junction' : 'dir');
      const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
      assert.equal(result.certificationComplete, true);
      assert.equal(result.implementationAvailable, false);
      assert.equal(result.deliveryReady, false);
      assert.match(result.implementationBlockers.join('\n'), /release directory must not be a link or non-directory/);
      assert.doesNotMatch(result.implementationBlockers.join('\n'), /certified tag|Git blob/);
    });
  }
});

test('a linked repository root cannot supply on-disk delivery availability', async (t) => {
  const root = await fixture(t);
  const parent = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  const alias = join(parent, 'checkout');
  await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const result = await deliveryReadiness(alias, approvedCapabilities, [], () => [], releaseTag);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.implementationAvailable, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.implementationBlockers.join('\n'), /ancestor.*real directory/);
});

test('delivery rejects a linked ancestor above its selected root before certification', async (t) => {
  const parent = await fixture(t);
  const container = await fixture(t);
  const root = join(parent, 'repo');
  await mkdir(root);
  await writeSources(root);
  await tagSources(root);
  const alias = join(container, 'parent-link');
  await symlink(parent, alias, process.platform === 'win32' ? 'junction' : 'dir');
  let certifications = 0;
  const result = await deliveryReadiness(join(alias, 'repo'), approvedCapabilities, [], () => {
    certifications++;
    return [];
  }, releaseTag);
  assert.equal(certifications, 0);
  assert.equal(result.configurationReady, true);
  assert.equal(result.implementationAvailable, false);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.implementationBlockers.join('\n'), /canonical repository root/);
  assert.match(result.certificationBlockers.join('\n'), /repository root/);
});

test('delivery fails closed if the repository root becomes an alias during certification', async (t) => {
  const parent = await fixture(t);
  const root = join(parent, 'repo');
  const moved = join(parent, 'moved');
  await mkdir(root);
  await writeSources(root);
  await tagSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], async () => {
    await rename(root, moved);
    await symlink(moved, root, process.platform === 'win32' ? 'junction' : 'dir');
    return [];
  }, releaseTag);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.implementationAvailable, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.implementationBlockers.join('\n'), /repository root.*changed/);
  assert.match(result.certificationBlockers.join('\n'), /repository root.*changed/);
});

test('a different directory with identical tagged files cannot replace the admitted root', async (t) => {
  const parent = await fixture(t);
  const root = join(parent, 'repo');
  const moved = join(parent, 'moved');
  await mkdir(root);
  await writeSources(root);
  await tagSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], async () => {
    await rename(root, moved);
    await cp(moved, root, { recursive: true });
    return [];
  }, releaseTag);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.implementationAvailable, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.implementationBlockers.join('\n'), /repository root.*changed/);
  assert.match(result.certificationBlockers.join('\n'), /repository root.*changed/);
});

test('delivery retains source parents, leaf identities and bytes through certification', async (t) => {
  for (const mutation of ['tools-parent', 'workflow-parent', 'same-byte-file', 'in-place-bytes']) {
    await t.test(mutation, async (subtest) => {
      const root = await fixture(subtest);
      await writeSources(root);
      await tagSources(root);
      let validations = 0;
      const result = await deliveryReadiness(root, approvedCapabilities, [], async () => {
        validations++;
        if (mutation.endsWith('parent')) {
          const path = mutation === 'tools-parent' ? join(root, 'tools') : join(root, '.github', 'workflows');
          const original = join(root, 'original-sources');
          await rename(path, original);
          await cp(original, path, { recursive: true });
        } else {
          const path = join(root, 'tools', 'release/release-cli.mjs');
          if (mutation === 'same-byte-file') {
            const original = join(root, 'original-cli.mjs');
            await rename(path, original);
            await cp(original, path);
          } else {
            await writeFile(path, '// Source changed during certification.\n');
          }
        }
        return [];
      }, releaseTag);
      assert.equal(validations, 1);
      assert.equal(result.implementationAvailable, false);
      assert.equal(result.certificationComplete, false);
      assert.equal(result.deliveryReady, false);
      assert.match(result.implementationBlockers.join('\n'), /source.*changed/);
      assert.match(result.certificationBlockers.join('\n'), /source/);
    });
  }
});

test('source changes during inventory capture reject before certification is invoked', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  const last = join(root, 'tools', 'evidence/mysql-v1-evidence-input.mjs');
  const target = join(root, 'tools', 'release/release-cli.mjs');
  const open = mutableFs.open;
  let changed = false;
  t.mock.method(mutableFs, 'open', async (path, ...args) => {
    const handle = await open(path, ...args);
    if (path !== last || changed) return handle;
    return {
      stat: (options) => handle.stat(options),
      read: (...parameters) => handle.read(...parameters),
      async close() {
        await handle.close();
        if (!changed) {
          changed = true;
          await writeFile(target, '// Changed while inventory was read.\n');
        }
      }
    };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  let validations = 0;
  const result = await deliveryReadiness(root, approvedCapabilities, [], () => {
    validations++;
    return [];
  }, releaseTag);
  assert.equal(changed, true);
  assert.equal(validations, 0);
  assert.equal(result.implementationAvailable, false);
  assert.equal(result.certificationComplete, false);
  assert.match(result.certificationBlockers.join('\n'), /unchanged delivery source custody/);
});

test('availability requires an annotated tag, not a lightweight tag or branch', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  git(root, ['tag', 'lightweight']);
  git(root, ['branch', 'branch-only']);
  for (const tag of ['', 'missing', 'lightweight', 'branch-only']) {
    const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], tag);
    assert.equal(result.deliveryReady, false);
    assert.match(result.implementationBlockers.join('\n'), /tagged delivery sources:/);
  }
});

test('moving the tag during certification invalidates the aggregate', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], async () => {
    await tagSources(root);
    return [];
  }, releaseTag);
  assert.equal(result.certificationComplete, true);
  assert.equal(result.deliveryReady, false);
  assert.deepEqual(result.implementationBlockers, ['release tag changed during delivery certification']);
});

test('empty files and directories cannot count as available delivery sources', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await write(root, 'tools/release/agc-publish.mjs', '');
  await rm(join(root, 'tools', 'release/materialize-signing.mjs'));
  await mkdir(join(root, 'tools', 'release/materialize-signing.mjs'));
  await tagSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], () => [], releaseTag);
  assert.equal(result.deliveryReady, false);
  assert.equal(result.implementationBlockers.length, 4);
  assert.match(result.implementationBlockers.join('\n'), /non-empty regular Git blob/);
});

test('comment-only sources, approvals and a fake passed flag cannot certify delivery', async (t) => {
  const root = await fixture(t);
  for (const path of sources.keys()) {
    await write(root, path, path.endsWith('.mjs') ? '// approved implementation\n' : '# approved\n');
  }
  await write(root, 'release/evidence/mysql-v1/campaign.json',
    JSON.stringify({ passed: true, status: 'executed' }));
  await write(root, 'tools/evidence/check-mysql-v1-evidence.mjs', 'process.exit(0);\n');
  await tagSources(root);
  const result = await deliveryReadiness(root, approvedCapabilities, [], undefined, releaseTag);
  assert.equal(result.implementationAvailable, true);
  assert.equal(result.certificationComplete, false);
  assert.equal(result.deliveryReady, false);
  assert.match(result.certificationBlockers.join('\n'), /unable to fingerprint campaign commit/);
});

test('a valid blocked campaign cannot become certified by changing only its status', async (t) => {
  const root = await fixture(t);
  await writeSources(root);
  await tagSources(root);
  for (const path of [
    'release/contracts/mysql-v1-acceptance.json',
    'release/config/artifact-storage.json',
    'release/config/release-prerequisites.json',
    'release/contracts/connector-required-cases.json'
  ]) {
    await write(root, path, await readFile(join(repoRoot, ...path.split('/')), 'utf8'));
  }
  const campaign = JSON.parse(await readFile(
    join(repoRoot, 'release', 'evidence', 'mysql-v1', 'campaign.json'), 'utf8'));
  const campaignPath = 'release/evidence/mysql-v1/campaign.json';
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
    await tagSources(root);
    for (const capability of Object.keys(approvedCapabilities)) {
      const result = await deliveryReadiness(root,
        { ...approvedCapabilities, [capability]: false }, [], () => [], releaseTag);
      assert.equal(result.configurationReady, false);
      assert.equal(result.implementationAvailable, true);
      assert.equal(result.certificationComplete, true);
      assert.equal(result.deliveryReady, false);
    }
    const inconsistent = await deliveryReadiness(root, approvedCapabilities,
      ['vendor does not match approval'], () => [], releaseTag);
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
        join(repoRoot, 'tools', 'evidence/check-mysql-v1-evidence.mjs'),
        '--root', repoRoot,
        '--require-executed',
        '--require-signed-smoke',
        '--require-appgallery-publication',
        '--expected-release-tag-object', 'a'.repeat(40)
      ]);
      assert.equal(options.timeout, 30_000);
      assert.equal(options.maxBuffer, 1024 * 1024);
      assert.equal(options.env.MYSQL_V1_TAG, releaseTag, 'use the same tag as availability');
      return { status: 0, stderr: '', signal: null };
    }, releaseTag, 'a'.repeat(40));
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

async function tagSources(root) {
  git(root, ['init', '--quiet']);
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=Delivery fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture']);
  git(root, ['-c', 'user.name=Delivery fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'tag.gpgsign=false', 'tag', '-f', '-a', releaseTag, '-m', 'Fixture']);
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
}
