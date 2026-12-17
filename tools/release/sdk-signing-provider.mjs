import { createHash, X509Certificate } from 'node:crypto';
import { constants } from 'node:fs';
import * as filesystem from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  boundedInteger, buildSdkSigningCommand, buildSdkVerificationCommand, hashRegularArtifact, hasProviderErrorCode,
  inspectBoundedProcess, ReleaseOperationError, requireAbsent, requireRelease,
  readSigningArtifactBytes,
  sanitizeProviderError, SDK_SIGNING_PROVIDER_ID, validateArtifact, validateCredentialFiles, validateIdentity,
  withCredentialFiles
} from './release-credentials.mjs';

export { SDK_SIGNING_PROVIDER_ID } from './release-credentials.mjs';
export const SDK_MISSING_TRIGGER = 'sdk-tool-missing-before-signing';
const VERIFIED_SIGNER_SHA256 = 'a434b6747e6c5d0b14e73837a46b39f4816ab25b42d1833d6f767bf867cf616d';
const DIGEST = /^(?!0{64}$)[a-f0-9]{64}$/;
const FINGERPRINT_MODULE = new URL('../shared/source-fingerprint.mjs', import.meta.url).href;
const FINGERPRINT_SCRIPT =
  `import { computeProductionSourceFingerprintAtCommit } from ${JSON.stringify(FINGERPRINT_MODULE)};` +
  'import { execFileSync } from "node:child_process";' +
  'const runGit = (args, options) => execFileSync(process.argv[3], args,' +
  '{ ...options, cwd: process.argv[1], env: process.env });' +
  'process.stdout.write(computeProductionSourceFingerprintAtCommit(process.argv[1], process.argv[2], runGit));';

export function validateSdkFallbackContract(contract, input) {
  const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
  requireRelease(contract?.approved === true &&
    ['configurationFields', 'fileTypes', 'secretNames', 'references'].every((field) =>
      Array.isArray(contract[field]) && contract[field].length > 0 && contract[field].every(nonEmpty)) &&
    ['encoding', 'materializationProcedure', 'cleanupProcedure', 'verificationCommand', 'primaryMechanism']
      .every((field) => nonEmpty(contract[field])),
  'RELEASE_CONTRACT_INVALID',
  'SDK fallback requires the complete approved primary signing credential and materialization contract');
  validateCredentialFiles(input.credentials, contract.secretNames);
  const material = input.sdk?.credentialNames;
  const fields = ['storeFile', 'storePassword', 'keyPassword', 'certpath', 'profile'];
  const declaredNames = new Set(input.credentials.map((file) => file.secretName));
  requireRelease(material !== null && typeof material === 'object' &&
    fields.every((field) => typeof material[field] === 'string' &&
      contract.secretNames.includes(material[field]) && declaredNames.has(material[field])) &&
    new Set(fields.map((field) => material[field])).size === fields.length,
  'RELEASE_CREDENTIAL_INVALID', 'SDK fallback requires five distinct approved credential-file mappings');
}

