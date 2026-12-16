import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, getEventListeners } from 'node:events';
import fs from 'node:fs';
import { access, lstat, mkdir, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  admitMysqlV1InstallProcedure, assessMysqlV1Campaign, campaignScenarioInventory, executeMysqlV1Campaign
} from './mysql-v1-campaign.mjs';
import {
  completeFunctionalFixture, createCampaignFixture, fixturePorts, saveCampaignFixture,
  deviceSelectorApprovalFixture, sha256, withDistinctInodeReads, writeReceipt
} from '../test-fixtures/mysql-v1-campaign-fixtures.mjs';
import { createMysqlV1HdcInstallPorts, MYSQL_V1_HDC_INSTALL_COMMANDS } from './mysql-v1-hdc-install.mjs';
import { mysqlV1DeviceSelectorApproval, mysqlV1HdcSelectorSha256 } from './check-mysql-v1-evidence.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('install admission rejects invalid or non-canonical start times before private runtime access', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const original = await installAdmissionRequest(fixture, row, 'functional');
  let privateReads = 0;
  let launches = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { ...fixture.runtime, get executable() { privateReads++; return fixture.runtime.executable; } }
  });
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launches++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    for (const value of [
      'not-a-time', '', '2026-02-30T00:00:00.000Z', '2026-01-01',
      '2026-01-01T00:00:00Z', '2026-01-01T00:00:00.0000Z',
      '2026-01-01T00:00:00.000+00:00', '-000001-01-01T00:00:00.000Z'
    ]) {
      const request = structuredClone(original);
      request.binding.attemptId = randomUUID();
      request.binding.startedAtUtc = value;
      await assert.rejects(installs.installProductionHap.invoke(
        request, { signal: new AbortController().signal }), { code: 'install-binding' });
      await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId)),
        { code: 'ENOENT' });
    }
    assert.equal(privateReads, 0);
    assert.equal(launches, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('install start-time ordering accepts equality and an earlier canonical repetition start', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const original = await installAdmissionRequest(fixture, row, 'functional');
  for (const earlierMs of [0, 1]) {
    const request = structuredClone(original);
    request.binding.startedAtUtc = new Date(Date.parse(request.operationStartedAtUtc) - earlierMs).toISOString();
    const admitted = await admitMysqlV1InstallProcedure(request, { root: fixture.root });
    assert.equal(admitted.request.binding.startedAtUtc, request.binding.startedAtUtc);
  }
  const reversed = structuredClone(original);
  reversed.binding.startedAtUtc = new Date(Date.parse(reversed.operationStartedAtUtc) + 1).toISOString();
  await assert.rejects(admitMysqlV1InstallProcedure(reversed, { root: fixture.root }), { code: 'install-binding' });
});

test('default install preserves the admitted attempt when its caller rewrites the mutable request', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const original = structuredClone(request);
  const replacementAttempt = randomUUID();
  let launched = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launched++;
    request.binding.attemptId = replacementAttempt;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    const result = await installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal });
    const receipt = JSON.parse(await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8'));
    assert.equal(launched, 1);
    assert.equal(receipt.binding.attemptId, original.binding.attemptId);
    assert.equal(request.binding.attemptId, replacementAttempt);
    assert.equal(Object.isFrozen(request), false);
    assert.equal(Object.isFrozen(request.binding), false);
    assert.ok(result.receipt.path.includes(original.binding.attemptId));
    await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', replacementAttempt)), { code: 'ENOENT' });
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('default install receipts retain every admitted field when mutable caller fields change during spawn', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  for (const [name, mutate] of [
    ['unchanged', () => {}],
    ['procedure', (request) => {
      request.binding.procedureId = 'pending-install-test-hap';
      request.binding.procedurePurpose = 'install-test-hap';
      request.procedureCommandSha256 = sha256(MYSQL_V1_HDC_INSTALL_COMMANDS.installTestHap);
    }],
    ['whole binding', (request) => {
      request.binding = { ...request.binding, runId: 'rewritten-run', campaignId: 'rewritten-campaign',
        repetition: 9, deviceFixture: '2in1-api24-pending', scenarioId: 'worker-exit-recovery' };
    }],
    ['procedure window', (request) => {
      request.binding.startedAtUtc = '2020-01-01T00:00:00.000Z';
      request.operationStartedAtUtc = '2020-01-01T00:00:00.000Z';
    }],
    ['artifact and source identity', (request) => {
      request.artifactIdentity.productionHapSha256 = '9'.repeat(64);
      request.binding.productionHapSha256 = '9'.repeat(64);
      request.binding.sourceCommit = '9'.repeat(40);
      request.inputSha256 = '9'.repeat(64);
      request.sourceCaseId = 'rewritten-case';
      request.serverFixture = 'rewritten-server';
    }],
    ['reviewed selector and tool identity', (request) => {
      request.deviceApproval.targetSha256 = '9'.repeat(64);
      request.deviceApproval.toolSha256 = '9'.repeat(64);
      request.deviceApproval.attestationSha256 = '9'.repeat(64);
      request.deviceApproval.physicalDeviceIdentityVerified = true;
    }],
    ['late getter and serialization hook', (request) => {
      Object.defineProperty(request, 'binding', {
        get: () => { throw new Error('private late getter must not be read'); }
      });
      Object.defineProperty(request, 'toJSON', {
        value: () => { throw new Error('private serialization hook must not run'); }
      });
    }]
  ]) {
    await t.test(name, async (inner) => {
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const original = structuredClone(request);
      const mocked = inner.mock.method(childProcess, 'spawn', (executable, args) => {
        assert.equal(executable, fixture.runtime.executable);
        assert.deepEqual(args, ['-t', 'offline-device-key', 'install', fixture.runtime.artifacts.hap]);
        mutate(request);
        const child = new FakeHdcChild();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
      syncBuiltinESMExports();
      try {
        const installs = createMysqlV1HdcInstallPorts({
          root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
        });
        const result = await installs.installProductionHap.invoke(
          request, { signal: new AbortController().signal });
        const text = await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8');
        const receipt = JSON.parse(text);
        const { finishedAtUtc, ...binding } = receipt.binding;
        assert.deepEqual(binding, original.binding);
        assert.deepEqual(receipt.procedureWindow, {
          startedAtUtc: original.operationStartedAtUtc, finishedAtUtc
        });
        for (const field of ['sourceCaseId', 'serverFixture', 'inputSha256',
          'procedureCommandSha256', 'artifactIdentity', 'deviceApproval']) {
          assert.deepEqual(receipt[field], original[field]);
        }
        assert.equal(receipt.evidenceKind, 'procedure');
        assert.deepEqual(receipt.assertions, []);
        assert.equal(receipt.deviceApproval.physicalDeviceIdentityVerified, false);
        assert.equal(text.includes('private late getter'), false);
        assert.equal(Object.isFrozen(request), false);
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }
});

test('install admission returns a detached immutable canonical request without freezing caller data', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const original = structuredClone(request);
  let serializationCalls = 0;
  Object.defineProperty(request, 'toJSON', { value: () => {
    serializationCalls++;
    throw new Error('Private serialization hook must not run.');
  } });
  const admission = await admitMysqlV1InstallProcedure(request, { root: fixture.root });
  assert.deepEqual(admission.request, original);
  assert.notEqual(admission.request, request);
  for (const field of ['binding', 'artifactIdentity', 'deviceApproval', 'assertionIds']) {
    assert.notEqual(admission.request[field], request[field]);
    assert.equal(Object.isFrozen(admission.request[field]), true);
    assert.equal(Object.isFrozen(request[field]), false);
  }
  assert.equal(Object.isFrozen(admission.request), true);
  assert.equal(Object.isFrozen(request), false);
  assert.equal(serializationCalls, 0);
  request.binding.attemptId = randomUUID();
  request.artifactIdentity.harSha256 = '9'.repeat(64);
  assert.deepEqual(admission.request, original);
});

test('unreadable install request fields and object-valued snapshot scalars fail with bounded errors', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const privateMessage = `Private request diagnostic ${fixture.runtime.executable}`;
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { get executable() { privateReads++; throw new Error('Private runtime must not be read.'); } }
  });
  for (const field of ['binding', 'attemptId', 'operationStartedAtUtc', 'artifactIdentity']) {
    await t.test(field, async () => {
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const owner = field === 'attemptId' ? request.binding : request;
      Object.defineProperty(owner, field, { get: () => { throw new Error(privateMessage); } });
      await assert.rejects(installs.installProductionHap.invoke(
        request, { signal: new AbortController().signal }), (error) => {
        assert.equal(error.name, 'CampaignExecutionError');
        assert.equal(error.code, 'install-binding');
        assert.equal(error.message.includes(privateMessage), false);
        assert.equal(error.message.includes(fixture.runtime.executable), false);
        assert.equal(Object.hasOwn(error, 'cause'), false);
        return true;
      });
    });
  }
  let hooks = 0;
  const objectScalar = {
    toString: () => { hooks++; throw new Error(privateMessage); },
    toJSON: () => { hooks++; throw new Error(privateMessage); }
  };
  for (const field of ['attemptId', 'startedAtUtc', 'operationStartedAtUtc']) {
    const request = await installAdmissionRequest(fixture, row, 'functional');
    const owner = field === 'operationStartedAtUtc' ? request : request.binding;
    owner[field] = objectScalar;
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { name: 'CampaignExecutionError', code: 'install-binding' });
  }
  assert.equal(privateReads, 0);
  assert.equal(hooks, 0);
  assert.equal(Object.isFrozen(objectScalar), false);
});

