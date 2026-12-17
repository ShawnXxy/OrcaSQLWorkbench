import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import nativeFs from 'node:fs';
import { cp, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJson5Document, releaseConfigurationReadiness, releaseReadiness } from './check-release-readiness.mjs';
import { defineReleaseOperation } from './release-policy.mjs';
import { blockedReleasePrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const checkerPath = join(repoRoot, 'tools', 'release/check-release-readiness.mjs');

test('accepts the repository while unsupported release paths remain absent', () => {
  const result = runChecker(repoRoot, join(repoRoot, 'docs'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Release automation remains safely blocked\./);
});

test('keeps operational release records outside the documentation tree', async () => {
  const movedRecords = [
    ['docs/release/release-prerequisites.json', 'release/config/release-prerequisites.json'],
    ['docs/release/toolchain-evidence.json', 'release/config/toolchain-evidence.json'],
    ['docs/release/artifact-storage.json', 'release/config/artifact-storage.json'],
    ['docs/release/hosted-build-input.json', 'release/config/hosted-build-input.json'],
    ['docs/release/mysql-v1-acceptance.json', 'release/contracts/mysql-v1-acceptance.json'],
    ['docs/connector/evidence/required-cases.json', 'release/contracts/connector-required-cases.json'],
    ['docs/release/mysql-v1-evidence/schema.json', 'release/schemas/mysql-v1-campaign.schema.json'],
    ['docs/connector/evidence/schema.json', 'release/schemas/connector-evidence.schema.json'],
    ['docs/sql-editor/device-evidence/schema.json', 'release/schemas/editor-device-evidence.schema.json'],
    ['docs/release/mysql-v1-evidence/campaign.json', 'release/evidence/mysql-v1/campaign.json'],
    ['docs/connector/evidence/live-compatibility-matrix.json',
      'release/evidence/mysql-v1/projections/connector/live-compatibility-matrix.json'],
    ['docs/sql-editor/device-evidence/matrix.json',
      'release/evidence/mysql-v1/projections/sql-editor/matrix.json']
  ];
  for (const [previous, current] of movedRecords) {
    JSON.parse(await readFile(join(repoRoot, ...current.split('/')), 'utf8'));
    await assert.rejects(nativeFs.promises.lstat(join(repoRoot, ...previous.split('/'))),
      { code: 'ENOENT' }, previous);
  }
  for (const path of [
    'docs/release/mysql-v1-evidence.md',
    'docs/release/development-release.workflow.json',
    'docs/release/development-release.html',
    'docs/release/development-release.LICENSE.txt',
    'docs/connector/evidence/README.md',
    'docs/connector/evidence/fixtures.md',
    'docs/sql-editor/device-evidence/README.md'
  ]) {
    assert.equal((await nativeFs.promises.lstat(join(repoRoot, ...path.split('/')))).isFile(),
      true, path);
  }
  const acceptance = JSON.parse(await readFile(
    join(repoRoot, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
  assert.equal(acceptance.requiredConnectorCaseSource, 'release/contracts/connector-required-cases.json');
});

test('release entry points keep setup and build inputs distinct under release/config', async () => {
  const { scripts } = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(scripts['build:unsigned-ci'],
    'node tools/release/release-cli.mjs build-unsigned --input release/config/hosted-build-input.json');
  const action = JSON.parse(await readFile(
    join(repoRoot, '.github', 'actions', 'setup-harmonyos', 'action.yml'), 'utf8'));
  assert.equal(action.runs.steps[0].run,
    'node tools/release/release-cli.mjs setup-harmonyos --input release/config/hosted-setup-input.json');
  const workflow = JSON.parse(await readFile(
    join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.equal(workflow.jobs['draft-har'].if, false);
  assert.deepEqual(workflow.jobs['draft-har'].steps.filter((step) => step.run).map((step) => step.run), [
    'node tools/release/release-cli.mjs set-app-version --input release/config/version-input.json',
    'node tools/release/release-cli.mjs setup-harmonyos --input release/config/hosted-build-input.json',
    'node tools/release/release-cli.mjs release-har --input release/config/har-release-input.json'
  ]);
});

test('obsolete documentation approvals cannot replace missing release configuration', async (t) => {
  for (const [name, label] of [
    ['release-prerequisites.json', 'release prerequisites'],
    ['toolchain-evidence.json', 'toolchain evidence']
  ]) {
    await t.test(name, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveSigning(root, { fallback: false });
      assert.equal((await releaseConfigurationReadiness(root)).capabilities.signingReady, true);
      const previous = join(root, 'docs', 'release', name);
      await mkdir(dirname(previous), { recursive: true });
      await rename(join(root, 'release', 'config', name), previous);
      const readiness = await releaseConfigurationReadiness(root);
      assert.ok(Object.values(readiness.capabilities).every((ready) => ready === false));
      assert.ok(readiness.violations.some((violation) => violation.startsWith(`${label}:`)),
        readiness.violations.join('\n'));
    });
  }
});

test('admits only the exact code-completeness gate and fixture test entry points', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of ['evidence/check-mysql-v1-code-complete.mjs', 'evidence/check-mysql-v1-code-complete.test.mjs']) {
    await writeFixture(root, `tools/${name}`, "throw new Error('readiness must not execute a code gate');\n");
  }
  assert.equal(runChecker(root).status, 0);
  await writeFixture(root, 'tools/check-mysql-v1-code-complete-helper.mjs', '// Not classified.\n');
  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unlisted executable tool tools\/check-mysql-v1-code-complete-helper\.mjs/);
});

test('retired flat tool paths cannot bypass responsibility-specific admission', async (t) => {
  const root = await createBlockedFixture(t);
  const names = ['check-architecture.mjs', 'release-cli.mjs', 'run-hvigor.mjs'];
  for (const name of names) {
    await writeFixture(root, `tools/${name}`, '// Retired flat location.\n');
  }
  const result = runChecker(root);
  assert.equal(result.status, 1);
  for (const name of names) {
    assert.ok(result.stderr.includes(`unlisted executable tool tools/${name}`), result.stderr);
  }
});

test('admits exact reviewed offline tooling without exempting new executable lookalikes', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of [
    'evidence/audit-mysql-v1-logs.mjs', 'evidence/audit-mysql-v1-logs.test.mjs',
    'evidence/verify-mysql-v1-migration.mjs', 'evidence/verify-mysql-v1-migration.test.mjs',
    'evidence/mysql-v1-evidence-input.mjs', 'evidence/mysql-v1-evidence-input.test.mjs',
    'test-fixtures/mysql-v1-verifier-test-fixtures.mjs',
    'evidence/mysql-v1-campaign.mjs', 'evidence/mysql-v1-campaign.test.mjs', 'test-fixtures/mysql-v1-campaign-fixtures.mjs',
    'evidence/mysql-v1-hdc-install.mjs', 'evidence/mysql-v1-hdc-install.test.mjs',
    'release/release-credentials.mjs', 'release/release-credentials.test.mjs',
    'shared/release-io.mjs', 'shared/release-io.test.mjs', 'release/release-cli.mjs', 'release/release-cli.test.mjs',
    'release/sdk-signing-provider.mjs', 'release/sdk-signing-provider.test.mjs'
  ]) {
    await writeFixture(root, `tools/${name}`,
      "throw new Error('readiness admission must not import reviewed tooling');\n");
  }
  const admitted = runChecker(root);
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.match(admitted.stdout, /Release automation remains safely blocked\./);
  for (const name of [
    'release-io.extra.mjs', 'unreviewed-release-provider.mjs', 'mysql-v1/execute.mjs'
  ]) {
    await writeFixture(root, `tools/${name}`, '// Not reviewed.\n');
  }
  const unknown = runChecker(root);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unlisted executable tool tools\/release-io\.extra\.mjs/);
  assert.match(unknown.stderr, /unlisted executable tool tools\/unreviewed-release-provider\.mjs/);
  assert.match(unknown.stderr, /unlisted executable tool tools\/mysql-v1\/execute\.mjs/);
});

test('tool classifications never admit symbolic links as reviewed executable files', async (t) => {
  for (const name of [
    'evidence/check-mysql-v1-code-complete.mjs', 'release/release-cli.mjs',
    'release/materialize-signing.test.mjs', 'release/materialize-signing.mjs'
  ]) {
    await t.test(name, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await writeFixture(root, 'outside/source.mjs', '// Inert source outside the tools tree.\n');
      await mkdir(dirname(join(root, 'tools', name)), { recursive: true });
      await symlink(join(root, 'outside', 'source.mjs'), join(root, 'tools', name), 'file');
      const result = runChecker(root);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, new RegExp(`${escapeRegex(name)}.*symbolic link`));
    });
  }
});

