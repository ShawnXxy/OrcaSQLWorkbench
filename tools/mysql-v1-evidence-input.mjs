import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync
} from 'node:fs';
import { isAbsolute, join, parse, relative, resolve, win32 } from 'node:path';
import { TextDecoder, isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

export const MYSQL_V1_INPUT_LIMITS = Object.freeze({
  fileBytes: 8 * 1024 * 1024,
  jsonBytes: 1024 * 1024,
  bundleBytes: 32 * 1024 * 1024,
  entries: 256,
  pathDepth: 8
});

const BINDING_KEYS = [
  'campaignId', 'runId', 'scenarioId', 'deviceFixture', 'sourceCommit',
  'sourceFingerprint', 'productionHapSha256', 'testHapSha256', 'attemptId',
  'repetition', 'procedureId', 'procedurePurpose', 'startedAtUtc', 'finishedAtUtc'
];
const MIGRATION_BINDING_KEYS = [...BINDING_KEYS, 'destinationDeviceFixture', 'backupProcedureId'];
const ID = /^[a-z0-9][a-z0-9-]{0,95}$/;
const DIGEST = /^(?!0{64}$)[a-f0-9]{64}$/;
const COMMIT = /^(?!0{40}$)[a-f0-9]{40}$/;
const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]|\r(?!\n)/;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const EXACT_STATS = Object.freeze({ bigint: true });

export class MysqlV1EvidenceError extends Error {
  constructor(code) {
    super(code);
    this.name = 'MysqlV1EvidenceError';
  }
}

export function evidenceCheck(condition, code) {
  if (!condition) throw new MysqlV1EvidenceError(code);
}

export function evidenceObject(value, keys, label) {
  evidenceCheck(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype, `${label}: expected an object`);
  evidenceCheck(Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key)), `${label}: missing or unexpected fields`);
}

export function evidenceArray(value, minimum, maximum, label) {
  evidenceCheck(Array.isArray(value) && value.length >= minimum && value.length <= maximum,
    `${label}: invalid collection size`);
}

export function evidenceText(value, maximum, label) {
  evidenceCheck(typeof value === 'string' && value.isWellFormed() &&
    value.length <= maximum && !UNSAFE_TEXT.test(value), `${label}: invalid text`);
}

export function evidenceId(value, label) {
  evidenceCheck(typeof value === 'string' && ID.test(value) &&
    !/(?:canary|password|secret|credential)/i.test(value), `${label}: invalid opaque identifier`);
}

export function evidenceDigest(value, label) {
  evidenceCheck(typeof value === 'string' && DIGEST.test(value), `${label}: invalid digest`);
}

export function evidenceCount(value, minimum, maximum, label) {
  evidenceCheck(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    `${label}: invalid count`);
}

export function evidenceTimestamp(value, label) {
  evidenceCheck(typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value),
  `${label}: expected a UTC timestamp with millisecond precision`);
  const timestamp = Date.parse(value);
  evidenceCheck(Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value,
    `${label}: invalid calendar timestamp`);
  return timestamp;
}

export function evidenceTimeInBinding(value, binding, label) {
  const timestamp = evidenceTimestamp(value, label);
  evidenceCheck(timestamp >= Date.parse(binding.startedAtUtc) &&
    timestamp <= Date.parse(binding.finishedAtUtc), `${label}: outside the requested attempt`);
  return timestamp;
}

export function evidenceEqual(actual, expected, label) {
  evidenceCheck(isDeepStrictEqual(actual, expected), `${label}: does not match expected evidence`);
}

