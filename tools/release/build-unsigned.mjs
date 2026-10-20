import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('hostedCiReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { run: setup } = await import('./setup-harmonyos.mjs');
  const { runHvigor } = await import('../harmonyos/run-hvigor.mjs');
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const { computeProductionSourceFingerprint, computeProductionSourceFingerprintAtCommit } =
    await import('../shared/source-fingerprint.mjs');
  const { assertUnsignedZipLayout } = await import('./sdk-signing-provider.mjs');
  const { extractArchiveWithCleanup, inspectArtifact, integer, pathWithin, readFileWithin, sha256 } =
    await import('../shared/release-io.mjs');
  const { spawnSync, execFileSync } = await import('node:child_process');
  const fs = await import('node:fs/promises');
  const { delimiter, dirname, isAbsolute } = await import('node:path');
  const { root, input, environment = {} } = operations;
  if (input?.schemaVersion !== 1 || input.hvigorArgs !== undefined) {
    throw new Error('Unsigned builds require schemaVersion 1 and use fixed build tasks.');
  }
  const timeout = integer(input.commandTimeoutMs, 'unsigned build timeout', 30 * 60 * 1000);
  const maximumOutput = integer(input.maximumOutputBytes, 'unsigned output limit', 16 * 1024 * 1024);
  if (typeof environment.JAVA_HOME !== 'string' || !isAbsolute(environment.JAVA_HOME)) {
    throw new Error('Unsigned CI requires an explicitly provisioned JAVA_HOME.');
  }
  const buildProfile = parseJson5Document(
    (await readFileWithin(root, 'build-profile.json5')).bytes.toString('utf8'),
    { rejectDuplicateKeys: true }
  );
  if (!Array.isArray(buildProfile.app?.signingConfigs) || buildProfile.app.signingConfigs.length !== 0) {
    throw new Error('Unsigned CI refuses any configured signing material.');
  }
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000
  }).trim();
  const fingerprint = computeProductionSourceFingerprint(root);
  if (computeProductionSourceFingerprintAtCommit(root, sourceCommit) !== fingerprint) {
    throw new Error('Unsigned CI requires production sources to match the recorded commit.');
  }
  const buildDirectory = await pathWithin(root, 'build', true);
  try { await fs.mkdir(buildDirectory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  await operations.verifyRoot();
  const toolchain = await setup({ root, environment }, () => ({ root, input }));
  let outputWorkspace;
  let toolchainCleanupStarted = false;
  try {
    const childEnvironment = {};
    for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'JAVA_HOME']) {
      if (typeof environment[name] === 'string') childEnvironment[name] = environment[name];
    }
    childEnvironment.PATH = [
      dirname(toolchain.node), dirname(toolchain.ohpm), childEnvironment.PATH
    ].filter(Boolean).join(delimiter);
    childEnvironment.HARMONYOS_HVIGORW = toolchain.hvigorw;
    childEnvironment.DEVECO_NODE_HOME = dirname(toolchain.node);
    childEnvironment.DEVECO_SDK_HOME = toolchain.sdk;
    const tasks = [
      { name: 'dependency restore', executable: toolchain.ohpm, args: ['install', '--all'] },
      { name: 'core HAR', executable: toolchain.hvigorw,
        args: ['--mode', 'module', '-p', 'module=orcasql_core@default', '-p', 'product=default',
          '-p', 'buildMode=release', 'clean', 'assembleHar', '--no-daemon'] },
      { name: 'unsigned entry HAP', executable: toolchain.hvigorw,
        args: ['--mode', 'module', '-p', 'module=entry@default', '-p', 'product=default',
          '-p', 'buildMode=release', 'clean', 'assembleHap', '--no-daemon'] }
    ];
    for (const task of tasks) {
      await operations.verifyRoot();
      await toolchain.verifyToolchain();
      const result = runHvigor(task.args, {
        hvigorw: task.executable, env: childEnvironment, output: { write() {} },
        spawnSync: (file, args, options) => (operations.spawnSync ?? spawnSync)(file, args, {
          ...options, cwd: root, timeout, maxBuffer: maximumOutput, windowsHide: true
        })
      });
      if (result.status !== 0 || /hvigor ERROR:/i.test(result.output)) {
        throw new Error(`Unsigned ${task.name} failed; no publication or signing was attempted.`);
      }
    }
    await operations.verifyRoot();
    await toolchain.verifyToolchain();
    await assertSourceUnchanged();
    const specifications = [
      {
        source: 'orcasql_core/build/default/outputs/default/orcasql_core.har',
        fileName: 'orcasql_core.har', format: 'tar.gz',
        requiredMembers: ['package/Index.d.ets', 'package/oh-package.json5', 'package/ets/modules.abc']
      },
      {
        source: 'entry/build/default/outputs/default/entry-default-unsigned.hap',
        fileName: 'entry-default-unsigned.hap', format: 'zip',
        requiredMembers: ['module.json', 'ets/modules.abc', 'resources.index', 'pack.info']
      }
    ];
    const artifacts = [];
    const entries = [];
    let totalBytes = 0;
    for (const artifact of specifications) {
      const { bytes } = await readFileWithin(root, artifact.source, 512 * 1024 * 1024 - totalBytes);
      totalBytes += bytes.length;
      entries.push({ path: artifact.fileName, type: 'file', mode: 0o600, bytes });
      artifacts.push({ fileName: artifact.fileName, byteLength: bytes.length, sha256: sha256(bytes) });
    }
    const report = {
      schemaVersion: 1, sourceCommit, sourceFingerprint: fingerprint,
      toolchainArchiveSha256: toolchain.archiveSha256, signed: false, published: false, artifacts
    };
    entries.push({ path: 'manifest.json', type: 'file', mode: 0o600,
      bytes: Buffer.from(`${JSON.stringify(report, null, 2)}\n`) });
    outputWorkspace = await extractArchiveWithCleanup(root, 'build/ci-unsigned', entries, operations.verifyRoot);
    for (const artifact of specifications) {
      const path = `build/ci-unsigned/${artifact.fileName}`;
      if (artifact.format === 'zip') await assertUnsignedZipLayout(await pathWithin(root, path));
      await inspectArtifact({
        root, path, format: artifact.format, requiredMembers: artifact.requiredMembers,
        maximumBytes: 512 * 1024 * 1024, maximumEntries: 100_000,
        maximumExpandedBytes: 512 * 1024 * 1024, maximumEntryBytes: 256 * 1024 * 1024
      });
    }
    toolchainCleanupStarted = true;
    await toolchain.cleanupToolchain();
    await outputWorkspace.validate();
    await assertSourceUnchanged();
    await operations.verifyRoot();
    return report;
  } catch (error) {
    const failures = [];
    if (outputWorkspace) {
      try { await outputWorkspace.cleanup(); } catch (cleanupError) { failures.push(cleanupError); }
    }
    if (!toolchainCleanupStarted) {
      try { await toolchain.cleanupToolchain(); } catch (cleanupError) { failures.push(cleanupError); }
    }
    if (failures.length > 0) {
      throw new AggregateError([error, ...failures],
        'Unsigned build failed and workspace cleanup could not be confirmed; changed files were preserved.');
    }
    throw error;
  }

  async function assertSourceUnchanged() {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000
    }).trim();
    if (commit !== sourceCommit || computeProductionSourceFingerprint(root) !== fingerprint) {
      throw new Error('Production sources changed during unsigned compilation.');
    }
  }
});