export function createSdkSigningAdapter({ root, input, environment = {}, sdkEffects = {}, verifyRoot }) {
  const sdk = input.sdk;
  requireRelease(input.binding?.providerId === SDK_SIGNING_PROVIDER_ID &&
    sdk?.toolchainVersion === '26.0.0.105' && sdk.apiLevel === 26 &&
    sdk.signToolSha256 === VERIFIED_SIGNER_SHA256 &&
    DIGEST.test(sdk.javaSha256) && Number.isSafeInteger(sdk.javaByteLength) && sdk.javaByteLength > 0 &&
    DIGEST.test(input.binding.expectedSignerSha256) && DIGEST.test(input.binding.expectedProfileSha256) &&
    [root, sdk.javaPath, sdk.signToolPath, input.gitPath].every(
      (path) => typeof path === 'string' && isAbsolute(path)) &&
    /^(?:java|java\.exe)$/i.test(basename(sdk.javaPath)) &&
    /^(?:git|git\.exe)$/i.test(basename(input.gitPath)),
  'RELEASE_SDK_UNSUPPORTED', 'Default signing requires the pinned, inspected API-26 SDK and explicit tool identities');
  const fs = sdkEffects.fs ?? filesystem;
  const invoke = sdkEffects.spawnSync;
  let fingerprint;
  const executionEnvironment = [{ name: 'PATH', value: dirname(input.gitPath) }];
  const systemRoot = environment.SystemRoot ?? environment.SYSTEMROOT;
  if (systemRoot !== undefined) {
    requireRelease(typeof systemRoot === 'string' && isAbsolute(systemRoot),
      'RELEASE_INPUT_INVALID', 'Windows system root must be an explicit absolute path');
    executionEnvironment.push({ name: 'SYSTEMROOT', value: systemRoot });
  }
  const adapter = {
    root, input, fs, spawnSync: invoke, platform: sdkEffects.platform,
    protectDirectory: sdkEffects.protectDirectory,
    readSecret(name) {
      const value = environment[name];
      requireRelease(typeof value === 'string' && value.length > 0 && value.length <= 1024 * 1024,
        'RELEASE_CREDENTIAL_INVALID', 'The explicitly approved signing secret is absent or exceeds its bound');
      return Buffer.from(value, 'utf8');
    },
    provider: {
      async resolveIdentity(expected) {
        validateIdentity(expected);
        const git = (args) => inspectBoundedProcess({
          file: input.gitPath, args, cwd: root, environment: executionEnvironment
        }, input.limits, ({ stdout }) => parseHex(stdout, 40), invoke);
        const tagObject = git(['rev-parse', '--verify', `refs/tags/${expected.releaseTag}^{tag}`]);
        const sourceCommit = git(['rev-parse', '--verify', `${tagObject}^{commit}`]);
        if (fingerprint?.sourceCommit !== sourceCommit) {
          const sourceFingerprint = inspectBoundedProcess({
            file: process.execPath,
            args: ['--input-type=module', '-e', FINGERPRINT_SCRIPT, root, sourceCommit, input.gitPath],
            cwd: root, environment: executionEnvironment
          }, input.limits, ({ stdout }) => parseHex(stdout, 64), invoke);
          fingerprint = { sourceCommit, sourceFingerprint };
        }
        return { releaseTag: expected.releaseTag, tagObject, sourceCommit,
          sourceFingerprint: fingerprint.sourceFingerprint };
      },
      async checkAvailability() {
        for (const path of [sdk.javaPath, sdk.signToolPath]) {
          try {
            const stat = await fs.lstat(path);
            requireRelease(stat.isFile() && !stat.isSymbolicLink(),
              'RELEASE_SDK_UNSUPPORTED', 'SDK tools must be regular files, not links');
          } catch (error) {
            if (hasProviderErrorCode(error, 'ENOENT')) return {
              available: false, trigger: SDK_MISSING_TRIGGER, observation: { kind: 'missing-file', path }
            };
            throw sanitizeProviderError(error, 'RELEASE_SDK_UNSUPPORTED');
          }
        }
        await verifySdkRuntime(sdk, input.limits, sdkEffects, root);
        return { available: true };
      },
      async confirmFallbackTrigger({ previous, approvedTrigger }) {
        const observation = previous?.observation;
        requireRelease(approvedTrigger === SDK_MISSING_TRIGGER &&
          observation?.kind === 'missing-file' && typeof observation.path === 'string' &&
          isAbsolute(observation.path) && observation.path === input.binding.primaryToolPath,
        'RELEASE_FALLBACK_REFUSED', 'SDK fallback requires the approved primary-tool missing-file observation');
        try {
          await fs.lstat(observation.path);
        } catch (error) {
          if (hasProviderErrorCode(error, 'ENOENT')) return { confirmed: true, trigger: SDK_MISSING_TRIGGER };
          throw sanitizeProviderError(error, 'RELEASE_FALLBACK_REFUSED');
        }
        throw new ReleaseOperationError('RELEASE_FALLBACK_REFUSED', 'The primary signing tool is no longer missing');
      },
      async inspectSignature({ artifact, application }) {
        return inspectSdkSignature({
          artifact, application, sdk, binding: input.binding, temporaryDirectory: input.temporaryDirectory,
          limits: input.limits, effects: sdkEffects
        });
      },
      async signCommand(staging) {
        await verifySdkTools(sdk, sdkEffects);
        if (input.artifact.role === 'app') {
          const { inspectAppArchive } = await import('./app-release-artifact.mjs');
          const { requestedPermissions } = inspectAppArchive(await readSigningArtifactBytes({
            ...input.artifact, path: staging.inputPath, fileName: basename(staging.inputPath)
          }, fs), staging.application);
          await inspectSdkAppProfile({
            path: staging.credentialFiles.get(sdk.credentialNames.profile),
            application: staging.application, directory: staging.directory, sdk,
            requestedPermissions, binding: input.binding, limits: input.limits, effects: sdkEffects
          });
        }
        return buildSdkSigningCommand({ ...staging, sdk, fs, hashTool: sdkEffects.hashTool });
      }
    }
  };
  if (verifyRoot !== undefined) Object.defineProperty(adapter, 'verifyRoot', { value: verifyRoot });
  return adapter;
}

