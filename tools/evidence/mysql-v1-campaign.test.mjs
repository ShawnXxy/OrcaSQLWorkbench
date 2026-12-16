import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { access, link, lstat, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { dirname, join, relative } from 'node:path';
import {
  assessMysqlV1Campaign, campaignScenarioInventory, executeMysqlV1Campaign
} from './mysql-v1-campaign.mjs';
import {
  completeFunctionalFixture, createCampaignFixture, fixturePorts, saveCampaignFixture,
  withDistinctInodeReads, writeReceipt
} from '../test-fixtures/mysql-v1-campaign-fixtures.mjs';
import { mysqlV1EvidenceViolations } from './check-mysql-v1-evidence.mjs';
import { checkMysqlV1EvidenceProjections } from './project-mysql-v1-evidence.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CAMPAIGN = new URL('../../release/evidence/mysql-v1/campaign.json', import.meta.url);

test('executor rejects byte-identical directory-chain replacements before acquiring its lock', async (t) => {
  for (const scope of ['repository', 'release-parent', 'evidence-root']) {
    await t.test(scope, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const target = scope === 'repository' ? fixture.root :
        scope === 'release-parent' ? dirname(fixture.evidenceRoot) : fixture.evidenceRoot;
      const held = `${target}.original`;
      const originalIdentity = await lstat(target, { bigint: true });
      const originalCampaign = await readFile(join(fixture.evidenceRoot, 'campaign.json'));
      const ports = fixturePorts(fixture);
      const install = ports.installProductionHap;
      let replaced = false;
      Object.defineProperty(ports, 'installProductionHap', { get: () => {
        if (!replaced) {
          fs.renameSync(target, held);
          fs.cpSync(held, target, { recursive: true });
          replaced = true;
        }
        return install;
      } });
      if (scope === 'repository') inner.after(() => fs.promises.rm(held, { recursive: true, force: true }));

      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
      }), { code: 'directory-custody' });

      assert.equal(replaced, true);
      assert.notEqual((await lstat(target, { bigint: true })).ino, originalIdentity.ino);
      assert.deepEqual(await readFile(join(fixture.evidenceRoot, 'campaign.json')), originalCampaign);
      assert.equal(fixture.calls.length, 0);
      await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
    });
  }
});

test('executor preserves copied foreign trees and lock files after a final callback replaces their parent', async (t) => {
  for (const scope of ['release-parent', 'evidence-root']) {
    await t.test(scope, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const target = scope === 'release-parent' ? dirname(fixture.evidenceRoot) : fixture.evidenceRoot;
      const held = `${target}.original`;
      const heldEvidence = join(held, relative(target, fixture.evidenceRoot));
      const before = await readFile(join(fixture.evidenceRoot, 'campaign.json'));
      const ports = fixturePorts(fixture);
      const invoke = ports.runDeviceTests.invoke;
      let copiedLock;
      ports.runDeviceTests.invoke = async (request, context) => {
        const result = await invoke(request, context);
        // All executor and receipt file descriptors have closed before this callback resolves.
        fs.renameSync(target, held);
        fs.cpSync(held, target, { recursive: true });
        copiedLock = fs.readFileSync(join(fixture.evidenceRoot, '.campaign-execution.lock'));
        return result;
      };
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
      }), { code: 'directory-custody' });
      assert.equal(fixture.calls.length, 3);
      assert.deepEqual(await readFile(join(fixture.evidenceRoot, 'campaign.json')), before);
      assert.deepEqual(await readFile(join(heldEvidence, 'campaign.json')), before);
      assert.deepEqual(await readFile(join(fixture.evidenceRoot, '.campaign-execution.lock')), copiedLock);
      assert.deepEqual(await readFile(join(heldEvidence, '.campaign-execution.lock')), copiedLock);
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      await assert.rejects(access(join(heldEvidence, 'candidates')), { code: 'ENOENT' });
    });
  }
});

test('an existing candidate directory remains bound to the input snapshot until publication', async (t) => {
  const fixture = await createCampaignFixture(t);
  const directory = join(fixture.evidenceRoot, 'candidates');
  await mkdir(directory);
  await writeFile(join(directory, 'earlier-attempt.txt'), 'previous attempt\n');
  const ports = fixturePorts(fixture);
  const invoke = ports.runDeviceTests.invoke;
  ports.runDeviceTests.invoke = async (request, context) => {
    const result = await invoke(request, context);
    fs.renameSync(directory, `${directory}.original`);
    fs.cpSync(`${directory}.original`, directory, { recursive: true });
    return result;
  };
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
  }), { code: 'directory-custody' });
  assert.deepEqual(await readdir(directory), ['earlier-attempt.txt']);
  assert.deepEqual(await readdir(`${directory}.original`), ['earlier-attempt.txt']);
  await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
});