test('tool classifications reject hard-linked sources and external alias mutations', async (t) => {
  for (const name of [
    'evidence/check-mysql-v1-code-complete.mjs', 'release/release-cli.mjs',
    'release/materialize-signing.test.mjs', 'sql-editor-web/scripts/check-generated.mjs'
  ]) {
    await t.test(name, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-tool-alias-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      await writeFixture(root, `tools/${name}`, '// Reviewed source fixture.\n');
      const path = join(root, 'tools', ...name.split('/'));
      const alias = join(outside, 'alias.mjs');
      await link(path, alias);
      const replacement = '// Modified through an external alias.\n';
      await writeFile(alias, replacement);
      assert.equal(await readFile(path, 'utf8'), replacement);
      const blocked = runChecker(root);
      assert.equal(blocked.status, 1, blocked.stdout);
      assert.match(blocked.stderr, /single-link/);
      await rm(alias);
      const regular = runChecker(root);
      assert.equal(regular.status, 0, regular.stderr);
    });
  }
});

test('tool discovery refuses linked root and nested source directories', async (t) => {
  for (const path of [
    'tools', 'tools/branches', 'tools/checks', 'tools/evidence', 'tools/harmonyos',
    'tools/release', 'tools/resources', 'tools/shared', 'tools/test-fixtures',
    'tools/sql-editor-web'
  ]) {
    await t.test(path, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await writeFixture(root, 'outside/release-cli.mjs', '// Inert external source.\n');
      const linked = join(root, ...path.split('/'));
      await mkdir(dirname(linked), { recursive: true });
      await symlink(join(root, 'outside'), linked, process.platform === 'win32' ? 'junction' : 'dir');
      const result = runChecker(root);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /tools directory:.*symbolic link/);
      assert.doesNotMatch(result.stderr, /unlisted executable tool/);
    });
  }
});

test('a dangling reviewed-tool link blocks approved activation before adapter access', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  await mkdir(join(root, 'tools', 'release'), { recursive: true });
  await symlink(join(root, 'missing.mjs'), join(root, 'tools', 'release/release-cli.mjs'), 'file');
  let effects = 0;
  const run = defineReleaseOperation('hostedCiReady', async (adapter) => adapter());
  await assert.rejects(run({ root }, () => {
    effects++;
    return { root };
  }), /release-cli\.mjs.*symbolic link/);
  assert.equal(effects, 0);
});

test('a directory cannot impersonate a reviewed executable path', async (t) => {
  const root = await createBlockedFixture(t);
  await mkdir(join(root, 'tools', 'release/release-cli.mjs'), { recursive: true });
  const result = runChecker(root);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /release-cli\.mjs.*regular file/);
});

test('tool discovery retains its explicit generated-directory exclusions', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of ['build', 'coverage', 'dist', 'node_modules']) {
    await writeFixture(root, `tools/${name}/not-classified.mjs`, '// Generated fixture.\n');
  }
  await writeFixture(root, 'outside/not-classified.mjs', '// Unrelated dependency fixture.\n');
  await mkdir(join(root, 'tools', 'nested'));
  await symlink(join(root, 'outside'), join(root, 'tools', 'nested', 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
});

test('classified hosted and HAR operations still require their own capability before factory access',
  async (t) => {
    for (const [name, capability] of [
      ['setup-harmonyos', 'hostedCiReady'], ['release-har', 'harReleaseReady']
    ]) {
      await t.test(name, async (lane) => {
        const root = await createBlockedFixture(lane);
        await writeFixture(root, `tools/release/${name}.mjs`, guardedSource(capability));
        await writeFixture(root, `tools/release/${name}.test.mjs`, '// Offline fixture.\n');
        const admitted = runChecker(root);
        assert.equal(admitted.status, 0, admitted.stderr);
        const run = await loadFixtureOperation(root, `release/${name}.mjs`);
        let touched = false;
        await assert.rejects(run({ root }, {
          get perform() { touched = true; throw new Error('unapproved adapter lookup'); }
        }), new RegExp(`${capability} is required`));
        assert.equal(touched, false);
        await writeFixture(root, `tools/release/${name}.mjs`, guardedSource('appGalleryReady'));
        const wrongLane = runChecker(root);
        assert.equal(wrongLane.status, 1);
        assert.match(wrongLane.stderr, new RegExp(`defineReleaseOperation\\('${capability}'`));
      });
    }
  });

test('accepts a classified dormant AppGallery test before contract approval', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/release/agc-publish.test.mjs', '// Offline test placeholder.\n');

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Release automation remains safely blocked\./);
});

test('admits guarded source but rejects unapproved activation before adapter access', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/release/agc-publish.mjs', guardedSource('appGalleryReady'));

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
  const run = await loadFixtureOperation(root, 'release/agc-publish.mjs');
  const effects = [];
  const adapter = {
    get root() {
      effects.push('adapter root lookup');
      throw new Error('unapproved root lookup');
    },
    get perform() {
      effects.push('sensitive operation lookup');
      return () => effects.push('sensitive operation');
    }
  };

  await assert.rejects(
    run({ root, environment: { RELEASE_AGC_ENABLED: 'true' } }, adapter),
    /appGalleryReady is required for release activation/
  );
  assert.deepEqual(effects, []);
});

test('readiness never authorizes an external or multiply linked approval document', async (t) => {
  for (const kind of ['leaf', 'config-directory', 'release-directory', 'hardlink']) {
    await t.test(kind, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-outside-approval-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      await approveSigning(root, { fallback: false });
      const document = join(root, 'release', 'config', 'release-prerequisites.json');
      if (kind === 'hardlink') {
        await link(document, join(outside, 'approval.json'));
      } else {
        const source = kind === 'leaf' ? document :
          kind === 'config-directory' ? join(root, 'release', 'config') : join(root, 'release');
        const target = join(outside, 'approved');
        await rename(source, target);
        await symlink(target, source,
          kind === 'leaf' ? 'file' : process.platform === 'win32' ? 'junction' : 'dir');
      }
      let factories = 0;
      const run = defineReleaseOperation('signingReady', async (adapter) => adapter());
      await assert.rejects(run({ root, environment: { RELEASE_SIGNING_ENABLED: 'true' } }, () => {
        factories++;
        return { root };
      }), /Release activation failed/);
      assert.equal(factories, 0);
    });
  }
});

test('readiness rejects oversized approval records before constructing an adapter', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { fallback: false });
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  await writeFile(path, await readFile(path, 'utf8') + ' '.repeat(1024 * 1024));
  let factories = 0;
  const run = defineReleaseOperation('signingReady', async (adapter) => adapter());
  await assert.rejects(run({ root, environment: { RELEASE_SIGNING_ENABLED: 'true' } }, () => {
    factories++;
    return { root };
  }), /Release activation failed/);
  assert.equal(factories, 0);
});

test('ambiguous decoded approval keys never authorize a guarded adapter', async (t) => {
  for (const duplicate of ['"approved": false, "approved": true',
    '"approved": false, "\\u0061pproved": true']) {
    const root = await createBlockedFixture(t);
    await approveSigning(root, { fallback: false });
    const path = join(root, 'release', 'config', 'release-prerequisites.json');
    const original = await readFile(path, 'utf8');
    assert.ok(original.includes('"approved": true'));
    await writeFile(path, original.replace('"approved": true', duplicate));
    let effects = 0;
    const run = defineReleaseOperation('signingReady', async (adapter) => adapter());
    await assert.rejects(run({ root, environment: { RELEASE_SIGNING_ENABLED: 'true' } }, () => {
      effects++;
      return { root };
    }), /Release activation failed/);
    assert.equal(effects, 0);
  }
});