async function verifySdkTools(sdk, effects) {
  const hash = effects.hashTool ?? hashRegularArtifact;
  for (const [path, expected] of [
    [sdk.javaPath, { sha256: sdk.javaSha256, byteLength: sdk.javaByteLength }],
    [sdk.signToolPath, { sha256: sdk.signToolSha256, byteLength: sdk.signToolByteLength }]
  ]) {
    const observed = await hash(path, expected, effects.fs);
    requireRelease(observed.sha256 === expected.sha256 && observed.byteLength === expected.byteLength,
      'RELEASE_SDK_UNSUPPORTED', 'Configured SDK tools do not match their pinned identities');
  }
}

async function verifySdkRuntime(sdk, limits, effects, cwd) {
  await verifySdkTools(sdk, effects);
  const supported = inspectBoundedProcess({
    file: sdk.javaPath, args: ['--version'], cwd, environment: []
  }, limits, ({ stdout, stderr }) =>
    /^openjdk 25\.0\.2(?:\s|$)/m.test(stdout.toString('utf8') + stderr.toString('utf8')), effects.spawnSync);
  requireRelease(supported, 'RELEASE_SDK_UNSUPPORTED',
    'Java argument-file binding requires the inspected JBR 25.0.2');
}

function parseHex(bytes, length) {
  const value = bytes.toString('ascii').trim();
  requireRelease(new RegExp(`^(?!0{${length}}$)[a-f0-9]{${length}}$`).test(value),
    'RELEASE_IDENTITY_INVALID', 'Git and source-fingerprint commands must return exactly one immutable identity');
  return value;
}

