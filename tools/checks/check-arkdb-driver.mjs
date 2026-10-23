import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectArchive, object, readFileWithin, readJsonWithin, sha256 } from '../shared/release-io.mjs';
import { parseJson5Document } from '../release/check-release-readiness.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export async function checkArkDbDriver(root = ROOT) {
  const pin = object(await readJsonWithin(root, 'release/config/arkdb-driver.json'), 'ArkDB dependency pin');
  if (pin.schemaVersion !== 1 || pin.packageName !== '@arkdb/mysql' ||
    typeof pin.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) ||
    !/^[0-9a-f]{64}$/.test(pin.sha256) || !/^[0-9a-f]{40}$/.test(pin.sourceCommit) ||
    !Number.isSafeInteger(pin.byteLength) || pin.byteLength <= 0 ||
    pin.byteLength > 32 * 1024 * 1024) {
    throw new Error('ArkDB requires an explicit package, version, source commit, size and SHA-256 pin.');
  }
  const filename = `arkdb-mysql-${pin.version}.har`;
  if (pin.artifactPath !== `libs/${filename}` ||
    pin.downloadUrl !==
      `https://github.com/OrcaSQL-Workbench/ArkDB/releases/download/mysql-v${pin.version}/${filename}`) {
    throw new Error('ArkDB must identify the exact official release HAR.');
  }
  const dependency = await json5(root, 'entry/oh-package.json5');
  if (dependency.dependencies?.['@arkdb/mysql'] !== `file:../${pin.artifactPath}`) {
    throw new Error('The app must consume the pinned ArkDB HAR, not a source module or registry range.');
  }
  const profile = await json5(root, 'build-profile.json5');
  if (!Array.isArray(profile.modules) || profile.modules.length !== 1 ||
    profile.modules[0]?.name !== 'entry' || profile.modules[0]?.srcPath !== './entry') {
    throw new Error('Workbench must build only entry; the driver is an external HAR.');
  }
  const { bytes } = await readFileWithin(root, pin.artifactPath, 32 * 1024 * 1024);
  if (bytes.length !== pin.byteLength || sha256(bytes) !== pin.sha256) {
    throw new Error('ArkDB HAR size or SHA-256 does not match the reviewed dependency pin.');
  }
  const entries = inspectArchive(bytes, {
    format: 'tar.gz', maximumEntries: 1024,
    maximumExpandedBytes: 64 * 1024 * 1024, maximumEntryBytes: 32 * 1024 * 1024
  });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function member(path) {
    const entry = entries.find((entry) => entry.path === path && entry.type === 'file');
    if (entry === undefined || entry.bytes.length === 0) {
      throw new Error(`ArkDB HAR is missing a nonempty ${path}.`);
    }
    return entry.bytes;
  }
  const packaged = parseJson5Document(decoder.decode(member('package/oh-package.json5')),
    { rejectDuplicateKeys: true });
  if (packaged.name !== pin.packageName || packaged.version !== pin.version ||
    packaged.types !== 'Index.d.ets' || packaged.metadata?.byteCodeHar !== true ||
    packaged.metadata?.useNormalizedOHMUrl !== true ||
    packaged.compatibleSdkVersion !== 24 || packaged.compatibleSdkType !== 'HarmonyOS') {
    throw new Error('ArkDB HAR package identity or bytecode/toolchain contract does not match its pin.');
  }
  member('package/Index.d.ets');
  member('package/ets/modules.abc');
  member('package/src/main/module.json');
  member('package/LICENSE');
  member('package/README.OpenSource');
  return pin;
}

async function json5(root, path) {
  const { bytes } = await readFileWithin(root, path);
  return parseJson5Document(new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    { rejectDuplicateKeys: true });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const pin = await checkArkDbDriver();
    console.log(`ArkDB ${pin.packageName}@${pin.version} HAR dependency verified.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