test('requires exact per-lane flags before any sensitive operation', async (t) => {
  const lanes = [
    ['release/materialize-signing.mjs', 'signingReady', 'RELEASE_SIGNING_ENABLED',
      (root) => approveSigning(root, { fallback: false })],
    ['release/run-fallback-signing.mjs', 'fallbackReady', 'RELEASE_SIGNING_ENABLED',
      (root) => approveSigning(root, { primary: false })],
    ['release/agc-publish.mjs', 'appGalleryReady', 'RELEASE_AGC_ENABLED', approveAppGallery]
  ];
  for (const [name, capability, variable, approve] of lanes) {
    await t.test(capability, async (laneTest) => {
      const root = await createBlockedFixture(laneTest);
      await approve(root);
      await writeFixture(root, `tools/${name}`, guardedSource(capability, [
        '  const credentials = await adapter.readCredentials();',
        '  await adapter.networkRequest(credentials);',
        '  await adapter.mutateConfiguration();',
        '  return adapter.externalWrite();'
      ].join('\n')));
      const run = await loadFixtureOperation(root, name);
      const effects = [];
      const adapter = sensitiveAdapter(root, effects);

      await assert.rejects(run({ root }, adapter), new RegExp(variable));
      assert.deepEqual(effects, []);
      for (const value of [
        undefined, null, false, true, 0, 1, '', 'false', 'FALSE', 'TRUE',
        'True', ' true', 'true ', '1', 'yes', ['true'], { value: 'true' }
      ]) {
        const reads = [];
        const environment = flagEnvironment(variable, value, reads);
        await assert.rejects(run({ root, environment }, adapter),
          new RegExp(`${variable} must equal the exact string "true"`));
        assert.deepEqual(reads, [variable]);
        assert.deepEqual(effects, []);
      }

      const reads = [];
      const result = await run({
        root,
        environment: flagEnvironment(variable, 'true', reads)
      }, adapter);
      assert.equal(result, 'fixture-complete');
      assert.deepEqual(reads, [variable]);
      assert.deepEqual(effects, [
        'credential read', 'network call', 'configuration mutation', 'external write'
      ]);
    });
  }
});

test('keeps every unapproved operation blocked even with exact enablement', async (t) => {
  const root = await createBlockedFixture(t);
  for (const capability of [
    'hostedCiReady', 'harReleaseReady', 'tagVersionReady',
    'signingReady', 'fallbackReady', 'appGalleryReady'
  ]) {
    const effects = [];
    const run = defineReleaseOperation(capability, async (adapter) => adapter.perform());
    await assert.rejects(run({
      root,
      environment: { RELEASE_SIGNING_ENABLED: 'true', RELEASE_AGC_ENABLED: 'true' }
    }, {
      get perform() {
        effects.push('sensitive operation lookup');
        return () => effects.push('sensitive operation');
      }
    }), new RegExp(`${capability} is required for release activation`));
    assert.deepEqual(effects, []);
  }
});

test('every approved lane binds its adapter to the admitted repository before input access', async (t) => {
  const root = await createBlockedFixture(t);
  const foreignRoot = await createBlockedFixture(t);
  await approveDelivery(root);
  for (const capability of [
    'hostedCiReady', 'harReleaseReady', 'tagVersionReady',
    'signingReady', 'fallbackReady', 'appGalleryReady'
  ]) {
    let effects = 0;
    const run = defineReleaseOperation(capability, async (adapter) => {
      const operations = typeof adapter === 'function' ? await adapter() : adapter;
      return operations.input;
    });
    for (const adapterRoot of [foreignRoot, undefined, null, '', '.']) {
      const adapter = {
        root: adapterRoot,
        get input() { effects += 1; return 'must not read'; }
      };
      for (const value of [adapter, async () => adapter]) {
        await assert.rejects(run({
          root, environment: { RELEASE_SIGNING_ENABLED: 'true', RELEASE_AGC_ENABLED: 'true' }
        }, value), { code: 'RELEASE_ROOT_MISMATCH' });
      }
    }
    assert.equal(effects, 0, capability);
  }
});

test('root binding snapshots one normalized value without eagerly reading other adapter fields', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  let rootReads = 0;
  let inputReads = 0;
  const input = { fixture: true };
  const adapter = {
    get root() {
      rootReads += 1;
      return rootReads === 1 ? `${root}${sep}.` : join(root, 'different');
    },
    get input() { inputReads += 1; return input; },
    get verifyRoot() { assert.fail('caller-supplied root verification must not be used'); }
  };
  const run = defineReleaseOperation('hostedCiReady', async (operations) => {
    assert.equal(rootReads, 1);
    assert.equal(inputReads, 0);
    assert.equal(operations.root, root);
    await Promise.resolve();
    assert.equal(operations.root, root);
    assert.throws(() => { operations.root = join(root, 'different'); }, TypeError);
    assert.equal(Object.hasOwn(operations, 'input'), true);
    assert.equal(Object.keys(operations).includes('verifyRoot'), false);
    assert.throws(() => { operations.verifyRoot = () => {}; }, TypeError);
    await operations.verifyRoot();
    return operations.input;
  });
  assert.equal(await run({ root }, adapter), input);
  assert.equal(rootReads, 1);
  assert.equal(inputReads, 1);
  assert.equal(typeof Object.getOwnPropertyDescriptor(adapter, 'root').get, 'function');
});

test('root identity is checked after readiness reads and before any adapter factory', async (t) => {
  const root = await createBlockedFixture(t);
  const foreign = await createBlockedFixture(t);
  await approveHostedCi(root);
  const moved = `${root}-admitted`;
  t.after(() => rm(moved, { recursive: true, force: true }));
  const originalOpen = nativeFs.promises.open;
  let replaced = false;
  t.mock.method(nativeFs.promises, 'open', async (path, ...args) => {
    const handle = await originalOpen(path, ...args);
    if (path !== join(root, 'release', 'config', 'toolchain-evidence.json')) return handle;
    return {
      stat: (options) => handle.stat(options),
      read: (...parameters) => handle.read(...parameters),
      async close() {
        await handle.close();
        if (!replaced) {
          replaced = true;
          await rename(root, moved);
          await rename(foreign, root);
        }
      }
    };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  let factories = 0;
  const run = defineReleaseOperation('hostedCiReady', async (adapter) => adapter());
  await assert.rejects(run({ root }, () => {
    factories++;
    return { root };
  }), { code: 'RELEASE_ROOT_MISMATCH' });
  assert.equal(replaced, true);
  assert.equal(factories, 0);
});

test('admitted approval files cannot change parent custody or contents during lazy construction', async (t) => {
  for (const mutation of ['parent', 'file', 'prerequisites', 'toolchain']) {
    await t.test(mutation, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveHostedCi(root);
      let effects = 0;
      const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
        const operations = await adapter();
        return operations.perform();
      });
      await assert.rejects(run({ root }, async () => {
        if (mutation === 'parent') {
          const directory = join(root, 'release', 'config');
          const saved = join(root, 'original-policy');
          await rename(directory, saved);
          await cp(saved, directory, { recursive: true });
        } else if (mutation === 'file') {
          const path = join(root, 'release', 'config', 'release-prerequisites.json');
          const saved = join(root, 'original-policy.json');
          await rename(path, saved);
          await nativeFs.promises.copyFile(saved, path);
        } else {
          const name = mutation === 'prerequisites' ? 'release-prerequisites.json' : 'toolchain-evidence.json';
          const path = join(root, 'release', 'config', name);
          await writeFile(path, await readFile(path, 'utf8') + '\n');
        }
        return { root, perform() { effects++; return 'must not execute'; } };
      }), {
        code: 'RELEASE_POLICY_CHANGED',
        message: 'Release approval policy changed after admission'
      });
      assert.equal(effects, 0);
    });
  }
});

test('effect checkpoints retain the admitted policy rather than accepting later approved bytes', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  let effects = 0;
  const run = defineReleaseOperation('hostedCiReady', async (operations) => {
    const path = join(root, 'release', 'config', 'toolchain-evidence.json');
    await writeFile(path, '{"schemaVersion":1,"hostedConfigurationReady":true,"replacement":true}');
    await operations.verifyRoot();
    effects++;
  });
  await assert.rejects(run({ root }, { root }), { code: 'RELEASE_POLICY_CHANGED' });
  assert.equal(effects, 0);
});

test('reviewed tool sources retain parent, inode and content custody through lazy construction', async (t) => {
  for (const mutation of ['parent', 'file', 'contents']) {
    await t.test(mutation, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveHostedCi(root);
      const path = join(root, 'tools', 'harmonyos/run-hvigor.mjs');
      await writeFixture(root, 'tools/harmonyos/run-hvigor.mjs', '// Reviewed helper.\n');
      let effects = 0;
      const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
        const operations = await adapter();
        return operations.perform();
      });
      await assert.rejects(run({ root }, async () => {
        if (mutation === 'parent') {
          const source = join(root, 'tools');
          const original = join(root, 'original-tools');
          await rename(source, original);
          await cp(original, source, { recursive: true });
        } else if (mutation === 'file') {
          const original = join(root, 'original-helper.mjs');
          await rename(path, original);
          await nativeFs.promises.copyFile(original, path);
        } else {
          await writeFile(path, '// Replaced helper.\n');
        }
        return { root, perform() { effects++; } };
      }), { code: 'RELEASE_POLICY_CHANGED' });
      assert.equal(effects, 0);
    });
  }
});

