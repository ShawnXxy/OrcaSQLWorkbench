import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

export function blockedReleasePrerequisites() {
  return {
    schemaVersion: 1, status: 'blocked',
    enablement: { signingVariable: 'RELEASE_SIGNING_ENABLED',
      appGalleryVariable: 'RELEASE_AGC_ENABLED', enabledValue: 'true' },
    tagVersionPolicy: { approved: false, tagPattern: null, versionNameMapping: null,
      versionCodeMapping: null, maximumVersionCode: null, preReleasePolicy: null,
      updateCorePackageVersion: null, references: [] },
    githubRelease: { approved: false, idempotencyRule: null, references: [] },
    signing: { approved: false, configurationFields: [], fileTypes: [], secretNames: [],
      encoding: null, materializationProcedure: null, cleanupProcedure: null,
      verificationCommand: null, primaryMechanism: null, fallbackMechanism: null,
      fallbackTrigger: null, references: [] },
    appGallery: { approved: false, applicationId: null, vendor: null, destination: null,
      acceptedArtifactType: null, secretNames: [], clientIdentity: null,
      authenticationProcedure: null, endpoints: [], artifactSizeLimitBytes: null,
      retryableStatuses: [], maximumRetries: null, idempotencyRule: null, successStatus: null,
      successVerification: null, references: [] }
  };
}

export function manualAppPrerequisites() {
  return {
    ...blockedReleasePrerequisites(),
    applicationIdentity: {
      approved: true, bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', artifactType: 'app',
      references: ['synthetic manual application approval']
    },
    localAppBuild: {
      approved: true, source: 'installed-deveco', platform: 'win32', sdkVersion: '26.0.0.105',
      apiLevel: 26, product: 'default', buildMode: 'release', references: ['synthetic local build approval']
    },
    tagVersionPolicy: {
      approved: true, tagPattern: '^v(?<versionName>0\\.1\\.0)$',
      versionNameMapping: '{"capture":"versionName"}',
      versionCodeMapping: '{"values":{"v0.1.0":1000001}}',
      maximumVersionCode: 2147483647, preReleasePolicy: 'reject', updateCorePackageVersion: false,
      references: ['synthetic explicit preview mapping']
    }
  };
}

export function makeZip(entries, zip64 = false) {
  const files = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const bytes = Buffer.from(entry.data ?? 'fixture');
    const compressed = deflateRawSync(bytes);
    const checksum = entry.badCrc ? 0 : crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    files.push(local, name, compressed);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(0x0314, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(entry.flags ?? 0x800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(bytes.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const ending = [];
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(entries.length), 24);
    record.writeBigUInt64LE(BigInt(entries.length), 32);
    record.writeBigUInt64LE(BigInt(directory.length), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    ending.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, ...ending, end]);
}

export function makeHar(entries) {
  const chunks = [];
  for (const { name, data } of entries) {
    const bytes = Buffer.from(data);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write('0000600', 100);
    header.write(bytes.length.toString(8).padStart(11, '0'), 124);
    header.fill(32, 148, 156);
    header.write('0', 156);
    header.write('ustar', 257);
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0'), 148);
    header[154] = 0;
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

export function makeApp(options = {}) {
  const app = {
    bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0', versionCode: 1000001,
    buildMode: 'release', debug: false, minAPIVersion: 60101024, targetAPIVersion: 60101024,
    compileSdkVersion: '26.0.0.105', apiReleaseType: 'Release', bundleType: 'app',
    ...options.moduleApp
  };
  const devices = options.devices ?? ['tablet', '2in1'];
  const summary = {
    app: { bundleName: 'dev.orcas.orcasql', bundleType: 'app',
      version: { name: '0.1.0', code: options.packVersionCode ?? 1000001, build: '1' } },
    modules: [{
      distro: { moduleName: 'entry', moduleType: 'entry', installationFree: false, deliveryWithInstall: true },
      deviceType: ['tablet', '2in1'], apiVersion: { compatible: 24, target: 24, releaseType: 'Release' }
    }]
  };
  const packages = [{ name: 'entry-default', moduleType: 'entry', deliveryWithInstall: true,
    deviceType: ['tablet', '2in1'] }];
  if (options.duplicatePackage) packages.push({ ...packages[0] });
  if (options.duplicateModule) summary.modules.push({ ...summary.modules[0] });
  const pack = options.packJson ?? JSON.stringify({ summary, packages });
  const hap = makeZip([
    { name: 'module.json', data: options.moduleJson ?? JSON.stringify({ app, module: {
      name: options.moduleName ?? 'entry', type: 'entry', deviceTypes: devices,
      installationFree: false, deliveryWithInstall: true,
      ...(options.requestPermissions === undefined ? {} : { requestPermissions: options.requestPermissions })
    } }) },
    { name: 'pack.info', data: pack }, { name: 'ets/modules.abc', data: 'fixture-bytecode' },
    { name: 'resources.index', data: 'fixture-resource-index' }
  ]);
  const entries = [
    { name: 'entry-default.hap', data: hap }, { name: 'pack.info', data: pack },
    { name: 'pac.json', data: '{"dataProcess":[],"specialAPIs":[]}' }
  ].filter((entry) => entry.name !== options.missing);
  if (options.extra) entries.push(options.extra);
  return makeZip(entries);
}