export function validateMysqlV1EvidenceBinding(value, scenarioId) {
  const migration = scenarioId === 'backup-restore-migration';
  evidenceCheck(migration || scenarioId === 'logging-pii-audit', 'binding: unsupported scenario');
  evidenceObject(value, migration ? MIGRATION_BINDING_KEYS : BINDING_KEYS, 'binding');
  for (const key of ['campaignId', 'runId', 'deviceFixture', 'procedureId']) {
    evidenceId(value[key], `binding.${key}`);
  }
  evidenceCheck(value.scenarioId === scenarioId, 'binding: wrong scenario');
  evidenceCheck(typeof value.sourceCommit === 'string' && COMMIT.test(value.sourceCommit),
    'binding.sourceCommit: invalid commit');
  for (const key of ['sourceFingerprint', 'productionHapSha256']) {
    evidenceDigest(value[key], `binding.${key}`);
  }
  if (value.testHapSha256 !== null) evidenceDigest(value.testHapSha256, 'binding.testHapSha256');
  evidenceId(value.attemptId, 'binding.attemptId');
  evidenceCheck(value.attemptId.length >= 8, 'binding.attemptId: insufficient attempt identity');
  evidenceCount(value.repetition, 1, 1000, 'binding.repetition');
  const start = evidenceTimestamp(value.startedAtUtc, 'binding.startedAtUtc');
  const end = evidenceTimestamp(value.finishedAtUtc, 'binding.finishedAtUtc');
  evidenceCheck(end > start && end - start <= 24 * 60 * 60 * 1000,
    'binding: invalid attempt interval');
  if (migration) {
    evidenceId(value.destinationDeviceFixture, 'binding.destinationDeviceFixture');
    evidenceId(value.backupProcedureId, 'binding.backupProcedureId');
    evidenceCheck(value.destinationDeviceFixture !== value.deviceFixture,
      'binding: migration requires distinct source and destination devices');
    evidenceCheck(value.backupProcedureId !== value.procedureId,
      'binding: backup and apply procedures must be distinct');
    evidenceCheck(['restore-backup', 'migrate-device'].includes(value.procedurePurpose),
      'binding: invalid migration procedure purpose');
  } else {
    evidenceCheck(value.procedurePurpose === 'capture-logs', 'binding: invalid capture purpose');
  }
  return structuredClone(value);
}

export function evidenceRelativePath(value) {
  evidenceCheck(typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    !isAbsolute(value) && !win32.isAbsolute(value), 'input: invalid relative path');
  const segments = value.split(/[\\/]/);
  evidenceCheck(segments.length <= MYSQL_V1_INPUT_LIMITS.pathDepth &&
    segments.every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(part) &&
      !part.endsWith('.') && !RESERVED_NAME.test(part)), 'input: unsafe path component');
  return segments.join('/');
}

function sameFile(left, right, checkChangeTime = true) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && (!checkChangeTime || left.ctimeNs === right.ctimeNs) &&
    left.nlink === right.nlink && left.mode === right.mode;
}

function requireSafeDirectory(absolutePath) {
  const root = parse(absolutePath).root;
  let current = root;
  for (const part of relative(root, absolutePath).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part);
    const metadata = lstatSync(current, EXACT_STATS);
    evidenceCheck(!metadata.isSymbolicLink() && metadata.isDirectory(),
      'input: linked or non-directory ancestor');
  }
  evidenceCheck(realpathSync.native(absolutePath) === absolutePath,
    'input: non-canonical directory');
}