test('the effect checkpoint refuses changed reviewed sources after adapter construction', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  await writeFixture(root, 'tools/release/release-cli.mjs', '// Reviewed source.\n');
  let effects = 0;
  const run = defineReleaseOperation('hostedCiReady', async (operations) => {
    await writeFile(join(root, 'tools', 'release/release-cli.mjs'), '// Changed source.\n');
    await operations.verifyRoot();
    effects++;
  });
  await assert.rejects(run({ root }, { root }), { code: 'RELEASE_POLICY_CHANGED' });
  assert.equal(effects, 0);
});

test('readiness retains the complete executable inventory through lazy construction', async (t) => {
  for (const path of [
    '.github/workflows/added.yml', 'tools/added.mjs', 'tools/nested/added.mjs',
    'tools/release/setup-harmonyos.mjs', 'tools/new.test.mjs'
  ]) {
    await t.test(path, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveHostedCi(root);
      let effects = 0;
      const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
        const operations = await adapter();
        effects++;
        return operations;
      });
      await assert.rejects(run({ root }, async () => {
        await writeFixture(root, path, '// Added after readiness.\n');
        return { root };
      }), { code: 'RELEASE_POLICY_CHANGED' });
      assert.equal(effects, 0);
    });
  }
});

test('inventory custody preserves generated exclusions and outputs outside reviewed code trees', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  await mkdir(join(root, 'tools'));
  const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
    const operations = await adapter();
    await operations.verifyRoot();
    return 'complete';
  });
  assert.equal(await run({ root }, async () => {
    await writeFixture(root, 'tools/node_modules/fixture/index.mjs', '// Generated dependency.\n');
    await writeFixture(root, 'tools/build/generated.mjs', '// Generated output.\n');
    await writeFixture(root, 'output/artifact.har', 'synthetic artifact');
    return { root };
  }), 'complete');
});

test('directory inventories retain identities for existing offline entries and empty directories', async (t) => {
  for (const path of ['tools/release/release-cli.test.mjs', 'tools/empty']) {
    await t.test(path, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveHostedCi(root);
      if (path.endsWith('.mjs')) await writeFixture(root, path, '// Existing offline test.\n');
      else await mkdir(join(root, ...path.split('/')), { recursive: true });
      const run = defineReleaseOperation('hostedCiReady', async (adapter) => adapter());
      await assert.rejects(run({ root }, async () => {
        const source = join(root, ...path.split('/'));
        const saved = join(root, 'previous-entry');
        await rename(source, saved);
        await cp(saved, source, { recursive: true });
        return { root };
      }), { code: 'RELEASE_POLICY_CHANGED' });
    });
  }
});

test('configuration exposes only its existing report fields while retaining opaque policy custody', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  const readiness = await releaseConfigurationReadiness(root);
  assert.deepEqual(Object.keys(readiness).sort(), ['capabilities', 'tagVersionReady', 'violations']);
  assert.deepEqual(readiness.violations, []);
  assert.equal(Object.getOwnPropertyDescriptor(readiness, 'verifyPolicy').writable, false);
  await readiness.verifyPolicy();
  const path = join(root, 'release', 'config', 'toolchain-evidence.json');
  await writeFile(path, await readFile(path, 'utf8') + '\n');
  await assert.rejects(readiness.verifyPolicy(), /policy or reviewed source changed/);
});

test('a successful callback cannot report success after replacing the admitted repository', async (t) => {
  const root = await createBlockedFixture(t);
  const foreign = await createBlockedFixture(t);
  await approveHostedCi(root);
  const moved = `${root}-admitted`;
  t.after(() => rm(moved, { recursive: true, force: true }));
  const run = defineReleaseOperation('hostedCiReady', async () => {
    await rename(root, moved);
    await rename(foreign, root);
    return 'must not report success';
  });
  await assert.rejects(run({ root }, { root }), { code: 'RELEASE_ROOT_MISMATCH' });
});

test('adapter root lookup failures do not expose injected diagnostics or invoke the operation', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  let executed = false;
  const run = defineReleaseOperation('hostedCiReady', async () => { executed = true; });
  await assert.rejects(run({ root }, {
    get root() { throw new Error('synthetic-private-root-diagnostic'); }
  }), (error) => {
    assert.equal(error.code, 'RELEASE_ROOT_MISMATCH');
    assert.equal(error.message, 'Release adapter root must match the admitted repository');
    assert.equal(error.stack.includes('synthetic-private-root-diagnostic'), false);
    return true;
  });
  assert.equal(executed, false);
});

test('signing adapter resolution preserves root rejection before input or provider access', async (t) => {
  const root = await createBlockedFixture(t);
  const foreignRoot = await createBlockedFixture(t);
  await approveSigning(root, { fallback: false });
  const { run } = await import('./materialize-signing.mjs');
  let sensitiveReads = 0;
  let factoryCalls = 0;
  const adapter = {
    root: foreignRoot,
    get input() { sensitiveReads += 1; throw new Error('private input'); },
    get provider() { sensitiveReads += 1; throw new Error('private provider'); }
  };
  for (const value of [adapter, async () => { factoryCalls += 1; return adapter; }]) {
    await assert.rejects(run({
      root, environment: { RELEASE_SIGNING_ENABLED: 'true' }
    }, value), {
      code: 'RELEASE_ROOT_MISMATCH',
      message: 'Release adapter root must match the admitted repository'
    });
  }
  assert.equal(sensitiveReads, 0);
  assert.equal(factoryCalls, 1);
});

test('signing and publication contract reads retain admitted root identity after adapter input access', async (t) => {
  for (const operation of ['materialize-signing', 'run-fallback-signing', 'agc-publish']) {
    await t.test(operation, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      const foreign = await createBlockedFixture(subtest);
      const moved = `${root}-admitted`;
      subtest.after(() => rm(moved, { recursive: true, force: true }));
      await approveDelivery(root);
      await approveDelivery(foreign);
      let replaced = false;
      let providerReads = 0;
      const input = { schemaVersion: 1, binding: { reference: 'test-only' } };
      const { run } = await import(`./${operation}.mjs`);
      await assert.rejects(run({
        root, environment: { RELEASE_SIGNING_ENABLED: 'true', RELEASE_AGC_ENABLED: 'true' }
      }, {
        root,
        get input() {
          if (!replaced) {
            replaced = true;
            nativeFs.renameSync(root, moved);
            nativeFs.renameSync(foreign, root);
          }
          return input;
        },
        provider: new Proxy({}, { get() { providerReads++; assert.fail('unadmitted provider lookup'); } })
      }), { code: 'RELEASE_ROOT_MISMATCH' });
      assert.equal(replaced, true);
      assert.equal(providerReads, 0);
    });
  }
});

