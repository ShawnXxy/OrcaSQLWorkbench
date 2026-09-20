import assert from 'node:assert/strict';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { executeMysqlV1Campaign } from './mysql-v1-campaign.mjs';
import {
  createCampaignFixture, fixturePorts, saveCampaignFixture, sha256, withDistinctInodeReads, writeReceipt
} from './mysql-v1-campaign-fixtures.mjs';
import { createMysqlV1HdcInstallPorts, MYSQL_V1_HDC_INSTALL_COMMANDS } from './mysql-v1-hdc-install.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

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