function parseEvidenceJson(text, label) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new MysqlV1EvidenceError(`${label}: malformed JSON`);
  }
  // JSON.parse otherwise silently accepts repeated keys, including escaped aliases.
  let offset = 0;
  let nodes = 0;
  const whitespace = () => { while (/\s/.test(text[offset] ?? '') && offset < text.length) offset++; };
  const stringToken = () => {
    const start = offset++;
    while (text[offset] !== '"') {
      if (text[offset] === '\\') offset++;
      offset++;
    }
    offset++;
    return JSON.parse(text.slice(start, offset));
  };
  const visit = (depth) => {
    evidenceCheck(depth <= 24 && ++nodes <= 20000, `${label}: JSON structure exceeds limits`);
    whitespace();
    if (text[offset] === '{') {
      offset++;
      whitespace();
      const keys = new Set();
      while (text[offset] !== '}') {
        const key = stringToken();
        evidenceCheck(!keys.has(key), `${label}: duplicate JSON field`);
        keys.add(key);
        whitespace();
        offset++;
        visit(depth + 1);
        whitespace();
        if (text[offset] !== ',') break;
        offset++;
        whitespace();
      }
      offset++;
    } else if (text[offset] === '[') {
      offset++;
      whitespace();
      while (text[offset] !== ']') {
        visit(depth + 1);
        whitespace();
        if (text[offset] !== ',') break;
        offset++;
      }
      offset++;
    } else if (text[offset] === '"') {
      stringToken();
    } else {
      while (offset < text.length && !/[\s,\]}]/.test(text[offset])) offset++;
    }
  };
  visit(0);
  return value;
}

function readRegularEvidenceBytes(absolutePath, original, maximumBytes) {
  evidenceCheck(original.isFile() && !original.isSymbolicLink() && original.nlink === 1n,
    'input: regular single-link files are required');
  evidenceCheck(Number.isSafeInteger(maximumBytes) && maximumBytes > 0 &&
    maximumBytes <= MYSQL_V1_INPUT_LIMITS.fileBytes &&
    original.size >= 0n && original.size <= BigInt(maximumBytes),
  'input: evidence exceeds its format limit');
  const byteLength = Number(original.size);
  let descriptor;
  let bytes;
  let opened;
  try {
    requireSafeDirectory(parse(absolutePath).dir);
    const before = lstatSync(absolutePath, EXACT_STATS);
    evidenceCheck(!before.isSymbolicLink() && before.isFile() && before.nlink === 1n &&
      sameFile(original, before), 'input: evidence changed before reading');
    descriptor = openSync(absolutePath,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    opened = fstatSync(descriptor, EXACT_STATS);
    // NTFS can finalize a newly written file's change time on its first reopen.
    evidenceCheck(sameFile(before, opened, process.platform !== 'win32'),
      'input: evidence identity changed');
    bytes = Buffer.alloc(byteLength);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, Math.min(65536, bytes.length - offset), offset);
      evidenceCheck(count > 0, 'input: truncated evidence');
      offset += count;
    }
    evidenceCheck(readSync(descriptor, Buffer.alloc(1), 0, 1, offset) === 0 &&
      sameFile(opened, fstatSync(descriptor, EXACT_STATS)), 'input: evidence changed while reading');
    requireSafeDirectory(parse(absolutePath).dir);
    evidenceCheck(sameFile(opened, lstatSync(absolutePath, EXACT_STATS)),
      'input: evidence path changed while reading');
  } catch (error) {
    if (error instanceof MysqlV1EvidenceError) throw error;
    throw new MysqlV1EvidenceError('input: evidence file is unreadable');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  return { metadata: opened, bytes };
}

export function readMysqlV1ArtifactBytes(absolutePath, maximumBytes) {
  // Reuse file custody without imposing the private bundle's text framing.
  try {
    return readRegularEvidenceBytes(absolutePath, lstatSync(absolutePath, EXACT_STATS), maximumBytes).bytes;
  } catch (error) {
    if (error instanceof MysqlV1EvidenceError) throw error;
    throw new MysqlV1EvidenceError('input: evidence file is unreadable');
  }
}

function readRegularEvidenceFile(absolutePath, original, maximumBytes) {
  evidenceCheck(original.size > 0n, 'input: evidence exceeds its format limit');
  const { metadata: opened, bytes } = readRegularEvidenceBytes(absolutePath, original, maximumBytes);
  let text;
  try {
    text = DECODER.decode(bytes);
  } catch {
    throw new MysqlV1EvidenceError('input: evidence is not valid UTF-8');
  }
  evidenceCheck(!UNSAFE_TEXT.test(text), 'input: binary controls, BOM, or lone carriage return');
  return {
    metadata: opened, text,
    sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length
  };
}