test('candidate publication and cleanup reject a parent replaced after the temporary file closes', async (t) => {
  const fixture = await createCampaignFixture(t);
  const held = `${fixture.evidenceRoot}.original`;
  const openSync = fs.openSync;
  const closeSync = fs.closeSync;
  let temporaryFd;
  let replaced = false;
  const mocks = [
    t.mock.method(fs, 'openSync', (path, flags, mode) => {
      const fd = openSync(path, flags, mode);
      if (typeof path === 'string' && path.endsWith('.tmp') && flags === 'wx') temporaryFd = fd;
      return fd;
    }),
    t.mock.method(fs, 'closeSync', (fd) => {
      closeSync(fd);
      if (fd === temporaryFd) {
        temporaryFd = undefined;
        fs.renameSync(fixture.evidenceRoot, held);
        fs.cpSync(held, fixture.evidenceRoot, { recursive: true });
        replaced = true;
      }
    })
  ];
  syncBuiltinESMExports();
  try {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture), persist: true
    }), { code: 'directory-custody' });
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(replaced, true);
  const original = await readdir(join(held, 'candidates'));
  assert.equal(original.length, 1);
  assert.ok(original[0].endsWith('.tmp'));
  assert.deepEqual(await readdir(join(fixture.evidenceRoot, 'candidates')), original);
  assert.deepEqual(await readFile(join(fixture.evidenceRoot, 'candidates', original[0])),
    await readFile(join(held, 'candidates', original[0])));
  await access(join(fixture.evidenceRoot, '.campaign-execution.lock'));
  await access(join(held, '.campaign-execution.lock'));
});

test('executor rejects missing, linked, non-directory and unverifiable custody before any runner starts', async (t) => {
  for (const change of ['missing', 'junction', 'file', 'unverifiable']) {
    await t.test(change, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const target = fixture.evidenceRoot;
      const held = `${target}.original`;
      const ports = fixturePorts(fixture);
      const install = ports.installProductionHap;
      let changed = false;
      const lstatSync = fs.lstatSync;
      const mocked = inner.mock.method(fs, 'lstatSync', (path, options) => {
        if (path === target && changed && change === 'unverifiable') {
          throw Object.assign(new Error(`Denied private path ${target}`), { code: 'EACCES' });
        }
        return lstatSync(path, options);
      });
      syncBuiltinESMExports();
      Object.defineProperty(ports, 'installProductionHap', { get: () => {
        if (!changed) {
          if (change !== 'unverifiable') fs.renameSync(target, held);
          if (change === 'junction') fs.symlinkSync(held, target, 'junction');
          if (change === 'file') fs.writeFileSync(target, 'foreign non-directory\n');
          changed = true;
        }
        return install;
      } });
      try {
        await assert.rejects(executeMysqlV1Campaign({
          root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
        }), (error) => {
          assert.equal(error.code, 'directory-custody');
          assert.equal(error.message.includes(fixture.root), false);
          return true;
        });
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(changed, true);
      assert.equal(fixture.calls.length, 0);
      const evidence = change === 'unverifiable' ? fixture.evidenceRoot : held;
      await assert.rejects(access(join(evidence, '.campaign-execution.lock')), { code: 'ENOENT' });
      await assert.rejects(access(join(evidence, 'candidates')), { code: 'ENOENT' });
      if (change === 'file') assert.equal(await readFile(target, 'utf8'), 'foreign non-directory\n');
      if (change === 'junction') assert.equal((await lstat(target)).isSymbolicLink(), true);
    });
  }
});

test('failed lock initialization does not clean through a replacement parent with identical lock bytes', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  const held = `${fixture.evidenceRoot}.original`;
  await withLockInitializationFailure(t, lock, {
    afterClose: () => {
      fs.renameSync(fixture.evidenceRoot, held);
      fs.cpSync(held, fixture.evidenceRoot, { recursive: true });
    }
  }, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'directory-custody' });
  });
  const original = await readFile(join(held, '.campaign-execution.lock'));
  assert.equal(original.length, 11);
  assert.deepEqual(await readFile(lock), original);
  assert.equal(fixture.calls.length, 0);
});

test('directory custody compares exact BigInt identities even where Number values alias', async (t) => {
  const fixture = await createCampaignFixture(t);
  const target = fixture.evidenceRoot;
  const first = 2n ** 54n;
  let replaced = false;
  const lstatSync = fs.lstatSync;
  const mocked = t.mock.method(fs, 'lstatSync', (path, options) => {
    const metadata = lstatSync(path, options);
    if (path === target) {
      const identity = replaced ? first + 1n : first;
      metadata.ino = options?.bigint ? identity : Number(identity);
    }
    return metadata;
  });
  syncBuiltinESMExports();
  const ports = fixturePorts(fixture);
  const install = ports.installProductionHap;
  Object.defineProperty(ports, 'installProductionHap', { get: () => {
    if (!replaced) {
      fs.renameSync(target, `${target}.original`);
      fs.cpSync(`${target}.original`, target, { recursive: true });
      replaced = true;
    }
    return install;
  } });
  try {
    assert.equal(Number(first), Number(first + 1n));
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
    }), { code: 'directory-custody' });
    assert.equal(fixture.calls.length, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('failed lock initialization removes its partial file before a later attempt retries', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  const ports = fixturePorts(fixture);
  const state = await withLockInitializationFailure(t, lock, {}, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
    }), { code: 'ENOSPC' });
  });
  assert.equal(state.writeFailed, true);
  assert.equal(state.closed, true);
  assert.equal(fixture.calls.length, 0);
  await assert.rejects(access(lock), { code: 'ENOENT' });
  const retried = await executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
  });
  assert.equal(retried.status, 'candidate');
  assert.equal(fixture.calls.length, 3);
  await assert.rejects(access(lock), { code: 'ENOENT' });
});