test('activation checks configuration without delivery subprocesses or ambient environment reads',
  async (t) => {
    const blockedRoot = await createBlockedFixture(t);
    const approvedRoot = await createBlockedFixture(t);
    await approveSigning(approvedRoot, { fallback: false });
    const policyUrl = pathToFileURL(join(repoRoot, 'tools', 'release/release-policy.mjs')).href;
    const script = `
      import assert from 'node:assert/strict';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const { defineReleaseOperation } = await import(process.argv[1]);
      const originalSpawn = childProcess.spawnSync;
      const originalEnvironment = process.env;
      let subprocesses = 0;
      let environmentReads = 0;
      childProcess.spawnSync = () => {
        subprocesses++;
        throw new Error('activation must not invoke delivery certification');
      };
      syncBuiltinESMExports();
      process.env = new Proxy(originalEnvironment, {
        ownKeys() {
          environmentReads++;
          throw new Error('activation must not copy ambient environment');
        },
        get(target, key) {
          if (key === 'MYSQL_V1_TAG') environmentReads++;
          return Reflect.get(target, key);
        }
      });
      try {
        const run = defineReleaseOperation('signingReady', (adapter) => adapter.perform());
        const environment = { RELEASE_SIGNING_ENABLED: 'true' };
        await assert.rejects(run({ root: process.argv[2], environment }, {
          get perform() { throw new Error('unapproved adapter access'); }
        }), /signingReady is required/);
        assert.equal(await run({ root: process.argv[3], environment }, {
          root: process.argv[3],
          perform() { return 'approved'; }
        }), 'approved');
        assert.equal(subprocesses, 0);
        assert.equal(environmentReads, 0);
      } finally {
        process.env = originalEnvironment;
        childProcess.spawnSync = originalSpawn;
        syncBuiltinESMExports();
      }
    `;
    const result = spawnSync(process.execPath, [
      '--input-type=module', '-e', script, policyUrl, blockedRoot, approvedRoot
    ], { encoding: 'utf8', env: {}, windowsHide: true, timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
  });

test('does not activate a sibling lane through shared signing approval or flags', async (t) => {
  const root = await createBlockedFixture(t);
  const environment = { RELEASE_SIGNING_ENABLED: 'true', RELEASE_AGC_ENABLED: 'true' };
  const effects = [];
  const adapter = { perform: () => effects.push('sensitive operation') };

  await approveSigning(root, { fallback: false });
  for (const capability of ['fallbackReady', 'appGalleryReady']) {
    const run = defineReleaseOperation(capability, (operations) => operations.perform());
    await assert.rejects(run({ root, environment }, adapter),
      new RegExp(`${capability} is required for release activation`));
  }
  await approveSigning(root, { primary: false });
  const run = defineReleaseOperation('signingReady', (operations) => operations.perform());
  await assert.rejects(run({ root, environment }, adapter),
    /signingReady is required for release activation/);
  assert.deepEqual(effects, []);
});

test('activates version mutation only from its own approved policy', async (t) => {
  const root = await createBlockedFixture(t);
  await approveDraftRelease(root);
  await writeFixture(root, 'release/config/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false }, null, 2) + '\n');
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.githubRelease.approved = false;
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
  await writeFixture(root, 'tools/release/set-app-version.mjs', guardedSource('tagVersionReady'));
  const run = await loadFixtureOperation(root, 'release/set-app-version.mjs');
  const effects = [];

  await run({ root }, { root, perform: () => effects.push('fixture version mutation') });
  assert.deepEqual(effects, ['fixture version mutation']);
  const readiness = await releaseReadiness(root);
  assert.equal(readiness.tagVersionReady, true);
  assert.deepEqual(readiness.capabilities, {
    appBuildReady: false,
    hostedCiReady: false,
    harReleaseReady: false,
    signingReady: false,
    fallbackReady: false,
    appGalleryReady: false
  });
});

test('manual APP readiness does not enable hosted acquisition or AGC', async (t) => {
  const root = await createBlockedFixture(t);
  await approveManualApp(root);
  const readiness = await releaseConfigurationReadiness(root);
  assert.deepEqual(readiness.violations, []);
  assert.equal(readiness.tagVersionReady, true);
  assert.equal(readiness.capabilities.appBuildReady, true);
  for (const capability of ['hostedCiReady', 'harReleaseReady', 'signingReady', 'fallbackReady', 'appGalleryReady']) {
    assert.equal(readiness.capabilities[capability], false);
  }
  const run = defineReleaseOperation('appBuildReady', (adapter) => adapter.perform());
  assert.equal(await run({ root }, { root, perform: () => 'local APP build' }), 'local APP build');
});

test('manual APP readiness requires an empty signing array even when primary signing is approved', async (t) => {
  for (const [label, signingConfigs, expected] of [
    ['empty', [], true],
    ['configured', [{ name: 'synthetic-config-without-secrets' }], false],
    ['missing', undefined, false],
    ['null', null, false],
    ['object', {}, false]
  ]) {
    await t.test(label, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveManualApp(root);
      await approveSigning(root, { fallback: false });
      const app = signingConfigs === undefined ? {} : { signingConfigs };
      await writeFixture(root, 'build-profile.json5', JSON.stringify({ app }));
      const readiness = await releaseConfigurationReadiness(root);
      assert.equal(readiness.capabilities.signingReady, true);
      assert.equal(readiness.capabilities.appBuildReady, expected);
      let accesses = 0;
      const run = defineReleaseOperation('appBuildReady', async (adapter) => adapter());
      const operation = run({ root }, () => { accesses++; return { root }; });
      if (expected) assert.equal((await operation).root, root);
      else await assert.rejects(operation, /appBuildReady is required/);
      assert.equal(accesses, expected ? 1 : 0);
      const legacy = defineReleaseOperation('signingReady', (adapter) => adapter.perform());
      assert.equal(await legacy({ root, environment: { RELEASE_SIGNING_ENABLED: 'true' } },
        { root, perform: () => 'approved HAP signing' }), 'approved HAP signing');
    });
  }
});

test('manual APP approval fails closed before adapter access', async (t) => {
  for (const [label, change] of [
    ['unapproved identity', (value) => { value.applicationIdentity.approved = false; }],
    ['missing bundle', (value) => { delete value.applicationIdentity.bundleName; }],
    ['different bundle', (value) => { value.applicationIdentity.bundleName = 'dev.example.other'; }],
    ['wrong artifact', (value) => { value.applicationIdentity.artifactType = 'hap'; }],
    ['unapproved build', (value) => { value.localAppBuild.approved = false; }],
    ['missing build references', (value) => { value.localAppBuild.references = []; }],
    ['wrong source', (value) => { value.localAppBuild.source = 'unapproved-download'; }],
    ['wrong platform', (value) => { value.localAppBuild.platform = 'linux'; }],
    ['wrong SDK', (value) => { value.localAppBuild.sdkVersion = '6.1.1.125'; }],
    ['wrong API', (value) => { value.localAppBuild.apiLevel = 24; }],
    ['wrong product', (value) => { value.localAppBuild.product = 'unknown'; }],
    ['debug build', (value) => { value.localAppBuild.buildMode = 'debug'; }],
    ['unapproved version', (value) => { value.tagVersionPolicy.approved = false; }]
  ]) {
    await t.test(label, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveManualApp(root);
      const path = join(root, 'release', 'config', 'release-prerequisites.json');
      const prerequisites = JSON.parse(await readFile(path, 'utf8'));
      change(prerequisites);
      await writeFile(path, JSON.stringify(prerequisites));
      let reads = 0;
      const run = defineReleaseOperation('appBuildReady', async (adapter) => adapter());
      await assert.rejects(run({ root }, () => { reads++; return { root }; }),
        /release activation|application identity|local APP build/i);
      assert.equal(reads, 0);
    });
  }
});

test('manual application identity must agree with any approved AGC identity', async (t) => {
  const root = await createBlockedFixture(t);
  await approveManualApp(root);
  await approveAppGallery(root);
  const readiness = await releaseConfigurationReadiness(root);
  assert.match(readiness.violations.join('\n'), /AppGallery.*application identity/);
});

test('manual APP readiness retains the application and policy snapshots', async (t) => {
  for (const field of ['vendor', 'versionName', 'versionCode', 'policy']) {
    await t.test(field, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await approveManualApp(root);
      const readiness = await releaseConfigurationReadiness(root);
      assert.equal(readiness.capabilities.appBuildReady, true);
      const path = field === 'policy'
        ? join(root, 'release', 'config', 'release-prerequisites.json')
        : join(root, 'AppScope', 'app.json5');
      const document = JSON.parse(await readFile(path, 'utf8'));
      if (field === 'policy') document.localAppBuild.approved = false;
      else document.app[field] = field === 'versionCode' ? 1000002 : 'changed';
      await writeFile(path, JSON.stringify(document));
      await assert.rejects(readiness.verifyPolicy(), /changed/);
    });
  }
});

test('rejects malformed approved policy before sensitive operations', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { fallback: false });
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.signing.secretNames = [];
  prerequisites.enablement.enabledValue = 'TRUE';
  await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
  const effects = [];
  const run = defineReleaseOperation('signingReady', (adapter) => adapter.perform());

  await assert.rejects(run({
    root,
    environment: { RELEASE_SIGNING_ENABLED: 'true' }
  }, { perform: () => effects.push('sensitive operation') }), (error) => {
    assert.match(error.message, /secretNames must be a non-empty string array/);
    assert.match(error.message, /enabled value must be the exact string "true"/);
    return true;
  });
  assert.deepEqual(effects, []);
});

test('rechecks policy on every operation and propagates adapter failures', async (t) => {
  const root = await createBlockedFixture(t);
  await approveSigning(root, { fallback: false });
  const environment = { RELEASE_SIGNING_ENABLED: 'true' };
  const run = defineReleaseOperation('signingReady', (adapter) => adapter.perform());
  const failure = new Error('fixture adapter failure');
  await assert.rejects(run({ root, environment }, {
    root,
    perform: () => { throw failure; }
  }), (error) => error === failure);

  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  const effects = [];
  for (const approved of [false, 'true']) {
    prerequisites.signing.approved = approved;
    await writeFile(path, JSON.stringify(prerequisites, null, 2) + '\n', 'utf8');
    await assert.rejects(run({ root, environment }, {
      perform: () => effects.push('sensitive operation')
    }), /signingReady is required for release activation/);
  }
  assert.deepEqual(effects, []);
});

test('rejects unknown operation lanes and non-function operations', () => {
  assert.throws(() => defineReleaseOperation('deliveryReady', () => {}),
    /unknown release capability deliveryReady/);
  assert.throws(() => defineReleaseOperation('appGalleryReady', null),
    /release operation must be a function/);
});