export async function inspectSdkSignature({
  artifact, application, sdk, binding, temporaryDirectory, limits, effects = {}
}) {
  validateArtifact(artifact);
  const fs = effects.fs ?? filesystem;
  await verifySdkRuntime(sdk, limits, effects, dirname(artifact.path));
  await hashRegularArtifact(artifact.path, artifact, fs);
  let requestedPermissions;
  if (artifact.role === 'app') {
    const { inspectAppArchive } = await import('./app-release-artifact.mjs');
    requestedPermissions = inspectAppArchive(await readSigningArtifactBytes(artifact, fs), application)
      .requestedPermissions;
  }
  return withCredentialFiles({
    temporaryDirectory, files: [], approvedNames: [], fs,
    platform: effects.platform, protectDirectory: effects.protectDirectory
  }, async ({ directory }) => {
    const certificatePath = join(directory, 'verified-chain.cer');
    const profilePath = join(directory, 'verified-profile.p7b');
    const command = buildSdkVerificationCommand({
      sdk, directory, inputPath: artifact.path, certificatePath, profilePath
    });
    const state = inspectBoundedProcess(command, limits, ({ exitCode, stdout, stderr }) => {
      if (exitCode === 0) return 'signed';
      const diagnostics = stdout.toString('utf8') + stderr.toString('utf8');
      const errors = [...diagnostics.matchAll(/(?:^|\n)[^\r\n]*\sERROR - ([^\r\n]*)/g)]
        .map((match) => match[1]);
      const permitted = [
        'Verify Hap failed, signature not found.',
        'verify: No Hap Signing Block before ZIP Central Directory',
        'Write certificate chain error'
      ];
      requireRelease(permitted.every((message) => errors.includes(message)) &&
        errors.every((message) => permitted.includes(message)) &&
        /(?:^|\n)[^\r\n]*\sINFO - verify-app failed(?:\r?\n|$)/.test(diagnostics),
      'RELEASE_SIGNATURE_INVALID', 'SDK verifier rejected a malformed, damaged, or unrecognized signature');
      return 'unsigned';
    }, effects.spawnSync, [0, 1]);
    if (state === 'unsigned') {
      await requireAbsent(certificatePath, fs);
      await requireAbsent(profilePath, fs);
      await assertUnsignedZipLayout(artifact.path, fs);
      await hashRegularArtifact(artifact.path, artifact, fs);
      return { state, sha256: artifact.sha256 };
    }
    const certificateStat = await fs.lstat(certificatePath);
    requireRelease(certificateStat.isFile() && !certificateStat.isSymbolicLink() &&
      certificateStat.nlink === 1 && certificateStat.size > 0 && certificateStat.size <= 256 * 1024,
    'RELEASE_SIGNATURE_INVALID', 'Successful verification must create a bounded regular certificate-chain file');
    const chainBytes = await fs.readFile(certificatePath);
    try {
      const pemCertificates = chainBytes.toString('ascii')
        .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
      requireRelease(pemCertificates !== null && pemCertificates.length > 0 && pemCertificates.length <= 16,
        'RELEASE_SIGNATURE_INVALID', 'SDK output must contain a bounded PEM certificate chain');
      const decode = effects.parseCertificate ?? ((pem) => new X509Certificate(pem));
      const certificates = pemCertificates.map((pem) => decode(pem));
      const signers = certificates.filter((certificate) => certificate.ca === false &&
        createHash('sha256').update(certificate.raw).digest('hex') === binding.expectedSignerSha256);
      requireRelease(signers.length === 1, 'RELEASE_SIGNATURE_INVALID',
        'The verified certificate chain does not contain exactly one approved non-CA signer');
      const now = (effects.now ?? Date.now)();
      requireRelease(Date.parse(signers[0].validFrom) <= now && Date.parse(signers[0].validTo) >= now,
        'RELEASE_SIGNATURE_INVALID', 'The approved signing certificate is not currently valid');
      const profileStat = await fs.lstat(profilePath);
      requireRelease(profileStat.isFile() && !profileStat.isSymbolicLink() &&
        profileStat.nlink === 1 && profileStat.size > 0 && profileStat.size <= 1024 * 1024,
      'RELEASE_SIGNATURE_INVALID', 'Verifier profile output must be a bounded private regular file');
      const profile = await hashRegularArtifact(profilePath, undefined, fs);
      requireRelease(profile.sha256 === binding.expectedProfileSha256,
        'RELEASE_SIGNATURE_INVALID', 'Verified profile bytes differ from the approved profile identity');
      if (artifact.role === 'app') {
        await inspectSdkAppProfile({
          path: profilePath, application, requestedPermissions, directory, sdk, binding, limits, effects
        });
      }
      await hashRegularArtifact(artifact.path, artifact, fs);
      const result = {
        state, sha256: artifact.sha256, signerSha256: binding.expectedSignerSha256,
        verifier: 'harmonyos-hap-sign-tool-26.0.0.105'
      };
      if (artifact.role === 'app') result.profileSha256 = binding.expectedProfileSha256;
      return result;
    } catch (error) {
      throw sanitizeProviderError(error, 'RELEASE_SIGNATURE_INVALID');
    } finally {
      chainBytes.fill(0);
    }
  });
}