test('executor custody reaches the default install port across an intervening approved callback', async (t) => {
  const fixture = await installFixture(t);
  const held = `${fixture.evidenceRoot}.original`;
  let launches = 0;
  let attemptId;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launches++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    const approvedInstall = installs.installProductionHap;
    const ports = { ...fixturePorts(fixture), ...installs };
    ports.installProductionHap = {
      ...approvedInstall,
      invoke: (request, context) => {
        attemptId = request.binding.attemptId;
        fs.renameSync(fixture.evidenceRoot, held);
        fs.cpSync(held, fixture.evidenceRoot, { recursive: true });
        return approvedInstall.invoke(request, context);
      }
    };
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'], ports, persist: true
    }), { code: 'directory-custody' });
    assert.equal(launches, 0);
    await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', attemptId)), { code: 'ENOENT' });
    await access(join(fixture.evidenceRoot, '.campaign-execution.lock'));
    await access(join(held, '.campaign-execution.lock'));
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('default install refuses to publish a receipt into a byte-identical replacement evidence tree', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const held = `${fixture.evidenceRoot}.original`;
  const originalIdentity = await lstat(fixture.evidenceRoot, { bigint: true });
  let launched = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launched++;
    const child = new FakeHdcChild();
    queueMicrotask(() => {
      fs.renameSync(fixture.evidenceRoot, held);
      fs.cpSync(held, fixture.evidenceRoot, { recursive: true });
      child.emit('close', 0, null);
    });
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { code: 'directory-custody' });
    assert.equal(launched, 1);
    assert.notEqual((await lstat(fixture.evidenceRoot, { bigint: true })).ino, originalIdentity.ino);
    await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId)),
      { code: 'ENOENT' });
    await assert.rejects(access(join(held, 'artifacts', request.binding.attemptId)), { code: 'ENOENT' });
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('default install pins repository and intermediate parent custody before private runtime getters run', async (t) => {
  for (const scope of ['repository', 'release-parent']) {
    await t.test(scope, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const target = scope === 'repository' ? fixture.root : dirname(fixture.evidenceRoot);
      const held = `${target}.original`;
      const executable = fixture.runtime.executable;
      let changed = false;
      Object.defineProperty(fixture.runtime, 'executable', { get: () => {
        if (!changed) {
          fs.renameSync(target, held);
          fs.cpSync(held, target, { recursive: true });
          changed = true;
        }
        return executable;
      } });
      if (scope === 'repository') inner.after(() => fs.promises.rm(held, { recursive: true, force: true }));
      let launches = 0;
      const mocked = inner.mock.method(childProcess, 'spawn', () => {
        launches++;
        const child = new FakeHdcChild();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
      syncBuiltinESMExports();
      try {
        const installs = createMysqlV1HdcInstallPorts({
          root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
        });
        await assert.rejects(installs.installProductionHap.invoke(
          request, { signal: new AbortController().signal }), { code: 'directory-custody' });
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(changed, true);
      assert.equal(launches, 0);
      await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId)),
        { code: 'ENOENT' });
    });
  }
});

test('receipt failure cleanup preserves a foreign replacement parent after the descriptor closes', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const held = `${fixture.evidenceRoot}.original`;
  const directory = join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId);
  const original = { openSync: fs.openSync, writeFileSync: fs.writeFileSync, closeSync: fs.closeSync };
  let receiptFd;
  let receiptName;
  let changed = false;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => ({ exitCode: 0 }));
  await withReceiptIoMocks(t, {
    openSync: (path, flags, mode) => {
      const fd = original.openSync(path, flags, mode);
      if (dirname(path) === directory && flags === 'wx') {
        receiptFd = fd;
        receiptName = path.slice(directory.length + 1);
      }
      return fd;
    },
    writeFileSync: (file, bytes, options) => {
      if (file === receiptFd) {
        fs.writeSync(file, Buffer.from(bytes).subarray(0, 11));
        throw Object.assign(new Error('Offline receipt write failure.'), { code: 'ENOSPC' });
      }
      return original.writeFileSync(file, bytes, options);
    },
    closeSync: (fd) => {
      original.closeSync(fd);
      if (fd === receiptFd) {
        receiptFd = undefined;
        fs.renameSync(fixture.evidenceRoot, held);
        fs.cpSync(held, fixture.evidenceRoot, { recursive: true });
        changed = true;
      }
    }
  }, async () => {
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { code: 'directory-custody' });
  });
  assert.equal(changed, true);
  const originalBytes = await readFile(join(held, 'artifacts', request.binding.attemptId, receiptName));
  assert.equal(originalBytes.length, 11);
  assert.deepEqual(await readFile(join(directory, receiptName)), originalBytes);
});

test('default install refuses a caller-selected HDC executable with its own matching digest', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  await writeFile(fixture.runtime.executable, 'offline foreign executable');
  fixture.runtime.executableSha256 = sha256('offline foreign executable');
  let launches = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launches++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { code: 'hdc-tool-binding' });
    assert.equal(launches, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('foreign HDC bytes cannot pass by claiming the reviewed digest and errors omit private paths', async (t) => {
  for (const state of ['foreign-bytes', 'missing-file']) {
    await t.test(state, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      if (state === 'foreign-bytes') await writeFile(fixture.runtime.executable, 'foreign offline HDC');
      else await rename(fixture.runtime.executable, `${fixture.runtime.executable}.held`);
      let launched = false;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
      }, async () => { launched = true; return { exitCode: 0 }; });
      await assert.rejects(installs.installProductionHap.invoke(
        request, { signal: new AbortController().signal }), (error) => {
        assert.equal(error.code, 'hdc-tool-binding');
        assert.equal(error.message.includes(fixture.runtime.executable), false);
        assert.equal(error.message.includes(fixture.runtime.connectKey), false);
        assert.equal(Object.hasOwn(error, 'cause'), false);
        return true;
      });
      assert.equal(launched, false);
    });
  }
});

test('missing, malformed and legacy tool approvals fail before private runtime reads', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  const original = deviceSelectorApprovalFixture(device, 'offline-device-key');
  const invalid = [
    original.replace(/hdcToolSha256=[^\n]+\n/, ''),
    original.replace(/hdcToolSha256=[^\n]+/, 'hdcToolSha256='),
    original.replace(/hdcToolSha256=[^\n]+/, 'hdcToolSha256=private-path-not-a-digest'),
    original.replace(/hdcToolSha256=[^\n]+/, `hdcToolSha256=${'0'.repeat(64)}`),
    original.replace(/hdcToolSha256=[^\n]+/, `hdcToolSha256=${'F'.repeat(64)}`),
    original.replace('format=mysql-v1-hdc-install-approval-v2', 'format=mysql-v1-hdc-selector-approval-v1')
      .replace(/hdcToolSha256=[^\n]+\n/, ''),
    original.replace('approvalSource=offline-device-review', 'approvalSource='),
    original.replace('approvalDate=2026-08-30', 'approvalDate=2026-02-30')
  ];
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { get executable() { privateReads++; throw new Error('Unexpected private input read.'); } }
  });
  for (const [index, text] of invalid.entries()) {
    device.attestation = await writeReceipt(fixture, `invalid-tool-approval-${index}.txt`, text);
    await saveCampaignFixture(fixture);
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), (error) => {
      assert.equal(error.code, 'preflight');
      assert.equal(error.message.includes('private-path-not-a-digest'), false);
      return true;
    });
  }
  assert.equal(privateReads, 0);
});

test('default install captures the approved HDC path and digest once without echoing private paths', async (t) => {
  let pathReads = 0;
  let digestReads = 0;
  let executable;
  const harness = await startDefaultInstall(t, {
    configureFixture: (fixture) => {
      executable = fixture.runtime.executable;
      Object.defineProperty(fixture.runtime, 'executable', {
        get: () => ++pathReads === 1 ? executable : join(fixture.root, 'foreign', 'hdc.exe')
      });
      Object.defineProperty(fixture.runtime, 'executableSha256', {
        get: () => ++digestReads === 1 ? sha256('offline tool fixture') : sha256('foreign offline HDC')
      });
    }
  });
  assert.equal(harness.spawns[0][0], executable);
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.equal(pathReads, 1);
  assert.equal(digestReads, 1);
  const row = outcome.value.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const receiptText = await readFile(join(harness.fixture.evidenceRoot, row.evidence[0].path), 'utf8');
  const receipt = JSON.parse(receiptText);
  assert.equal(receipt.deviceApproval.kind, 'hdc-selector-tool-sha256-v2');
  assert.equal(receipt.deviceApproval.toolSha256, sha256('offline tool fixture'));
  assert.equal(receipt.deviceApproval.physicalDeviceIdentityVerified, false);
  assert.equal(receiptText.includes(executable), false);
  assert.equal(receiptText.includes('offline-device-key'), false);
});

test('renewed tool approval rejects stale requests even when runtime pins the newly approved tool', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  device.attestation = await writeReceipt(fixture, 'renewed-tool-approval.txt',
    deviceSelectorApprovalFixture(device, 'offline-device-key', sha256('renewed offline HDC')));
  await saveCampaignFixture(fixture);
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: {
      get executable() { privateReads++; throw new Error('Unexpected private input read.'); },
      executableSha256: sha256('renewed offline HDC')
    }
  });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'install-binding' });
  assert.equal(privateReads, 0);
});

