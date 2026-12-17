import { isDeepStrictEqual } from 'node:util';
import { inspectArchive, integer, object, parseJsonDocument, relativePath } from '../shared/release-io.mjs';
import { validateIdentity } from './release-credentials.mjs';

const MAX_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const DIGEST = /^(?!0{64}$)[a-f0-9]{64}$/;
const APP_FIELDS = ['bundleName', 'vendor', 'versionName', 'versionCode', 'product', 'buildMode'];
const DEVICES = ['tablet', '2in1'];

export function inspectAppArchive(bytes, expectedApplication) {
  const application = validateApplication(expectedApplication);
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_BYTES) {
    throw new Error('APP archive exceeds its input limit.');
  }
  let remainingBytes = MAX_BYTES;
  let remainingEntries = MAX_ENTRIES;
  const unpack = (content) => {
    const entries = inspectArchive(content, {
      format: 'zip', maximumEntries: remainingEntries, maximumExpandedBytes: remainingBytes,
      maximumEntryBytes: remainingBytes
    });
    remainingEntries -= entries.length;
    remainingBytes -= entries.reduce((sum, entry) => sum + entry.bytes.length, 0);
    return entries;
  };
  const entries = unpack(bytes);
  const pack = document(entries, 'pack.info');
  const packages = pack.packages;
  const summary = pack.summary;
  if (!Array.isArray(packages) || !Array.isArray(summary?.modules) || packages.length < 1 ||
      packages.length > 64 || summary.modules.length !== packages.length ||
      summary.app?.bundleName !== application.bundleName || summary.app?.bundleType !== 'app' ||
      summary.app?.version?.code !== application.versionCode ||
      summary.app?.version?.name !== application.versionName) {
    throw new Error('APP pack.info does not describe the approved release.');
  }
  const files = new Set(['pack.info']);
  if (entries.some((entry) => entry.path === 'pac.json')) {
    object(document(entries, 'pac.json'), 'APP pac.json');
    files.add('pac.json');
  }
  const names = new Set();
  const modules = [];
  const requestedPermissions = new Set();
  for (const pkg of packages) {
    if (typeof pkg?.name !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(pkg.name) ||
        !['entry', 'feature', 'shared'].includes(pkg.moduleType) ||
        pkg.deliveryWithInstall !== true || !sameDevices(pkg.deviceType)) {
      throw new Error('APP package declaration is unsupported.');
    }
    const fileName = `${pkg.name}.${pkg.moduleType === 'shared' ? 'hsp' : 'hap'}`;
    if (files.has(fileName)) throw new Error('APP package declaration is duplicated.');
    files.add(fileName);
    const entry = entries.find((value) => value.path === fileName && value.type === 'file');
    if (!entry || entry.bytes.length === 0) throw new Error('APP module is missing.');
    const contents = unpack(entry.bytes);
    const descriptor = document(contents, 'module.json');
    const app = descriptor.app;
    const module = descriptor.module;
    const declared = summary.modules.filter((value) => value?.distro?.moduleName === module?.name);
    if (!app || !module || typeof module.name !== 'string' || !/^[A-Za-z0-9_]{1,128}$/.test(module.name) ||
        names.has(module.name) || declared.length !== 1 ||
        APP_FIELDS.filter((field) => field !== 'product').some((field) => app[field] !== application[field]) ||
        app.debug !== false || app.bundleType !== 'app' || app.apiReleaseType !== 'Release' ||
        app.compileSdkVersion !== '26.0.0.105' || app.minAPIVersion !== 60101024 ||
        app.targetAPIVersion !== 60101024 || module.type !== pkg.moduleType ||
        module.installationFree !== false || module.deliveryWithInstall !== true ||
        !sameDevices(module.deviceTypes)) {
      throw new Error('APP module identity, release configuration or device scope does not match.');
    }
    const { distro, apiVersion, deviceType } = declared[0];
    if (distro.moduleType !== module.type || distro.installationFree !== false ||
        distro.deliveryWithInstall !== true || !sameDevices(deviceType) ||
        apiVersion?.compatible !== 24 || apiVersion?.target !== 24 ||
        apiVersion?.releaseType !== 'Release' || !isDeepStrictEqual(document(contents, 'pack.info'), pack) ||
        !contents.some((value) => value.path === 'ets/modules.abc' && value.bytes.length > 0) ||
        !contents.some((value) => value.path === 'resources.index' && value.bytes.length > 0)) {
      throw new Error('APP module inventory or API-24 metadata is inconsistent.');
    }
    names.add(module.name);
    if (module.requestPermissions !== undefined) {
      if (!Array.isArray(module.requestPermissions)) {
        throw new Error('APP module permission declarations must be an array.');
      }
      const modulePermissions = new Set();
      for (const permission of module.requestPermissions) {
        if (typeof permission?.name !== 'string' ||
            !/^[A-Za-z][A-Za-z0-9_.]{0,255}$/.test(permission.name) ||
            modulePermissions.has(permission.name)) {
          throw new Error('APP module permission declarations are invalid or duplicated.');
        }
        modulePermissions.add(permission.name);
        requestedPermissions.add(permission.name);
      }
    }
    modules.push({ fileName, name: module.name, type: module.type, deviceTypes: [...DEVICES] });
  }
  if (modules.filter((value) => value.type === 'entry').length !== 1 ||
      entries.length !== files.size || entries.some((entry) => entry.type !== 'file' || !files.has(entry.path))) {
    throw new Error('APP must contain exactly its declared modules and packaging metadata.');
  }
  return { application, modules, requestedPermissions: [...requestedPermissions].sort() };
}

