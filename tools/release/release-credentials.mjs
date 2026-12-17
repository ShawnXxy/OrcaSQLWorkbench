import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as filesystem from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const DIGEST = /^(?!0{64}$)[a-f0-9]{64}$/;
const COMMIT = /^(?!0{40}$)[a-f0-9]{40}$/;
const FILE_NAME = /^(?!\.{1,2}$)[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const MAX_SECRET_BYTES = 1024 * 1024;
// Local engineering bound shared with archive/HDC handling, not a Huawei platform limit.
export const MAX_SIGNING_ARTIFACT_BYTES = 512 * 1024 * 1024;
// Matches the campaign executor's document read and candidate-write bound.
const MAX_CAMPAIGN_BYTES = 4 * 1024 * 1024;
const BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), 'byteLength').get;
const PROVIDER_FAILURES = new Map(Object.entries({
  RELEASE_POLICY_CHANGED: 'Release approval policy changed after admission',
  RELEASE_INPUT_INVALID: 'Release operation input is invalid',
  RELEASE_PROVIDER_REQUIRED: 'A verified release provider adapter is required',
  RELEASE_PROVIDER_INVALID: 'Release provider returned an invalid result',
  RELEASE_PROVIDER_FAILED: 'Release provider operation failed; untrusted diagnostics are suppressed',
  RELEASE_CONTRACT_INVALID: 'The approved release contract is invalid',
  RELEASE_ROOT_MISMATCH: 'Release adapter root must match the admitted repository',
  RELEASE_IDENTITY_INVALID: 'The release identity is invalid',
  RELEASE_IDENTITY_CHANGED: 'The release identity differs from the requested annotated tag',
  RELEASE_ARTIFACT_INVALID: 'Release artifact must be a nonempty regular HAP or APP with a valid identity',
  RELEASE_ARTIFACT_CHANGED: 'Release artifact differs from its expected identity',
  RELEASE_ARTIFACT_IO: 'Cannot read the regular release artifact',
  RELEASE_ARTIFACT_TOO_LARGE: 'Release artifact exceeds its applicable size limit',
  RELEASE_OUTPUT_IO: 'Cannot inspect the release output',
  RELEASE_OUTPUT_EXISTS: 'Release output already exists; never overwrite or sign twice',
  RELEASE_CREDENTIAL_INVALID: 'Signing credentials are invalid or unavailable',
  RELEASE_PRIVATE_ACL_REQUIRED: 'Verified private Windows directory access is required',
  RELEASE_PRIVATE_DIRECTORY: 'Credential workspace is not a verified private directory',
  RELEASE_PRIVATE_FILE: 'Credential files must be exclusive private regular files',
  RELEASE_SIGNING_FAILED: 'Signing failed; sensitive diagnostics are suppressed',
  RELEASE_CLEANUP_FAILED: 'Private workspace cleanup failed; operator cleanup is required',
  RELEASE_COMMAND_INVALID: 'Release process command is invalid',
  RELEASE_PROCESS_TIMEOUT: 'Signing process exceeded its time bound',
  RELEASE_PROCESS_OUTPUT_LIMIT: 'Signing process exceeded its output bound',
  RELEASE_PROCESS_FAILED: 'Signing process did not complete successfully; output is suppressed',
  RELEASE_SIGNATURE_INVALID: 'Signature verification did not match the artifact and approved signer',
  RELEASE_PROFILE_PERMISSION_MISSING:
    'Release Profile lacks AppGallery ACL ohos.permission.FILE_ACCESS_PERSIST; request an updated Profile in AGC',
  RELEASE_EVIDENCE_REQUIRED: 'Executed campaign and matching signed-smoke evidence are required before publication',
  RELEASE_SDK_UNSUPPORTED: 'Configured SDK tools do not match the supported signing contract',
  RELEASE_FALLBACK_REFUSED: 'The approved pre-signing fallback condition was not confirmed',
  RELEASE_UNSIGNED_LAYOUT_INVALID: 'Unsigned package does not have a valid unambiguous ZIP envelope',
  RELEASE_PRIMARY_UNAVAILABLE: 'Primary signing is unavailable without an approved fallback trigger',
  RELEASE_AUTH_INVALID: 'AppGallery authentication returned an invalid token or expiry',
  RELEASE_AUTH_EXPIRED: 'AppGallery token expired; no further request was sent',
  RELEASE_RESPONSE_INVALID: 'AppGallery provider returned an invalid response',
  RELEASE_UPLOAD_ORIGIN: 'Upload destination is outside the approved contract',
  RELEASE_UPLOAD_MISMATCH: 'Uploaded size or digest differs from the signed artifact',
  RELEASE_PUBLICATION_CONFLICT: 'Publication record differs from the requested release identity',
  RELEASE_PUBLICATION_FAILED: 'Provider reported a terminal publication failure',
  RELEASE_PUBLICATION_UNVERIFIED: 'Independent publication verification did not confirm success',
  RELEASE_POLL_LIMIT: 'Publication did not reach success within the poll bound',
  RELEASE_ENDPOINT_INVALID: 'Provider endpoint must use approved HTTPS without embedded credentials',
  RELEASE_DEADLINE: 'Publication exceeded its duration bound',
  RELEASE_REQUEST_TIMEOUT: 'AppGallery request timed out; ambiguous mutations are not blindly retried',
  RELEASE_REQUEST_FAILED: 'AppGallery request failed or exhausted its approved safe retry bound'
}).map(([code, message]) => [code, Object.freeze({ code, message })]));
export const SDK_SIGNING_PROVIDER_ID = 'harmonyos-sdk-hap-sign-tool-v1';
const PRIVATE_ACL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$path = $env:ORCASQL_PRIVATE_DIRECTORY
$directory = [System.IO.DirectoryInfo]::new($path)
if (!$directory.Exists -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
    $directory.GetFileSystemInfos().Count -ne 0) { throw 'Expected a new empty directory' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.SetOwner($sid)
$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,
    [Security.AccessControl.FileSystemRights]::FullControl,
    ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
     [Security.AccessControl.InheritanceFlags]::ObjectInherit),
    [Security.AccessControl.PropagationFlags]::None,
    [Security.AccessControl.AccessControlType]::Allow)