test('a caller cannot rewrite tool approval after the original approved executable ran', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  const originalAttempt = request.binding.attemptId;
  let launches = 0;
  const mocked = t.mock.method(childProcess, 'spawn', (executable) => {
    launches++;
    assert.equal(executable, fixture.runtime.executable);
    const child = new FakeHdcChild();
    setImmediate(async () => {
      try {
        device.attestation = await writeReceipt(fixture, 'in-flight-tool-approval.txt',
          deviceSelectorApprovalFixture(device, 'offline-device-key', sha256('different reviewed HDC')));
        await saveCampaignFixture(fixture);
        Object.assign(request, await installAdmissionRequest(fixture, row, 'functional'));
        child.emit('close', 0, null);
      } catch (error) {
        child.emit('error', error);
      }
    });
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { code: 'install-binding' });
    assert.equal(launches, 1);
    await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', originalAttempt)), { code: 'ENOENT' });
    await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId)), { code: 'ENOENT' });
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('default install rejects tool byte changes after process exit before emitting a receipt', async (t) => {
  const harness = await startDefaultInstall(t);
  await writeFile(harness.fixture.runtime.executable, 'changed after default process launched');
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'procedure-failed');
  assert.equal(harness.fixture.calls.length, 0);
  assert.equal(outcome.error.message.includes(harness.fixture.runtime.executable), false);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
});

test('default install rejects a foreign target under the approved fixture label', async (t) => {
  const fixture = await installFixture(t);
  const device = fixture.campaign.devices.find((value) => value.fixtureId === fixture.runtime.deviceFixture);
  const reviewedDigest = createHash('sha256')
    .update('orcasql-mysql-v1-hdc-selector-v1\0')
    .update(device.fixtureId).update('\0').update('offline-device-key').digest('hex');
  device.attestation = await writeReceipt(fixture, 'reviewed-device-selector.txt', [
    'format=mysql-v1-hdc-install-approval-v2',
    'status=approved',
    `fixtureId=${device.fixtureId}`,
    `deviceType=${device.deviceType}`,
    `apiLevel=${device.apiLevel}`,
    `hdcTargetSha256=${reviewedDigest}`,
    `hdcToolSha256=${sha256('offline tool fixture')}`,
    'approvalSource=offline-device-review',
    'approvalDate=2026-09-21'
  ].join('\n') + '\n');
  await saveCampaignFixture(fixture);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  fixture.runtime.connectKey = 'offline-foreign-target';
  fixture.runtime.expectedTargetSha256 = mysqlV1HdcSelectorSha256(device.fixtureId, fixture.runtime.connectKey);
  let launches = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launches++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), { code: 'device-target-binding' });
    assert.equal(launches, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('missing or malformed reviewed target custody rejects before reading private runtime configuration', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  const original = deviceSelectorApprovalFixture(device, 'offline-device-key');
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { get executable() { privateReads++; throw new Error('Unexpected private input read.'); } }
  });
  const malformed = [
    null,
    'fixtureStatus=approved\n',
    original.replace(/hdcTargetSha256=[^\n]+/, 'hdcTargetSha256=private-selector-not-a-digest'),
    original.replace(`fixtureId=${device.fixtureId}`, 'fixtureId=foreign-device'),
    original.replace('approvalSource=offline-device-review', 'approvalSource='),
    original.replace('status=approved', 'status=pending')
  ];
  for (const [index, text] of malformed.entries()) {
    device.attestation = text === null ? null :
      await writeReceipt(fixture, `invalid-target-${index}.txt`, text);
    await saveCampaignFixture(fixture);
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), (error) => {
      assert.equal(error.code, 'preflight');
      assert.equal(error.message.includes('private-selector-not-a-digest'), false);
      return true;
    });
  }
  assert.equal(privateReads, 0);
});

test('a foreign runtime fixture label cannot borrow another approved target selector', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  fixture.runtime.deviceFixture = '2in1-api24-pending';
  let launched = false;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => { launched = true; return { exitCode: 0 }; });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'install-runtime' });
  assert.equal(launched, false);
});

test('default install captures the private selector once and binds its reviewed digest to the receipt', async (t) => {
  let reads = 0;
  const harness = await startDefaultInstall(t, {
    configureFixture: (fixture) => {
      Object.defineProperty(fixture.runtime, 'connectKey', {
        get: () => ++reads === 1 ? 'offline-device-key' : 'offline-foreign-target'
      });
    }
  });
  assert.equal(reads, 1);
  assert.equal(harness.spawns[0][1][1], 'offline-device-key');
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.equal(reads, 1);
  const row = outcome.value.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const receiptText = await readFile(join(harness.fixture.evidenceRoot, row.evidence[0].path), 'utf8');
  const receipt = JSON.parse(receiptText);
  const device = harness.fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  assert.deepEqual(receipt.deviceApproval, {
    kind: 'hdc-selector-tool-sha256-v2', fixtureId: device.fixtureId,
    attestationSha256: device.attestation.sha256,
    targetSha256: mysqlV1HdcSelectorSha256(device.fixtureId, 'offline-device-key'),
    toolSha256: sha256('offline tool fixture'),
    physicalDeviceIdentityVerified: false
  });
  assert.equal(receiptText.includes('offline-device-key'), false);
  assert.equal(receiptText.includes('offline-foreign-target'), false);
});

test('renewed target approval invalidates stale requests before private runtime reads', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  device.attestation = await writeReceipt(fixture, 'renewed-target.txt',
    deviceSelectorApprovalFixture(device, 'offline-new-reviewed-target'));
  await saveCampaignFixture(fixture);
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { get executable() { privateReads++; throw new Error('Unexpected private input read.'); } }
  });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'install-binding' });
  assert.equal(privateReads, 0);
});

test('a caller cannot rewrite an in-flight request to a newly approved different target', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const device = fixture.campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  const originalApproval = structuredClone(request.deviceApproval);
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async (invocation) => {
    assert.equal(invocation.args[1], 'offline-device-key');
    device.attestation = await writeReceipt(fixture, 'in-flight-target-renewal.txt',
      deviceSelectorApprovalFixture(device, 'offline-new-reviewed-target'));
    await saveCampaignFixture(fixture);
    Object.assign(request, await installAdmissionRequest(fixture, row, 'functional'));
    return { exitCode: 0 };
  });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'install-binding' });
  assert.notDeepEqual(request.deviceApproval, originalApproval);
  await assert.rejects(access(join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId)), { code: 'ENOENT' });
});

test('logging install readmission selects its canonical phase without claiming logging readiness', async (t) => {
  const fixture = await installFixture(t);
  await completeFunctionalFixture(fixture);
  const row = fixture.campaign.runs.find((value) => value.scenarioId === 'logging-pii-audit' &&
    value.deviceFixture === fixture.runtime.deviceFixture);
  const assessment = await assessMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], phase: 'logging'
  });
  assert.equal(assessment.contractReady, true);
  assert.equal(assessment.ready, false);
  assert.deepEqual(assessment.implementationBlockers, ['reviewed-default-runner', 'native-hilog-contract']);
  const original = await readFile(join(fixture.evidenceRoot, 'campaign.json'));
  const request = await installAdmissionRequest(fixture, row, 'logging');
  let invoked = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => { invoked++; return { exitCode: 0 }; });
  const result = await installs.installProductionHap.invoke(request, { signal: new AbortController().signal });
  const receipt = JSON.parse(await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8'));
  assert.equal(receipt.binding.scenarioId, 'logging-pii-audit');
  assert.equal(receipt.evidenceKind, 'procedure');
  assert.deepEqual(receipt.assertions, []);
  assert.equal(invoked, 1);
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], phase: 'logging',
    ports: { ...fixturePorts(fixture), ...installs }
  }), { code: 'preflight' });
  assert.equal(invoked, 1);
  assert.deepEqual(await readFile(join(fixture.evidenceRoot, 'campaign.json')), original);
});

test('install readmission rejects caller phase fields and mismatched canonical scenarios', async (t) => {
  for (const phase of ['functional', 'logging']) {
    await t.test(phase, async (inner) => {
      const fixture = await installFixture(inner);
      if (phase === 'logging') await completeFunctionalFixture(fixture);
      const scenarioId = phase === 'logging' ? 'logging-pii-audit' : 'connector-tls-auth';
      const oppositeScenario = phase === 'logging' ? 'connector-tls-auth' : 'logging-pii-audit';
      const row = fixture.campaign.runs.find((value) => value.scenarioId === scenarioId &&
        value.deviceFixture === fixture.runtime.deviceFixture);
      const request = await installAdmissionRequest(fixture, row, phase);
      const admitted = await admitMysqlV1InstallProcedure(request, { root: fixture.root });
      assert.equal(admitted.procedure.purpose, 'install-production-hap');
      assert.equal(admitted.artifact.role, 'hap');
      let privateReads = 0;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds,
        runtime: { get executable() { privateReads++; throw new Error('Unexpected private runtime read.'); } }
      });
      for (const mutate of [
        (value) => { value.phase = phase === 'logging' ? 'functional' : 'logging'; },
        (value) => { value.binding.phase = phase; },
        (value) => { value.binding.scenarioId = oppositeScenario; }
      ]) {
        const spoofed = structuredClone(request);
        mutate(spoofed);
        await assert.rejects(installs.installProductionHap.invoke(
          spoofed, { signal: new AbortController().signal }), { code: 'install-binding' });
      }
      const unknown = structuredClone(request);
      unknown.binding.runId = 'not-a-canonical-run';
      await assert.rejects(installs.installProductionHap.invoke(
        unknown, { signal: new AbortController().signal }), { code: 'preflight' });
      assert.equal(privateReads, 0);
    });
  }
});