test('admits only explicitly classified offline tests and inert source placeholders', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of [
    'agc-publish', 'materialize-signing', 'run-fallback-signing', 'set-app-version'
  ]) {
    await writeFixture(root, `tools/release/${name}.test.mjs`,
      "throw new Error('readiness must inspect tests, not execute them');\n");
    await writeFixture(root, `tools/release/${name}.mjs`, '// Dormant.\r\n/* No operation. */\r\n');
  }
  assert.deepEqual((await releaseReadiness(root)).violations, []);

  await writeFixture(root, 'tools/unclassified.test.mjs', '// Offline placeholder.\n');
  assert.match((await releaseReadiness(root)).violations.join('\n'),
    /unlisted executable tool tools\/unclassified\.test\.mjs/);
});

test('rejects source guard spoofing and top-level effects even after approval', async (t) => {
  const root = await createBlockedFixture(t);
  await approveDelivery(root);
  const valid = guardedSource('appGalleryReady');
  const sources = [
    "await fetch('fixture-only');\n",
    "// defineReleaseOperation('appGalleryReady', ...)\nawait perform();\n",
    `"defineReleaseOperation('appGalleryReady', ...)";\nawait perform();\n`,
    '/* inert */ await perform(); /* inert */\n',
    '// inert\u2028await perform();\n',
    '// inert\u2029await perform();\n',
    `await perform();\n${valid}`,
    `${valid}\nawait perform();\n`,
    "import './unguarded-client.mjs';\n" + valid,
    guardedSource('signingReady'),
    guardedSource('appGalleryReady', '});\nawait perform();\n(() => {'),
    guardedSource('appGalleryReady', '  return (')
  ];
  for (const source of sources) {
    await writeFixture(root, 'tools/release/agc-publish.mjs', source);
    const { violations } = await releaseReadiness(root);
    assert.match(violations.join('\n'), /agc-publish\.mjs must /);
  }
  await writeFixture(root, 'tools/release/agc-publish.mjs', valid.replaceAll('\n', '\r\n'));
  assert.deepEqual((await releaseReadiness(root)).violations, []);
});

test('rejects new.target in a module-level guarded async arrow', async (t) => {
  const root = await createBlockedFixture(t);
  const source = guardedSource('appGalleryReady', '  return new.target;');
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: source,
    encoding: 'utf8',
    env: {}
  });
  assert.equal(syntax.status, 1, syntax.stderr);
  await writeFixture(root, 'tools/release/agc-publish.mjs', source);

  assert.match((await releaseReadiness(root)).violations.join('\n'),
    /agc-publish\.mjs must /);
});

test('accepts import.meta in guarded source without evaluating the module', async (t) => {
  const root = await createBlockedFixture(t);
  const source = guardedSource('appGalleryReady', [
    "  throw new Error('readiness must not evaluate this callback');",
    '  return import.meta.url;'
  ].join('\n'));
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: source,
    encoding: 'utf8',
    env: {}
  });
  assert.equal(syntax.status, 0, syntax.stderr);
  await writeFixture(root, 'tools/release/agc-publish.mjs', source);

  assert.deepEqual((await releaseReadiness(root)).violations, []);
});

test('accepts module grammar and nested new.target without resolving deferred imports', async (t) => {
  const root = await createBlockedFixture(t);
  for (const body of [
    '  return import /* module context */ . meta.url;',
    "  return await import('./nonexistent-client.mjs');",
    '  class Local { constructor() { this.target = new.target; } }\n  return Local;',
    "  const brace = /[})]/u;\n  const text = `value:${'}'}`;\n  return [brace, text, import.meta.url];"
  ]) {
    await writeFixture(root, 'tools/release/agc-publish.mjs', guardedSource('appGalleryReady', body));
    assert.deepEqual((await releaseReadiness(root)).violations, []);
  }
});

test('rejects callback breakouts that still form syntactically valid ES modules', async (t) => {
  const root = await createBlockedFixture(t);
  for (const body of [
    '});\nawait perform();\n(() => {',
    '}, await perform(), async (adapter) => {'
  ]) {
    const source = guardedSource('appGalleryReady', body);
    const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
      input: source,
      encoding: 'utf8',
      env: {}
    });
    assert.equal(syntax.status, 0, syntax.stderr);
    await writeFixture(root, 'tools/release/agc-publish.mjs', source);
    assert.match((await releaseReadiness(root)).violations.join('\n'),
      /agc-publish\.mjs must contain valid guarded operation body syntax/);
  }
});