test('failed lock initialization removes an empty lock and reports the original disk failure', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  await withLockInitializationFailure(t, lock, { partialBytes: 0 }, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'ENOSPC' });
  });
  await assert.rejects(access(lock), { code: 'ENOENT' });
  assert.equal(fixture.calls.length, 0);
});

test('failed lock initialization preserves replacements made during close or cleanup', async (t) => {
  for (const timing of ['afterClose', 'beforeCleanup']) {
    await t.test(timing, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
      const held = `${lock}.held`;
      let replacement;
      const replace = () => {
        fs.renameSync(lock, held);
        fs.writeFileSync(lock, 'foreign attempt\n');
        replacement = fs.lstatSync(lock, { bigint: true });
      };
      await withLockInitializationFailure(inner, lock, { [timing]: replace }, async () => {
        await assert.rejects(executeMysqlV1Campaign({
          root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
        }), { code: 'cleanup-ownership' });
      });
      assert.equal(await readFile(lock, 'utf8'), 'foreign attempt\n');
      assert.equal((await lstat(lock, { bigint: true })).ino, replacement.ino);
      assert.equal((await readFile(held)).length, 11);
      assert.equal(fixture.calls.length, 0);
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
      }), { code: 'execution-lock' });
    });
  }
});

test('failed lock initialization does not confuse large distinct inode identities', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  const first = 2n ** 54n;
  assert.equal(Number(first), Number(first + 1n));
  await withLockInitializationFailure(t, lock, {
    inodePair: [first, first + 1n],
    afterClose: () => {
      fs.renameSync(lock, `${lock}.held`);
      fs.writeFileSync(lock, 'large-identity foreign attempt\n');
    }
  }, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'cleanup-ownership' });
  });
  assert.equal(await readFile(lock, 'utf8'), 'large-identity foreign attempt\n');
  assert.equal(fixture.calls.length, 0);
});

test('failed lock initialization tolerates prior removal without hiding its write error', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  await withLockInitializationFailure(t, lock, { afterClose: () => fs.unlinkSync(lock) }, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'ENOSPC' });
  });
  await assert.rejects(access(lock), { code: 'ENOENT' });
  assert.equal(fixture.calls.length, 0);
});

test('failed lock initialization reports cleanup refusal and retains the inaccessible inode', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  await withLockInitializationFailure(t, lock, { denyCleanup: true }, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'EACCES' });
  });
  assert.equal((await readFile(lock)).length, 11);
  assert.equal(fixture.calls.length, 0);
});

test('an existing execution lock is never treated as failed initialization owned by this attempt', async (t) => {
  const fixture = await createCampaignFixture(t);
  const lock = join(fixture.evidenceRoot, '.campaign-execution.lock');
  await writeFile(lock, 'existing uncertain attempt\n');
  const previous = await lstat(lock, { bigint: true });
  const state = await withLockInitializationFailure(t, lock, {}, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
    }), { code: 'execution-lock' });
  });
  assert.equal(state.writeFailed, false);
  assert.equal(state.closed, false);
  assert.equal(await readFile(lock, 'utf8'), 'existing uncertain attempt\n');
  assert.equal((await lstat(lock, { bigint: true })).ino, previous.ino);
  assert.equal(fixture.calls.length, 0);
});