export function readMysqlV1VerificationContract(kind) {
  const contracts = {
    acceptance: ['docs', 'release', 'mysql-v1-acceptance.json'],
    'backup-exclusion': ['entry', 'src', 'main', 'resources', 'base', 'profile', 'backup_config.json']
  };
  evidenceCheck(Object.hasOwn(contracts, kind), 'contract: unsupported verification contract');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const path = join(root, ...contracts[kind]);
  try {
    const contents = readRegularEvidenceFile(path, lstatSync(path, EXACT_STATS), MYSQL_V1_INPUT_LIMITS.jsonBytes);
    return parseEvidenceJson(contents.text, 'contract');
  } catch (error) {
    if (error instanceof MysqlV1EvidenceError) throw error;
    throw new MysqlV1EvidenceError('contract: required repository contract is unreadable');
  }
}

export class MysqlV1EvidenceInput {
  constructor(inputRoot) {
    evidenceCheck(typeof inputRoot === 'string' && isAbsolute(inputRoot) &&
      !/^[\\/]{2}/.test(inputRoot) && !inputRoot.split(/[\\/]/).includes('..'),
    'input: an explicit local absolute bundle directory is required');
    this.root = resolve(inputRoot);
    this.used = new Set();
    try {
      requireSafeDirectory(this.root);
      this.inventory = this.inspect();
    } catch (error) {
      if (error instanceof MysqlV1EvidenceError) throw error;
      throw new MysqlV1EvidenceError('input: bundle directory is unreadable');
    }
  }

  inspect() {
    const inventory = new Map();
    const aliases = new Set();
    let bytes = 0n;
    const visit = (directory, prefix) => {
      for (const name of readdirSync(directory).sort()) {
        const path = evidenceRelativePath(prefix === '' ? name : `${prefix}/${name}`);
        evidenceCheck(inventory.size < MYSQL_V1_INPUT_LIMITS.entries &&
          !aliases.has(path.toLowerCase()), 'input: too many entries or ambiguous path aliases');
        aliases.add(path.toLowerCase());
        const absolutePath = join(this.root, ...path.split('/'));
        const metadata = lstatSync(absolutePath, EXACT_STATS);
        evidenceCheck(!metadata.isSymbolicLink(), 'input: symbolic links and junctions are forbidden');
        evidenceCheck(metadata.isDirectory() || (metadata.isFile() && metadata.nlink === 1n),
          'input: regular single-link files are required');
        inventory.set(path, metadata);
        if (metadata.isDirectory()) {
          visit(absolutePath, path);
        } else {
          bytes += metadata.size;
          evidenceCheck(metadata.size > 0n &&
            metadata.size <= BigInt(MYSQL_V1_INPUT_LIMITS.fileBytes) &&
            bytes <= BigInt(MYSQL_V1_INPUT_LIMITS.bundleBytes), 'input: empty or oversized evidence');
        }
      }
    };
    visit(this.root, '');
    return inventory;
  }

  read(path, maximumBytes = MYSQL_V1_INPUT_LIMITS.jsonBytes) {
    const normalized = evidenceRelativePath(path);
    const original = this.inventory.get(normalized);
    evidenceCheck(original?.isFile(), 'input: required evidence file is missing');
    const absolutePath = join(this.root, ...normalized.split('/'));
    const result = readRegularEvidenceFile(absolutePath, original, maximumBytes);
    this.inventory.set(normalized, result.metadata);
    for (let index = 1; index <= normalized.split('/').length; index++) {
      this.used.add(normalized.split('/').slice(0, index).join('/'));
    }
    return { text: result.text, sha256: result.sha256, byteLength: result.byteLength };
  }

  json(path, label) {
    return parseEvidenceJson(this.read(path).text, label);
  }

