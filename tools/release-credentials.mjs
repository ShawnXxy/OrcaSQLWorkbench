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
const PROVIDER_FAILURES = new Map(Object.entries({
  RELEASE_INPUT_INVALID: 'Release operation input is invalid',
  RELEASE_PROVIDER_REQUIRED: 'A verified release provider adapter is required',
  RELEASE_PROVIDER_INVALID: 'Release provider returned an invalid result',
  RELEASE_PROVIDER_FAILED: 'Release provider operation failed; untrusted diagnostics are suppressed',
  RELEASE_CONTRACT_INVALID: 'The approved release contract is invalid',
  RELEASE_ROOT_MISMATCH: 'Release adapter root must match the admitted repository',
  RELEASE_IDENTITY_INVALID: 'The release identity is invalid',
  RELEASE_IDENTITY_CHANGED: 'The release identity differs from the requested annotated tag',
  RELEASE_ARTIFACT_INVALID: 'Release artifact must be a nonempty regular HAP with a valid identity',
  RELEASE_ARTIFACT_CHANGED: 'Release artifact differs from its expected identity',
  RELEASE_ARTIFACT_IO: 'Cannot read the regular release artifact',
  RELEASE_ARTIFACT_TOO_LARGE: 'Release artifact exceeds the approved size limit',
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
  RELEASE_EVIDENCE_REQUIRED: 'Executed campaign and matching signed-smoke evidence are required before publication',
  RELEASE_SDK_UNSUPPORTED: 'Configured SDK tools do not match the supported signing contract',
  RELEASE_FALLBACK_REFUSED: 'The approved pre-signing fallback condition was not confirmed',
  RELEASE_UNSIGNED_LAYOUT_INVALID: 'Unsigned HAP does not have a valid unambiguous ZIP envelope',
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

export async function readApprovedContract(root, section, binding) {
  let document;
  try {
    document = JSON.parse(await filesystem.readFile(
      join(root, 'docs', 'release', 'release-prerequisites.json'), 'utf8'));
  } catch {
    throw new ReleaseOperationError('RELEASE_CONTRACT_INVALID', 'Cannot read the approved release contract');
  }
  const contract = document[section];
  requireRelease(document.schemaVersion === 1 && contract?.approved === true &&
    Array.isArray(contract.references) && typeof binding?.reference === 'string' &&
    contract.references.includes(binding.reference),
  'RELEASE_CONTRACT_INVALID', 'The provider binding must name an approved contract reference');
  return contract;
}

export function validateIdentity(identity) {
  requireRelease(identity !== null && typeof identity === 'object' &&
    typeof identity.releaseTag === 'string' && /^[A-Za-z0-9._-]+$/.test(identity.releaseTag) &&
    COMMIT.test(identity.tagObject) && COMMIT.test(identity.sourceCommit) &&
    DIGEST.test(identity.sourceFingerprint),
  'RELEASE_IDENTITY_INVALID', 'An annotated tag object, source commit, and source fingerprint are required');
  return {
    releaseTag: identity.releaseTag,
    tagObject: identity.tagObject,
    sourceCommit: identity.sourceCommit,
    sourceFingerprint: identity.sourceFingerprint
  };
}

export function sameIdentity(expected, actual) {
  validateIdentity(actual);
  requireRelease(['releaseTag', 'tagObject', 'sourceCommit', 'sourceFingerprint']
    .every((field) => actual[field] === expected[field]),
  'RELEASE_IDENTITY_CHANGED', 'The release identity differs from the requested annotated tag');
}

export function validateArtifact(artifact) {
  requireRelease(artifact !== null && typeof artifact === 'object' &&
    artifact.role === 'hap' && typeof artifact.path === 'string' && isAbsolute(artifact.path) &&
    FILE_NAME.test(artifact.fileName) && basename(artifact.path) === artifact.fileName &&
    DIGEST.test(artifact.sha256) && Number.isSafeInteger(artifact.byteLength) &&
    artifact.byteLength > 0,
  'RELEASE_ARTIFACT_INVALID', 'A regular HAP path, file name, byte length, and SHA-256 are required');
  return {
    role: 'hap', path: artifact.path, fileName: artifact.fileName,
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

export async function providerCall(_label, operation) {
  try {
    return await operation();
  } catch (error) {
    throw sanitizeProviderError(error);
  }
}

export async function hashRegularArtifact(path, expected, fs = filesystem) {
  let handle;
  try {
    requireRelease(typeof path === 'string' && isAbsolute(path),
      'RELEASE_ARTIFACT_INVALID', 'Artifact paths must be absolute');
    const before = await fs.lstat(path, { bigint: true });
    requireRelease(before.isFile() && !before.isSymbolicLink() &&
      before.size > 0n && before.size <= BigInt(Number.MAX_SAFE_INTEGER),
      'RELEASE_ARTIFACT_INVALID', 'Artifact must be a nonempty regular file, not a link');
    if (expected !== undefined) {
      requireRelease(before.size === BigInt(expected.byteLength), 'RELEASE_ARTIFACT_CHANGED',
        'Artifact byte length differs from the expected identity');
    }
    handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat({ bigint: true });
    requireRelease(sameFile(before, opened), 'RELEASE_ARTIFACT_CHANGED',
      'Artifact changed while opening it');
    const buffer = Buffer.alloc(64 * 1024);
    const hash = createHash('sha256');
    let byteLength = 0;
    const size = Number(before.size);
    while (byteLength < size) {
      const { bytesRead } = await handle.read(buffer, 0,
        Math.min(buffer.length, size - byteLength), byteLength);
      requireRelease(bytesRead > 0, 'RELEASE_ARTIFACT_CHANGED', 'Artifact was truncated while reading');
      hash.update(buffer.subarray(0, bytesRead));
      byteLength += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const named = await fs.lstat(path, { bigint: true });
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

function sameFile(left, right) {
  return right.isFile() && !right.isSymbolicLink() && typeof right.ino === 'bigint' &&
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
      const value = await providerCall('Credential read', () => readSecret(name));
      if (Buffer.isBuffer(value)) values.set(name, value);
      requireRelease(Buffer.isBuffer(value) && value.length > 0 && value.length <= MAX_SECRET_BYTES,
        'RELEASE_CREDENTIAL_INVALID', 'Credential readers must transfer ownership of bounded nonempty Buffers');
    }
    return await operation(values);
  } finally {
    for (const value of values.values()) value.fill(0);
    values.clear();
  }
}

function validateCredentialFiles(files, approvedNames) {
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
      const protection = await providerCall('Private ACL setup',
        () => protectDirectory(directory));
      requireRelease(protection?.restricted === true && protection?.verified === true,
        'RELEASE_PRIVATE_ACL_REQUIRED', 'Private Windows ACL restriction must be verified before secret access');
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

export function inspectBoundedProcess(command, limits, inspect, invoke = spawnSync, expectedStatuses = [0]) {
  const timeout = boundedInteger(limits?.processTimeoutMs, 1, 900_000, 'Process timeout');
  const maxBuffer = boundedInteger(limits?.maximumOutputBytes, 1, 1024 * 1024, 'Process output');
  requireRelease(typeof inspect === 'function' && Array.isArray(expectedStatuses) &&
    expectedStatuses.length > 0 && expectedStatuses.length <= 4 &&
    expectedStatuses.every((status) => Number.isInteger(status) && status >= 0 && status <= 255),
  'RELEASE_COMMAND_INVALID', 'Bounded process inspection requires explicit accepted exit statuses');
  requireRelease(command !== null && typeof command === 'object' &&
    typeof command.file === 'string' && isAbsolute(command.file) &&
    !/\.(?:bat|cmd|ps1|sh)$/i.test(command.file) &&
    !/^(?:cmd|powershell|pwsh|sh|bash|dash|zsh|fish)(?:\.exe)?$/i.test(basename(command.file)) &&
    Array.isArray(command.args) && command.args.length <= 128 &&
    command.args.every((value) => typeof value === 'string' && value.length <= 32_768 && !value.includes('\0')) &&
    typeof command.cwd === 'string' && isAbsolute(command.cwd) &&
    Array.isArray(command.environment) && command.environment.length <= 32,
  'RELEASE_COMMAND_INVALID', 'Signing commands require an absolute executable and argument array, never a shell');
  const env = Object.create(null);
  for (const entry of command.environment) {
    const key = entry?.name;
    requireRelease(typeof key === 'string' && SECRET_NAME.test(key) && !Object.hasOwn(env, key) &&
      typeof entry.value === 'string' && entry.value.length <= 8192 && !entry.value.includes('\0') &&
      !/^(?:NODE_OPTIONS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH)$/i.test(key),
    'RELEASE_COMMAND_INVALID', 'Command environment must be explicit and cannot preload executable code');
    env[key] = entry.value;
  }
  let result;
  try {
    result = invoke(command.file, command.args, {
      cwd: command.cwd, env, shell: false, windowsHide: true,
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

export function validateSignature(signature, artifact, expectedSigner, state) {
  requireRelease(signature?.state === state && signature.sha256 === artifact.sha256 &&
    (state === 'unsigned' || (DIGEST.test(expectedSigner) &&
      signature.signerSha256 === expectedSigner && typeof signature.verifier === 'string' &&
      /^[A-Za-z0-9._-]{1,128}$/.test(signature.verifier))),
  'RELEASE_SIGNATURE_INVALID', 'Signature verification did not match the artifact and approved signer');
}

export async function verifyPublicationEvidence(adapter, identity, artifact) {
  let campaign;
  const evidenceRoot = join(adapter.root, 'docs', 'release', 'mysql-v1-evidence');
  const requirements = {
    requireExecuted: true, requireSignedSmoke: true, requireAppGalleryPublication: false,
    expectedReleaseTag: identity.releaseTag,
    expectedSourceCommit: identity.sourceCommit,
    expectedSourceFingerprint: identity.sourceFingerprint,
    expectedCampaignSourceFingerprint: identity.sourceFingerprint
  };
  try {
    campaign = adapter.readCampaign === undefined
      ? JSON.parse(await filesystem.readFile(join(evidenceRoot, 'campaign.json'), 'utf8'))
      : await adapter.readCampaign();
    const validator = adapter.validateCampaign ??
      (await import('./check-mysql-v1-evidence.mjs')).mysqlV1EvidenceViolations;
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
    throw sanitizeProviderError(error, 'RELEASE_EVIDENCE_REQUIRED');
  }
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
  requireRelease(sdk?.toolchainVersion === '6.1.1.125' && sdk?.apiLevel === 24 &&
    [sdk.javaPath, sdk.signToolPath, directory, inputPath, outputPath].every(
      (path) => typeof path === 'string' && isAbsolute(path)) &&
    basename(sdk.javaPath).toLowerCase() === (process.platform === 'win32' ? 'java.exe' : 'java') &&
    basename(sdk.signToolPath) === 'hap-sign-tool.jar' &&
    DIGEST.test(sdk.signToolSha256) && Number.isSafeInteger(sdk.signToolByteLength) &&
    sdk.signToolByteLength > 0,
  'RELEASE_COMMAND_INVALID', 'SDK command builders require the verified API-24 toolchain and pinned tool identity');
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

export async function signVerifiedArtifact(adapter, contract, mechanism) {
  const { input, provider, fs = filesystem } = adapter;
  const identity = validateIdentity(input.identity);
  const artifact = validateArtifact(input.artifact);
  requireRelease(typeof input.outputPath === 'string' && isAbsolute(input.outputPath) &&
    input.outputPath !== artifact.path && basename(input.outputPath).endsWith('.hap') &&
    DIGEST.test(input.binding.expectedSignerSha256),
  'RELEASE_INPUT_INVALID', 'A distinct HAP output and expected signer digest are required');
  boundedInteger(input.limits?.processTimeoutMs, 1, 900_000, 'Process timeout');
  boundedInteger(input.limits?.maximumOutputBytes, 1, 1024 * 1024, 'Process output');
  requireProviderMethods(provider, ['resolveIdentity', 'inspectSignature', 'signCommand']);
  const execute = (command) => runBoundedProcess(command, input.limits, adapter.spawnSync);
  sameIdentity(identity, await providerCall('Release identity resolution',
    () => provider.resolveIdentity(identity)));
  await hashRegularArtifact(artifact.path, artifact, fs);
  await requireAbsent(input.outputPath, fs);
  validateSignature(await providerCall('Unsigned input inspection',
    () => provider.inspectSignature({ artifact, execute })), artifact, null, 'unsigned');
  return withCredentialFiles({
    temporaryDirectory: input.temporaryDirectory, files: input.credentials,
    approvedNames: contract.secretNames ?? [], readSecret: adapter.readSecret,
    fs, platform: adapter.platform, protectDirectory: adapter.protectDirectory
  }, async ({ directory, credentialFiles, writePrivateFile }) => {
    const inputPath = join(directory, 'input.hap');
    const outputPath = join(directory, 'signed.hap');
    await fs.copyFile(artifact.path, inputPath, constants.COPYFILE_EXCL);
    await hashRegularArtifact(inputPath, artifact, fs);
    const command = await providerCall('Signing command preparation',
      () => provider.signCommand({
        mechanism, inputPath, outputPath, credentialFiles, writePrivateFile, directory
      }));
    execute(command);
    await hashRegularArtifact(inputPath, artifact, fs);
    const signed = await hashRegularArtifact(outputPath, undefined, fs);
    const signature = await providerCall('Signed artifact verification',
      () => provider.inspectSignature({ artifact: { ...signed, path: outputPath, role: 'hap' }, execute }));
    validateSignature(signature, signed, input.binding.expectedSignerSha256, 'signed');
    await hashRegularArtifact(outputPath, signed, fs);
    await hashRegularArtifact(artifact.path, artifact, fs);
    sameIdentity(identity, await providerCall('Release identity recheck',
      () => provider.resolveIdentity(identity)));
    const outputParent = await fs.realpath(dirname(input.outputPath));
    requireRelease(relative(dirname(input.outputPath), outputParent) === '',
      'RELEASE_OUTPUT_IO', 'Output directory must not traverse a symbolic link or junction');
    // A hard link is atomic and no-clobber; cross-volume promotion is deliberately rejected.
    await fs.link(outputPath, input.outputPath);
    return {
      status: 'signed', mechanism, identity,
      artifact: { role: 'hap', path: input.outputPath, ...signed, fileName: basename(input.outputPath) },
      signature: { state: 'signed', sha256: signed.sha256,
        signerSha256: signature.signerSha256, verifier: signature.verifier }
    };
  });
}