async function withLockInitializationFailure(t, lock, {
  afterClose, beforeCleanup, inodePair, partialBytes = 11, denyCleanup = false
} = {}, operation) {
  const original = {
    openSync: fs.openSync, writeFileSync: fs.writeFileSync, writeSync: fs.writeSync,
    closeSync: fs.closeSync, lstatSync: fs.lstatSync, fstatSync: fs.fstatSync, unlinkSync: fs.unlinkSync
  };
  const state = { fd: null, writeFailed: false, closed: false, cleanupObserved: false };
  const mocks = [
    t.mock.method(fs, 'openSync', (path, flags, mode) => {
      const fd = original.openSync(path, flags, mode);
      if (path === lock && flags === 'wx') state.fd = fd;
      return fd;
    }),
    t.mock.method(fs, 'writeFileSync', (file, contents, options) => {
      if (file === state.fd && !state.writeFailed) {
        original.writeSync(file, Buffer.from(contents).subarray(0, partialBytes));
        state.writeFailed = true;
        throw Object.assign(new Error('Offline lock initialization failure.'), { code: 'ENOSPC' });
      }
      return original.writeFileSync(file, contents, options);
    }),
    t.mock.method(fs, 'closeSync', (fd) => {
      original.closeSync(fd);
      if (fd === state.fd) {
        state.fd = null;
        state.closed = true;
        afterClose?.();
      }
    }),
    t.mock.method(fs, 'lstatSync', (path, options) => {
      if (path === lock && options?.bigint && state.closed && !state.cleanupObserved) {
        state.cleanupObserved = true;
        beforeCleanup?.();
      }
      const metadata = original.lstatSync(path, options);
      if (path === lock && state.closed && inodePair) {
        metadata.ino = options?.bigint ? inodePair[1] : Number(inodePair[1]);
      }
      return metadata;
    }),
    t.mock.method(fs, 'fstatSync', (fd, options) => {
      const metadata = original.fstatSync(fd, options);
      if (fd === state.fd && inodePair) {
        metadata.ino = options?.bigint ? inodePair[0] : Number(inodePair[0]);
      }
      return metadata;
    }),
    t.mock.method(fs, 'unlinkSync', (path) => {
      if (path === lock && denyCleanup) {
        throw Object.assign(new Error('Offline lock cleanup failure.'), { code: 'EACCES' });
      }
      return original.unlinkSync(path);
    })
  ];
  syncBuiltinESMExports();
  try {
    await operation();
    return state;
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
}

test('campaign preflight rejects distinct Windows file identities that alias as Number', async (t) => {
  const first = 2n ** 54n;
  assert.equal(Number(first), Number(first + 1n));
  await withDistinctInodeReads(t, fileURLToPath(CAMPAIGN), async () => {
    await assert.rejects(assessMysqlV1Campaign({ root: ROOT }), { code: 'changed-file' });
  });
});

test('preflight leaves the complete blocked campaign unchanged and refuses execution', async () => {
  const before = await readFile(CAMPAIGN);
  const assessment = await assessMysqlV1Campaign({ root: ROOT });

  assert.equal(assessment.ready, false);
  assert.equal(assessment.status, 'blocked');
  assert.deepEqual(assessment.coverage, { planned: 112, required: 100, passed: 0, selected: 98 });
  assert.match(assessment.violations.join('\n'), /frozen/);
  assert.match(assessment.violations.join('\n'), /approved attested tablet/);
  assert.match(assessment.violations.join('\n'), /operational artifact storage/);
  assert.deepEqual(await readFile(CAMPAIGN), before);
});

test('offline inventory covers every acceptance scenario without claiming physical execution', async () => {
  const acceptance = JSON.parse(await readFile(
    new URL('../../release/contracts/mysql-v1-acceptance.json', import.meta.url), 'utf8'));
  const inventory = campaignScenarioInventory();
  assert.equal(inventory.length, 20);
  assert.deepEqual(inventory.map((entry) => entry.scenarioId).sort(),
    Object.keys(acceptance.requiredRequirementsByScenario).sort());
  const recovery = inventory.find((entry) => entry.scenarioId === 'editor-worker-web-recovery');
  assert.equal(recovery.minimumRepetitions, 3);
  assert.ok(recovery.assertionIds.includes('no-automatic-replay'));
  assert.ok(recovery.physicalOnlyAssertions.includes('web-render-recovery'));
  assert.equal(recovery.deterministicSupport[0].registration, 'campaignRecoveryDeviceTest');
  assert.ok(inventory.every((entry) => entry.physicalExecutionRequired === true &&
    entry.assertionIds.length > 0 && new Set(entry.assertionIds).size === entry.assertionIds.length));

  const script = fileURLToPath(new URL('./mysql-v1-campaign.mjs', import.meta.url));
  const listed = spawnSync(process.execPath, [script, '--list-scenarios'], { encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), inventory);
  const preflight = spawnSync(process.execPath, [script, '--preflight', '--root', ROOT],
    { encoding: 'utf8' });
  assert.equal(preflight.status, 1);
  assert.equal(JSON.parse(preflight.stdout).ready, false);
  const bypass = spawnSync(process.execPath, [script, '--command', 'anything'],
    { encoding: 'utf8' });
  assert.equal(bypass.status, 1);
  assert.equal(JSON.parse(bypass.stdout).code, 'arguments');
});

test('approved execution sequences real receipts and returns a validated candidate without promotion', async (t) => {
  const fixture = await createCampaignFixture(t);
  const path = join(fixture.evidenceRoot, 'campaign.json');
  const original = await readFile(path);
  const runId = 'tls-system-ca-fast-auth-tablet';
  const assessment = await assessMysqlV1Campaign({ root: fixture.root, runIds: [runId] });
  assert.deepEqual(assessment.violations, []);
  assert.equal(assessment.contractReady, true);
  assert.equal(assessment.ready, false);
  assert.ok(assessment.implementationBlockers.includes('reviewed-default-runner'));
  const result = await executeMysqlV1Campaign({
    root: fixture.root, runIds: [runId], ports: fixturePorts(fixture)
  });

  assert.equal(result.status, 'candidate');
  assert.equal(result.campaign.status, 'frozen');
  const row = result.campaign.runs.find((value) => value.runId === runId);
  assert.equal(row.verdict, 'pass');
  assert.deepEqual(fixture.calls.map((call) => call.binding.procedurePurpose),
    ['install-production-hap', 'launch-application', 'run-device-tests']);
  assert.equal(row.evidence.length, 3);
  assert.equal(row.connectorCase.observation.result, 'success');
  assert.deepEqual(mysqlV1EvidenceViolations(result.campaign, fixture.evidenceRoot), []);
  assert.deepEqual(await readFile(path), original);
  assert.equal(result.candidatePath, null);
});

test('persistence creates one complete exclusive regular candidate, never canonical campaign evidence', async (t) => {
  const fixture = await createCampaignFixture(t);
  const original = await readFile(join(fixture.evidenceRoot, 'campaign.json'));
  const result = await executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-hostname-mismatch-tablet'],
    ports: fixturePorts(fixture), persist: true
  });
  const output = join(fixture.root, result.candidatePath);
  const metadata = await lstat(output);
  assert.equal(metadata.isFile(), true);
  assert.equal(metadata.nlink, 1);
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), result.campaign);
  assert.deepEqual(await readFile(join(fixture.evidenceRoot, 'campaign.json')), original);
  assert.equal(result.campaign.runs.find((row) =>
    row.runId === 'tls-hostname-mismatch-tablet').connectorCase.observation.result, 'failure');
  assert.deepEqual(await readdir(join(fixture.evidenceRoot, 'candidates')), [`${result.attemptId}.json`]);
});