test('install readmission requires the canonical stage regardless of caller phase options', async (t) => {
  for (const phase of ['functional', 'logging']) {
    await t.test(phase, async (inner) => {
      const fixture = await installFixture(inner);
      if (phase === 'functional') await completeFunctionalFixture(fixture);
      const scenarioId = phase === 'logging' ? 'logging-pii-audit' : 'connector-tls-auth';
      const row = fixture.campaign.runs.find((value) => value.scenarioId === scenarioId &&
        value.deviceFixture === fixture.runtime.deviceFixture);
      const request = await installAdmissionRequest(fixture, row, phase);
      await assert.rejects(admitMysqlV1InstallProcedure(request, {
        root: fixture.root, phase: phase === 'logging' ? 'functional' : 'logging'
      }), { code: 'preflight' });
      assert.equal(fixture.calls.length, 0);
    });
  }
});

test('unknown and spoofed procedure identities fail with install-binding before private runtime access', async (t) => {
  for (const phase of ['functional', 'logging']) {
    await t.test(phase, async (inner) => {
      const fixture = await installFixture(inner);
      if (phase === 'logging') await completeFunctionalFixture(fixture);
      const scenarioId = phase === 'logging' ? 'logging-pii-audit' : 'connector-tls-auth';
      const row = fixture.campaign.runs.find((value) => value.scenarioId === scenarioId &&
        value.deviceFixture === fixture.runtime.deviceFixture);
      const request = await installAdmissionRequest(fixture, row, phase);
      let privateReads = 0;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds,
        runtime: { get executable() { privateReads++; throw new Error('Unexpected private runtime read.'); } }
      });
      for (const mutate of [
        (value) => { value.binding.procedureId = 'unknown-procedure'; },
        (value) => { value.binding.procedureId = null; },
        (value) => { value.binding.procedureId = 'pending-run-device-tests'; },
        (value) => { value.binding.procedurePurpose = 'install-test-hap'; },
        (value) => {
          value.binding.procedureId = 'pending-install-test-hap';
          value.binding.procedurePurpose = 'install-test-hap';
        }
      ]) {
        const spoofed = structuredClone(request);
        mutate(spoofed);
        await assert.rejects(installs.installProductionHap.invoke(
          spoofed, { signal: new AbortController().signal }),
        { name: 'CampaignExecutionError', code: 'install-binding' });
      }
      assert.equal(privateReads, 0);
    });
  }
});

test('missing canonical attestation directories are rejected rather than fabricated for an install', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const artifacts = join(fixture.evidenceRoot, 'artifacts');
  await rename(artifacts, join(fixture.evidenceRoot, 'attestations-held'));
  let privateReads = 0;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds,
    runtime: { get executable() { privateReads++; throw new Error('Unexpected private runtime read.'); } }
  });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'ENOENT' });
  assert.equal(privateReads, 0);
  await assert.rejects(access(artifacts), { code: 'ENOENT' });
});

test('receipt creation revalidates a concurrently created attempt directory without deleting its data', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const directory = join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId);
  const mkdirSync = fs.mkdirSync;
  let raced = false;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => ({ exitCode: 0 }));
  let result;
  await withReceiptIoMocks(t, {
    mkdirSync: (path, options) => {
      if (path === directory && !raced) {
        raced = true;
        mkdirSync(path, options);
        fs.writeFileSync(join(path, 'other-step.txt'), 'another step owns this file\n');
        throw Object.assign(new Error('Concurrent directory creation.'), { code: 'EEXIST' });
      }
      return mkdirSync(path, options);
    }
  }, async () => {
    result = await installs.installProductionHap.invoke(request, { signal: new AbortController().signal });
  });
  assert.equal(raced, true);
  const receipt = JSON.parse(await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8'));
  assert.equal(receipt.evidenceKind, 'procedure');
  assert.deepEqual(receipt.assertions, []);
  assert.equal(await readFile(join(directory, 'other-step.txt'), 'utf8'), 'another step owns this file\n');
});

test('failed receipt persistence removes only its new file and preserves another step', async (t) => {
  for (const failure of ['write', 'sync']) {
    await t.test(failure, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const directory = join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId);
      await mkdir(directory);
      await writeFile(join(directory, 'other-step.txt'), 'preserve this step\n');
      const openSync = fs.openSync;
      const writeFileSync = fs.writeFileSync;
      const fsyncSync = fs.fsyncSync;
      let receiptFd;
      let receiptPath;
      let failed = false;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
      }, async () => ({ exitCode: 0 }));
      await withReceiptIoMocks(inner, {
        openSync: (path, flags, mode) => {
          const fd = openSync(path, flags, mode);
          if (dirname(path) === directory && flags === 'wx') {
            receiptFd = fd;
            receiptPath = path;
          }
          return fd;
        },
        writeFileSync: (file, contents, options) => {
          if (file === receiptFd && failure === 'write') {
            fs.writeSync(file, Buffer.from(contents).subarray(0, 11));
            failed = true;
            throw Object.assign(new Error('Offline receipt write failure.'), { code: 'ENOSPC' });
          }
          return writeFileSync(file, contents, options);
        },
        fsyncSync: (fd) => {
          if (fd === receiptFd && failure === 'sync') {
            failed = true;
            throw Object.assign(new Error('Offline receipt synchronization failure.'), { code: 'ENOSPC' });
          }
          return fsyncSync(fd);
        }
      }, async () => {
        await assert.rejects(installs.installProductionHap.invoke(
          request, { signal: new AbortController().signal }), { code: 'ENOSPC' });
      });
      assert.equal(failed, true);
      await assert.rejects(access(receiptPath), { code: 'ENOENT' });
      assert.equal(await readFile(join(directory, 'other-step.txt'), 'utf8'), 'preserve this step\n');
    });
  }
});

test('receipt creation rejects linked or non-directory attempt paths without changing foreign data', async (t) => {
  for (const kind of ['file', 'junction']) {
    await t.test(kind, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const directory = join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId);
      let marker = directory;
      if (kind === 'junction') {
        const foreign = join(fixture.root, 'foreign-receipts');
        await mkdir(foreign);
        marker = join(foreign, 'keep.txt');
        await writeFile(marker, 'foreign output\n');
        await symlink(foreign, directory, 'junction');
      } else {
        await writeFile(marker, 'foreign output\n');
      }
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
      }, async () => ({ exitCode: 0 }));
      await assert.rejects(installs.installProductionHap.invoke(
        request, { signal: new AbortController().signal }), { code: 'unsafe-binary' });
      assert.equal(await readFile(marker, 'utf8'), 'foreign output\n');
      if (kind === 'junction') {
        assert.equal((await lstat(directory)).isSymbolicLink(), true);
        assert.deepEqual(await readdir(directory), ['keep.txt']);
      }
    });
  }
});

test('receipt attempts are exclusive and never overwrite a previously persisted file', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => ({ exitCode: 0 }));
  const first = await installs.installProductionHap.invoke(request, { signal: new AbortController().signal });
  const path = join(fixture.evidenceRoot, first.receipt.path);
  const bytes = await readFile(path);
  const identity = await lstat(path, { bigint: true });
  await assert.rejects(installs.installProductionHap.invoke(
    request, { signal: new AbortController().signal }), { code: 'EEXIST' });
  assert.deepEqual(await readFile(path), bytes);
  assert.equal((await lstat(path, { bigint: true })).ino, identity.ino);
});

test('receipt persistence refuses replaced files or directories and never cleans up foreign replacements', async (t) => {
  for (const replacement of ['file', 'directory']) {
    await t.test(replacement, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const directory = join(fixture.evidenceRoot, 'artifacts', request.binding.attemptId);
      const openSync = fs.openSync;
      const writeFileSync = fs.writeFileSync;
      const closeSync = fs.closeSync;
      let receiptFd;
      let receiptPath;
      let replaced = false;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
      }, async () => ({ exitCode: 0 }));
      await withReceiptIoMocks(inner, {
        openSync: (path, flags, mode) => {
          const fd = openSync(path, flags, mode);
          if (dirname(path) === directory && flags === 'wx') {
            receiptFd = fd;
            receiptPath = path;
          }
          return fd;
        },
        writeFileSync: (file, contents, options) => {
          if (file === receiptFd && replacement === 'file') {
            fs.writeSync(file, Buffer.from(contents).subarray(0, 11));
            throw Object.assign(new Error('Offline receipt write failure.'), { code: 'ENOSPC' });
          }
          return writeFileSync(file, contents, options);
        },
        closeSync: (fd) => {
          closeSync(fd);
          if (fd === receiptFd) {
            receiptFd = undefined;
            if (replacement === 'file') {
              fs.renameSync(receiptPath, `${receiptPath}.held`);
            } else {
              fs.renameSync(directory, `${directory}.held`);
              fs.mkdirSync(directory);
            }
            writeFileSync(receiptPath, 'foreign replacement\n');
            replaced = true;
          }
        }
      }, async () => {
        await assert.rejects(installs.installProductionHap.invoke(
          request, { signal: new AbortController().signal }), { code: 'receipt-identity' });
      });
      assert.equal(replaced, true);
      assert.equal(await readFile(receiptPath, 'utf8'), 'foreign replacement\n');
    });
  }
});

async function withReceiptIoMocks(t, overrides, operation) {
  const mocks = Object.entries(overrides).map(([name, implementation]) =>
    t.mock.method(fs, name, implementation));
  syncBuiltinESMExports();
  try {
    return await operation();
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
}

test('HDC install rejects an executable identity swap hidden by Number rounding', async (t) => {
  const fixture = await installFixture(t);
  let launched = false;
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => { launched = true; return { exitCode: 0 }; });
  await withDistinctInodeReads(t, fixture.runtime.executable, async () => {
    await assert.rejects(executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
      ports: { ...fixturePorts(fixture), ...installs }
    }));
  });
  assert.equal(launched, false);
});