test('admits approved local configuration while remote delivery requirements remain fail-closed', () => {
  for (const flag of ['--require-app-build-ready', '--require-signing-ready']) {
    const result = runChecker(repoRoot, repoRoot, [flag]);
    assert.equal(result.status, 0, result.stderr);
  }
  const requirements = [
    ['--require-hosted-ci-ready', 'hostedCiReady'],
    ['--require-har-release-ready', 'harReleaseReady'],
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

test('blocks unapproved real-repository fallback and publication even when both flags are true', async () => {
  const effects = [];
  for (const capability of ['fallbackReady', 'appGalleryReady']) {
    const run = defineReleaseOperation(capability, (adapter) => adapter.perform());
    await assert.rejects(run({
      root: repoRoot,
      environment: { RELEASE_SIGNING_ENABLED: 'true', RELEASE_AGC_ENABLED: 'true' }
    }, {
      get perform() {
        effects.push('sensitive operation lookup');
        return () => effects.push('sensitive operation');
      }
    }), new RegExp(`${capability} is required for release activation`));
  }
  assert.deepEqual(effects, []);
});

test('exposes the exact delivery-ready package script', async () => {
  const packageJson = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['check:mysql-v1-delivery-ready'],
    'node tools/release/check-release-readiness.mjs --require-delivery-ready'
  );
});

test('the fast CI gate includes the canonical evidence suites and projection check exactly once', async () => {
  const { scripts } = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  const steps = scripts['check:sql-editor'].split(/\s*&&\s*/);
  assert.equal(steps.filter((step) => step === 'npm run check:mysql-v1-evidence').length, 1);
  assert.equal(scripts['check:mysql-v1-evidence'],
    'npm run test:mysql-v1-evidence && node tools/evidence/check-mysql-v1-evidence.mjs && node tools/evidence/project-mysql-v1-evidence.mjs --check');
  assert.equal(scripts['test:mysql-v1-evidence'],
    'node --test tools/evidence/check-mysql-v1-evidence.test.mjs tools/evidence/project-mysql-v1-evidence.test.mjs tools/shared/source-fingerprint.test.mjs');
});

test('runs the fast CI gate for setup-action and target-test changes on both triggers', async () => {
  const workflow = await readFile(
    join(repoRoot, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  for (const trigger of ['pull_request', 'push']) {
    const section = workflowSection(workflow, trigger, 2);
    assert.ok(section, `${trigger} path-filter section is required`);
    for (const path of ['.github/actions/setup-harmonyos/**', 'entry/src/ohosTest/**']) {
      assert.equal(workflowPathCount(section, path), 1, `${trigger}: ${path}`);
    }
  }
});

test('runs the fast CI gate when release evidence changes', async () => {
  const workflow = await readFile(
    join(repoRoot, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  for (const path of [
    '.github/workflows/**',
    'AppScope/app.json5',
    'build-profile.json5',
    'docs/release/**',
    'release/**'
  ]) {
    assert.equal(workflowPathCount(workflow, path), 2);
  }
  assert.match(workflow, /run: npm run check:sql-editor/);
  assert.match(workflow, /\r?\n  pull_request:\r?\n/);
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.match(workflow, /\r?\npermissions:\r?\n  contents: read\r?\n/);
});

test('CI efficiency keeps PR coverage while limiting full-gate pushes to lifecycle branches', async () => {
  const workflow = await readFile(
    join(repoRoot, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  const pullRequest = workflowSection(workflow, 'pull_request', 2);
  const push = workflowSection(workflow, 'push', 2);
  assert.ok(pullRequest);
  assert.ok(push);
  assert.doesNotMatch(pullRequest, /^    (?:branches|branches-ignore|types):/m);
  assert.doesNotMatch(push, /^    (?:branches-ignore|tags|tags-ignore):/m);
  const branches = workflowSection(push, 'branches', 4);
  assert.ok(branches, 'Full-gate push checks must have an explicit branch allowlist.');
  assert.equal(branches.trim().split(/\r?\n/).length, 3);
  for (const branch of ['master', 'stage', 'release/*']) {
    assert.equal(workflowPathCount(branches, branch), 1);
  }
  assert.equal(workflowSection(pullRequest, 'paths', 4), workflowSection(push, 'paths', 4));
});

test('CI efficiency cancels superseded read-only runs without sharing PR, ref or workflow groups', async () => {
  const template = '${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}';
  const workflowKeys = new Set();
  for (const name of ['sql-editor-checks.yml', 'signing-secrets.yml', 'branch-policy.yml']) {
    const source = await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
    const document = name === 'branch-policy.yml' ? JSON.parse(source) : null;
    const section = document === null ? workflowSection(source, 'concurrency') : null;
    const concurrency = document?.concurrency ?? {
      group: /^  group: ([^\r\n]+)\r?$/m.exec(section)?.[1],
      'cancel-in-progress': /^  cancel-in-progress: true\r?$/m.test(section)
    };
    const workflowName = document?.name ?? /^name: ([^\r\n]+)\r?$/m.exec(source)?.[1];
    const timeout = document?.jobs.verify['timeout-minutes'] ??
      Number(/^    timeout-minutes: (\d+)\r?$/m.exec(source)?.[1]);
    assert.equal(concurrency.group, template, name);
    assert.equal(concurrency['cancel-in-progress'], true, name);
    assert.equal(timeout, name === 'sql-editor-checks.yml' ? 30 : 10, name);
    const runKey = (context) => concurrency.group
      .replace('${{ github.workflow }}', context.workflow)
      .replace('${{ github.event_name }}', context.event)
      .replace('${{ github.event.pull_request.number || github.ref }}', String(context.number || context.ref))
      .toLowerCase();
    const first = { workflow: workflowName,
      event: name === 'branch-policy.yml' ? 'pull_request_target' : 'pull_request', number: 55,
      ref: 'refs/heads/master', sha: 'a'.repeat(40), runId: 1 };
    assert.equal(runKey(first), runKey({ ...first, sha: 'b'.repeat(40), runId: 2 }));
    assert.equal(runKey(first), runKey({ ...first, ref: 'refs/heads/stage' }));
    assert.notEqual(runKey(first), runKey({ ...first, number: 56 }));
    assert.notEqual(runKey(first), runKey({ ...first, event: 'push' }));
    const push = { ...first, event: 'push', number: undefined };
    assert.equal(runKey(push), runKey({ ...push, sha: 'b'.repeat(40), runId: 2 }));
    assert.notEqual(runKey(push), runKey({ ...push, ref: 'refs/heads/stage' }));
    assert.notEqual(runKey(push), runKey({ ...push, ref: 'refs/heads/release/1.2.0' }));
    workflowKeys.add(runKey(first));
  }
  assert.equal(workflowKeys.size, 3);
});

test('CI efficiency keys the npm cache to both locked dependency sets', async () => {
  const workflow = await readFile(
    join(repoRoot, '.github', 'workflows', 'sql-editor-checks.yml'), 'utf8');
  assert.match(workflow, /^          cache: npm\r?$/m);
  const paths = /^          cache-dependency-path: \|\r?\n((?: {12}[^\r\n]+\r?\n)+)/m.exec(workflow)?.[1];
  assert.ok(paths);
  assert.deepEqual(paths.trim().split(/\r?\n/).map((path) => path.trim()),
    ['package-lock.json', 'tools/sql-editor-web/package-lock.json']);
  assert.match(workflow, /run: npm ci --ignore-scripts --no-audit --no-fund/);
  assert.match(workflow, /run: npm ci --prefix tools\/sql-editor-web/);
  assert.match(workflow, /run: npm --prefix tools\/sql-editor-web run install:browser -- --with-deps/);
});

test('matches equivalent YAML quoting styles for workflow paths', () => {
  const workflow = [
    "      - 'docs/release/**'",
    '      - "docs/release/**"',
    '      - docs/release/**'
  ].join('\n');
  assert.equal(workflowPathCount(workflow, 'docs/release/**'), 3);
});

test('admits exact branch workflows without activating native, signing or publication capabilities', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of ['branch-policy.yml', 'branch-promotion.yml']) {
    await writeFixture(root, `.github/workflows/${name}`,
      await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  }
  const readiness = await releaseConfigurationReadiness(root);
  assert.deepEqual(readiness.violations, []);
  assert.equal(readiness.capabilities.hostedCiReady, false);
  assert.equal(readiness.capabilities.signingReady, false);
  assert.equal(readiness.capabilities.appGalleryReady, false);
  const packageDocument = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(packageDocument.scripts['check:sql-editor'].split(' && ')
    .filter((step) => step === 'npm run test:branch-workflow').length, 1);
  const changed = JSON.parse(await readFile(join(repoRoot, '.github', 'workflows', 'branch-promotion.yml'), 'utf8'));
  changed.jobs.create.needs = [];
  await writeFixture(root, '.github/workflows/branch-promotion.yml', JSON.stringify(changed, null, 2));
  assert.match((await releaseConfigurationReadiness(root)).violations.join('\n'),
    /branch-promotion\.yml.*exact reviewed/);
});

test('admits explicitly dormant planned workflows without enabling their capabilities', async (t) => {
  const root = await createBlockedFixture(t);
  for (const name of ['build.yml', 'release.yml']) {
    await writeFixture(root, `.github/workflows/${name}`, dormantWorkflow());
  }

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
  for (const flag of ['--require-hosted-ci-ready', '--require-har-release-ready']) {
    assert.equal(runChecker(root, root, [flag]).status, 1);
  }
});

test('rejects partially dormant workflows, credential bindings, and ambiguous syntax', async (t) => {
  const root = await createBlockedFixture(t);
  const mutations = [
    (workflow) => { workflow.jobs.planned.if = true; },
    (workflow) => { workflow.jobs.planned.if = 'false'; },
    (workflow) => { delete workflow.jobs.planned.if; },
    (workflow) => { workflow.jobs.active = { 'runs-on': 'fixture-runner', steps: [] }; },
    (workflow) => { workflow.on.push = { tags: ['*'] }; },
    (workflow) => { workflow.on = { push: null }; },
    (workflow) => { workflow.on.workflow_dispatch = { inputs: {} }; },
    (workflow) => { workflow.permissions = { contents: 'write' }; },
    (workflow) => { workflow.jobs.planned.permissions = { contents: 'write' }; },
    (workflow) => { workflow.env = { TOKEN: '${{ secrets.TOKEN }}' }; },
    (workflow) => { workflow.jobs.planned.env = { TOKEN: '${{ secrets.TOKEN }}' }; },
    (workflow) => { workflow.jobs.planned.steps[0].run = 'echo ${{ github.token }}'; },
    (workflow) => { workflow.jobs.planned.secrets = 'inherit'; },
    (workflow) => { workflow.jobs.planned.environment = 'production'; },
    (workflow) => { workflow.jobs = {}; },
    (workflow) => { workflow.jobs = []; }
  ];
  for (const mutate of mutations) {
    const workflow = JSON.parse(dormantWorkflow());
    mutate(workflow);
    await writeFixture(root, '.github/workflows/release.yml',
      JSON.stringify(workflow, null, 2) + '\n');
    assert.match((await releaseReadiness(root)).violations.join('\n'),
      /release\.yml requires HAR release readiness unless explicitly dormant/);
  }
  for (const content of [
    dormantWorkflow().replace('"if": false', '"if": true,\n      "if": false'),
    '# all jobs if: false\nname: release\non: push\n',
    'jobs: { dormant: &job { if: false }, active: { <<: *job, if: true } }\n'
  ]) {
    await writeFixture(root, '.github/workflows/release.yml', content);
    assert.match((await releaseReadiness(root)).violations.join('\n'),
      /release\.yml requires HAR release readiness unless explicitly dormant/);
  }
  await writeFixture(root, '.github/workflows/release.yml', dormantWorkflow());
  await writeFixture(root, '.github/workflows/unclassified.yml', dormantWorkflow());
  assert.match((await releaseReadiness(root)).violations.join('\n'),
    /unexpected workflow unclassified\.yml/);
});

test('allows build.yml when hosted CI is ready and later lanes remain blocked', async (t) => {
  const root = await createBlockedFixture(t);
  await approveHostedCi(root);
  await writeFixture(root, '.github/workflows/build.yml', 'name: build\n');

  const result = runChecker(root);
  assert.equal(result.status, 0, result.stderr);
});

test('workflow discovery rejects linked and non-regular entries before name classification', async (t) => {
  for (const [name, kind] of [
    ['build.yml', 'symbolic'], ['release.yml', 'symbolic'],
    ['sql-editor-checks.yml', 'symbolic'], ['unreviewed.yml', 'symbolic'],
    ['sql-editor-checks.yml', 'hard'], ['build.yml', 'directory'], ['nested', 'directory']
  ]) {
    await t.test(`${name}:${kind}`, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-workflow-alias-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const target = join(root, '.github', 'workflows', name);
      await mkdir(dirname(target), { recursive: true });
      const source = join(outside, 'workflow.yml');
      await writeFile(source, 'name: external\non: push\njobs: {}\n');
      if (kind === 'directory') await mkdir(target);
      else if (kind === 'hard') await link(source, target);
      else await symlink(source, target, 'file');
      const result = runChecker(root);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /workflow directory:.*regular|workflow directory:.*link/);
    });
  }
});

test('workflow discovery rejects its linked directory or ancestor even with only baseline names', async (t) => {
  for (const scope of ['workflows', '.github']) {
    await t.test(scope, async (subtest) => {
      const root = await createBlockedFixture(subtest);
      await writeFixture(root, '.github/workflows/sql-editor-checks.yml', 'name: baseline\n');
      const outside = await mkdtemp(join(tmpdir(), 'orcasql-workflow-root-'));
      subtest.after(() => rm(outside, { recursive: true, force: true }));
      const original = scope === 'workflows' ? join(root, '.github', 'workflows') : join(root, '.github');
      const external = join(outside, 'external');
      await rename(original, external);
      await symlink(external, original, process.platform === 'win32' ? 'junction' : 'dir');
      const result = runChecker(root);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /workflow directory:.*(directory|canonical|link)/);
    });
  }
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
  const toolchainPath = join(root, 'release', 'config', 'toolchain-evidence.json');
  await writeFile(toolchainPath,
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: true }, null, 2) + '\n',
    'utf8');
  const prerequisitesPath = join(root, 'release', 'config', 'release-prerequisites.json');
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

test('rejects unguarded version mutation source', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/release/set-app-version.mjs', 'await mutateVersion();\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /set-app-version\.mjs must be inert comments or an import-safe/);
});

test('rejects signing configuration and tooling before signing is approved', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'build-profile.json5',
    '{ "app": { "signingConfigs": [{ "name": "configured" }] } }\n');
  await writeFixture(root, 'tools/release/materialize-signing.mjs', 'await materializeSigning();\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signingConfigs must remain empty until signing is approved/);
  assert.match(result.stderr, /materialize-signing\.mjs must be inert comments or an import-safe/);
});

test('rejects partially configured fallback details', async (t) => {
  const root = await createBlockedFixture(t);
  const prerequisitesPath = join(root, 'release', 'config', 'release-prerequisites.json');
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
  await writeFixture(root, 'tools/release/materialize-signing.mjs', '');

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
  await writeFixture(root, 'tools/release/run-fallback-signing.mjs', '');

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
  await writeFixture(root, 'tools/release/run-fallback-signing.mjs', '');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /fallback signing contract: references must be a non-empty string array when approved/);
});