  referenced(reference, label, maximumBytes = MYSQL_V1_INPUT_LIMITS.fileBytes) {
    evidenceObject(reference, ['path', 'sha256', 'byteLength'], label);
    evidenceDigest(reference.sha256, `${label}.sha256`);
    evidenceCount(reference.byteLength, 1, maximumBytes, `${label}.byteLength`);
    const result = this.read(reference.path, maximumBytes);
    evidenceCheck(result.sha256 === reference.sha256 && result.byteLength === reference.byteLength,
      `${label}: content digest or byte length mismatch`);
    return result;
  }

  referencedJson(reference, label) {
    return parseEvidenceJson(
      this.referenced(reference, label, MYSQL_V1_INPUT_LIMITS.jsonBytes).text, label);
  }

  complete() {
    try {
      requireSafeDirectory(this.root);
      const current = this.inspect();
      evidenceCheck(current.size === this.inventory.size &&
        [...this.inventory].every(([path, metadata]) =>
          current.has(path) && sameFile(metadata, current.get(path))),
      'input: bundle changed during verification');
      evidenceCheck([...this.inventory.keys()].every((path) => this.used.has(path)),
        'input: unexpected or unreferenced bundle entry');
    } catch (error) {
      if (error instanceof MysqlV1EvidenceError) throw error;
      throw new MysqlV1EvidenceError('input: bundle cannot be rechecked');
    }
  }
}

export function verifyMysqlV1OfflineInput(options, scenarioId, verify) {
  let binding = null;
  try {
    evidenceCheck(options !== null && typeof options === 'object' &&
      !Array.isArray(options), 'input: explicit verifier options are required');
    const { inputRoot, manifestPath, expectedBinding, expectedPath } = options;
    evidenceCheck((expectedBinding !== undefined) !== (expectedPath !== undefined),
      'binding: supply exactly one independent expected binding');
    if (expectedBinding !== undefined) {
      binding = validateMysqlV1EvidenceBinding(expectedBinding, scenarioId);
    }
    const input = new MysqlV1EvidenceInput(inputRoot);
    if (expectedPath !== undefined) {
      evidenceCheck(evidenceRelativePath(expectedPath) !== evidenceRelativePath(manifestPath),
        'binding: expected binding and manifest must be different files');
      binding = validateMysqlV1EvidenceBinding(input.json(expectedPath, 'expected binding'), scenarioId);
    }
    const manifest = input.json(manifestPath, 'manifest');
    evidenceEqual(manifest?.binding, binding, 'manifest.binding');
    const result = verify(input, manifest, binding);
    input.complete();
    const passed = result.violations.length === 0;
    return {
      passed, violations: result.violations, binding,
      observation: passed ? result.observation : null,
      summary: passed ? result.summary : null
    };
  } catch (error) {
    return {
      passed: false,
      violations: [error instanceof MysqlV1EvidenceError
        ? error.message : 'verification: unexpected failure'],
      binding, observation: null, summary: null
    };
  }
}

export function runMysqlV1VerifierCli(args, verify, scriptName) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(`Usage: node tools\\${scriptName} --input <absolute-directory> ` +
      '--manifest <relative-json> --expected <relative-binding-json>');
    return;
  }
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!['--input', '--manifest', '--expected'].includes(key) || values.has(key) ||
      typeof args[index + 1] !== 'string' || args[index + 1].startsWith('--')) {
      values.clear();
      break;
    }
    values.set(key, args[index + 1]);
  }
  const result = values.size === 3 ? verify({
    inputRoot: values.get('--input'),
    manifestPath: values.get('--manifest'),
    expectedPath: values.get('--expected')
  }) : {
    passed: false, violations: ['cli: --input, --manifest and --expected are required exactly once'],
    binding: null, observation: null, summary: null
  };
  console.log(JSON.stringify(result));
  if (!result.passed) process.exitCode = 1;
}