test('the concrete install port verifies bytes and emits only fixed argv and procedure receipts', async (t) => {
  const fixture = await installFixture(t);
  const invocations = [];
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async (invocation) => {
    invocations.push(invocation);
    return { exitCode: 0 };
  });
  const result = await executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: { ...fixturePorts(fixture), ...installs }
  });
  assert.equal(invocations.length, 1);
  assert.deepEqual(invocations[0].args, ['-t', 'offline-device-key', 'install', fixture.runtime.artifacts.hap]);
  assert.equal(invocations[0].executable, fixture.runtime.executable);
  const row = result.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const receipt = JSON.parse(await readFile(join(fixture.evidenceRoot, row.evidence[0].path), 'utf8'));
  assert.equal(receipt.evidenceKind, 'procedure');
  assert.deepEqual(receipt.assertions, []);
  assert.equal(receipt.binding.productionHapSha256, sha256('offline production HAP'));
  assert.equal(JSON.stringify(receipt).includes('offline-device-key'), false);
  assert.equal(JSON.stringify(receipt).includes(fixture.runtime.executable), false);
});

test('install factory and blocked invocation never read private runtime configuration', async () => {
  let accessed = false;
  const runtime = {
    get executable() { accessed = true; throw new Error('private input read'); }
  };
  const installs = createMysqlV1HdcInstallPorts({
    root: ROOT, procedureIds: {
      installProductionHap: 'pending-install-production-hap', installTestHap: 'pending-install-test-hap'
    }, runtime
  });
  assert.equal(accessed, false);
  await assert.rejects(installs.installProductionHap.invoke({
    binding: { runId: 'tls-system-ca-fast-auth-tablet' }
  }, { signal: new AbortController().signal }), { code: 'preflight' });
  assert.equal(accessed, false);
});