async function inspectSdkAppProfile({
  path, application, requestedPermissions, directory, sdk, binding, limits, effects
}) {
  const fs = effects.fs ?? filesystem;
  const { parseJsonDocument } = await import('../shared/release-io.mjs');
  const before = await hashRegularArtifact(path, undefined, fs, 1024 * 1024);
  requireRelease(before.sha256 === binding.expectedProfileSha256,
    'RELEASE_SIGNATURE_INVALID', 'APP Profile differs from its approved identity');
  const outputPath = join(directory, 'app-profile-verification.json');
  await requireAbsent(outputPath, fs);
  inspectBoundedProcess({
    file: sdk.javaPath, args: ['-jar', sdk.signToolPath, 'verify-profile', '-inFile', path, '-outFile', outputPath],
    cwd: directory, environment: []
  }, limits, () => null, effects.spawnSync);
  const output = await fs.lstat(outputPath);
  requireRelease(output.isFile() && !output.isSymbolicLink() && output.nlink === 1 &&
    output.size > 0 && output.size <= 1024 * 1024,
  'RELEASE_SIGNATURE_INVALID', 'APP Profile verification must produce bounded JSON');
  const bytes = await fs.readFile(outputPath);
  try {
    const verified = parseJsonDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'APP Profile verification');
    const profile = verified.content;
    const now = (effects.now ?? Date.now)() / 1000;
    requireRelease(verified.verifiedPassed === true && profile?.type === 'release' &&
      profile['app-distribution-type'] === 'app_gallery' &&
      profile['bundle-info']?.['bundle-name'] === application.bundleName &&
      Number.isSafeInteger(profile.validity?.['not-before']) &&
      Number.isSafeInteger(profile.validity?.['not-after']) &&
      profile.validity['not-before'] <= now && profile.validity['not-after'] > now,
    'RELEASE_SIGNATURE_INVALID', 'APP Profile must be a valid release/app_gallery Profile for the approved bundle');
    const certificate = (effects.parseCertificate ?? ((value) => new X509Certificate(value)))(
      profile['bundle-info']['distribution-certificate']);
    requireRelease(certificate.ca === false &&
      createHash('sha256').update(certificate.raw).digest('hex') === binding.expectedSignerSha256,
    'RELEASE_SIGNATURE_INVALID', 'APP Profile must bind the approved distribution certificate');
    // This normal-level permission still requires an ACL for AppGallery distribution.
    const persistedAccess = 'ohos.permission.FILE_ACCESS_PERSIST';
    if (requestedPermissions.includes(persistedAccess)) {
      requireRelease(Array.isArray(profile.acls?.['allowed-acls']) &&
        profile.acls['allowed-acls'].includes(persistedAccess),
      'RELEASE_PROFILE_PERMISSION_MISSING',
      'APP Profile must grant the AppGallery FILE_ACCESS_PERSIST ACL declared by the package');
    }
    await hashRegularArtifact(path, before, fs, 1024 * 1024);
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_SIGNATURE_INVALID');
  } finally {
    bytes.fill(0);
  }
}

