import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, unlinkSync, writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { admitMysqlV1InstallProcedure, CampaignExecutionError } from './mysql-v1-campaign.mjs';
import { mysqlV1HdcSelectorSha256 } from './check-mysql-v1-evidence.mjs';

const HDC_STOP_GRACE_MS = 5000;

export const MYSQL_V1_HDC_INSTALL_COMMANDS = Object.freeze({
  installProductionHap:
    '& $env:MYSQL_V1_HDC -t $env:MYSQL_V1_DEVICE_CONNECT_KEY install $env:MYSQL_V1_PRODUCTION_HAP',
  installTestHap:
    '& $env:MYSQL_V1_HDC -t $env:MYSQL_V1_DEVICE_CONNECT_KEY install $env:MYSQL_V1_TEST_HAP'
});

export function createMysqlV1HdcInstallPorts({ root, procedureIds, runtime } = {},
  runProcess = runHdcInstall) {
  return Object.fromEntries(Object.entries(MYSQL_V1_HDC_INSTALL_COMMANDS).map(([name, command]) => [
    name, {
      procedureId: procedureIds?.[name],
      commandSha256: sha256(command),
      invoke: async (suppliedRequest, { signal, revalidateCustody } = {}) => {
        if (revalidateCustody !== undefined && typeof revalidateCustody !== 'function') {
          throw new CampaignExecutionError('directory-custody', 'Install custody validation must be callable.');
        }
        revalidateCustody?.();
        const admission = await admitMysqlV1InstallProcedure(suppliedRequest, { root });
        const request = admission.request;
        const assertCustody = () => {
          revalidateCustody?.();
          admission.revalidateCustody();
        };
        assertCustody();
        if (admission.procedure.command !== command ||
          request.procedureCommandSha256 !== sha256(command)) {
          throw new CampaignExecutionError('install-command',
            'The reviewed procedure must match the fixed HDC install command template.');
        }
        if (!(signal instanceof AbortSignal) || signal.aborted) {
          throw new CampaignExecutionError('cancelled', 'Install requires a live bounded runner signal.');
        }
        // Private target and local binary paths are read only after independent admission.
        let privateInput;
        try {
          const { executable, executableSha256, deviceFixture, connectKey, artifacts } = runtime ?? {};
          privateInput = {
            executable, executableSha256, deviceFixture, connectKey,
            artifactPath: artifacts?.[name === 'installTestHap' ? 'testHap' : 'hap']
          };
        } catch {
          throw new CampaignExecutionError('install-runtime', 'Private install runtime fields could not be read.');
        }
        const { executable, executableSha256, deviceFixture, connectKey, artifactPath } = privateInput;
        if (deviceFixture !== admission.deviceApproval.fixtureId ||
          typeof connectKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(connectKey) ||
          ['any', 'all'].includes(connectKey.toLowerCase()) ||
          typeof executable !== 'string' || !/^hdc(?:\.exe)?$/i.test(basename(executable))) {
          throw new CampaignExecutionError('install-runtime', 'An explicit single reviewed HDC target is required.');
        }
        if (mysqlV1HdcSelectorSha256(admission.deviceApproval.fixtureId, connectKey) !==
          admission.deviceApproval.targetSha256) {
          throw new CampaignExecutionError('device-target-binding',
            'The private HDC selector does not match the independently reviewed fixture approval.');
        }
        if (executableSha256 !== admission.deviceApproval.toolSha256) {
          throw new CampaignExecutionError('hdc-tool-binding',
            'The runtime HDC digest does not match the independently reviewed tool approval.');
        }
        const executableIdentity = verifyApprovedHdcTool(executable, admission.deviceApproval.toolSha256);
        const artifactIdentity = verifyInstallArtifact(artifactPath, admission.artifact);
        assertCustody();
        if (signal.aborted) throw new CampaignExecutionError('cancelled', 'Install was cancelled before launch.');
        const outcome = await runProcess(Object.freeze({
          executable,
          args: Object.freeze(['-t', connectKey, 'install', artifactPath]),
          cwd: dirname(executable),
          signal,
          timeoutMs: 120000,
          maxOutputBytes: 64 * 1024
        }));
        if (signal.aborted) {
          throw new CampaignExecutionError('termination-unconfirmed',
            'HDC client termination does not establish remote install cancellation.');
        }
        assertCustody();
        if (!outcome || Object.keys(outcome).length !== 1 ||
          !Number.isSafeInteger(outcome.exitCode) || outcome.exitCode < 0 || outcome.exitCode > 255) {
          throw new CampaignExecutionError('install-result', 'HDC requires an observed process exit code.');
        }
        verifyApprovedHdcTool(executable, admission.deviceApproval.toolSha256, executableIdentity);
        verifyInstallArtifact(artifactPath, admission.artifact, artifactIdentity);
        const readmitted = await admitMysqlV1InstallProcedure(request, { root });
        assertCustody();
        if (!isDeepStrictEqual(readmitted.deviceApproval, admission.deviceApproval)) {
          throw new CampaignExecutionError('device-target-binding',
            'Reviewed fixture selector or tool approval changed during installation.');
        }
        if (signal.aborted) {
          throw new CampaignExecutionError('termination-unconfirmed',
            'Install cancellation requires operator confirmation before another attempt.');
        }
        return { receipt: writeInstallReceipt(admission, request, outcome.exitCode, assertCustody) };
      }
    }
  ]));
}

