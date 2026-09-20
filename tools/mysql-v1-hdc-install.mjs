import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { admitMysqlV1InstallProcedure, CampaignExecutionError } from './mysql-v1-campaign.mjs';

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
      invoke: async (request, { signal } = {}) => {
        const admission = await admitMysqlV1InstallProcedure(request, { root });
        if (admission.procedure.command !== command ||
          request.procedureCommandSha256 !== sha256(command)) {
          throw new CampaignExecutionError('install-command',
            'The reviewed procedure must match the fixed HDC install command template.');
        }
        if (!(signal instanceof AbortSignal) || signal.aborted) {
          throw new CampaignExecutionError('cancelled', 'Install requires a live bounded runner signal.');
        }
        // Private target and local binary paths are read only after independent admission.
        const { executable, executableSha256, deviceFixture, connectKey, artifacts } = runtime ?? {};
        if (deviceFixture !== request.binding.deviceFixture ||
          typeof connectKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(connectKey) ||
          ['any', 'all'].includes(connectKey.toLowerCase()) ||
          typeof executable !== 'string' || !/^hdc(?:\.exe)?$/i.test(basename(executable))) {
          throw new CampaignExecutionError('install-runtime', 'An explicit single reviewed HDC target is required.');
        }
        const artifactPath = artifacts?.[name === 'installTestHap' ? 'testHap' : 'hap'];
        verifyBinary(executable, executableSha256, null, 64 * 1024 * 1024);
        verifyBinary(artifactPath, admission.artifact.sha256, admission.artifact.byteLength,
          512 * 1024 * 1024);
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
        if (!outcome || Object.keys(outcome).length !== 1 ||
          !Number.isSafeInteger(outcome.exitCode) || outcome.exitCode < 0 || outcome.exitCode > 255) {
          throw new CampaignExecutionError('install-result', 'HDC requires an observed process exit code.');
        }
        verifyBinary(executable, executableSha256, null, 64 * 1024 * 1024);
        verifyBinary(artifactPath, admission.artifact.sha256, admission.artifact.byteLength,
          512 * 1024 * 1024);
        await admitMysqlV1InstallProcedure(request, { root });
        if (signal.aborted) {
          throw new CampaignExecutionError('termination-unconfirmed',
            'Install cancellation requires operator confirmation before another attempt.');
        }
        return { receipt: writeInstallReceipt(admission.root, request, outcome.exitCode) };
      }
    }
  ]));
}

function runHdcInstall({ executable, args, cwd, signal, timeoutMs, maxOutputBytes }) {
  if (signal.aborted) return Promise.reject(new CampaignExecutionError('cancelled', 'Install was cancelled.'));
  return new Promise((resolveRun, rejectRun) => {
    const environment = {};
    for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
      if (typeof process.env[key] === 'string') environment[key] = process.env[key];
    }
    const child = spawn(executable, args, {
      cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: environment
    });
    let stopped = false;
    let bytes = 0;
    const stop = () => {
      stopped = true;
      try {
        child.kill();
      } catch {
        cleanup();
        rejectRun(new CampaignExecutionError('termination-unconfirmed',
          'HDC client termination failed; remote operation state remains unconfirmed.'));
      }
    };
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const countOutput = (data) => {
      bytes += data.byteLength;
      if (bytes > maxOutputBytes && !stopped) stop();
    };
    child.stdout.on('data', countOutput);
    child.stderr.on('data', countOutput);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    child.once('error', () => {
      cleanup();
      rejectRun(new CampaignExecutionError(child.pid === undefined ? 'install-process' : 'termination-unconfirmed',
        'HDC process failed; private process diagnostics were not retained.'));
    });
    child.once('close', (code, terminationSignal) => {
      cleanup();
      if (stopped || terminationSignal !== null || !Number.isSafeInteger(code)) {
        rejectRun(new CampaignExecutionError('termination-unconfirmed',
          'HDC cannot confirm the device terminal state after interruption.'));
      } else {
        resolveRun({ exitCode: code });
      }
    });
  });
}

function verifyBinary(path, expectedSha256, expectedLength, limit) {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new CampaignExecutionError('binary-identity', 'An independently pinned binary digest is required.');
  }
  assertLocalRegularPath(path, false);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > limit ||
      (expectedLength !== null && before.size !== expectedLength)) {
      throw new CampaignExecutionError('binary-identity', 'Binary shape or length differs from the approved input.');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    let total = 0;
    while (total <= before.size) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, before.size - total + 1), null);
      if (count === 0) break;
      total += count;
      hash.update(buffer.subarray(0, count));
    }
    const after = fstatSync(fd);
    if (total !== before.size || after.size !== before.size || after.nlink !== 1 ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs || hash.digest('hex') !== expectedSha256) {
      throw new CampaignExecutionError('binary-identity', 'Binary bytes changed or failed digest verification.');
    }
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
  const metadata = lstatSync(path);
  if ((directory ? !metadata.isDirectory() : !metadata.isFile() || metadata.nlink !== 1) ||
    relative(path, realpathSync(path)) !== '') {
    throw new CampaignExecutionError('unsafe-binary', 'Input must be a canonical regular path.');
  }
}

function writeInstallReceipt(root, request, observedExitCode) {
  const artifacts = join(root, 'docs', 'release', 'mysql-v1-evidence', 'artifacts');
  assertLocalRegularPath(artifacts, true);
  const directory = join(artifacts, request.binding.attemptId);
  if (!existsSync(directory)) mkdirSync(directory);
  assertLocalRegularPath(directory, true);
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
    artifactIdentity: request.artifactIdentity,
    evidenceKind: 'procedure',
    observedExitCode,
    assertions: [],
    connectorObservation: null
  };
  const bytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
  const fd = openSync(join(directory, name), 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { path: `artifacts/${request.binding.attemptId}/${name}`, sha256: sha256(bytes) };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