test('rejects unguarded fallback and AppGallery source while allowing offline tests', async (t) => {
  const root = await createBlockedFixture(t);
  await writeFixture(root, 'tools/release/run-fallback-signing.mjs', 'await fallbackSigning();\n');
  await writeFixture(root, 'tools/release/run-fallback-signing.test.mjs', '');
  await writeFixture(root, 'tools/release/agc-publish.mjs', 'await publish();\n');

  const result = runChecker(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr,
    /run-fallback-signing\.mjs must be inert comments or an import-safe/);
  assert.doesNotMatch(result.stderr, /run-fallback-signing\.test\.mjs requires/);
  assert.match(result.stderr, /agc-publish\.mjs must be inert comments or an import-safe/);
});

test('requires an exact AppGallery success status when publication is approved', async (t) => {
  const root = await createBlockedFixture(t);
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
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
      'tools/evidence/check-mysql-v1-evidence.mjs',
      'tools/evidence/check-mysql-v1-evidence.test.mjs',
      'tools/evidence/project-mysql-v1-evidence.mjs',
      'tools/evidence/project-mysql-v1-evidence.test.mjs',
      'tools/shared/source-fingerprint.mjs',
      'tools/shared/source-fingerprint.test.mjs'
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
  assert.equal(readiness.capabilities.appBuildReady, false);
  assert.ok(Object.entries(readiness.capabilities).filter(([key]) => key !== 'appBuildReady')
    .every(([, value]) => value === true));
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
  await writeFixture(root, 'release/config/toolchain-evidence.json',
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
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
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

  await writeFixture(root, 'release/config/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: false }, null, 2) + '\n');
  const prerequisites = JSON.stringify(blockedReleasePrerequisites(), null, 2);
  await writeFixture(root, 'release/config/release-prerequisites.json', prerequisites);
  await writeFixture(root, 'AppScope/app.json5',
    '{ "app": { "vendor": "example" } }\n');
  await writeFixture(root, 'build-profile.json5',
    '{ "app": { "signingConfigs": [] } }\n');
  return root;
}

async function approveDraftRelease(root) {
  await approveHostedCi(root);
  const prerequisitesPath = join(root, 'release', 'config', 'release-prerequisites.json');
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

async function approveManualApp(root) {
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
  const prerequisites = JSON.parse(await readFile(path, 'utf8'));
  prerequisites.applicationIdentity = {
    approved: true, bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', artifactType: 'app',
    references: ['synthetic manual application approval']
  };
  prerequisites.localAppBuild = {
    approved: true, source: 'installed-deveco', platform: 'win32',
    sdkVersion: '26.0.0.105', apiLevel: 26, product: 'default', buildMode: 'release',
    references: ['synthetic local build approval']
  };
  prerequisites.tagVersionPolicy = {
    approved: true, tagPattern: '^v(?<versionName>0\\.1\\.0)$',
    versionNameMapping: '{"capture":"versionName"}',
    versionCodeMapping: '{"values":{"v0.1.0":1000001}}',
    maximumVersionCode: 2147483647, preReleasePolicy: 'reject', updateCorePackageVersion: false,
    references: ['synthetic explicit preview mapping']
  };
  await writeFile(path, JSON.stringify(prerequisites));
  await writeFixture(root, 'AppScope/app.json5', JSON.stringify({
    app: { bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0', versionCode: 1000001 }
  }));
}

async function approveHostedCi(root) {
  await writeFixture(root, 'release/config/toolchain-evidence.json',
    JSON.stringify({ schemaVersion: 1, hostedConfigurationReady: true }, null, 2) + '\n');
}

async function approveSigning(root, {
  primary = true,
  fallback = true,
  references = true
} = {}) {
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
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
  const path = join(root, 'release', 'config', 'release-prerequisites.json');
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

function guardedSource(capability, body = '  return adapter.perform();') {
  return "import { defineReleaseOperation } from './release-policy.mjs';\n\n" +
    `export const run = defineReleaseOperation('${capability}', async (adapter) => {\n` +
    `${body}\n});\n`;
}

function sensitiveAdapter(root, effects) {
  return {
    root,
    readCredentials() {
      effects.push('credential read');
      return 'fixture-only';
    },
    networkRequest() { effects.push('network call'); },
    mutateConfiguration() { effects.push('configuration mutation'); },
    externalWrite() {
      effects.push('external write');
      return 'fixture-complete';
    }
  };
}

function flagEnvironment(variable, value, reads) {
  const values = {
    RELEASE_SIGNING_ENABLED: 'true',
    RELEASE_AGC_ENABLED: 'true',
    [variable]: value
  };
  return new Proxy(values, {
    get(target, key) {
      reads.push(key);
      assert.equal(key, variable, 'must not read credentials or another lane from the environment');
      return target[key];
    },
    ownKeys() { throw new Error('must not enumerate environment secrets'); }
  });
}

function dormantWorkflow() {
  return JSON.stringify({
    name: 'Dormant release fixture',
    on: { workflow_dispatch: null },
    permissions: {},
    jobs: {
      planned: {
        if: false,
        'runs-on': 'fixture-runner',
        steps: [{ run: 'node tools/release/agc-publish.mjs' }]
      }
    }
  }, null, 2) + '\n';
}

async function loadFixtureOperation(root, name) {
  const policyUrl = pathToFileURL(join(repoRoot, 'tools', 'release/release-policy.mjs')).href;
  await writeFixture(root, 'tools/release/release-policy.mjs',
    `export { defineReleaseOperation } from '${policyUrl}';\n`);
  return (await import(pathToFileURL(join(root, 'tools', name)).href)).run;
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

function workflowSection(workflow, name, indentation = 0) {
  return new RegExp(
    `^${' '.repeat(indentation)}${escapeRegex(name)}:\\r?\\n` +
    `((?: {${indentation + 2},}[^\\r\\n]*(?:\\r?\\n|$))+)`, 'm'
  ).exec(workflow)?.[1] ?? null;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