function verifyApprovedHdcTool(path, expectedSha256, expectedIdentity = null) {
  try {
    return verifyBinary(path, expectedSha256, null, 64 * 1024 * 1024, expectedIdentity);
  } catch {
    throw new CampaignExecutionError('hdc-tool-binding',
      'The HDC executable does not match the independently reviewed tool approval.');
  }
}

function verifyInstallArtifact(path, artifact, expectedIdentity = null) {
  try {
    return verifyBinary(path, artifact.sha256, artifact.byteLength, 512 * 1024 * 1024, expectedIdentity);
  } catch (error) {
    if (error instanceof CampaignExecutionError) throw error;
    throw new CampaignExecutionError('binary-identity', 'Private install artifact could not be verified.');
  }
}

function runHdcInstall({ executable, args, cwd, signal, timeoutMs, maxOutputBytes }) {
  if (signal.aborted) return Promise.reject(new CampaignExecutionError('cancelled', 'Install was cancelled.'));
  return new Promise((resolveRun, rejectRun) => {
    const environment = {};
    for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
      if (typeof process.env[key] === 'string') environment[key] = process.env[key];
    }
    let child;
    try {
      child = spawn(executable, args, {
        cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: environment
      });
    } catch {
      rejectRun(new CampaignExecutionError('install-process',
        'HDC process could not be started; private process diagnostics were not retained.'));
      return;
    }
    const pid = child.pid;
    const stdout = child.stdout;
    const stderr = child.stderr;
    let stopped = false;
    let settled = false;
    let bytes = 0;
    let timer;
    let stopTimer;
    const stop = () => {
      if (stopped || settled) return;
      stopped = true;
      clearTimeout(timer);
      stopTimer = setTimeout(() => {
        finish(new CampaignExecutionError('termination-unconfirmed',
          'HDC did not report a terminal state within the post-kill grace period.'));
      }, HDC_STOP_GRACE_MS);
      try {
        child.kill();
      } catch {
        finish(new CampaignExecutionError('termination-unconfirmed',
          'HDC client termination failed; remote operation state remains unconfirmed.'));
      }
    };
    const countOutput = (data) => {
      if (stopped || settled) return;
      bytes += data.byteLength;
      if (bytes > maxOutputBytes) stop();
    };
    function finish(error, code, closed = false) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(stopTimer);
      signal.removeEventListener('abort', stop);
      stdout.removeListener('data', countOutput);
      stderr.removeListener('data', countOutput);
      if (!closed) {
        stdout.destroy();
        stderr.destroy();
        child.unref();
      }
      if (error) rejectRun(error);
      else resolveRun({ exitCode: code });
    }
    function onError() {
      if (settled) return;
      finish(new CampaignExecutionError(pid === undefined ? 'install-process' : 'termination-unconfirmed',
        'HDC process failed; private process diagnostics were not retained.'));
    }
    function onClose(code, terminationSignal) {
      child.removeListener('error', onError);
      if (settled) return;
      if (stopped || terminationSignal !== null || !Number.isSafeInteger(code)) {
        finish(new CampaignExecutionError('termination-unconfirmed',
          'HDC cannot confirm the device terminal state after interruption.'), undefined, true);
      } else {
        finish(null, code, true);
      }
    }
    // Keep only terminal handlers until close so late process errors cannot escape rejection.
    child.on('error', onError);
    child.once('close', onClose);
    stdout.on('data', countOutput);
    stderr.on('data', countOutput);
    timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

function verifyBinary(path, expectedSha256, expectedLength, limit, expectedIdentity = null) {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new CampaignExecutionError('binary-identity', 'An independently pinned binary digest is required.');
  }
  const pathname = assertLocalRegularPath(path, false);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size < 1n || before.size > BigInt(limit) ||
      (expectedLength !== null && before.size !== BigInt(expectedLength)) ||
      before.dev !== pathname.dev || before.ino !== pathname.ino ||
      before.size !== pathname.size || before.mtimeNs !== pathname.mtimeNs ||
      (expectedIdentity !== null && ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']
        .some((key) => before[key] !== expectedIdentity[key]))) {
      throw new CampaignExecutionError('binary-identity', 'Binary shape or length differs from the approved input.');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    const byteLength = Number(before.size);
    let total = 0;
    while (total <= byteLength) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, byteLength - total + 1), null);
      if (count === 0) break;
      total += count;
      hash.update(buffer.subarray(0, count));
    }
    const after = fstatSync(fd, { bigint: true });
    const current = assertLocalRegularPath(path, false);
    if (total !== byteLength || after.size !== before.size || after.nlink !== 1n ||
      after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs ||
      current.dev !== before.dev || current.ino !== before.ino ||
      hash.digest('hex') !== expectedSha256) {
      throw new CampaignExecutionError('binary-identity', 'Binary bytes changed or failed digest verification.');
    }
    return before;
  } finally {
    closeSync(fd);
  }
}

