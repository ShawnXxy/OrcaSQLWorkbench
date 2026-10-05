import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { object, integer, relativePath, readJsonWithin, readFileWithin, sha256,
    inspectArchive, extractArchiveWithCleanup, pathWithin } = await import('./release-io.mjs');
  const fs = await import('node:fs/promises');
  const { dirname, delimiter } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { runHvigor } = await import('./run-hvigor.mjs');
  const { root, input, environment = {} } = object(operations, 'setup adapter');
  object(input, 'setup input');
  if (input.schemaVersion !== 1 || typeof root !== 'string') {
    throw new Error('setup input requires schemaVersion 1 and root');
  }
  await operations.verifyRoot();
  const record = await readJsonWithin(root, 'docs/release/toolchain-evidence.json');
  const contract = object(record.hostedSetup, 'approved hostedSetup contract (not yet configured)');
  const archive = object(contract.archive, 'hosted archive contract');
  const layout = object(contract.layout, 'hosted archive layout');
  const runner = object(contract.runner, 'hosted runner contract');
  const access = object(contract.access, 'hosted archive access contract');
  if (record.hostedConfigurationReady !== true || contract.schemaVersion !== 1 ||
    !['preprovisioned-local', 'approved-public-url'].includes(access.mode) ||
    access.redistributionApproved !== true ||
    !nonempty(access.approvalReference) || !nonempty(access.forkPolicy) ||
    !nonempty(runner.label) || !nonempty(runner.approvalReference)) {
    throw new Error('approved runner, redistribution, access, and fork contracts are required');
  }
  const runtime = operations.runtime ?? { platform: process.platform, arch: process.arch };
  if (!['win32', 'linux', 'darwin'].includes(runner.platform) ||
    !['x64', 'arm64'].includes(runner.arch) ||
    runtime.platform !== runner.platform || runtime.arch !== runner.arch) {
    throw new Error('runtime platform/architecture does not match the approved runner');
  }
  if (!/^[0-9a-f]{64}$/.test(archive.sha256)) {
    throw new Error('approved archive SHA-256 is required');
  }
  const fileBacked = archive.storage === 'file-backed-zip-v1';
  if (archive.storage !== undefined && !fileBacked) throw new Error('unsupported toolchain archive storage');
  if (fileBacked) {
    const { toolchainZipLimits } = await import('./toolchain-zip.mjs');
    toolchainZipLimits(archive);
  } else {
    integer(archive.maximumBytes, 'archive size limit', 512 * 1024 * 1024);
  }
  const toolRoles = ['hvigorw', 'node', 'ohpm'];
  for (const key of [...toolRoles, 'sdk']) relativePath(layout[key]);
  if (new Set(toolRoles.map((key) => layout[key].toLowerCase())).size !== toolRoles.length) {
    throw new Error('approved required tool paths must be distinct, ignoring case');
  }
  if (access.mode === 'preprovisioned-local') relativePath(input.archivePath);
  relativePath(input.destination);
  let command;
  if (input.hvigorArgs !== undefined) {
    if (!Array.isArray(input.hvigorArgs) || input.hvigorArgs.length === 0 ||
      input.hvigorArgs.length > 128 || input.hvigorArgs.some((value) =>
        typeof value !== 'string' || value.length > 8192 || /[\u0000\r\n]/.test(value))) {
      throw new Error('Hvigor arguments must be a bounded, nonempty array of strings');
    }
    command = {
      timeout: integer(input.commandTimeoutMs, 'command timeout', 30 * 60 * 1000),
      maxBuffer: integer(input.maximumOutputBytes, 'command output limit', 16 * 1024 * 1024)
    };
  }
  await operations.verifyRoot();
  let extraction;
  if (fileBacked) {
    extraction = await installFileBacked();
  } else {
    const bytes = access.mode === 'preprovisioned-local'
      ? (await readFileWithin(root, input.archivePath, archive.maximumBytes)).bytes
      : await acquirePublicArchive();
    if (sha256(bytes) !== archive.sha256) throw new Error('approved archive SHA-256 mismatch');
    const entries = inspectArchive(bytes, archive);
    verifyLayout(entries.map((entry) => ({ ...entry, byteLength: entry.bytes.length })));
    extraction = await extractArchiveWithCleanup(root, input.destination, entries, operations.verifyRoot);
  }
  const destination = extraction.path;
  try {
    if (fileBacked) verifyLayout(extraction.entries);
    const hvigorw = await pathWithin(destination, layout.hvigorw);
    const node = await pathWithin(destination, layout.node);
    const ohpm = await pathWithin(destination, layout.ohpm);
    const sdk = await pathWithin(destination, layout.sdk);
    if (!(await fs.lstat(sdk)).isDirectory()) throw new Error('approved SDK path is not a directory');
    const childEnvironment = {};
    for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'JAVA_HOME']) {
      if (typeof environment[name] === 'string') childEnvironment[name] = environment[name];
    }
    childEnvironment.PATH = [dirname(node), dirname(ohpm), childEnvironment.PATH]
      .filter(Boolean).join(delimiter);
    childEnvironment.HARMONYOS_HVIGORW = hvigorw;
    childEnvironment.DEVECO_SDK_HOME = sdk;
    childEnvironment.DEVECO_NODE_HOME = dirname(node);
    let build = null;
    if (command !== undefined) {
      if (runtime.platform === 'win32' && /[%!\r\n]/.test(hvigorw)) {
        throw buildFailure();
      }
      let execute;
      try {
        execute = operations.spawnSync ?? spawnSync;
      } catch {
        throw buildFailure();
      }
      // This is a user-space integrity checkpoint, not an atomic filesystem-to-exec handoff.
      await extraction.validate();
      let status = null;
      let commandFailed;
      try {
        const result = runHvigor(input.hvigorArgs, {
          hvigorw, env: childEnvironment, platform: runtime.platform,
          output: { write() {} },
          spawnSync: (file, args, options) => execute(file, args, {
            ...options, cwd: root, timeout: command.timeout, maxBuffer: command.maxBuffer, windowsHide: true
          })
        });
        const observedStatus = result.status;
        if (!Number.isSafeInteger(observedStatus)) throw new Error('invalid Hvigor exit status');
        status = observedStatus;
        const output = result.output;
        if (typeof output !== 'string') throw new Error('invalid Hvigor output');
        commandFailed = status !== 0 || /hvigor ERROR:/i.test(output);
      } catch {
        throw buildFailure(status);
      }
      if (commandFailed) throw buildFailure(status);
      build = { exitCode: status };
    }
    await extraction.validate();
    return Object.defineProperties(
      { archiveSha256: archive.sha256, destination, hvigorw, node, ohpm, sdk, build },
      {
        verifyToolchain: { value: extraction.validate },
        cleanupToolchain: { value: extraction.cleanup }
      }
    );
  } catch (error) {
    try {
      await extraction.cleanup();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'toolchain setup and cleanup failed');
    }
    throw error;
  }

  function verifyLayout(entries) {
    for (const key of toolRoles) {
      const entry = entries.find((value) => value.path === layout[key] && value.type === 'file');
      if (!entry || entry.byteLength === 0) throw new Error(`approved layout is missing ${key}`);
      if (runner.platform !== 'win32' && (entry.mode & 0o100) === 0) {
        throw new Error(`approved layout ${key} must be executable on the POSIX runner`);
      }
    }
    if (!entries.some((entry) => entry.path.startsWith(`${layout.sdk}/`) && entry.type === 'file')) {
      throw new Error('approved layout is missing SDK contents');
    }
  }

  async function installFileBacked() {
    const { downloadToolchainZip, extractToolchainZip } = await import('./toolchain-zip.mjs');
    let archivePath = input.archivePath;
    let downloaded;
    let downloadedIdentity;
    let installed;
    const failures = [];
    try {
      if (access.mode === 'approved-public-url') {
        if (archivePath !== undefined) throw new Error('public acquisition does not accept a local override');
        relativePath(input.downloadPath);
        downloaded = await downloadToolchainZip({
          root, destination: input.downloadPath, url: archive.downloadUrl, limits: archive,
          requestTimeoutMs: archive.requestTimeoutMs, fetch: operations.fetch ?? fetch,
          verifyRoot: operations.verifyRoot
        });
        downloadedIdentity = await fs.lstat(downloaded.path, { bigint: true });
        archivePath = input.downloadPath;
      }
      installed = await extractToolchainZip({
        root, archivePath, destination: input.destination, limits: archive, verifyRoot: operations.verifyRoot
      });
    } catch (error) {
      failures.push(error);
    }
    if (downloaded && downloadedIdentity) {
      try {
        await pathWithin(root, input.downloadPath);
        const named = await fs.lstat(downloaded.path, { bigint: true });
        if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n ||
            named.ino !== downloadedIdentity.ino || named.dev !== downloadedIdentity.dev) {
          throw new Error('Downloaded toolchain changed before cleanup; staging file was preserved.');
        }
        await fs.unlink(downloaded.path);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      if (installed) {
        try { await installed.cleanup(); } catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      throw new AggregateError(failures, 'Toolchain installation and cleanup failed.');
    }
    return installed;
  }

  function nonempty(value) {
    return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
  }

  function buildFailure(status = null) {
    const error = new Error(
      `Hvigor command failed (exit ${status ?? 'unavailable'}); inspect protected runner diagnostics`);
    error.stack = `Error: ${error.message}`;
    return error;
  }

  async function acquirePublicArchive() {
    if (input.archivePath !== undefined || typeof archive.downloadUrl !== 'string') {
      throw new Error('approved-public-url requires an exact approved downloadUrl, not a local override');
    }
    const url = new URL(archive.downloadUrl);
    const hostname = url.hostname.toLowerCase();
    // Reject trailing-dot aliases instead of rewriting an owner-approved URL.
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      hostname.endsWith('.') || hostname === 'localhost' || hostname.endsWith('.localhost') ||
      !hostname.includes('.') || /^[\d.]+$/.test(hostname) || hostname.startsWith('[')) {
      throw new Error('approved archive URL must be public HTTPS without credentials, query, or fragment');
    }
    integer(archive.requestTimeoutMs, 'archive request timeout', 5 * 60 * 1000);
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        download(),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('approved archive acquisition timed out'));
          }, archive.requestTimeoutMs);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }

    async function download() {
      let status;
      let body;
      try {
        const response = await (operations.fetch ?? fetch)(url.href, {
          method: 'GET', redirect: 'error', signal: controller.signal
        });
        status = response.status;
        if (status === 200) body = response.body;
      } catch {
        controller.abort();
        throw new Error('approved public archive acquisition failed');
      }
      if (status !== 200 || !body) {
        controller.abort();
        throw new Error('approved public archive returned an unexpected response');
      }
      const chunks = [];
      let length = 0;
      try {
        const { types } = await import('node:util');
        const byteLength = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(Uint8Array.prototype), 'byteLength').get;
        const copyBytes = Uint8Array.prototype.set;
        for await (const chunk of body) {
          if (!types.isUint8Array(chunk)) throw new Error('archive chunk must contain bytes');
          const size = byteLength.call(chunk);
          if (!Number.isSafeInteger(size) || size < 0 || size > archive.maximumBytes - length) {
            throw new Error('archive size exceeded');
          }
          if (size === 0) continue;
          // Native typed-array operations bypass chunk-owned size and conversion hooks.
          const bytes = Buffer.alloc(size);
          copyBytes.call(bytes, chunk);
          length += size;
          chunks.push(bytes);
        }
        return Buffer.concat(chunks);
      } catch {
        controller.abort();
        throw new Error('approved archive could not be read within its size/time bounds');
      }
    }
  }
});