test('a candidate collision preserves the earlier attempt and leaves no temporary output', async (t) => {
  const fixture = await createCampaignFixture(t);
  let collision;
  const ports = fixturePorts(fixture, async (_receipt, request) => {
    if (!request.measurement) return;
    await mkdir(join(fixture.evidenceRoot, 'candidates'));
    collision = join(fixture.evidenceRoot, 'candidates', `${request.binding.attemptId}.json`);
    await writeFile(collision, 'existing attempt\n');
  });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
  }), { code: 'candidate-exists' });
  assert.equal(await readFile(collision, 'utf8'), 'existing attempt\n');
  assert.equal((await readdir(join(fixture.evidenceRoot, 'candidates'))).length, 1);
});

test('migration dispatch independently binds the destination, backup and canonical verifier observation', async (t) => {
  const fixture = await createCampaignFixture(t);
  const row = fixture.campaign.runs.find((value) => value.scenarioId === 'backup-restore-migration');
  const destination = fixture.campaign.devices.find((device) => device.fixtureId !== row.deviceFixture).fixtureId;
  const acceptance = JSON.parse(await readFile(
    join(fixture.root, 'release', 'contracts', 'mysql-v1-acceptance.json'), 'utf8'));
  const ports = fixturePorts(fixture, (_receipt, request) => request.measurement
    ? { privateBundle: { inputRoot: join(dirname(fixture.root), 'private-offline-fixture'),
      manifestPath: 'migration.json' } }
    : undefined);
  let binding;
  ports.verifyMigration = async ({ expectedBinding }) => {
    binding = expectedBinding;
    return { passed: true, violations: [], binding: expectedBinding,
      observation: acceptance.backupMigrationExpected, summary: {} };
  };
  const result = await executeMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], ports,
    migrationDestinations: { [row.runId]: destination }
  });
  assert.equal(binding.destinationDeviceFixture, destination);
  assert.equal(binding.procedurePurpose, 'restore-backup');
  assert.equal(binding.backupProcedureId, 'pending-create-backup');
  assert.equal(binding.sourceCommit, fixture.campaign.gitCommit);
  assert.equal(binding.attemptId, result.attemptId);
  assert.equal(binding.startedAtUtc, fixture.calls[0].binding.startedAtUtc);
  assert.deepEqual(fixture.calls.map((call) => call.binding.procedurePurpose),
    ['install-production-hap', 'launch-application', 'create-backup', 'restore-backup']);
  assert.deepEqual(result.campaign.runs.find((value) => value.runId === row.runId)
    .backupMigrationCase.observation, acceptance.backupMigrationExpected);
  assert.equal(JSON.stringify(result).includes('private-offline-fixture'), false);
});

test('connector observations must be captured inside the current procedure interval', async (t) => {
  const fixture = await createCampaignFixture(t);
  const ports = fixturePorts(fixture, (receipt, request) => {
    if (request.measurement) receipt.connectorObservation.observedAtUtc = '2020-01-01T00:00:00.000Z';
  });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
  }), { code: 'observation-time' });
});

test('blocked prerequisites never inspect runner bindings or touch credentials', async () => {
  let accessed = false;
  const ports = {
    get installProductionHap() {
      accessed = true;
      throw new Error('must not read an operation binding');
    }
  };
  await assert.rejects(executeMysqlV1Campaign({
    root: ROOT, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
  }), { code: 'preflight' });
  assert.equal(accessed, false);
});