function assertLocalRegularPath(path, directory) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[/\\]{2}/.test(path)) {
    throw new CampaignExecutionError('unsafe-binary', 'Binary inputs require explicit local absolute paths.');
  }
  let current = path;
  while (true) {
    if (lstatSync(current).isSymbolicLink()) {
      throw new CampaignExecutionError('unsafe-binary', 'Linked input paths are not allowed.');
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const metadata = lstatSync(path, { bigint: true });
  if ((directory ? !metadata.isDirectory() : !metadata.isFile() || metadata.nlink !== 1n) ||
    relative(path, realpathSync(path)) !== '') {
    throw new CampaignExecutionError('unsafe-binary', 'Input must be a canonical regular path.');
  }
  return metadata;
}

function writeInstallReceipt(admission, request, observedExitCode, revalidateCustody) {
  const { root, deviceApproval } = admission;
  revalidateCustody();
  const artifacts = join(root, 'docs', 'release', 'mysql-v1-evidence', 'artifacts');
  const artifactsIdentity = assertLocalRegularPath(artifacts, true);
  const directory = join(artifacts, request.binding.attemptId);
  revalidateCustody();
  try {
    mkdirSync(directory);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  assertReceiptIdentity(artifacts, true, artifactsIdentity);
  const directoryIdentity = assertLocalRegularPath(directory, true);
  const revalidateParents = () => {
    revalidateCustody();
    assertReceiptIdentity(artifacts, true, artifactsIdentity);
    assertReceiptIdentity(directory, true, directoryIdentity);
  };
  const name = `${request.binding.runId}-${request.binding.repetition}-${request.binding.procedurePurpose}.json`;
  const finishedAtUtc = new Date().toISOString();
  const receipt = {
    schemaVersion: 1,
    binding: { ...request.binding, finishedAtUtc },
    procedureWindow: { startedAtUtc: request.operationStartedAtUtc, finishedAtUtc },
    sourceCaseId: request.sourceCaseId,
    serverFixture: request.serverFixture,
    inputSha256: request.inputSha256,
    procedureCommandSha256: request.procedureCommandSha256,
    deviceApproval,
    artifactIdentity: request.artifactIdentity,
    evidenceKind: 'procedure',
    observedExitCode,
    assertions: [],
    connectorObservation: null
  };
  const bytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
  const path = join(directory, name);
  let owned;
  try {
    revalidateParents();
    const fd = openSync(path, 'wx', 0o600);
    try {
      owned = fstatSync(fd, { bigint: true });
      revalidateParents();
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    revalidateParents();
    assertReceiptIdentity(path, false, owned);
  } catch (error) {
    if (owned !== undefined) {
      try {
        revalidateParents();
        assertReceiptIdentity(path, false, owned);
        unlinkSync(path);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
    }
    throw error;
  }
  return { path: `artifacts/${request.binding.attemptId}/${name}`, sha256: sha256(bytes) };
}

function assertReceiptIdentity(path, directory, expected) {
  const current = assertLocalRegularPath(path, directory);
  if (current.dev !== expected.dev || current.ino !== expected.ino) {
    throw new CampaignExecutionError('receipt-identity', 'Receipt output identity changed.');
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