test('direct default port contains private runtime getter errors before spawn', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  const diagnostic = `Private runtime details at ${fixture.runtime.executable}`;
  const runtime = { ...fixture.runtime, get executable() { throw new Error(diagnostic); } };
  let spawns = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    spawns++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), (error) => {
      assert.equal(error.name, 'CampaignExecutionError');
      assert.equal(error.code, 'install-runtime');
      assert.equal(error.message.includes(diagnostic), false);
      assert.equal(error.stack.includes(fixture.runtime.executable), false);
      assert.equal(Object.hasOwn(error, 'cause'), false);
      return true;
    });
    assert.equal(spawns, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('direct default port contains a missing private HAP path before spawn', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  await rename(fixture.runtime.artifacts.hap, `${fixture.runtime.artifacts.hap}.held`);
  let spawns = 0;
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    spawns++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const installs = createMysqlV1HdcInstallPorts({
      root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
    });
    await assert.rejects(installs.installProductionHap.invoke(
      request, { signal: new AbortController().signal }), (error) => {
      assert.equal(error.name, 'CampaignExecutionError');
      assert.equal(error.code, 'binary-identity');
      assert.equal(error.message.includes(fixture.runtime.artifacts.hap), false);
      assert.equal(error.stack.includes(fixture.runtime.artifacts.hap), false);
      assert.equal(Object.hasOwn(error, 'cause'), false);
      assert.equal(Object.hasOwn(error, 'path'), false);
      return true;
    });
    assert.equal(spawns, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('outer executor already sanitizes unexpected private runtime and HAP read errors', async (t) => {
  for (const fault of ['runtime', 'hap']) {
    await t.test(fault, async (inner) => {
      const fixture = await installFixture(inner);
      const diagnostic = `Private install input at ${fixture.runtime.artifacts.hap}`;
      const runtime = { ...fixture.runtime };
      if (fault === 'runtime') {
        Object.defineProperty(runtime, 'artifacts', { get: () => { throw new Error(diagnostic); } });
      } else {
        await rename(runtime.artifacts.hap, `${runtime.artifacts.hap}.held`);
      }
      let spawns = 0;
      const mocked = inner.mock.method(childProcess, 'spawn', () => {
        spawns++;
        const child = new FakeHdcChild();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
      syncBuiltinESMExports();
      try {
        const installs = createMysqlV1HdcInstallPorts({
          root: fixture.root, procedureIds: fixture.procedureIds, runtime
        });
        await assert.rejects(executeMysqlV1Campaign({
          root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
          ports: { ...fixturePorts(fixture), ...installs }, persist: true
        }), (error) => {
          assert.equal(error.code, 'procedure-failed');
          assert.equal(error.message.includes(fixture.runtime.artifacts.hap), false);
          assert.equal(error.stack.includes(fixture.runtime.artifacts.hap), false);
          assert.equal(Object.hasOwn(error, 'cause'), false);
          return true;
        });
        assert.equal(spawns, 0);
        assert.equal(fixture.calls.length, 0);
        await assert.rejects(access(join(fixture.evidenceRoot, '.campaign-execution.lock')), { code: 'ENOENT' });
        await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }
});

test('direct default port contains every required runtime getter and proxy trap without reading diagnostics', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  let launches = 0;
  let thrownMetadataReads = 0;
  const privateFailure = new Proxy({}, {
    get: () => { thrownMetadataReads++; throw new Error(`Private failure at ${fixture.runtime.executable}`); },
    getPrototypeOf: () => { thrownMetadataReads++; throw new Error('Private failure prototype'); }
  });
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    launches++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    for (const field of ['executable', 'executableSha256', 'deviceFixture', 'connectKey', 'artifacts',
      'runtime-proxy', 'artifact-proxy']) {
      await t.test(field, async () => {
        let runtime = { ...fixture.runtime };
        if (field === 'runtime-proxy') {
          runtime = new Proxy(runtime, { get: () => { throw privateFailure; } });
        } else if (field === 'artifact-proxy') {
          runtime.artifacts = new Proxy(runtime.artifacts, { get: () => { throw privateFailure; } });
        } else {
          Object.defineProperty(runtime, field, { get: () => { throw privateFailure; } });
        }
        const installs = createMysqlV1HdcInstallPorts({
          root: fixture.root, procedureIds: fixture.procedureIds, runtime
        });
        await assert.rejects(installs.installProductionHap.invoke(
          request, { signal: new AbortController().signal }), (error) => {
          assert.equal(error.code, 'install-runtime');
          assert.equal(error.message, 'Private install runtime fields could not be read.');
          assert.equal(error.stack.includes(fixture.runtime.executable), false);
          assert.equal(Object.hasOwn(error, 'cause'), false);
          return true;
        });
      });
    }
    assert.equal(launches, 0);
    assert.equal(thrownMetadataReads, 0);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('default port reads only the selected private scalars once without enumerating or serializing runtime', async (t) => {
  const fixture = await installFixture(t);
  for (const [portName, purpose, scenarioId, artifactKey] of [
    ['installProductionHap', 'install-production-hap', 'connector-tls-auth', 'hap'],
    ['installTestHap', 'install-test-hap', 'worker-exit-recovery', 'testHap']
  ]) {
    await t.test(portName, async (inner) => {
      const row = fixture.campaign.runs.find((value) => value.scenarioId === scenarioId &&
        value.deviceFixture === fixture.runtime.deviceFixture);
      const request = await installAdmissionRequest(fixture, row, 'functional', purpose);
      const reads = new Map();
      const artifactReads = new Map();
      const artifactInput = new Proxy(fixture.runtime.artifacts, {
        get: (target, key) => {
          assert.equal(key, artifactKey);
          assert.equal(artifactReads.has(key), false);
          artifactReads.set(key, 1);
          return target[key];
        },
        ownKeys: () => { throw new Error('Do not enumerate private artifacts.'); }
      });
      const runtime = new Proxy(fixture.runtime, {
        get: (target, key) => {
          assert.ok(['executable', 'executableSha256', 'deviceFixture', 'connectKey', 'artifacts'].includes(key));
          assert.equal(reads.has(key), false);
          reads.set(key, 1);
          return key === 'artifacts' ? artifactInput : target[key];
        },
        ownKeys: () => { throw new Error('Do not enumerate private runtime.'); }
      });
      const mocked = inner.mock.method(childProcess, 'spawn', (executable, args, options) => {
        assert.equal(executable, fixture.runtime.executable);
        assert.deepEqual(args, ['-t', fixture.runtime.connectKey, 'install', fixture.runtime.artifacts[artifactKey]]);
        assert.equal(options.shell, false);
        const child = new FakeHdcChild();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
      syncBuiltinESMExports();
      try {
        const installs = createMysqlV1HdcInstallPorts({
          root: fixture.root, procedureIds: fixture.procedureIds, runtime
        });
        const result = await installs[portName].invoke(request, { signal: new AbortController().signal });
        assert.equal(reads.size, 5);
        assert.equal(artifactReads.size, 1);
        const text = await readFile(join(fixture.evidenceRoot, result.receipt.path), 'utf8');
        assert.equal(text.includes(fixture.runtime.executable), false);
        assert.equal(text.includes(fixture.runtime.artifacts[artifactKey]), false);
        assert.equal(text.includes(fixture.runtime.connectKey), false);
        assert.equal(JSON.parse(text).binding.procedurePurpose, purpose);
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }
});

test('direct default port contains denied and raced private HAP filesystem errors before spawn', async (t) => {
  for (const fault of ['denied-lstat', 'denied-parent', 'denied-open', 'replaced-parent', 'replaced-file']) {
    await t.test(fault, async (inner) => {
      const fixture = await installFixture(inner);
      const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
      const request = await installAdmissionRequest(fixture, row, 'functional');
      const privateDirectory = join(fixture.root, 'private-hap-input');
      await mkdir(privateDirectory);
      const path = join(privateDirectory, 'input.hap');
      await writeFile(path, await readFile(fixture.runtime.artifacts.hap));
      const runtime = { ...fixture.runtime, artifacts: { ...fixture.runtime.artifacts, hap: path } };
      const lstatSync = fs.lstatSync;
      const openSync = fs.openSync;
      let injected = false;
      let spawns = 0;
      const mocked = inner.mock.method(childProcess, 'spawn', () => {
        spawns++;
        const child = new FakeHdcChild();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
      const denied = () => Object.assign(new Error(`Denied private file ${path}`),
        { code: 'EACCES', path, syscall: 'offline-read' });
      try {
        await withReceiptIoMocks(inner, {
          lstatSync: (value, options) => {
            if ((fault === 'denied-lstat' && value === path) ||
              (fault === 'denied-parent' && value === privateDirectory)) {
              injected = true;
              throw denied();
            }
            return lstatSync(value, options);
          },
          openSync: (value, flags, mode) => {
            if (value === path && !injected) {
              if (fault === 'denied-open') {
                injected = true;
                throw denied();
              }
              if (fault === 'replaced-parent') {
                injected = true;
                fs.renameSync(privateDirectory, `${privateDirectory}.held`);
                fs.writeFileSync(privateDirectory, 'foreign parent file\n');
              } else if (fault === 'replaced-file') {
                injected = true;
                fs.renameSync(path, `${path}.held`);
                fs.writeFileSync(path, Buffer.alloc(fixture.campaign.artifacts.hap.byteLength, 0x5a));
              }
            }
            return openSync(value, flags, mode);
          }
        }, async () => {
          const installs = createMysqlV1HdcInstallPorts({
            root: fixture.root, procedureIds: fixture.procedureIds, runtime
          });
          await assert.rejects(installs.installProductionHap.invoke(
            request, { signal: new AbortController().signal }), (error) => {
            assert.equal(error.name, 'CampaignExecutionError');
            assert.equal(error.code, 'binary-identity');
            assert.equal(error.message.includes(privateDirectory), false);
            assert.equal(error.stack.includes(privateDirectory), false);
            assert.equal(Object.hasOwn(error, 'cause'), false);
            assert.equal(Object.hasOwn(error, 'path'), false);
            assert.equal(Object.hasOwn(error, 'syscall'), false);
            return true;
          });
        });
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
      assert.equal(injected, true);
      assert.equal(spawns, 0);
      if (fault === 'replaced-parent') {
        assert.equal(await readFile(privateDirectory, 'utf8'), 'foreign parent file\n');
      }
    });
  }
});

test('direct default port preserves explicit private-input rejection codes without coercing object values', async (t) => {
  const fixture = await installFixture(t);
  const row = fixture.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const request = await installAdmissionRequest(fixture, row, 'functional');
  let conversions = 0;
  let spawns = 0;
  const objectValue = { toString: () => { conversions++; throw new Error('Do not coerce private input.'); },
    toJSON: () => { conversions++; throw new Error('Do not serialize private input.'); } };
  const mocked = t.mock.method(childProcess, 'spawn', () => {
    spawns++;
    const child = new FakeHdcChild();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  syncBuiltinESMExports();
  try {
    for (const [field, value, expected] of [
      ['executable', objectValue, 'install-runtime'],
      ['connectKey', objectValue, 'install-runtime'],
      ['deviceFixture', objectValue, 'install-runtime'],
      ['executableSha256', objectValue, 'hdc-tool-binding'],
      ['hap', objectValue, 'unsafe-binary'],
      ['hap', 'relative-private.hap', 'unsafe-binary']
    ]) {
      const runtime = { ...fixture.runtime, artifacts: { ...fixture.runtime.artifacts } };
      if (field === 'hap') runtime.artifacts.hap = value;
      else runtime[field] = value;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime
      });
      await assert.rejects(installs.installProductionHap.invoke(
        request, { signal: new AbortController().signal }), { name: 'CampaignExecutionError', code: expected });
    }
    assert.equal(spawns, 0);
    assert.equal(conversions, 0);
    assert.equal(Object.isFrozen(objectValue), false);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('direct default port contains private HAP recheck failures after child completion without publishing receipts', async (t) => {
  for (const fault of ['missing', 'denied']) {
    await t.test(fault, async (inner) => {
      const harness = await startDefaultInstall(inner, { direct: true });
      const path = harness.fixture.runtime.artifacts.hap;
      const lstatSync = fs.lstatSync;
      if (fault === 'missing') await rename(path, `${path}.held`);
      await withReceiptIoMocks(inner, {
        lstatSync: (value, options) => {
          if (fault === 'denied' && value === path) {
            throw Object.assign(new Error(`Private recheck denied ${path}`), { code: 'EACCES', path });
          }
          return lstatSync(value, options);
        }
      }, async () => {
        harness.child.emit('close', 0, null);
        const outcome = await harness.completed;
        assert.equal(outcome.error?.code, 'binary-identity');
        assert.equal(outcome.error.message.includes(path), false);
        assert.equal(outcome.error.stack.includes(path), false);
        assert.equal(Object.hasOwn(outcome.error, 'cause'), false);
        assert.equal(Object.hasOwn(outcome.error, 'path'), false);
        assert.equal(outcome.value, undefined);
      });
      assert.equal(harness.spawns.length, 1);
      await assert.rejects(access(join(harness.fixture.evidenceRoot, 'artifacts',
        harness.request.binding.attemptId)), { code: 'ENOENT' });
    });
  }
});

test('wrong executable or HAP bytes fail before process launch', async (t) => {
  for (const target of ['executable', 'hap']) {
    await t.test(target, async (inner) => {
      const fixture = await installFixture(inner);
      await writeFile(target === 'executable' ? fixture.runtime.executable : fixture.runtime.artifacts.hap,
        'different bytes');
      let launched = false;
      const installs = createMysqlV1HdcInstallPorts({
        root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
      }, async () => { launched = true; return { exitCode: 0 }; });
      await assert.rejects(executeMysqlV1Campaign({
        root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
        ports: { ...fixturePorts(fixture), ...installs }
      }));
      assert.equal(launched, false);
    });
  }
});

test('test-HAP install selects only the pinned test artifact for all three recovery repetitions', async (t) => {
  const fixture = await installFixture(t);
  const invocations = [];
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async (value) => { invocations.push(value); return { exitCode: 0 }; });
  const row = fixture.campaign.runs.find((value) =>
    value.scenarioId === 'editor-worker-web-recovery' && value.deviceFixture === 'tablet-api24-pending');
  await executeMysqlV1Campaign({
    root: fixture.root, runIds: [row.runId], ports: { ...fixturePorts(fixture), ...installs }
  });
  assert.equal(invocations.length, 3);
  assert.ok(invocations.every((value) => value.args[3] === fixture.runtime.artifacts.testHap));
});

test('a nonzero install exit stops before application launch or scenario execution', async (t) => {
  const fixture = await installFixture(t);
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => ({ exitCode: 1 }));
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: { ...fixturePorts(fixture), ...installs }, persist: true
  }), { code: 'procedure-failed' });
  assert.equal(fixture.calls.length, 0);
  await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
});

test('changed install bytes after client completion cannot produce a candidate', async (t) => {
  const fixture = await installFixture(t);
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => {
    await writeFile(fixture.runtime.artifacts.hap, 'changed after launch');
    return { exitCode: 0 };
  });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: { ...fixturePorts(fixture), ...installs }, persist: true
  }), { code: 'procedure-failed' });
  assert.equal(fixture.calls.length, 0);
});

test('same-byte HAP replacement cannot inherit the original install file identity', async (t) => {
  const fixture = await installFixture(t);
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => {
    const path = fixture.runtime.artifacts.hap;
    const bytes = await readFile(path);
    await rename(path, `${path}.original`);
    await writeFile(path, bytes);
    return { exitCode: 0 };
  });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: { ...fixturePorts(fixture), ...installs }, persist: true
  }), { code: 'procedure-failed' });
  assert.equal(fixture.calls.length, 0);
});

test('stopping an HDC client is not remote device cancellation acknowledgement', async (t) => {
  const fixture = await installFixture(t);
  const controller = new AbortController();
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  }, async () => { controller.abort(); return { exitCode: 0 }; });
  await assert.rejects(executeMysqlV1Campaign({
    root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: { ...fixturePorts(fixture), ...installs }, signal: controller.signal, persist: true
  }), { code: 'termination-unconfirmed' });
  await access(join(fixture.evidenceRoot, '.campaign-execution.lock'));
  await assert.rejects(access(join(fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
  assert.equal(fixture.calls.length, 0);
});

test('default process accepts the exact combined output bound only on close and discards private output', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  const marker = 'password=offline-process-output';
  const stdout = Buffer.alloc(32768, 'x');
  stdout.write(marker);
  harness.child.emit('exit', 0, null);
  harness.child.stdout.write(stdout);
  harness.child.stderr.write(Buffer.alloc(32768, 'y'));
  assert.equal(harness.child.killCalls, 0);
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.equal(outcome.value.status, 'candidate');
  assert.equal(harness.spawns.length, 1);
  const [command, args, options] = harness.spawns[0];
  assert.equal(command, harness.fixture.runtime.executable);
  assert.deepEqual(args, ['-t', 'offline-device-key', 'install', harness.fixture.runtime.artifacts.hap]);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.equal(options.cwd, dirname(command));
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.ok(Object.keys(options.env).every((key) => ['SystemRoot', 'WINDIR', 'TEMP', 'TMP'].includes(key)));
  const row = outcome.value.campaign.runs.find((value) => value.runId === 'tls-system-ca-fast-auth-tablet');
  const receiptText = await readFile(join(harness.fixture.evidenceRoot, row.evidence[0].path), 'utf8');
  assert.equal(receiptText.includes(marker), false);
  assert.equal(JSON.parse(receiptText).observedExitCode, 0);
  assert.deepEqual(JSON.parse(receiptText).assertions, []);
  harness.controller.abort();
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 0);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock')),
    { code: 'ENOENT' });
});

test('default process coalesces output overflow and abort while keeping remote termination unconfirmed', async (t) => {
  const harness = await startDefaultInstall(t);
  harness.child.emit('exit', 0, null);
  harness.child.stdout.write(Buffer.alloc(32768));
  harness.child.stderr.write(Buffer.alloc(32768));
  assert.equal(harness.child.killCalls, 0);
  harness.child.stderr.write(Buffer.alloc(1));
  harness.controller.abort();
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(outcome.value, undefined);
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.fixture.calls.length, 0);
  await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
});

test('default process distinguishes failed exits, spawn errors and uncertain termination', async (t) => {
  const cases = [
    { name: 'nonzero exit', event: 'close', code: 7, signal: null, expected: 'procedure-failed' },
    { name: 'spawn throws', event: 'throw', expected: 'procedure-failed' },
    { name: 'error before a PID exists', event: 'error', pid: undefined, expected: 'procedure-failed' },
    { name: 'error after a PID exists', event: 'error', pid: 1234, expected: 'termination-unconfirmed' },
    { name: 'signal termination', event: 'close', code: 0, signal: 'SIGTERM', expected: 'termination-unconfirmed' },
    { name: 'missing exit status', event: 'close', code: null, signal: null, expected: 'termination-unconfirmed' }
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async (inner) => {
      const privateError = 'password=offline-spawn-diagnostic';
      const harness = await startDefaultInstall(inner, {
        mockTime: true,
        onSpawn: (child) => {
          if (scenario.event === 'throw') throw new Error(privateError);
          if (Object.hasOwn(scenario, 'pid')) child.pid = scenario.pid;
        }
      });
      if (scenario.event === 'error') {
        harness.child.emit('error', new Error(privateError));
        harness.child.emit('close', null, null);
      } else if (scenario.event === 'close') {
        harness.child.emit('close', scenario.code, scenario.signal);
      }
      const outcome = await harness.completed;
      assert.equal(outcome.error?.code, scenario.expected);
      assert.equal(outcome.error?.message.includes(privateError), false);
      assert.equal(outcome.value, undefined);
      assert.equal(harness.spawns.length, 1);
      assert.equal(harness.fixture.calls.length, 0);
      await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
      const lock = join(harness.fixture.evidenceRoot, '.campaign-execution.lock');
      if (scenario.expected === 'termination-unconfirmed') await access(lock);
      else await assert.rejects(access(lock), { code: 'ENOENT' });
      harness.controller.abort();
      inner.mock.timers.tick(600000);
      assert.equal(harness.child.killCalls, 0);
    });
  }
});

test('default process rejects a single overflowing stdout or stderr stream even after exit zero', async (t) => {
  for (const stream of ['stdout', 'stderr']) {
    await t.test(stream, async (inner) => {
      const harness = await startDefaultInstall(inner);
      harness.child.emit('exit', 0, null);
      harness.child[stream].write(Buffer.alloc(65537));
      assert.equal(harness.child.killCalls, 1);
      assert.equal(harness.controller.signal.aborted, false);
      harness.child.emit('close', 0, null);
      const outcome = await harness.completed;
      assert.equal(outcome.error?.code, 'termination-unconfirmed');
      assert.equal(harness.fixture.calls.length, 0);
      await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
      await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
    });
  }
});

test('default process enforces its own 120-second deadline before the campaign deadline', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  t.mock.timers.tick(119999);
  assert.equal(harness.child.killCalls, 0);
  t.mock.timers.tick(1);
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.controller.signal.aborted, false);
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(harness.fixture.calls.length, 0);
  await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 1);
});