test('dispatch covers every functional scenario and independently repeats recovery three times', async (t) => {
  const fixture = await createCampaignFixture(t);
  const selected = campaignScenarioInventory().filter((entry) =>
    !['logs', 'migration'].includes(entry.observationKind));
  const runIds = selected.map((entry) => fixture.campaign.runs.find((row) =>
    row.scenarioId === entry.scenarioId && row.releaseBlocking).runId);
  const result = await executeMysqlV1Campaign({
    root: fixture.root, runIds, ports: fixturePorts(fixture)
  });
  const passed = result.campaign.runs.filter((row) => row.verdict === 'pass');
  assert.equal(passed.length, 18);
  assert.deepEqual(new Set(passed.map((row) => row.scenarioId)), new Set(selected.map((entry) => entry.scenarioId)));
  const recovery = fixture.calls.filter((call) =>
    call.binding.scenarioId === 'editor-worker-web-recovery');
  assert.deepEqual(recovery.map((call) => call.binding.repetition), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(recovery.map((call) => call.binding.procedurePurpose),
    ['install-test-hap', 'run-device-tests', 'install-test-hap', 'run-device-tests',
      'install-test-hap', 'run-device-tests']);
  assert.ok(recovery.every((call) => call.artifactIdentity.testHapSha256 === 'c'.repeat(64)));
  assert.equal(result.campaign.status, 'frozen');
});

test('receipt assertions and provenance reject no-op, partial, failed, replayed and cross-case results', async (t) => {
  const fixture = await createCampaignFixture(t);
  const cases = [
    ['empty assertions', (r) => { r.assertions = []; }],
    ['missing assertion', (r) => { r.assertions.pop(); }],
    ['duplicate assertion', (r) => { r.assertions[1] = r.assertions[0]; }],
    ['unknown assertion', (r) => { r.assertions[0].id = 'unrelated'; }],
    ['failed assertion', (r) => { r.assertions[0].passed = false; }],
    ['skipped assertion', (r) => { r.assertions[0].skipped = true; }],
    ['exit failure', (r) => { r.observedExitCode = 1; }],
    ['wrong outcome', (r) => { r.connectorObservation.result = 'failure'; }],
    ['wrong case', (r) => { r.sourceCaseId = 'tls13-only'; }],
    ['wrong server', (r) => { r.serverFixture = 'mysql8-tls13'; }],
    ['wrong device', (r) => { r.binding.deviceFixture = '2in1-api24-pending'; }],
    ['wrong run', (r) => { r.binding.runId = 'different-run'; }],
    ['wrong source', (r) => { r.binding.sourceCommit = '9'.repeat(40); }],
    ['wrong fingerprint', (r) => { r.binding.sourceFingerprint = '9'.repeat(64); }],
    ['wrong artifact', (r) => { r.artifactIdentity.productionHapSha256 = '9'.repeat(64); }],
    ['wrong test artifact', (r) => { r.binding.testHapSha256 = '9'.repeat(64); }],
    ['wrong device selector approval', (r) => { r.deviceApproval.targetSha256 = '9'.repeat(64); }, 'receipt-binding'],
    ['wrong approved HDC tool', (r) => { r.deviceApproval.toolSha256 = '9'.repeat(64); }, 'receipt-binding'],
    ['missing approved HDC tool', (r) => { delete r.deviceApproval.toolSha256; }, 'receipt-binding'],
    ['legacy selector-only approval', (r) => { r.deviceApproval.kind = 'hdc-selector-sha256-v1'; }, 'receipt-binding'],
    ['stale device approval artifact', (r) => { r.deviceApproval.attestationSha256 = '9'.repeat(64); }, 'receipt-binding'],
    ['false physical identity claim', (r) => { r.deviceApproval.physicalDeviceIdentityVerified = true; }, 'receipt-binding'],
    ['wrong procedure', (r) => { r.procedureCommandSha256 = '9'.repeat(64); }],
    ['stale inputs', (r) => { r.inputSha256 = '9'.repeat(64); }],
    ['replayed attempt', (r) => { r.binding.attemptId = 'earlier-attempt'; }],
    ['wrong repetition', (r) => { r.binding.repetition = 9; }],
    ['old interval', (r) => { r.binding.startedAtUtc = '2020-01-01T00:00:00.000Z'; }],
    ['future interval', (r) => { r.binding.finishedAtUtc = '2099-01-01T00:00:00.000Z'; }],
    ['deterministic evidence', (r) => { r.evidenceKind = 'deterministic-test'; }],
    ['sensitive observation', (r) => { r.connectorObservation.authMarker = 'password=not-real'; }]
  ];
  for (const [name, mutate, code] of cases) {
    await t.test(name, async () => {
      const ports = fixturePorts(fixture, (receipt, request) => {
        if (request.measurement) mutate(receipt);
      });
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
      }), code ? { code } : undefined);
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
    });
  }
});

test('a command exit zero without a structured receipt never passes', async (t) => {
  const fixture = await createCampaignFixture(t);
  const ports = fixturePorts(fixture);
  ports.installProductionHap.invoke = async () => ({ exitCode: 0 });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
  }), { code: 'result-shape' });
  assert.equal(fixture.calls.length, 0);
});