$acl.AddAccessRule($rule)
$directory.SetAccessControl($acl)
$actual = $directory.GetAccessControl()
$rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if (!$actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or
    $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].IsInherited -or
    $rules[0].AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
    $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
    $rules[0].InheritanceFlags -ne $rule.InheritanceFlags -or
    $rules[0].PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None) {
    throw 'Private directory ACL did not verify'
}
[Console]::Out.Write('{"restricted":true,"verified":true}')
`;

export class ReleaseOperationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReleaseOperationError';
    this.code = code;
  }
}

export function requireRelease(condition, code, message) {
  if (!condition) throw new ReleaseOperationError(code, message);
}

export function boundedInteger(value, minimum, maximum, label) {
  requireRelease(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    'RELEASE_INPUT_INVALID', `${label} is outside its supported bound`);
  return value;
}

export async function resolveOperationAdapter(adapter) {
  try {
    const value = typeof adapter === 'function' ? await adapter() : adapter;
    requireRelease(value !== null && typeof value === 'object',
      'RELEASE_PROVIDER_REQUIRED', 'A verified release provider adapter is required');
    requireRelease(value.input?.schemaVersion === 1 && typeof value.root === 'string' &&
      isAbsolute(value.root), 'RELEASE_INPUT_INVALID', 'An absolute root and version 1 input are required');
    if (value.provider === undefined && value.input.binding?.providerId === SDK_SIGNING_PROVIDER_ID) {
      const { createSdkSigningAdapter } = await import('./sdk-signing-provider.mjs');
      return createSdkSigningAdapter(value);
    }
    requireRelease(value.provider !== null && typeof value.provider === 'object',
      'RELEASE_PROVIDER_REQUIRED',
      'A verified SDK or AppGallery provider binding is required; no default binding is configured');
    return value;
  } catch (error) {
    throw sanitizeProviderError(error);
  }
}

export function requireProviderMethods(provider, methods) {
  let complete;
  try {
    complete = methods.every((method) => typeof provider[method] === 'function');
  } catch (error) {
    throw sanitizeProviderError(error);
  }
  requireRelease(complete,
    'RELEASE_PROVIDER_REQUIRED', 'The verified provider binding is incomplete');
}

export async function readApprovedContract(root, section, binding, verifyRoot) {
  await verifyRoot?.();
  let document;
  let failure;
  try {
    const { readJsonWithin } = await import('../shared/release-io.mjs');
    document = await readJsonWithin(root, 'release/config/release-prerequisites.json');
  } catch {
    failure = new ReleaseOperationError('RELEASE_CONTRACT_INVALID', 'Cannot read the approved release contract');
  }
  await verifyRoot?.();
  if (failure !== undefined) throw failure;
  const contract = document?.[section];
  requireRelease(document?.schemaVersion === 1 && contract?.approved === true &&
    Array.isArray(contract.references) && typeof binding?.reference === 'string' &&
    contract.references.includes(binding.reference),
  'RELEASE_CONTRACT_INVALID', 'The provider binding must name an approved contract reference');
  return contract;
}

export function validateIdentity(identity) {
  requireRelease(identity !== null && typeof identity === 'object',
    'RELEASE_IDENTITY_INVALID', 'A release identity record is required');
  const { releaseTag, tagObject, sourceCommit, sourceFingerprint } = identity;
  requireRelease(typeof releaseTag === 'string' && /^[A-Za-z0-9._-]+$/.test(releaseTag) &&
    typeof tagObject === 'string' && COMMIT.test(tagObject) &&
    typeof sourceCommit === 'string' && COMMIT.test(sourceCommit) &&
    typeof sourceFingerprint === 'string' && DIGEST.test(sourceFingerprint),
  'RELEASE_IDENTITY_INVALID', 'An annotated tag object, source commit, and source fingerprint are required');
  return { releaseTag, tagObject, sourceCommit, sourceFingerprint };
}

export function sameIdentity(expected, actual) {
  const identity = validateIdentity(actual);
  requireRelease(['releaseTag', 'tagObject', 'sourceCommit', 'sourceFingerprint']
    .every((field) => identity[field] === expected[field]),
  'RELEASE_IDENTITY_CHANGED', 'The release identity differs from the requested annotated tag');
  return identity;
}

export function validateArtifact(artifact) {
  requireRelease(artifact !== null && typeof artifact === 'object' &&
    ['hap', 'app'].includes(artifact.role) && typeof artifact.path === 'string' && isAbsolute(artifact.path) &&
    FILE_NAME.test(artifact.fileName) && basename(artifact.path) === artifact.fileName &&
    artifact.fileName.endsWith(`.${artifact.role}`) &&
    DIGEST.test(artifact.sha256) && Number.isSafeInteger(artifact.byteLength) &&
    artifact.byteLength > 0,
  'RELEASE_ARTIFACT_INVALID', 'A matching HAP or APP path, file name, byte length, and SHA-256 are required');
  return {
    role: artifact.role, path: artifact.path, fileName: artifact.fileName,
    byteLength: artifact.byteLength, sha256: artifact.sha256
  };
}

function providerErrorCode(error) {
  try {
    // Error classes and accessors are provider-controlled; only inspect an own data value.
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
      const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
      if (descriptor !== undefined && Object.hasOwn(descriptor, 'value') &&
        typeof descriptor.value === 'string') {
        return descriptor.value;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function hasProviderErrorCode(error, code) {
  return typeof code === 'string' && providerErrorCode(error) === code;
}

export function sanitizeProviderError(error, fallbackCode = 'RELEASE_PROVIDER_FAILED') {
  const failure = PROVIDER_FAILURES.get(providerErrorCode(error)) ?? PROVIDER_FAILURES.get(fallbackCode) ??
    PROVIDER_FAILURES.get('RELEASE_PROVIDER_FAILED');
  return new ReleaseOperationError(failure.code, failure.message);
}

export async function providerCall(_label, operation, validate) {
  try {
    requireRelease(validate === undefined || typeof validate === 'function',
      'RELEASE_PROVIDER_INVALID', 'Provider result validation must be a function');
    const value = await operation();
    if (validate !== undefined) return await validate(value);
    requireRelease(value === null ||
      (typeof value !== 'object' && typeof value !== 'function') ||
      (ArrayBuffer.isView(value) && Buffer.isBuffer(value)),
    'RELEASE_PROVIDER_INVALID', 'Provider object results require an operation-specific validator');
    return value;
  } catch (error) {
    throw sanitizeProviderError(error);
  }
}

export function takeProviderBuffer(value, maximumBytes, code = 'RELEASE_CREDENTIAL_INVALID') {
  const owned = ArrayBuffer.isView(value) && Buffer.isBuffer(value);
  try {
    boundedInteger(maximumBytes, 1, MAX_SECRET_BYTES, 'Provider Buffer size');
    requireRelease(owned, code, 'Provider must transfer a bounded nonempty Buffer');
    const byteLength = BUFFER_BYTE_LENGTH.call(value);
    requireRelease(byteLength > 0 && byteLength <= maximumBytes,
      code, 'Provider Buffer exceeds its supported size');
    const bytes = Buffer.alloc(byteLength);
    // Native typed-array methods do not dispatch provider-owned Buffer properties.
    Uint8Array.prototype.set.call(bytes, value);
    return bytes;
  } finally {
    if (owned) Uint8Array.prototype.fill.call(value, 0);
  }
}

export async function inspectSigningArtifact(value, fs = filesystem) {
  try {
    const artifact = validateArtifact(value);
    await regularArtifactSnapshot(artifact.path, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
    return artifact;
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_ARTIFACT_IO');
  }
}

function requireArtifactSize(metadata, maximumBytes) {
  requireRelease(metadata.size <= BigInt(maximumBytes),
    'RELEASE_ARTIFACT_TOO_LARGE', 'Release artifact exceeds its applicable size limit');
}

async function regularArtifactSnapshot(path, expected, fs, maximumBytes) {
  boundedInteger(maximumBytes, 1, Number.MAX_SAFE_INTEGER, 'Artifact byte limit');
  requireRelease(typeof path === 'string' && isAbsolute(path),
    'RELEASE_ARTIFACT_INVALID', 'Artifact paths must be absolute');
  requireRelease(expected === undefined || expected.byteLength <= maximumBytes,
    'RELEASE_ARTIFACT_TOO_LARGE', 'Release artifact exceeds its applicable size limit');
  const before = await fs.lstat(path, { bigint: true });
  requireRelease(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n &&
    before.size > 0n && before.size <= BigInt(Number.MAX_SAFE_INTEGER),
  'RELEASE_ARTIFACT_INVALID', 'Artifact must be a nonempty regular single-link file');
  requireArtifactSize(before, maximumBytes);
  if (expected !== undefined) {
    requireRelease(before.size === BigInt(expected.byteLength), 'RELEASE_ARTIFACT_CHANGED',
      'Artifact byte length differs from the expected identity');
  }
  return before;
}

export async function hashRegularArtifact(path, expected, fs = filesystem, maximumBytes = Number.MAX_SAFE_INTEGER) {
  return readRegularArtifact(path, expected, fs, maximumBytes);
}

export async function readSigningArtifactBytes(artifact, fs = filesystem) {
  validateArtifact(artifact);
  boundedInteger(artifact.byteLength, 1, MAX_SIGNING_ARTIFACT_BYTES, 'Signing artifact bytes');
  const bytes = Buffer.alloc(artifact.byteLength);
  await readRegularArtifact(artifact.path, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES,
    (chunk, offset) => { bytes.set(chunk, offset); });
  return bytes;
}

async function readRegularArtifact(path, expected, fs, maximumBytes, consume) {
  let handle;
  try {
    const before = await regularArtifactSnapshot(path, expected, fs, maximumBytes);
    handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat({ bigint: true });
    requireArtifactSize(opened, maximumBytes);
    requireRelease(sameFile(before, opened), 'RELEASE_ARTIFACT_CHANGED',
      'Artifact changed while opening it');
    const buffer = Buffer.alloc(64 * 1024);
    const hash = createHash('sha256');
    let byteLength = 0;
    const size = Number(before.size);
    while (byteLength < size) {
      const requested = Math.min(buffer.length, size - byteLength);
      const { bytesRead } = await handle.read(buffer, 0, requested, byteLength);
      requireRelease(Number.isInteger(bytesRead) && bytesRead > 0 && bytesRead <= requested,
        'RELEASE_ARTIFACT_CHANGED', 'Artifact read did not match its bounded extent');
      hash.update(buffer.subarray(0, bytesRead));
      if (consume !== undefined) await consume(buffer.subarray(0, bytesRead), byteLength);
      byteLength += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const named = await fs.lstat(path, { bigint: true });
    requireArtifactSize(after, maximumBytes);
    requireArtifactSize(named, maximumBytes);
    requireRelease(sameFile(before, after) && sameFile(before, named),
      'RELEASE_ARTIFACT_CHANGED', 'Artifact changed while hashing');
    const sha256 = hash.digest('hex');
    requireRelease(expected === undefined || sha256 === expected.sha256,
      'RELEASE_ARTIFACT_CHANGED', 'Artifact SHA-256 differs from the expected identity');
    return { fileName: basename(path), byteLength, sha256 };
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_ARTIFACT_IO');
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        throw new ReleaseOperationError('RELEASE_ARTIFACT_IO', 'Cannot close the release artifact');
      }
    }
  }
}

async function copySigningArtifact(source, destination, artifact, fs) {
  let output;
  try {
    await regularArtifactSnapshot(source, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
    output = await fs.open(destination,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
    const created = await output.stat({ bigint: true });
    requireRelease(created.isFile() && created.nlink === 1n && created.size === 0n,
      'RELEASE_ARTIFACT_INVALID', 'Staged input must be an empty exclusive regular file');
    await readRegularArtifact(source, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES, async (bytes, position) => {
      let written = 0;
      while (written < bytes.length) {
        const { bytesWritten } = await output.write(bytes, written, bytes.length - written, position + written);
        requireRelease(Number.isInteger(bytesWritten) && bytesWritten > 0 && bytesWritten <= bytes.length - written,
          'RELEASE_ARTIFACT_IO', 'Cannot write the complete bounded signing input');
        written += bytesWritten;
      }
    });
    await output.sync();
    const after = await output.stat({ bigint: true });
    requireArtifactSize(after, MAX_SIGNING_ARTIFACT_BYTES);
    requireRelease(after.isFile() && after.nlink === 1n && after.ino === created.ino &&
      after.dev === created.dev && after.size === BigInt(artifact.byteLength),
    'RELEASE_ARTIFACT_CHANGED', 'Staged input changed during the bounded copy');
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_ARTIFACT_IO');
  } finally {
    if (output !== undefined) {
      try {
        await output.close();
      } catch {
        throw new ReleaseOperationError('RELEASE_ARTIFACT_IO', 'Cannot close the bounded signing input');
      }
    }
  }
}

function sameFile(left, right) {
  return right.isFile() && !right.isSymbolicLink() && typeof right.ino === 'bigint' &&
    left.nlink === 1n && right.nlink === 1n &&
    left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

export async function requireAbsent(path, fs = filesystem) {
  try {
    await fs.lstat(path);
  } catch (error) {
    if (hasProviderErrorCode(error, 'ENOENT')) return;
    throw sanitizeProviderError(error, 'RELEASE_OUTPUT_IO');
  }
  throw new ReleaseOperationError('RELEASE_OUTPUT_EXISTS', 'Release output already exists; never overwrite or sign twice');
}

function validateSecretNames(names) {
  requireRelease(Array.isArray(names) && names.length <= 32 &&
    names.every((name) => typeof name === 'string' && SECRET_NAME.test(name)) &&
    new Set(names).size === names.length,
  'RELEASE_CREDENTIAL_INVALID', 'Approved secret names must be unique explicit environment names');
}

export async function usingSecrets(names, readSecret, operation) {
  validateSecretNames(names);
  requireRelease(names.length === 0 || typeof readSecret === 'function',
    'RELEASE_PROVIDER_REQUIRED', 'An explicit approved-name secret reader is required');
  const values = new Map();
  try {
    for (const name of names) {
      const value = await providerCall('Credential read', () => readSecret(name),
        (result) => takeProviderBuffer(result, MAX_SECRET_BYTES));
      values.set(name, value);
    }
    return await operation(values);
  } finally {
    for (const value of values.values()) value.fill(0);
    values.clear();
  }
}

export function validateCredentialFiles(files, approvedNames) {
  validateSecretNames(approvedNames);
  requireRelease(Array.isArray(files) && files.length <= 32,
    'RELEASE_CREDENTIAL_INVALID', 'Credential file descriptors are required');
  const names = new Set();
  const paths = new Set();
  for (const file of files) {
    requireRelease(file !== null && typeof file === 'object' &&
      approvedNames.includes(file.secretName) && !names.has(file.secretName) &&
      privateFileName(file.fileName) && !paths.has(file.fileName.toLowerCase()) &&
      ['base64', 'utf8'].includes(file.encoding),
    'RELEASE_CREDENTIAL_INVALID', 'Credential files must use distinct safe names and approved secrets');
    boundedInteger(file.maximumBytes, 1, MAX_SECRET_BYTES, 'Credential file size');
    names.add(file.secretName);
    paths.add(file.fileName.toLowerCase());
  }
}

function privateFileName(name) {
  return typeof name === 'string' && FILE_NAME.test(name) && !name.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

function decodeCredential(value, descriptor) {
  let decoded;
  if (descriptor.encoding === 'base64') {
    const encoded = value.toString('ascii');
    requireRelease(value.every((byte) => byte < 128) &&
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded),
    'RELEASE_CREDENTIAL_INVALID', 'Credential base64 must be canonical and unwrapped');
    decoded = Buffer.from(encoded, 'base64');
    if (decoded.toString('base64') !== encoded) {
      decoded.fill(0);
      throw new ReleaseOperationError('RELEASE_CREDENTIAL_INVALID', 'Credential base64 is not canonical');
    }
  } else {
    const text = new TextDecoder('utf-8', { fatal: true });
    try {
      text.decode(value);
    } catch {
      throw new ReleaseOperationError('RELEASE_CREDENTIAL_INVALID', 'Credential text must be valid UTF-8');
    }
    decoded = Buffer.from(value);
  }
  if (decoded.length === 0 || decoded.length > descriptor.maximumBytes) {
    decoded.fill(0);
    throw new ReleaseOperationError('RELEASE_CREDENTIAL_INVALID', 'Decoded credential size is outside its bound');
  }
  return decoded;
}

export async function withCredentialFiles(options, operation) {
  const {
    temporaryDirectory, files, approvedNames, readSecret,
    fs = filesystem, platform = process.platform, protectDirectory = protectWindowsDirectory
  } = options;
  validateCredentialFiles(files, approvedNames);
  requireRelease(typeof temporaryDirectory === 'string' && isAbsolute(temporaryDirectory),
    'RELEASE_INPUT_INVALID', 'An explicit absolute temporary directory is required');
  requireRelease(platform !== 'win32' || typeof protectDirectory === 'function',
    'RELEASE_PRIVATE_ACL_REQUIRED',
    'Windows requires an approved private-directory ACL restriction and verification binding');
  let directory;
  let identity;
  let result;
  let failure;
  try {
    const parent = await fs.realpath(temporaryDirectory);
    requireRelease(relative(resolve(temporaryDirectory), parent) === '',
      'RELEASE_PRIVATE_DIRECTORY', 'Temporary directory must not traverse a symbolic link or junction');
    directory = await fs.mkdtemp(join(parent, 'orcasql-signing-'));
    identity = await fs.lstat(directory, { bigint: true });
    requireRelease(identity.isDirectory() && !identity.isSymbolicLink(),
      'RELEASE_PRIVATE_DIRECTORY', 'Credential workspace is not a private directory');
    if (platform === 'win32') {
      await providerCall('Private ACL setup', () => protectDirectory(directory), (value) => {
        const restricted = value?.restricted;
        requireRelease(restricted === true, 'RELEASE_PRIVATE_ACL_REQUIRED',
          'Private Windows ACL restriction must be verified before secret access');
        const verified = value.verified;
        requireRelease(verified === true, 'RELEASE_PRIVATE_ACL_REQUIRED',
          'Private Windows ACL restriction must be verified before secret access');
        return { restricted, verified };
      });
    } else {
      await fs.chmod(directory, 0o700);
      const protectedDirectory = await fs.lstat(directory);
      requireRelease((protectedDirectory.mode & 0o777) === 0o700,
        'RELEASE_PRIVATE_DIRECTORY', 'Credential workspace permissions must be owner-only');
    }
    const protectedIdentity = await fs.lstat(directory, { bigint: true });
    requireRelease(protectedIdentity.isDirectory() && !protectedIdentity.isSymbolicLink() &&
      protectedIdentity.dev === identity.dev && protectedIdentity.ino === identity.ino,
    'RELEASE_PRIVATE_DIRECTORY', 'Credential workspace changed during access restriction');
    const writePrivateFile = async (name, bytes) => {
      requireRelease(privateFileName(name) && Buffer.isBuffer(bytes) && bytes.length <= MAX_SECRET_BYTES,
        'RELEASE_CREDENTIAL_INVALID', 'Private files require a bounded Buffer and a simple file name');
      const path = join(directory, name);
      let handle;
      try {
        handle = await fs.open(path,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
        const metadata = await handle.stat();
        requireRelease(metadata.isFile() && metadata.nlink === 1,
          'RELEASE_PRIVATE_FILE', 'Credential files must be exclusive regular files');
        if (platform !== 'win32') {
          requireRelease((metadata.mode & 0o777) === 0o600,
            'RELEASE_PRIVATE_FILE', 'Credential file permissions must be owner-only');
        }
        await handle.writeFile(bytes);
        await handle.sync();
        return path;
      } finally {
        if (handle !== undefined) await handle.close();
      }
    };
    const credentialFiles = new Map();
    await usingSecrets(files.map((file) => file.secretName), readSecret, async (values) => {
      for (const file of files) {
        const decoded = decodeCredential(values.get(file.secretName), file);
        try {
          credentialFiles.set(file.secretName, await writePrivateFile(file.fileName, decoded));
        } finally {
          decoded.fill(0);
        }
      }
    });
    result = await operation({ directory, credentialFiles, writePrivateFile });
  } catch (error) {
    failure = sanitizeProviderError(error, 'RELEASE_SIGNING_FAILED');
  } finally {
    if (directory !== undefined) {
      try {
        const current = await fs.lstat(directory, { bigint: true });
        requireRelease(current.isDirectory() && !current.isSymbolicLink() &&
          current.dev === identity?.dev && current.ino === identity?.ino,
        'RELEASE_CLEANUP_FAILED', 'Refusing to clean a replaced credential workspace');
        await fs.rm(directory, { recursive: true, force: false, maxRetries: 2, retryDelay: 20 });
      } catch {
        failure = new ReleaseOperationError('RELEASE_CLEANUP_FAILED', failure
          ? 'Signing failed and private workspace cleanup also failed; operator cleanup is required'
          : 'Private workspace cleanup failed; operator cleanup is required');
      }
    }
  }
  if (failure !== undefined) throw failure;
  return result;
}

export async function protectWindowsDirectory(directory, {
  invoke = spawnSync, systemRoot = process.env.SystemRoot, fs = filesystem
} = {}) {
  requireRelease(typeof directory === 'string' && isAbsolute(directory) &&
    /^orcasql-signing-[A-Za-z0-9]+$/.test(basename(directory)) &&
    typeof systemRoot === 'string' && isAbsolute(systemRoot),
  'RELEASE_PRIVATE_ACL_REQUIRED', 'Private ACL setup requires a new credential workspace and Windows system root');
  let result;
  try {
    const before = await fs.lstat(directory, { bigint: true });
    requireRelease(before.isDirectory() && !before.isSymbolicLink() &&
      (await fs.readdir(directory)).length === 0 &&
      relative(directory, await fs.realpath(directory)) === '',
    'RELEASE_PRIVATE_ACL_REQUIRED', 'Private ACL setup only accepts a new empty regular workspace');
    result = invoke(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PRIVATE_ACL_SCRIPT
    ], {
      env: { SystemRoot: systemRoot, ORCASQL_PRIVATE_DIRECTORY: directory },
      shell: false, windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024,
      killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe']
    });
    const after = await fs.lstat(directory, { bigint: true });
    requireRelease(result?.status === 0 && result.signal === null && result.error === undefined &&
      result.stdout?.toString('utf8').trim() === '{"restricted":true,"verified":true}' &&
      after.isDirectory() && !after.isSymbolicLink() &&
      before.dev === after.dev && before.ino === after.ino,
    'RELEASE_PRIVATE_ACL_REQUIRED', 'Private Windows ACL restriction or independent read-back verification failed');
    return { restricted: true, verified: true };
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_PRIVATE_ACL_REQUIRED');
  } finally {
    for (const value of [result?.stdout, result?.stderr]) {
      if (Buffer.isBuffer(value)) value.fill(0);
    }
  }
}

export function runBoundedProcess(command, limits, invoke = spawnSync) {
  return inspectBoundedProcess(command, limits, ({ exitCode }) => ({ exitCode }), invoke);
}

function validateProcessCommand(command) {
  requireRelease(command !== null && typeof command === 'object',
    'RELEASE_COMMAND_INVALID', 'Signing commands require an explicit command record');
  const file = command.file;
  requireRelease(typeof file === 'string' && isAbsolute(file) &&
    !/\.(?:bat|cmd|ps1|sh)$/i.test(file) &&
    !/^(?:cmd|powershell|pwsh|sh|bash|dash|zsh|fish)(?:\.exe)?$/i.test(basename(file)),
  'RELEASE_COMMAND_INVALID', 'Signing commands require an absolute executable and argument array, never a shell');
  const suppliedArgs = command.args;
  requireRelease(Array.isArray(suppliedArgs), 'RELEASE_COMMAND_INVALID', 'Process arguments must be an array');
  const argumentCount = suppliedArgs.length;
  requireRelease(Number.isInteger(argumentCount) && argumentCount >= 0 && argumentCount <= 128,
    'RELEASE_COMMAND_INVALID', 'Process argument count exceeds its bound');
  const args = [];
  for (let index = 0; index < argumentCount; index++) {
    const value = suppliedArgs[index];
    requireRelease(typeof value === 'string' && value.length <= 32_768 && !value.includes('\0'),
      'RELEASE_COMMAND_INVALID', 'Process arguments must be bounded strings without NUL');
    args.push(value);
  }
  const cwd = command.cwd;
  requireRelease(typeof cwd === 'string' && isAbsolute(cwd),
    'RELEASE_COMMAND_INVALID', 'Process working directory must be absolute');
  const suppliedEnvironment = command.environment;
  requireRelease(Array.isArray(suppliedEnvironment),
    'RELEASE_COMMAND_INVALID', 'Process environment must be an explicit array');
  const environmentCount = suppliedEnvironment.length;
  requireRelease(Number.isInteger(environmentCount) && environmentCount >= 0 && environmentCount <= 32,
    'RELEASE_COMMAND_INVALID', 'Process environment count exceeds its bound');
  const environment = [];
  const names = new Set();
  for (let index = 0; index < environmentCount; index++) {
    const entry = suppliedEnvironment[index];
    const key = entry?.name;
    requireRelease(typeof key === 'string' && SECRET_NAME.test(key) && !names.has(key) &&
      !/^(?:NODE_OPTIONS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH)$/i.test(key),
    'RELEASE_COMMAND_INVALID', 'Command environment must be explicit and cannot preload executable code');
    const value = entry.value;
    requireRelease(typeof value === 'string' && value.length <= 8192 && !value.includes('\0'),
      'RELEASE_COMMAND_INVALID', 'Process environment values must be bounded strings without NUL');
    names.add(key);
    environment.push({ name: key, value });
  }
  return { file, args, cwd, environment };
}

export function inspectBoundedProcess(command, limits, inspect, invoke = spawnSync, expectedStatuses = [0]) {
  const timeout = boundedInteger(limits?.processTimeoutMs, 1, 900_000, 'Process timeout');
  const maxBuffer = boundedInteger(limits?.maximumOutputBytes, 1, 1024 * 1024, 'Process output');
  requireRelease(typeof inspect === 'function' && Array.isArray(expectedStatuses) &&
    expectedStatuses.length > 0 && expectedStatuses.length <= 4 &&
    expectedStatuses.every((status) => Number.isInteger(status) && status >= 0 && status <= 255),
  'RELEASE_COMMAND_INVALID', 'Bounded process inspection requires explicit accepted exit statuses');
  let result;
  try {
    const validated = validateProcessCommand(command);
    const env = Object.create(null);
    for (const { name, value } of validated.environment) env[name] = value;
    result = invoke(validated.file, validated.args, {
      cwd: validated.cwd, env, shell: false, windowsHide: true,
      timeout, maxBuffer, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe']
    });
    requireRelease(result?.error?.code !== 'ETIMEDOUT',
      'RELEASE_PROCESS_TIMEOUT', 'Signing process exceeded its time bound');
    requireRelease(result?.error?.code !== 'ENOBUFS',
      'RELEASE_PROCESS_OUTPUT_LIMIT', 'Signing process exceeded its output bound');
    requireRelease(result !== undefined && result.error === undefined &&
      result.signal === null && expectedStatuses.includes(result.status),
    'RELEASE_PROCESS_FAILED', 'Signing process did not complete successfully; output is suppressed');
    return inspect({ exitCode: result.status, stdout: result.stdout ?? Buffer.alloc(0),
      stderr: result.stderr ?? Buffer.alloc(0) });
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_PROCESS_FAILED');
  } finally {
    for (const value of [result?.stdout, result?.stderr]) {
      if (Buffer.isBuffer(value)) value.fill(0);
    }
  }
}

export function validateSignature(signature, artifact, expectedSigner, state, expectedProfile) {
  const observedState = signature?.state;
  requireRelease(observedState === state, 'RELEASE_SIGNATURE_INVALID',
    'Signature verification did not match the expected state');
  const sha256 = signature.sha256;
  requireRelease(sha256 === artifact.sha256, 'RELEASE_SIGNATURE_INVALID',
    'Signature verification did not match the artifact');
  if (state === 'unsigned') return { state: observedState, sha256 };
  requireRelease(typeof expectedSigner === 'string' && DIGEST.test(expectedSigner),
    'RELEASE_SIGNATURE_INVALID', 'An approved signer identity is required');
  const signerSha256 = signature.signerSha256;
  requireRelease(signerSha256 === expectedSigner, 'RELEASE_SIGNATURE_INVALID',
    'Signature verification did not match the approved signer');
  const verifier = signature.verifier;
  requireRelease(typeof verifier === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(verifier),
    'RELEASE_SIGNATURE_INVALID', 'Signature verification did not identify a valid verifier');
  const result = { state: observedState, sha256, signerSha256, verifier };
  if (artifact.role === 'app') {
    requireRelease(DIGEST.test(expectedProfile) && signature.profileSha256 === expectedProfile,
      'RELEASE_SIGNATURE_INVALID', 'APP signature verification must identify the approved Profile');
    result.profileSha256 = expectedProfile;
  }
  return result;
}

export async function verifyPublicationEvidence(adapter, identity, artifact) {
  await adapter.verifyRoot?.();
  let campaign;
  let failure;
  const evidenceRoot = join(adapter.root, 'release', 'evidence', 'mysql-v1');
  const requirements = {
    requireExecuted: true, requireSignedSmoke: true, requireAppGalleryPublication: false,
    expectedReleaseTag: identity.releaseTag,
    expectedSourceCommit: identity.sourceCommit,
    expectedSourceFingerprint: identity.sourceFingerprint,
    expectedCampaignSourceFingerprint: identity.sourceFingerprint
  };
  try {
    if (adapter.readCampaign === undefined) {
      const { parseJsonDocument, readFileWithin } = await import('../shared/release-io.mjs');
      const { bytes } = await readFileWithin(
        adapter.root, 'release/evidence/mysql-v1/campaign.json', MAX_CAMPAIGN_BYTES);
      campaign = parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'campaign');
    } else {
      campaign = await adapter.readCampaign();
    }
    const validator = adapter.validateCampaign ??
      (await import('../evidence/check-mysql-v1-evidence.mjs')).mysqlV1EvidenceViolations;
    const violations = await validator(campaign, evidenceRoot, requirements);
    requireRelease(Array.isArray(violations) && violations.length === 0 &&
      campaign.status === 'executed' && campaign.gitCommit === identity.sourceCommit &&
      campaign.sourceFingerprint === identity.sourceFingerprint &&
      Array.isArray(campaign.signedRuns) && campaign.signedRuns.length > 0 &&
      campaign.signedRuns.every((run) =>
        run.signedArtifact?.sha256 === artifact.sha256 &&
        run.signedArtifact.byteLength === artifact.byteLength &&
        run.signedArtifact.fileName === artifact.fileName &&
        run.signedArtifact.releaseTag === identity.releaseTag &&
        run.signedArtifact.sourceCommit === identity.sourceCommit),
    'RELEASE_EVIDENCE_REQUIRED', 'Executed campaign and matching signed-smoke evidence are required before publication');
  } catch (error) {
    failure = sanitizeProviderError(error, 'RELEASE_EVIDENCE_REQUIRED');
  }
  await adapter.verifyRoot?.();
  if (failure !== undefined) throw failure;
}

export function inspectReleaseBindings() {
  return {
    schemaVersion: 1,
    operations: [
      {
        operation: 'materialize-signing', providerIds: [SDK_SIGNING_PROVIDER_ID],
        implementationBlockers: []
      },
      {
        operation: 'run-fallback-signing', providerIds: [SDK_SIGNING_PROVIDER_ID],
        implementationBlockers: []
      },
      {
        operation: 'agc-publish', providerIds: [],
        implementationBlockers: [
          'Vendor-owned examples do not establish HarmonyOS signed-HAP upload or packaging support.',
          'Remote artifact SHA-256 binding and final publication status/read-back schemas remain unverified; review submission is not publication.',
          'Atomic same-tag idempotency and safe retry semantics remain unverified, so a complete AppGallery transport is not implemented.'
        ]
      }
    ]
  };
}

export async function buildSdkSigningCommand(options) {
  const { sdk, directory, inputPath, outputPath, credentialFiles, writePrivateFile } = options;
  validateSdkCommand(sdk, directory, inputPath, outputPath);
  requireRelease(typeof sdk.keyAlias === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(sdk.keyAlias),
    'RELEASE_COMMAND_INVALID', 'SDK key alias must be an explicit bounded identifier');
  boundedInteger(sdk.compatibleVersion, 1, 24, 'HAP compatible API version');
  const material = sdk.credentialNames;
  const fields = ['storeFile', 'storePassword', 'keyPassword', 'certpath', 'profile'];
  requireRelease(material !== null && typeof material === 'object' &&
    fields.every((field) => typeof material[field] === 'string' && credentialFiles.has(material[field])) &&
    new Set(fields.map((field) => material[field])).size === fields.length,
  'RELEASE_CREDENTIAL_INVALID', 'SDK signing requires explicit distinct approved credential-file mappings');
  const tool = await (options.hashTool ?? hashRegularArtifact)(sdk.signToolPath,
    { byteLength: sdk.signToolByteLength, sha256: sdk.signToolSha256 }, options.fs);
  requireRelease(tool.byteLength === sdk.signToolByteLength && tool.sha256 === sdk.signToolSha256,
    'RELEASE_ARTIFACT_CHANGED', 'SDK signer identity changed before command preparation');
  const fs = options.fs ?? filesystem;
  const passwords = [];
  let argumentFile;
  try {
    for (const field of ['storePassword', 'keyPassword']) {
      const path = credentialFiles.get(material[field]);
      const metadata = await fs.lstat(path);
      requireRelease(metadata.isFile() && !metadata.isSymbolicLink() &&
        metadata.nlink === 1 && metadata.size > 0 && metadata.size <= 4096 &&
        dirname(path) === directory,
      'RELEASE_CREDENTIAL_INVALID', 'SDK password files must be bounded private regular files');
      const bytes = await fs.readFile(path);
      passwords.push(bytes);
      requireRelease(bytes.length === metadata.size && bytes.every((byte) => byte >= 32 && byte <= 126),
        'RELEASE_CREDENTIAL_INVALID', 'SDK argument-file passwords must use printable ASCII without line terminators');
    }
    const args = [
      '--disable-@files', `-Djava.io.tmpdir=${directory}`,
      '-jar', sdk.signToolPath, 'sign-app', '-mode', 'localSign',
      '-keyAlias', sdk.keyAlias, '-signAlg', 'SHA256withECDSA',
      '-keystoreFile', credentialFiles.get(material.storeFile),
      '-keystorePwd', passwords[0].toString('ascii'),
      '-keyPwd', passwords[1].toString('ascii'),
      '-appCertFile', credentialFiles.get(material.certpath),
      '-profileFile', credentialFiles.get(material.profile),
      '-profileSigned', '1', '-compatibleVersion', String(sdk.compatibleVersion),
      '-inFile', inputPath, '-outFile', outputPath
    ];
    argumentFile = encodeJavaArguments(args);
    const path = await writePrivateFile('java-sign.args', argumentFile);
    requireRelease(dirname(path) === directory,
      'RELEASE_PRIVATE_FILE', 'Java argument file must remain in the private signing directory');
    return { file: sdk.javaPath, args: [`@${path}`], cwd: directory, environment: [] };
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_COMMAND_INVALID');
  } finally {
    for (const password of passwords) password.fill(0);
    if (argumentFile !== undefined) argumentFile.fill(0);
  }
}

export function buildSdkVerificationCommand({ sdk, directory, inputPath, certificatePath, profilePath }) {
  validateSdkCommand(sdk, directory, inputPath, certificatePath);
  requireRelease(typeof profilePath === 'string' && isAbsolute(profilePath) &&
    dirname(certificatePath) === directory && dirname(profilePath) === directory &&
    certificatePath !== profilePath && profilePath !== inputPath && certificatePath !== inputPath,
  'RELEASE_COMMAND_INVALID', 'Verifier outputs must be distinct files inside the private directory');
  return {
    file: sdk.javaPath, args: [
      '-jar', sdk.signToolPath, 'verify-app', '-inFile', inputPath,
      '-outCertChain', certificatePath, '-outProfile', profilePath
    ], cwd: directory, environment: []
  };
}

function validateSdkCommand(sdk, directory, inputPath, outputPath) {
  requireRelease(sdk?.toolchainVersion === '26.0.0.105' && sdk?.apiLevel === 26 &&
    [sdk.javaPath, sdk.signToolPath, directory, inputPath, outputPath].every(
      (path) => typeof path === 'string' && isAbsolute(path)) &&
    basename(sdk.javaPath).toLowerCase() === (process.platform === 'win32' ? 'java.exe' : 'java') &&
    basename(sdk.signToolPath) === 'hap-sign-tool.jar' &&
    DIGEST.test(sdk.signToolSha256) && Number.isSafeInteger(sdk.signToolByteLength) &&
    sdk.signToolByteLength > 0,
  'RELEASE_COMMAND_INVALID', 'SDK command builders require the verified API-26 toolchain and pinned tool identity');
}

export function encodeJavaArguments(values) {
  requireRelease(Array.isArray(values) && values.length > 0 && values.length <= 128,
    'RELEASE_COMMAND_INVALID', 'Java argument files require a bounded explicit argument list');
  return Buffer.from(values.map(javaArgument).join('\n') + '\n', 'utf8');
}

function javaArgument(value) {
  requireRelease(typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value),
    'RELEASE_COMMAND_INVALID', 'Java argument files cannot contain control characters');
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

async function outputParentChain(outputPath, fs, expected) {
  const paths = [];
  for (let path = dirname(outputPath);; path = dirname(path)) {
    paths.unshift(path);
    if (dirname(path) === path) break;
  }
  try {
    const directories = [];
    for (const [index, path] of paths.entries()) {
      const metadata = await fs.lstat(path, { bigint: true });
      requireRelease(metadata.isDirectory() && !metadata.isSymbolicLink() &&
        typeof metadata.dev === 'bigint' && typeof metadata.ino === 'bigint',
      'RELEASE_OUTPUT_IO', 'Output ancestors must be ordinary directories with exact identities');
      if (expected !== undefined) {
        requireRelease(expected.length === paths.length && expected[index].path === path &&
          expected[index].dev === metadata.dev && expected[index].ino === metadata.ino,
        'RELEASE_OUTPUT_IO', 'An output ancestor changed during signing');
      }
      directories.push({ path, dev: metadata.dev, ino: metadata.ino });
    }
    requireRelease(relative(dirname(outputPath), await fs.realpath(dirname(outputPath))) === '',
      'RELEASE_OUTPUT_IO', 'Output directory must not traverse a symbolic link or junction');
    return directories;
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_OUTPUT_IO');
  }
}

export async function signVerifiedArtifact(adapter, contract, mechanism) {
  let appWorkspace;
  try {
    return await sign();
  } catch (error) {
    if (appWorkspace) {
      try { await appWorkspace.cleanup(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError],
          'APP signing failed and output cleanup could not be confirmed; changed files were preserved.');
      }
    }
    throw error;
  }

  async function sign() {
    await adapter.verifyRoot?.();
    const { input, provider, fs = filesystem } = adapter;
    const identity = validateIdentity(input.identity);
    const artifact = await inspectSigningArtifact(input.artifact, fs);
    const publishedPath = input.outputPath;
    requireRelease(typeof publishedPath === 'string' && isAbsolute(publishedPath) &&
      publishedPath !== artifact.path && basename(publishedPath).endsWith(`.${artifact.role}`) &&
      DIGEST.test(input.binding.expectedSignerSha256),
    'RELEASE_INPUT_INVALID', 'A distinct matching output type and expected signer digest are required');
    boundedInteger(input.limits?.processTimeoutMs, 1, 900_000, 'Process timeout');
    boundedInteger(input.limits?.maximumOutputBytes, 1, 1024 * 1024, 'Process output');
    requireProviderMethods(provider, ['resolveIdentity', 'inspectSignature', 'signCommand']);
    const appContext = artifact.role === 'app' ? await readAppSigningContext(adapter, artifact, publishedPath) : null;
    const outputParents = appContext ? null : await outputParentChain(publishedPath, fs);
    const verifyOutput = async () => {
      if (appContext) {
        await appContext.verify();
        if (appWorkspace) await appWorkspace.validate();
      } else {
        await outputParentChain(publishedPath, fs, outputParents);
      }
    };
    await verifyOutput();
    const execute = (command) => runBoundedProcess(command, input.limits, adapter.spawnSync);
    await providerCall('Release identity resolution',
      () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
    await hashRegularArtifact(artifact.path, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
    await requireAbsent(publishedPath, fs);
    await providerCall('Unsigned input inspection',
      () => provider.inspectSignature({ artifact, application: appContext?.application, execute }),
      (value) => validateSignature(value, artifact, null, 'unsigned'));
    await adapter.verifyRoot?.();
    await verifyOutput();
    const receipt = await withCredentialFiles({
      temporaryDirectory: input.temporaryDirectory, files: input.credentials,
      approvedNames: contract.secretNames ?? [], readSecret: adapter.readSecret,
      fs, platform: adapter.platform, protectDirectory: adapter.protectDirectory
    }, async ({ directory, credentialFiles, writePrivateFile }) => {
      const inputPath = join(directory, appContext
        ? `${basename(publishedPath, '.app')}.temp.app` : `input.${artifact.role}`);
      const outputPath = join(directory, appContext ? basename(publishedPath) : `signed.${artifact.role}`);
      await copySigningArtifact(artifact.path, inputPath, artifact, fs);
      await hashRegularArtifact(inputPath, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
      const command = await providerCall('Signing command preparation',
        () => provider.signCommand({
          mechanism, inputPath, outputPath, credentialFiles, writePrivateFile, directory,
          application: appContext?.application
        }), validateProcessCommand);
      await adapter.verifyRoot?.();
      await verifyOutput();
      execute(command);
      const signed = { ...await hashRegularArtifact(outputPath, undefined, fs, MAX_SIGNING_ARTIFACT_BYTES),
        role: artifact.role, path: outputPath };
      await hashRegularArtifact(inputPath, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
      const signature = await providerCall('Signed artifact verification',
        () => provider.inspectSignature({ artifact: signed, application: appContext?.application, execute }),
        (value) => validateSignature(value, signed, input.binding.expectedSignerSha256, 'signed',
          input.binding.expectedProfileSha256));
      await hashRegularArtifact(outputPath, signed, fs, MAX_SIGNING_ARTIFACT_BYTES);
      await hashRegularArtifact(artifact.path, artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
      await providerCall('Release identity recheck',
        () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
      await adapter.verifyRoot?.();
      await verifyOutput();
      const result = {
        status: 'signed', mechanism, identity,
        artifact: { role: artifact.role, path: publishedPath, fileName: basename(publishedPath),
          byteLength: signed.byteLength, sha256: signed.sha256 },
        signature: { state: 'signed', sha256: signed.sha256,
          signerSha256: signature.signerSha256, verifier: signature.verifier }
      };
      if (appContext) {
        const { createAppManifest, inspectAppArchive } = await import('./app-release-artifact.mjs');
        const { extractArchiveWithCleanup } = await import('../shared/release-io.mjs');
        const bytes = await readSigningArtifactBytes(signed, fs);
        inspectAppArchive(bytes, appContext.application);
        const manifest = createAppManifest({ identity, application: appContext.application,
          artifact: result.artifact, signature: {
            state: 'signed', signerSha256: signature.signerSha256,
            profileSha256: signature.profileSha256, verifier: signature.verifier
          } });
        const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
        appWorkspace = await extractArchiveWithCleanup(adapter.root, appContext.outputDirectory, [
          { path: result.artifact.fileName, type: 'file', mode: 0o600, bytes },
          { path: 'manifest.json', type: 'file', mode: 0o600, bytes: manifestBytes }
        ], async () => { await adapter.verifyRoot?.(); await appContext.verify(); });
        result.manifest = { fileName: 'manifest.json', byteLength: manifestBytes.length,
          sha256: createHash('sha256').update(manifestBytes).digest('hex') };
        result.signature.profileSha256 = signature.profileSha256;
      } else {
        // A hard link is atomic and no-clobber; cross-volume promotion is deliberately rejected.
        await fs.link(outputPath, publishedPath);
      }
      await adapter.verifyRoot?.();
      await verifyOutput();
      return result;
    });
    await adapter.verifyRoot?.();
    await verifyOutput();
    await hashRegularArtifact(publishedPath, receipt.artifact, fs, MAX_SIGNING_ARTIFACT_BYTES);
    if (appContext) {
      await providerCall('Final release identity recheck',
        () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
    }
    await adapter.verifyRoot?.();
    await verifyOutput();
    return receipt;
  }
}

async function readAppSigningContext(adapter, artifact, publishedPath) {
  const { root, input } = adapter;
  requireRelease(input.appRelease && Object.keys(input.appRelease).length === 1 &&
    typeof input.appRelease.buildManifestPath === 'string' && DIGEST.test(input.binding.expectedProfileSha256),
  'RELEASE_INPUT_INVALID', 'APP signing requires a build manifest and expected Profile identity');
  const { releaseConfigurationReadiness, parseJson5Document } = await import('./check-release-readiness.mjs');
  const { readFileForReplacement, parseJsonDocument, relativePath, pathWithin } = await import('../shared/release-io.mjs');
  const { inspectAppArchive, validateAppManifest } = await import('./app-release-artifact.mjs');
  const { run: resolveVersion } = await import('./set-app-version.mjs');
  const outputDirectory = relativePath(relative(root, dirname(publishedPath)).replaceAll('\\', '/'));
  requireRelease(outputDirectory.startsWith('.release-output/'), 'RELEASE_INPUT_INVALID',
    'APP signing output must use a new .release-output subdirectory outside the Hvigor clean tree');
  await pathWithin(root, outputDirectory, true);
  await requireAbsent(dirname(publishedPath), adapter.fs);
  const readiness = await releaseConfigurationReadiness(root);
  requireRelease(readiness.violations.length === 0 && readiness.capabilities.appBuildReady === true,
    'RELEASE_CONTRACT_INVALID', 'APP signing requires approved local APP identity and build contracts');
  const snapshot = await readFileForReplacement(root, input.appRelease.buildManifestPath);
  const manifest = validateAppManifest(parseJsonDocument(
    new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes), 'APP build manifest'), { signed: false });
  sameIdentity(input.identity, manifest.identity);
  const version = await resolveVersion({ root }, {
    root, input: { schemaVersion: 1, tag: input.identity.releaseTag, checkOnly: true }
  });
  const app = parseJson5Document(new TextDecoder('utf-8', { fatal: true })
    .decode(readiness.appProfileSnapshot.bytes)).app;
  requireRelease(['bundleName', 'vendor', 'versionName', 'versionCode']
    .every((key) => manifest.application[key] === app[key]) &&
    manifest.application.versionCode === version.versionCode && manifest.application.versionName === version.versionName &&
    manifest.artifact.fileName === artifact.fileName && manifest.artifact.sha256 === artifact.sha256 &&
    manifest.artifact.byteLength === artifact.byteLength,
  'RELEASE_ARTIFACT_CHANGED', 'APP build manifest does not match the approved source, version and artifact');
  const source = await readFileForReplacement(root, relativePath(relative(root, artifact.path).replaceAll('\\', '/')),
    MAX_SIGNING_ARTIFACT_BYTES);
  inspectAppArchive(source.bytes, manifest.application);
  return {
    application: manifest.application, outputDirectory,
    verify: async () => {
      await readiness.verifyPolicy();
      await snapshot.verifyUnchanged();
      await source.verifyUnchanged();
      await pathWithin(root, outputDirectory, true);
    }
  };
}