test('direct default port bounds a missing terminal event after its deadline kill', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true, direct: true });
  t.mock.timers.tick(119999);
  assert.equal(harness.child.killCalls, 0);
  assert.equal(harness.settled, false);
  t.mock.timers.tick(1);
  assert.equal(harness.child.killCalls, 1);
  t.mock.timers.tick(4999);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, false);
  t.mock.timers.tick(1);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, true);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(outcome.value, undefined);
  assert.equal(harness.child.killCalls, 1);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'artifacts',
    harness.request.binding.attemptId)), { code: 'ENOENT' });
});

test('outer campaign already settles an aborted child with no terminal event and retains its uncertainty lock', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  harness.controller.abort();
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.settled, false);
  t.mock.timers.tick(4999);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, false);
  t.mock.timers.tick(1);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, true);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(outcome.value, undefined);
  assert.equal(harness.fixture.calls.length, 0);
  await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
  await assert.rejects(executeMysqlV1Campaign({
    root: harness.fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: fixturePorts(harness.fixture)
  }), { code: 'execution-lock' });
  assert.equal(harness.spawns.length, 1);
});

test('direct default port bounds abort and output stops, preserves foreign listeners and ignores late termination events', async (t) => {
  for (const trigger of ['abort', 'overflow']) {
    await t.test(trigger, async (inner) => {
      let foreignErrors = 0;
      let foreignCloses = 0;
      const foreignData = () => {};
      const foreignError = () => { foreignErrors++; };
      const foreignClose = () => { foreignCloses++; };
      const harness = await startDefaultInstall(inner, {
        mockTime: true, direct: true,
        onSpawn: (child) => {
          child.killBehavior = () => false;
          child.stdout.on('data', foreignData);
          child.stderr.on('data', foreignData);
          child.on('error', foreignError);
          child.on('close', foreignClose);
        }
      });
      const foreignAbort = () => {};
      harness.controller.signal.addEventListener('abort', foreignAbort);
      let foreignTimerCalls = 0;
      setTimeout(() => { foreignTimerCalls++; }, 7000);
      if (trigger === 'abort') harness.controller.abort();
      else {
        harness.child.stdout.write(Buffer.alloc(32768));
        harness.child.stderr.write(Buffer.alloc(32768));
        assert.equal(harness.child.killCalls, 0);
        harness.child.stderr.write(Buffer.alloc(1));
      }
      assert.equal(harness.child.killCalls, 1);
      inner.mock.timers.tick(4999);
      await new Promise((done) => setImmediate(done));
      assert.equal(harness.settled, false);
      harness.controller.abort();
      assert.equal(harness.child.killCalls, 1);
      inner.mock.timers.tick(1);
      await new Promise((done) => setImmediate(done));
      assert.equal(harness.settled, true);
      const outcome = await harness.completed;
      assert.equal(outcome.error?.code, 'termination-unconfirmed');
      assert.equal(outcome.value, undefined);
      assert.equal(outcome.error.message.includes(harness.fixture.runtime.executable), false);
      assert.equal(harness.child.unrefCalls, 1);
      assert.equal(harness.child.stdout.destroyed, true);
      assert.equal(harness.child.stderr.destroyed, true);
      assert.deepEqual(harness.child.stdout.listeners('data'), [foreignData]);
      assert.deepEqual(harness.child.stderr.listeners('data'), [foreignData]);
      assert.deepEqual(getEventListeners(harness.controller.signal, 'abort'), [foreignAbort]);
      assert.doesNotThrow(() => harness.child.emit('error', new Error('private late process diagnostic')));
      assert.equal(foreignErrors, 1);
      harness.child.emit('close', 0, null);
      assert.equal(foreignCloses, 1);
      assert.deepEqual(harness.child.listeners('error'), [foreignError]);
      assert.deepEqual(harness.child.listeners('close'), [foreignClose]);
      inner.mock.timers.tick(600000);
      assert.equal(harness.child.killCalls, 1);
      assert.equal(harness.child.unrefCalls, 1);
      assert.equal(foreignTimerCalls, 1);
      assert.equal(await harness.completed, outcome);
      await assert.rejects(access(join(harness.fixture.evidenceRoot, 'artifacts',
        harness.request.binding.attemptId)), { code: 'ENOENT' });
      harness.controller.signal.removeEventListener('abort', foreignAbort);
    });
  }
});

test('outer campaign retains the uncertainty lock when the HDC post-kill grace expires without close', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  t.mock.timers.tick(120000);
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.controller.signal.aborted, false);
  t.mock.timers.tick(4999);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, false);
  t.mock.timers.tick(1);
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, true);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(harness.fixture.calls.length, 0);
  assert.equal(harness.child.unrefCalls, 1);
  const lock = join(harness.fixture.evidenceRoot, '.campaign-execution.lock');
  const contents = await readFile(lock);
  assert.doesNotThrow(() => harness.child.emit('error', new Error('private late process diagnostic')));
  harness.child.emit('close', 0, null);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(await readFile(lock), contents);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'candidates')), { code: 'ENOENT' });
  await assert.rejects(executeMysqlV1Campaign({
    root: harness.fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
    ports: fixturePorts(harness.fixture)
  }), { code: 'execution-lock' });
  assert.equal(harness.spawns.length, 1);
  assert.equal(harness.child.killCalls, 1);
});