test('duplicate decoded receipt fields cannot override an unsuccessful observation', async (t) => {
  const fixture = await createCampaignFixture(t);
  for (const replacement of ['"observedExitCode": 1, "observedExitCode": 0',
    '"observedExitCode": 1, "\\u006fbservedExitCode": 0']) {
    const ports = fixturePorts(fixture);
    const invoke = ports.installProductionHap.invoke;
    ports.installProductionHap.invoke = async (request, context) => {
      const result = await invoke(request, context);
      const text = await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8');
      assert.ok(text.includes('"observedExitCode": 0'));
      return { ...result, receipt: await writeReceipt(fixture, 'ambiguous-receipt.json',
        text.replace('"observedExitCode": 0', replacement)) };
    };
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
    }), { code: 'receipt' });
    await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
    await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
  }
});

test('preflight rejects changed command binding, duplicate selection and an unapproved experimental fixture', async (t) => {
  const fixture = await createCampaignFixture(t);
  const ports = fixturePorts(fixture);
  ports.runDeviceTests.commandSha256 = '0'.repeat(64);
  const assessment = await assessMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
  });
  assert.equal(assessment.contractReady, true);
  assert.equal(assessment.ready, false);
  assert.ok(assessment.implementationBlockers.includes('ports'));
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports
  }), { code: 'preflight' });
  const duplicate = await assessMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet', 'tls-system-ca-fast-auth-tablet']
  });
  assert.equal(duplicate.ready, false);
  fixture.campaign.servers.find((server) => server.product === 'MariaDB').approved = false;
  fixture.campaign.servers.find((server) => server.product === 'MariaDB').attestation = null;
  await saveCampaignFixture(fixture);
  const experimental = fixture.campaign.runs.find((row) => !row.releaseBlocking);
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: [experimental.runId], ports: fixturePorts(fixture)
  }), { code: 'preflight' });
  assert.equal(fixture.calls.length, 0);
});

test('input or production-source changes stop sequencing before the next operation', async (t) => {
  for (const target of ['campaign', 'source', 'storage']) {
    await t.test(target, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const ports = fixturePorts(fixture, async (_receipt, request) => {
        if (request.binding.procedurePurpose !== 'install-production-hap') return;
        const path = target === 'source' ? fixture.source
          : target === 'campaign' ? join(fixture.evidenceRoot, 'campaign.json')
            : join(fixture.root, 'release', 'config', 'artifact-storage.json');
        await writeFile(path, `${await readFile(path, 'utf8')}\n`);
      });
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
      }), { code: target === 'source' ? 'stale-source' : 'stale-input' });
      assert.equal(fixture.calls.length, 1);
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
    });
  }
});

test('cancellation and timeouts wait for runner settlement and never execute a later step', async (t) => {
  for (const cancellation of [true, false]) {
    await t.test(cancellation ? 'cancellation' : 'timeout', async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const ports = fixturePorts(fixture);
      const controller = new AbortController();
      let settled = false;
      ports.installProductionHap.invoke = (_request, { signal }) => new Promise((resolveStep) => {
        signal.addEventListener('abort', () => {
          settled = true;
          resolveStep(null);
        }, { once: true });
        if (cancellation) setImmediate(() => controller.abort());
      });
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports,
        signal: controller.signal, stepTimeoutMs: 30, shutdownTimeoutMs: 30, persist: true
      }), { code: cancellation ? 'cancelled' : 'timeout' });
      assert.equal(settled, true);
      assert.equal(fixture.calls.length, 0);
      await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
    });
  }
});

test('an unconfirmed termination retains its lock and late success cannot create or reopen an attempt', async (t) => {
  const fixture = await createCampaignFixture(t);
  const ports = fixturePorts(fixture);
  let settle;
  ports.installProductionHap.invoke = () => new Promise((resolveStep) => { settle = resolveStep; });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports,
    stepTimeoutMs: 10, shutdownTimeoutMs: 10, persist: true
  }), { code: 'termination-unconfirmed' });
  settle({ exitCode: 0 });
  await new Promise((done) => setImmediate(done));
  await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports: fixturePorts(fixture)
  }), { code: 'execution-lock' });
});

test('receipt paths, hard links, linked parents, digests and size are checked before evidence acceptance', async (t) => {
  for (const mutation of ['escape', 'hard-link', 'junction', 'digest', 'size']) {
    await t.test(mutation, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      const ports = fixturePorts(fixture);
      const invoke = ports.installProductionHap.invoke;
      ports.installProductionHap.invoke = async (request, context) => {
        const result = await invoke(request, context);
        if (mutation === 'escape') result.receipt.path = 'artifacts/../campaign.json';
        if (mutation === 'digest') result.receipt.sha256 = '0'.repeat(64);
        if (mutation === 'size') result.receipt = await writeReceipt(fixture, 'oversized.txt',
          'x'.repeat(256 * 1024 + 1));
        if (mutation === 'hard-link') {
          await link(join(fixture.evidenceRoot, result.receipt.path),
            join(fixture.evidenceRoot, 'artifacts', 'alias.json'));
        }
        if (mutation === 'junction') {
          const target = join(fixture.root, 'private-elsewhere');
          await mkdir(target);
          await writeFile(join(target, 'receipt.json'), await readFile(
            join(fixture.evidenceRoot, result.receipt.path)));
          await symlink(target, join(fixture.evidenceRoot, 'artifacts', 'linked'), 'junction');
          result.receipt.path = 'artifacts/linked/receipt.json';
        }
        return result;
      };
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
      }));
      assert.equal(fixture.calls.length, 1);
    });
  }
});