export function createAppManifest({ identity, application, artifact, signature }) {
  return validateAppManifest({
    schemaVersion: 1, identity: validateIdentity(identity),
    application: validateApplication(application),
    artifact: { role: artifact.role, fileName: artifact.fileName,
      byteLength: artifact.byteLength, sha256: artifact.sha256 },
    signature, published: false
  }, { signed: signature !== null });
}

export function validateAppManifest(value, { signed }) {
  fields(value, ['schemaVersion', 'identity', 'application', 'artifact', 'signature', 'published'], 'APP manifest');
  fields(value.identity, ['releaseTag', 'tagObject', 'sourceCommit', 'sourceFingerprint'], 'APP release identity');
  const identity = validateIdentity(value.identity);
  const application = validateApplication(value.application);
  const artifact = value.artifact;
  fields(artifact, ['role', 'fileName', 'byteLength', 'sha256'], 'APP artifact');
  if (typeof signed !== 'boolean' || value.schemaVersion !== 1 || value.published !== false ||
      identity.releaseTag !== `v${application.versionName}` || artifact.role !== 'app' ||
      typeof artifact.fileName !== 'string' || artifact.fileName.includes('/') ||
      !artifact.fileName.endsWith('.app') || !DIGEST.test(artifact.sha256)) {
    throw new Error('APP manifest identity, artifact or publication state is invalid.');
  }
  relativePath(artifact.fileName);
  integer(artifact.byteLength, 'APP artifact bytes', MAX_BYTES);
  let signature = null;
  if (signed) {
    fields(value.signature, ['state', 'signerSha256', 'profileSha256', 'verifier'], 'APP signature');
    if (value.signature.state !== 'signed' || !DIGEST.test(value.signature.signerSha256) ||
        !DIGEST.test(value.signature.profileSha256) ||
        value.signature.verifier !== 'harmonyos-hap-sign-tool-26.0.0.105') {
      throw new Error('APP manifest requires the supported verified signature identity.');
    }
    signature = { ...value.signature };
  } else if (value.signature !== null) {
    throw new Error('An unsigned APP manifest cannot claim signature verification.');
  }
  return { schemaVersion: 1, identity, application, artifact: { ...artifact }, signature, published: false };
}

function validateApplication(value) {
  fields(value, APP_FIELDS, 'APP application');
  if (typeof value.bundleName !== 'string' || value.bundleName.length > 128 ||
      !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value.bundleName) ||
      typeof value.vendor !== 'string' || value.vendor.trim() === '' || value.vendor.length > 128 ||
      /[\u0000-\u001f\u007f]/u.test(value.vendor) || typeof value.versionName !== 'string' ||
      !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(value.versionName) ||
      value.versionName.length > 128 || value.product !== 'default' || value.buildMode !== 'release') {
    throw new Error('APP application must identify a supported default release.');
  }
  integer(value.versionCode, 'APP versionCode', 2147483647);
  return Object.fromEntries(APP_FIELDS.map((key) => [key, value[key]]));
}

function fields(value, keys, label) {
  object(value, label);
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new Error(`${label} has missing or unexpected fields.`);
  }
}

function document(entries, path) {
  const entry = entries.find((value) => value.path === path && value.type === 'file');
  if (!entry || entry.bytes.length > 1024 * 1024) throw new Error(`APP metadata ${path} is missing or oversized.`);
  return object(parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes), path), path);
}

function sameDevices(value) {
  return Array.isArray(value) && value.length === DEVICES.length &&
    new Set(value).size === DEVICES.length && DEVICES.every((device) => value.includes(device));
}