export async function assertUnsignedZipLayout(path, fs = filesystem) {
  let handle;
  try {
    handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    requireRelease(stat.isFile() && stat.size >= 22, 'RELEASE_UNSIGNED_LAYOUT_INVALID',
      'An unsigned package must contain a regular ZIP envelope');
    const read = async (position, length) => {
      requireRelease(position >= 0 && length >= 0 && position + length <= stat.size && length <= 196_653,
        'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP structures exceed the bounded artifact envelope');
      const buffer = Buffer.alloc(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
        requireRelease(bytesRead > 0, 'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP structure was truncated');
        offset += bytesRead;
      }
      return buffer;
    };
    const tail = await read(Math.max(0, stat.size - 65_557), Math.min(stat.size, 65_557));
    let end = -1;
    for (let offset = tail.length - 22; offset >= 0; offset--) {
      if (tail.readUInt32LE(offset) === 0x06054b50 &&
        offset + 22 + tail.readUInt16LE(offset + 20) === tail.length) {
        end = offset;
        break;
      }
    }
    requireRelease(end >= 0, 'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP end record is missing or truncated');
    const count = tail.readUInt16LE(end + 10);
    const centralSize = tail.readUInt32LE(end + 12);
    const centralOffset = tail.readUInt32LE(end + 16);
    boundedInteger(count, 1, 65_534, 'ZIP entry count');
    requireRelease(tail.readUInt16LE(end + 4) === 0 && tail.readUInt16LE(end + 6) === 0 &&
      tail.readUInt16LE(end + 8) === count && centralOffset !== 0xffffffff &&
      centralSize !== 0xffffffff && centralOffset + centralSize === stat.size - tail.length + end,
    'RELEASE_UNSIGNED_LAYOUT_INVALID', 'Only contiguous single-volume non-ZIP64 unsigned ZIP packages are supported');
    const ranges = [];
    let position = centralOffset;
    for (let index = 0; index < count; index++) {
      const central = await read(position, 46);
      requireRelease(central.readUInt32LE(0) === 0x02014b50 && central.readUInt16LE(34) === 0,
        'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP central-directory entry is invalid');
      const flags = central.readUInt16LE(8);
      const method = central.readUInt16LE(10);
      const compressed = central.readUInt32LE(20);
      const uncompressed = central.readUInt32LE(24);
      const nameLength = central.readUInt16LE(28);
      const localOffset = central.readUInt32LE(42);
      requireRelease((flags & 1) === 0 && [0, 8].includes(method) &&
        compressed !== 0xffffffff && uncompressed !== 0xffffffff && localOffset < centralOffset &&
        nameLength > 0 && (method !== 0 || compressed === uncompressed),
      'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP encryption, unsupported compression, or invalid extents are not accepted');
      const local = await read(localOffset, 30);
      requireRelease(local.readUInt32LE(0) === 0x04034b50 &&
        local.readUInt16LE(6) === flags && local.readUInt16LE(8) === method &&
        local.readUInt16LE(26) === nameLength &&
        (await read(localOffset + 30, nameLength)).equals(await read(position + 46, nameLength)),
      'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP local entry does not match its central directory');
      let localEnd = localOffset + 30 + nameLength + local.readUInt16LE(28) + compressed;
      if ((flags & 8) !== 0) {
        const first = await read(localEnd, 4);
        const prefix = first.readUInt32LE(0) === 0x08074b50 ? 4 : 0;
        const descriptor = await read(localEnd + prefix, 12);
        requireRelease(descriptor.readUInt32LE(0) === central.readUInt32LE(16) &&
          descriptor.readUInt32LE(4) === compressed && descriptor.readUInt32LE(8) === uncompressed,
        'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP data descriptor does not match its central directory');
        localEnd += prefix + 12;
      } else {
        requireRelease(local.readUInt32LE(14) === central.readUInt32LE(16) &&
          local.readUInt32LE(18) === compressed && local.readUInt32LE(22) === uncompressed,
        'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP sizes and CRC identities must agree');
      }
      ranges.push({ start: localOffset, end: localEnd });
      position += 46 + nameLength + central.readUInt16LE(30) + central.readUInt16LE(32);
    }
    requireRelease(position === centralOffset + centralSize,
      'RELEASE_UNSIGNED_LAYOUT_INVALID', 'ZIP central-directory size does not match its entries');
    let next = 0;
    for (const range of ranges.sort((left, right) => left.start - right.start)) {
      requireRelease(range.start === next && range.end <= centralOffset,
        'RELEASE_UNSIGNED_LAYOUT_INVALID', 'Unsigned ZIP entries contain overlaps, preambles, or unexplained blocks');
      next = range.end;
    }
    requireRelease(next === centralOffset, 'RELEASE_UNSIGNED_LAYOUT_INVALID',
      'Unsigned ZIP packages cannot contain a signing block, damaged signing block, or unexplained bytes before the directory');
  } catch (error) {
    throw sanitizeProviderError(error, 'RELEASE_UNSIGNED_LAYOUT_INVALID');
  } finally {
    if (handle !== undefined) await handle.close();
  }
}