test('a passed file-only log audit cannot satisfy the missing native HiLog obligation', async (t) => {
  const fixture = await createCampaignFixture(t);
  await completeFunctionalFixture(fixture);
  const row = fixture.campaign.runs.find((value) => value.scenarioId === 'logging-pii-audit');
  const ports = fixturePorts(fixture);
  let audited = false;
  ports.auditLogs = async () => {
    audited = true;
    return { passed: true, violations: [], binding: null, observation: null, summary: {
      scope: 'orcasql-filesink-v1', completeWithinScope: true,
      coverage: { requiredSources: ['main-file', 'engine-file', 'native-hilog'],
        supportedSources: ['main-file', 'engine-file'], unsupportedSources: ['native-hilog'], complete: false }
    } };
  };
  const assessment = await assessMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], phase: 'logging', ports
  });
  assert.deepEqual(assessment.violations, []);
  assert.equal(assessment.contractReady, true);
  assert.equal(assessment.ready, false);
  assert.deepEqual(assessment.implementationBlockers, ['native-hilog-contract']);
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], phase: 'logging', ports, persist: true
  }), { code: 'preflight' });
  assert.equal(audited, false);
  assert.equal(fixture.calls.length, 0);
});

test('public logging execution rejects complete and partial selections before creating any candidate', async (t) => {
  const fixture = await createCampaignFixture(t);
  await completeFunctionalFixture(fixture);
  const rows = fixture.campaign.runs.filter((row) => row.releaseBlocking && row.scenarioId === 'logging-pii-audit');
  assert.equal(rows.length, 2);
  const path = join(fixture.evidenceRoot, 'campaign.json');
  const before = await readFile(path);
  const ports = fixturePorts(fixture);
  let verifierCalls = 0;
  ports.auditLogs = async () => {
    verifierCalls++;
    throw new Error('Logging verification must not be invoked before admission.');
  };
  for (const [name, runIds, expectedCount] of [
    ['default complete selection', undefined, 2],
    ['explicit complete selection', rows.map((row) => row.runId), 2],
    ['partial selection', [rows[0].runId], 1]
  ]) {
    await t.test(name, async () => {
      const assessment = await assessMysqlV1Campaign({
        root: fixture.root, runIds, phase: 'logging', ports
      });
      assert.deepEqual(assessment.violations, []);
      assert.equal(assessment.contractReady, true);
      assert.equal(assessment.coverage.selected, expectedCount);
      assert.equal(assessment.ready, false);
      assert.deepEqual(assessment.implementationBlockers, ['native-hilog-contract']);
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds, phase: 'logging', ports, persist: true
      }), { code: 'preflight' });
      assert.equal(verifierCalls, 0);
      assert.equal(fixture.calls.length, 0);
      assert.deepEqual(await readFile(path), before);
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
      const unchanged = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(unchanged.status, 'functional-executed');
      assert.ok(unchanged.runs.filter((row) => row.scenarioId === 'logging-pii-audit')
        .every((row) => row.verdict === 'blocked'));
      assert.deepEqual(mysqlV1EvidenceViolations(unchanged, fixture.evidenceRoot), []);
      assert.deepEqual(await checkMysqlV1EvidenceProjections(unchanged, fixture.root), []);
    });
  }
});

test('pending or failed required functional evidence cannot be promoted by requesting logging', async (t) => {
  for (const verdict of ['blocked', 'fail']) {
    await t.test(verdict, async (inner) => {
      const fixture = await createCampaignFixture(inner);
      await completeFunctionalFixture(fixture);
      const required = fixture.campaign.runs.find((row) =>
        row.releaseBlocking && row.scenarioId === 'editor-retained-state');
      required.verdict = verdict;
      required.observed = 'Synthetic required functional evidence is not passing.';
      if (verdict === 'blocked') {
        required.blockedReason = 'Synthetic required evidence is pending.';
        required.procedureResults = [];
        required.evidence = [];
      }
      await saveCampaignFixture(fixture);
      const path = join(fixture.evidenceRoot, 'campaign.json');
      const before = await readFile(path);
      const ports = fixturePorts(fixture);
      const assessment = await assessMysqlV1Campaign({ root: fixture.root, phase: 'logging', ports });
      assert.equal(assessment.contractReady, false);
      assert.match(assessment.violations.join('\n'),
        /functional-executed requires every non-logging release-blocking run to pass/);
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, phase: 'logging', ports, persist: true
      }), { code: 'preflight' });
      assert.equal(fixture.calls.length, 0);
      assert.deepEqual(await readFile(path), before);
      await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      assert.deepEqual(await checkMysqlV1EvidenceProjections(
        JSON.parse(before.toString('utf8')), fixture.root), []);
    });
  }
});
