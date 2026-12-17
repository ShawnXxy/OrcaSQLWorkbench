import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('appBuildReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { run: resolveVersion } = await import('./set-app-version.mjs');
  const { runHvigor } = await import('../harmonyos/run-hvigor.mjs');
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const { computeProductionSourceFingerprint, computeProductionSourceFingerprintAtCommit } =
    await import('../shared/source-fingerprint.mjs');
  const { createAppManifest, inspectAppArchive } = await import('./app-release-artifact.mjs');
  const { assertUnsignedZipLayout } = await import('./sdk-signing-provider.mjs');
  const { extractArchiveWithCleanup, integer, object, parseJsonDocument, pathWithin,
    readFileForReplacement, relativePath, sha256 } = await import('../shared/release-io.mjs');
  const { execFileSync, spawnSync } = await import('node:child_process');
  const fs = await import('node:fs/promises');
  const { basename, delimiter, dirname, isAbsolute, join, resolve } = await import('node:path');
  const { root, input, environment = {} } = operations;
  const allowed = ['schemaVersion', 'tag', 'destination', 'toolchain', 'commandTimeoutMs', 'maximumOutputBytes'];
  object(input, 'Local APP input');
  if (Object.keys(input).length !== allowed.length || allowed.some((key) => !Object.hasOwn(input, key)) ||
      input.schemaVersion !== 1 || (operations.platform ?? process.platform) !== 'win32') {
    throw new Error('Local APP builds require the explicit Windows schemaVersion 1 input.');
  }
  relativePath(input.destination);
  if (!input.destination.startsWith('.release-output/')) {
    throw new Error('Local APP destination must be a new .release-output subdirectory outside the Hvigor clean tree.');
  }
  const timeout = integer(input.commandTimeoutMs, 'Local APP command timeout', 30 * 60 * 1000);
  const maximumOutput = integer(input.maximumOutputBytes, 'Local APP output limit', 16 * 1024 * 1024);
  const toolchain = { ...object(input.toolchain, 'Local APP toolchain') };
  const tools = { hvigorw: 'hvigorw.bat', node: 'node.exe', ohpm: 'ohpm.bat',
    java: 'java.exe', signTool: 'hap-sign-tool.jar', git: 'git.exe' };
  if (Object.keys(toolchain).length !== Object.keys(tools).length + 1 ||
      [...Object.keys(tools), 'sdk'].some((key) => typeof toolchain[key] !== 'string' || !isAbsolute(toolchain[key]))) {
    throw new Error('Local APP toolchain paths must be explicit absolute paths.');
  }
  for (const [key, fileName] of Object.entries(tools)) {
    const metadata = await fs.lstat(toolchain[key]);
    if (basename(toolchain[key]) !== fileName || !metadata.isFile() || metadata.isSymbolicLink() ||
        resolve(await fs.realpath(toolchain[key])) !== resolve(toolchain[key])) {
      throw new Error(`Local APP ${key} must be a canonical regular tool.`);
    }
  }
  const sdk = await readFileForReplacement(toolchain.sdk, 'default/openharmony/toolchains/oh-uni-package.json');
  const sdkInfo = parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(sdk.bytes), 'SDK metadata');
  if (sdkInfo.version !== '26.0.0.105' || sdkInfo.apiVersion !== '26' || sdkInfo.releaseType !== 'Release') {
    throw new Error('Local APP requires the inspected release SDK 26.0.0.105 / API 26.');
  }
  const app = await readFileForReplacement(root, 'AppScope/app.json5');
  const profile = await readFileForReplacement(root, 'build-profile.json5');
  const buildProfile = parseJson5Document(new TextDecoder('utf-8', { fatal: true }).decode(profile.bytes));
  if (!Array.isArray(buildProfile.app?.signingConfigs) || buildProfile.app.signingConfigs.length !== 0) {
    throw new Error('Local APP compilation requires an unsigned public build profile.');
  }
  const version = await resolveVersion({ root }, {
    root, input: { schemaVersion: 1, tag: input.tag, checkOnly: true }
  });
  const appInfo = parseJson5Document(new TextDecoder('utf-8', { fatal: true }).decode(app.bytes)).app;
  if (appInfo.versionName !== version.versionName || appInfo.versionCode !== version.versionCode) {
    throw new Error('Local APP manifest version must match the approved tag mapping.');
  }
  const application = { bundleName: appInfo.bundleName, vendor: appInfo.vendor,
    versionName: version.versionName, versionCode: version.versionCode, product: 'default', buildMode: 'release' };
  const childEnvironment = {};
  for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (typeof environment[name] === 'string') childEnvironment[name] = environment[name];
  }
  childEnvironment.PATH = [dirname(toolchain.node), dirname(toolchain.ohpm), dirname(toolchain.java),
    childEnvironment.PATH].filter(Boolean).join(delimiter);
  childEnvironment.JAVA_HOME = dirname(dirname(toolchain.java));
  childEnvironment.DEVECO_NODE_HOME = dirname(toolchain.node);
  childEnvironment.DEVECO_SDK_HOME = toolchain.sdk;
  const runGit = (args, options = {}) =>
    (operations.execFileSync ?? execFileSync)(toolchain.git, ['--no-pager', ...args], {
      maxBuffer: 4 * 1024 * 1024, ...options,
      cwd: root, env: childEnvironment, stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000, windowsHide: true
    });
  const git = (args) => new TextDecoder('utf-8', { fatal: true }).decode(runGit(args)).trim();
  const sourceCommit = git(['rev-parse', '--verify', 'HEAD']);
  const tagObject = git(['rev-parse', '--verify', `refs/tags/${input.tag}^{tag}`]);
  if (git(['rev-parse', '--verify', `${tagObject}^{commit}`]) !== sourceCommit) {
    throw new Error('Local APP annotated tag must identify the current commit.');
  }
  const sourceFingerprint = computeProductionSourceFingerprint(root, runGit);
  const committedFingerprint = computeProductionSourceFingerprintAtCommit(root, sourceCommit, runGit);
  const identity = { releaseTag: input.tag, tagObject, sourceCommit, sourceFingerprint };
  await verifySource();
  const destination = await pathWithin(root, input.destination, true);
  try {
    await fs.lstat(destination);
    throw new Error('Local APP output directory already exists; preserve or move the prior release first.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const before = await candidates();
  const tasks = [
    { name: 'dependency restore', executable: toolchain.ohpm, args: ['install', '--all'] },
    { name: 'compilation', executable: toolchain.hvigorw,
      args: ['--mode', 'project', '-p', 'product=default', '-p', 'buildMode=release',
        'clean', 'assembleApp', '--no-daemon'] }
  ];
  let workspace;
  try {
    for (const task of tasks) {
      await verifySource();
      let result;
      try {
        result = runHvigor(task.args, {
          hvigorw: task.executable, platform: 'win32', env: childEnvironment, output: { write() {} },
          spawnSync: (file, args, options) => (operations.spawnSync ?? spawnSync)(file, args, {
            ...options, cwd: root, timeout, maxBuffer: maximumOutput, windowsHide: true
          })
        });
      } catch {
        throw new Error(`Local APP ${task.name} failed; process diagnostics are withheld.`);
      }
      if (result.status !== 0 || /hvigor ERROR:/i.test(result.output)) {
        throw new Error(`Local APP ${task.name} failed; no signing was attempted.`);
      }
    }
    await verifySource();
    const output = await candidates();
    if (output.length !== 1) throw new Error('Local APP build must produce exactly one new unsigned APP.');
    const current = output[0];
    const previous = before.find((value) => value.path === current.path);
    if (previous && previous.identity.ino === current.identity.ino &&
        previous.identity.dev === current.identity.dev && previous.identity.size === current.identity.size &&
        previous.identity.mtimeNs === current.identity.mtimeNs) {
      throw new Error('Local APP build left a stale package instead of creating a fresh output.');
    }
    const artifact = await readFileForReplacement(root, current.path, 512 * 1024 * 1024, current.identity);
    await assertUnsignedZipLayout(artifact.path);
    inspectAppArchive(artifact.bytes, application);
    await artifact.verifyUnchanged();
    const fileName = `OrcaSQL-${version.versionName}-unsigned.app`;
    const manifest = createAppManifest({ identity, application, signature: null,
      artifact: { role: 'app', fileName, byteLength: artifact.bytes.length, sha256: sha256(artifact.bytes) } });
    workspace = await extractArchiveWithCleanup(root, input.destination, [
      { path: fileName, type: 'file', mode: 0o600, bytes: artifact.bytes },
      { path: 'manifest.json', type: 'file', mode: 0o600, bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) }
    ], verifySource);
    await workspace.validate();
    await artifact.verifyUnchanged();
    await verifySource();
    return {
      schemaVersion: 1, identity, application, signed: false, published: false,
      artifact: { ...manifest.artifact, path: join(workspace.path, fileName) },
      manifestPath: join(workspace.path, 'manifest.json'),
      manifestRelativePath: `${input.destination}/manifest.json`
    };
  } catch (error) {
    if (workspace) {
      try { await workspace.cleanup(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Local APP build failed; changed output was preserved.');
      }
    }
    throw error;
  }

  async function verifySource() {
    await operations.verifyRoot();
    await sdk.verifyUnchanged();
    await app.verifyUnchanged();
    await profile.verifyUnchanged();
    if (git(['status', '--porcelain=v1', '-z', '--untracked-files=normal']) !== '' ||
        git(['rev-parse', '--verify', 'HEAD']) !== sourceCommit ||
        git(['rev-parse', '--verify', `refs/tags/${input.tag}^{tag}`]) !== tagObject ||
        computeProductionSourceFingerprint(root, runGit) !== sourceFingerprint ||
        committedFingerprint !== sourceFingerprint) {
      throw new Error('Local APP requires a clean, unchanged checkout and annotated tag.');
    }
  }

  async function candidates() {
    const directory = await pathWithin(root, 'build/outputs/default', true);
    let entries;
    try { entries = await fs.readdir(directory); } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const result = [];
    for (const name of entries.filter((value) => value.endsWith('.app'))) {
      const path = `build/outputs/default/${name}`;
      const absolute = await pathWithin(root, path);
      const identity = await fs.lstat(absolute, { bigint: true });
      if (!identity.isFile() || identity.nlink !== 1n) throw new Error('Local APP native output must be a regular file.');
      result.push({ path, identity });
    }
    return result;
  }
});