test('default process captures PID classification once and bounds an error without a later close', async (t) => {
  let pidReads = 0;
  const harness = await startDefaultInstall(t, {
    mockTime: true, direct: true,
    onSpawn: (child) => {
      Object.defineProperty(child, 'pid', { get: () => ++pidReads === 1 ? 1234 : undefined });
    }
  });
  harness.child.emit('error', new Error(`Private error for ${harness.fixture.runtime.executable}`));
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.settled, true);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(outcome.error.message.includes(harness.fixture.runtime.executable), false);
  assert.equal(pidReads, 1);
  assert.equal(harness.child.unrefCalls, 1);
  assert.equal(harness.child.stdout.destroyed, true);
  assert.equal(harness.child.stderr.destroyed, true);
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 0);
  assert.doesNotThrow(() => harness.child.emit('error', new Error('private repeated error')));
  harness.child.emit('close', null, 'SIGTERM');
  assert.equal(harness.child.listenerCount('error'), 0);
  assert.equal(harness.child.listenerCount('close'), 0);
});

test('default process observes synchronous close from an abort during spawn and cancels its grace', async (t) => {
  const harness = await startDefaultInstall(t, {
    mockTime: true, direct: true,
    onSpawn: (child, controller) => {
      child.killBehavior = () => {
        child.emit('close', 0, null);
        return true;
      };
      controller.abort();
    }
  });
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.child.unrefCalls, 0);
  assert.equal(harness.child.listenerCount('error'), 0);
  assert.equal(harness.child.listenerCount('close'), 0);
  assert.equal(harness.child.stdout.listenerCount('data'), 0);
  assert.equal(harness.child.stderr.listenerCount('data'), 0);
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 1);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'artifacts',
    harness.request.binding.attemptId)), { code: 'ENOENT' });
});

test('direct default port sanitizes synchronous spawn failures without leaving a deadline behind', async (t) => {
  const diagnostic = 'Private executable path and process invocation details';
  const harness = await startDefaultInstall(t, {
    mockTime: true, direct: true,
    onSpawn: () => { throw new Error(diagnostic); }
  });
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'install-process');
  assert.equal(outcome.error.message.includes(diagnostic), false);
  assert.equal(Object.hasOwn(outcome.error, 'cause'), false);
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 0);
  assert.equal(harness.child.unrefCalls, 0);
  await assert.rejects(access(join(harness.fixture.evidenceRoot, 'artifacts',
    harness.request.binding.attemptId)), { code: 'ENOENT' });
});

test('default process abort waits for close within the grace and never confirms remote cancellation', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  harness.controller.abort();
  await new Promise((done) => setImmediate(done));
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.settled, false);
  harness.child.emit('close', 0, null);
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(harness.fixture.calls.length, 0);
  await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
});

test('default process kill exceptions preserve uncertainty and discard private diagnostics', async (t) => {
  const harness = await startDefaultInstall(t, { mockTime: true });
  const privateError = 'password=offline-kill-diagnostic';
  harness.child.killBehavior = () => { throw new Error(privateError); };
  harness.controller.abort();
  const outcome = await harness.completed;
  assert.equal(outcome.error?.code, 'termination-unconfirmed');
  assert.equal(outcome.error?.message.includes(privateError), false);
  assert.equal(harness.child.killCalls, 1);
  assert.equal(harness.fixture.calls.length, 0);
  await access(join(harness.fixture.evidenceRoot, '.campaign-execution.lock'));
  harness.child.emit('close', null, 'SIGTERM');
  t.mock.timers.tick(600000);
  assert.equal(harness.child.killCalls, 1);
});

class FakeHdcChild extends EventEmitter {
  pid = 1234;
  stdout = new PassThrough();
  stderr = new PassThrough();
  killCalls = 0;
  unrefCalls = 0;
  killBehavior = () => true;

  kill() {
    this.killCalls++;
    return this.killBehavior();
  }

  unref() {
    this.unrefCalls++;
  }
}

async function startDefaultInstall(t, { mockTime = false, onSpawn, configureFixture, direct = false } = {}) {
  const fixture = await installFixture(t);
  await configureFixture?.(fixture);
  const request = direct ? await installAdmissionRequest(fixture,
    fixture.campaign.runs.find((row) => row.runId === 'tls-system-ca-fast-auth-tablet'), 'functional') : null;
  const controller = new AbortController();
  const child = new FakeHdcChild();
  const spawns = [];
  const ready = Promise.withResolvers();
  const mocked = t.mock.method(childProcess, 'spawn', (...args) => {
    spawns.push(args);
    ready.resolve();
    onSpawn?.(child, controller);
    return child;
  });
  syncBuiltinESMExports();
  if (mockTime) t.mock.timers.enable({ apis: ['setTimeout'] });
  const installs = createMysqlV1HdcInstallPorts({
    root: fixture.root, procedureIds: fixture.procedureIds, runtime: fixture.runtime
  });
  let settled = false;
  const operation = direct
    ? installs.installProductionHap.invoke(request, { signal: controller.signal })
    : executeMysqlV1Campaign({
      root: fixture.root, runIds: ['tls-system-ca-fast-auth-tablet'],
      ports: { ...fixturePorts(fixture), ...installs }, signal: controller.signal,
      stepTimeoutMs: 600000, totalTimeoutMs: 600000, persist: true
    });
  const completed = operation.then((value) => {
    settled = true;
    return { value };
  }, (error) => {
    settled = true;
    return { error };
  });
  t.after(async () => {
    if (!settled) {
      controller.abort();
      child.emit('close', null, 'SIGTERM');
      await completed;
    }
    mocked.mock.restore();
    syncBuiltinESMExports();
    child.stdout.destroy();
    child.stderr.destroy();
    if (mockTime) t.mock.timers.reset();
  });
  const admission = await Promise.race([
    ready.promise.then(() => ({ spawned: true })),
    completed.then((outcome) => ({ spawned: false, outcome }))
  ]);
  assert.equal(admission.spawned, true, admission.outcome?.error?.message);
  return { fixture, request, controller, child, spawns, completed, get settled() { return settled; } };
}

async function installAdmissionRequest(fixture, row, phase, purpose = 'install-production-hap') {
  const assessment = await assessMysqlV1Campaign({ root: fixture.root, runIds: [row.runId], phase });
  const { campaign } = fixture;
  const procedure = campaign.procedures.find((value) => value.purpose === purpose);
  const device = campaign.devices.find((value) => value.fixtureId === row.deviceFixture);
  const approval = mysqlV1DeviceSelectorApproval(
    await readFile(join(fixture.evidenceRoot, device.attestation.path), 'utf8'), device);
  const startedAtUtc = new Date().toISOString();
  return {
    binding: {
      campaignId: campaign.campaignId,
      runId: row.runId,
      scenarioId: row.scenarioId,
      deviceFixture: row.deviceFixture,
      sourceCommit: campaign.gitCommit,
      sourceFingerprint: campaign.sourceFingerprint,
      productionHapSha256: campaign.artifacts.hap.sha256,
      testHapSha256: campaign.artifacts.testHap.sha256,
      attemptId: randomUUID(),
      repetition: 1,
      procedureId: procedure.procedureId,
      procedurePurpose: procedure.purpose,
      startedAtUtc
    },
    sourceCaseId: row.sourceCaseId,
    serverFixture: row.serverFixture,
    inputSha256: assessment.inputSha256,
    operationStartedAtUtc: startedAtUtc,
    procedureCommandSha256: sha256(procedure.command),
    deviceApproval: {
      kind: 'hdc-selector-tool-sha256-v2',
      fixtureId: device.fixtureId,
      attestationSha256: device.attestation.sha256,
      targetSha256: approval.hdcTargetSha256,
      toolSha256: approval.hdcToolSha256,
      physicalDeviceIdentityVerified: false
    },
    artifactIdentity: {
      harSha256: campaign.artifacts.har.sha256,
      productionHapSha256: campaign.artifacts.hap.sha256,
      testHapSha256: campaign.artifacts.testHap.sha256
    },
    measurement: false,
    assertionIds: [],
    observationKind: campaignScenarioInventory().find((entry) => entry.scenarioId === row.scenarioId).observationKind,
    expectedOutcome: row.connectorCase?.expectedOutcome ?? null,
    sslMode: row.connectorCase?.sslMode ?? null
  };
}

async function installFixture(t) {
  const fixture = await createCampaignFixture(t);
  const directory = join(fixture.root, 'offline-install-runtime');
  await mkdir(directory);
  const executable = join(directory, 'hdc.exe');
  await writeFile(executable, 'offline tool fixture');
  const artifacts = {};
  for (const [key, contents] of [
    ['hap', 'offline production HAP'], ['testHap', 'offline test HAP']
  ]) {
    const metadata = fixture.campaign.artifacts[key];
    metadata.byteLength = Buffer.byteLength(contents);
    metadata.sha256 = sha256(contents);
    metadata.attestation = await writeReceipt(fixture, `${metadata.role}.txt`, [
      `role=${metadata.role}`, `fileName=${metadata.fileName}`, `byteLength=${metadata.byteLength}`,
      `sha256=${metadata.sha256}`, `storageRecordId=${metadata.storageRecordId}`
    ].join('\n') + '\n');
    artifacts[key] = join(directory, metadata.fileName);
    await writeFile(artifacts[key], contents);
  }
  const procedureIds = {};
  for (const [name, command] of Object.entries(MYSQL_V1_HDC_INSTALL_COMMANDS)) {
    const purpose = name === 'installProductionHap' ? 'install-production-hap' : 'install-test-hap';
    const procedure = fixture.campaign.procedures.find((value) => value.purpose === purpose);
    procedure.command = command;
    procedureIds[name] = procedure.procedureId;
  }
  await saveCampaignFixture(fixture);
  return { ...fixture, procedureIds, runtime: {
    executable, executableSha256: sha256('offline tool fixture'),
    deviceFixture: 'tablet-api24-pending', connectKey: 'offline-device-key', artifacts
  } };
}
