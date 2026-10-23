#!/usr/bin/env node
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  evidenceArray, evidenceCheck, evidenceCount, evidenceEqual, evidenceObject,
  evidenceRelativePath, evidenceText, evidenceTimeInBinding,
  runMysqlV1VerifierCli, verifyMysqlV1OfflineInput
} from './mysql-v1-evidence-input.mjs';

export const MYSQL_V1_LOG_CANARY_CATEGORIES = Object.freeze([
  'password', 'credential', 'auth-scramble', 'handshake-salt', 'rsa-ciphertext', 'private-key',
  'host', 'ip-address', 'user', 'schema', 'table', 'object', 'uri', 'sql',
  'result-value', 'metric-value', 'process-detail', 'exception-message'
]);

export const MYSQL_V1_LOG_AUDIT_COVERAGE = Object.freeze({
  requiredSources: Object.freeze(['main-file', 'engine-file', 'native-hilog']),
  supportedSources: Object.freeze(['main-file', 'engine-file']),
  unsupportedSources: Object.freeze(['native-hilog']),
  complete: false
});

const DRIVER_SUBSYSTEMS = Object.freeze(['Conn', 'Auth', 'Proto', 'Net', 'Query']);
function driverTags(...subsystems) {
  return ['Orcas', 'ArkDB'].flatMap((prefix) => subsystems.map((subsystem) => `${prefix}.${subsystem}`));
}
const TAGS = Object.freeze({
  main: ['Orcas.Ability', 'Orcas.App', 'Orcas.Store', 'Orcas.Rpc'],
  engine: ['Orcas.Worker', ...driverTags(...DRIVER_SUBSYSTEMS)]
});
const CANARY_TAGS = Object.freeze({
  password: ['Orcas.Store', ...driverTags('Auth')],
  credential: ['Orcas.Store', ...driverTags('Auth')],
  'auth-scramble': driverTags('Auth'),
  'handshake-salt': driverTags('Auth', 'Conn'),
  'rsa-ciphertext': driverTags('Auth'),
  'private-key': driverTags('Auth', 'Net'),
  host: driverTags('Net', 'Conn'),
  'ip-address': driverTags('Net', 'Conn'),
  user: driverTags('Conn'),
  schema: driverTags('Conn', 'Query'),
  table: ['Orcas.App', ...driverTags('Query')],
  object: ['Orcas.App', ...driverTags('Query')],
  uri: ['Orcas.App', 'Orcas.Ability', 'Orcas.Store'],
  sql: driverTags('Query'),
  'result-value': driverTags('Query'),
  'metric-value': ['Orcas.Worker', 'Orcas.Rpc'],
  'process-detail': ['Orcas.Worker', 'Orcas.Rpc'],
  'exception-message': ['Orcas.App', 'Orcas.Rpc', 'Orcas.Worker', ...driverTags('Net', 'Query')]
});
const TOKEN_PATTERN = '#(?:[a-f0-9]{4}|empty)';
const TOKEN = new RegExp(`^${TOKEN_PATTERN}$`);
const SECRET_FIELDS = new Set([
  'password', 'pwd', 'passwd', 'secret', 'token', 'authorization', 'credential', 'credentials',
  'accesstoken', 'refreshtoken', 'connectionstring', 'authresponse', 'authdata', 'authpayload',
  'scramble', 'authscramble', 'salt', 'handshakesalt', 'serversalt', 'challenge', 'payload',
  'passphrase', 'passwordhash', 'scramblebytes', 'saltbytes', 'authresponsedata'
]);
const KEY_FIELDS = new Set([
  'privatekey', 'clientprivatekey', 'publickey', 'rsakey', 'rsaciphertext', 'ciphertext',
  'keymaterial', 'certificatepem', 'pem', 'certificate', 'key'
]);
const IDENTIFIER_FIELDS = new Set([
  'host', 'hostname', 'address', 'ip', 'ipaddress', 'user', 'username', 'schema', 'database',
  'table', 'object', 'uri', 'endpoint', 'customer'
]);
const SERVER_VERSION_FIELDS = new Set(['server', 'serverversion']);
const VALUE_FIELDS = new Set([
  'resultvalue', 'resultvalues', 'cell', 'cells', 'metric', 'metrics', 'metricvalue', 'metricvalues',
  'process', 'processdetail', 'processdetails', 'processinfo', 'processlist'
]);
const ERROR_FIELDS = new Set(['error', 'err', 'exception', 'message', 'errormessage']);
const SQL_FIELDS = new Set(['sql', 'query', 'statement']);
const PLUGIN = `(?:mysql_native_password|caching_sha2_password|${TOKEN_PATTERN})`;
const HANDSHAKE_MESSAGE = new RegExp(`^handshake family=(?:MySQL|MariaDB) plugin=${PLUGIN}$`);
const AUTH_MESSAGES = [
  /^scramble plugin=mysql_native_password$/,
  /^scramble plugin=caching_sha2_password \(fast\)$/,
  new RegExp(`^unsupported auth plugin=${PLUGIN}$`),
  new RegExp(`^auth-switch -> ${PLUGIN}$`),
  /^caching_sha2 fast-auth ok$/,
  /^caching_sha2 full-auth required$/,
  /^full-auth via TLS cleartext$/,
  /^full-auth via RSA public key$/
];
const PROTO_MESSAGES = [
  /^reassembling multi-packet payload seq=\d{1,3}$/,
  /^packet sequence gap expected=\d{1,3} actual=\d{1,3}$/,
  /^logical packet limit current=\d{1,16} next=\d{1,16} maximum=\d{1,16}$/
];
const QUERY_MESSAGES = [
  /^LOCAL INFILE requested by server \u2014 rejected \(security\)$/,
  /^ok affectedRows=\d{1,16} warnings=\d{1,16}$/,
  /^result-set index=\d{1,16} cols=\d{1,16}$/,
  /^query ok rows=\d{1,16} cols=\d{1,16} dur=\d{1,16}(?:\.\d{1,9})?ms$/,
  /^query stream ok results=\d{1,16} rows=\d{1,16}\/\d{1,16} dur=\d{1,16}(?:\.\d{1,9})?ms$/,
  new RegExp(String.raw`^query(?: stream)? failed kind=(?:Network|Tls|Auth|Protocol|Server|Timeout|Cancelled|Validation)` +
    String.raw`(?: code=\d{1,16})?(?: sqlState=[A-Z0-9]{5})? dur=\d{1,16}ms error=${TOKEN_PATTERN}$`)
];

export function auditMysqlV1Logs(options) {
  return verifyMysqlV1OfflineInput(options, 'logging-pii-audit', auditCapture);
}

function auditCapture(input, manifest, binding) {
  evidenceObject(manifest, ['schemaVersion', 'kind', 'binding', 'capture', 'files', 'canaries'],
    'manifest');
  evidenceCheck(manifest.schemaVersion === 1 && manifest.kind === 'mysql-v1-log-capture',
    'manifest: unsupported log capture format');
  const capture = manifest.capture;
  evidenceObject(capture, [
    'format', 'level', 'initialFiles', 'inventoryComplete', 'writersQuiesced', 'buffersDrained',
    'droppedRecords', 'prunedFiles', 'sourceReadErrors', 'sinkWriteErrors', 'maxFiles', 'rotationCounts'
  ], 'capture');
  evidenceCheck(capture.format === 'orcasql-filesink-v1' && capture.level === 'DEBUG',
    'capture: both FileSink streams must be captured at DEBUG');
  evidenceEqual(capture.initialFiles, [], 'capture.initialFiles');
  for (const field of ['inventoryComplete', 'writersQuiesced', 'buffersDrained']) {
    evidenceCheck(capture[field] === true, `capture.${field}: completeness is not established`);
  }
  for (const field of ['droppedRecords', 'prunedFiles', 'sourceReadErrors', 'sinkWriteErrors']) {
    evidenceCheck(capture[field] === 0, `capture.${field}: lossless capture is required`);
  }
  evidenceCount(capture.maxFiles, 1, 16, 'capture.maxFiles');
  evidenceObject(capture.rotationCounts, ['main', 'engine'], 'capture.rotationCounts');
  for (const stream of ['main', 'engine']) {
    evidenceCount(capture.rotationCounts[stream], 1, capture.maxFiles, `capture.rotations.${stream}`);
  }
  evidenceArray(manifest.files, 4, 34, 'capture.files');
  evidenceCheck(manifest.files.length === 2 + capture.rotationCounts.main + capture.rotationCounts.engine,
    'capture.files: active and complete rotated inventories are required');
  const files = new Map();
  let byteLength = 0;
  let recordCount = 0;
  for (const file of manifest.files) {
    evidenceObject(file, [
      'stream', 'rotation', 'recordCount', 'firstRecordAtUtc', 'lastRecordAtUtc', 'file'
    ], 'capture.file');
    evidenceCheck(['main', 'engine'].includes(file.stream), 'capture.file: unknown stream');
    evidenceCount(file.rotation, 0, capture.rotationCounts[file.stream], 'capture.file.rotation');
    evidenceCount(file.recordCount, 1, 200000, 'capture.file.recordCount');
    const name = `${file.stream}${file.rotation === 0 ? '' : `.${file.rotation}`}.log`;
    evidenceCheck(evidenceRelativePath(file.file?.path) === `logs/${name}`,
      'capture.file: file identity does not match stream and rotation');
    const key = `${file.stream}:${file.rotation}`;
    evidenceCheck(!files.has(key), 'capture.file: duplicate stream or rotation');
    const contents = input.referenced(file.file, 'capture.file');
    const records = parseFileRecords(contents.text, file.stream, binding);
    evidenceCheck(records.length === file.recordCount, 'capture.file: incomplete record count');
    evidenceCheck(file.firstRecordAtUtc === records[0].timestamp &&
      file.lastRecordAtUtc === records.at(-1).timestamp, 'capture.file: boundary records do not match');
    byteLength += contents.byteLength;
    recordCount += records.length;
    evidenceCount(recordCount, 1, 400000, 'capture.recordCount');
    files.set(key, records);
  }
  const streams = new Map();
  for (const stream of ['main', 'engine']) {
    const records = [];
    for (let rotation = capture.rotationCounts[stream]; rotation >= 0; rotation--) {
      const part = files.get(`${stream}:${rotation}`);
      evidenceCheck(part !== undefined, 'capture: missing active file or rotation');
      for (const record of part) records.push(record);
    }
    for (let index = 1; index < records.length; index++) {
      evidenceCheck(records[index].timestamp >= records[index - 1].timestamp,
        `capture.${stream}: records are out of order across rotation boundaries`);
    }
    const tags = new Set(records.map((record) => record.tag));
    const covered = stream === 'main'
      ? TAGS.main.every((tag) => tags.has(tag))
      : tags.has('Orcas.Worker') &&
        DRIVER_SUBSYSTEMS.every((subsystem) => driverTags(subsystem).some((tag) => tags.has(tag)));
    evidenceCheck(covered,
      `capture.${stream}: required subsystem coverage is missing`);
    streams.set(stream, records);
  }
  validateCanaries(manifest.canaries, files, binding);
  const violations = [];
  for (const [stream, records] of streams) {
    for (const [index, record] of records.entries()) {
      for (const category of sensitivePatterns(record.message)) {
        addViolation(violations, `logs.${stream}[${index + 1}]: prohibited ${category}`);
      }
      const subsystem = record.tag.slice(record.tag.indexOf('.') + 1);
      const formats = subsystem === 'Auth' ? AUTH_MESSAGES :
        subsystem === 'Proto' ? PROTO_MESSAGES :
          subsystem === 'Query' ? QUERY_MESSAGES : null;
      if (formats !== null && !formats.some((pattern) => pattern.test(record.message))) {
        addViolation(violations, `logs.${stream}[${index + 1}]: unsafe authentication/protocol/query format`);
      }
      if (subsystem === 'Conn' && /^handshake\b/.test(record.message) &&
        !HANDSHAKE_MESSAGE.test(record.message)) {
        addViolation(violations, `logs.${stream}[${index + 1}]: unsafe handshake format`);
      }
      if (index + 1 < records.length) {
        for (const category of sensitivePatterns(record.message + records[index + 1].message, false)) {
          addViolation(violations, `logs.${stream}[${index + 1}]: prohibited ${category} at record boundary`);
        }
      }
    }
    // Inspect message boundaries too: a value split across records or rotations is still a disclosure.
    const joined = records.map((record) => record.message).join('\n');
    const compact = records.map((record) => record.message).join('');
    for (const category of new Set([
      ...sensitivePatterns(joined), ...sensitivePatterns(compact, false)
    ])) {
      addViolation(violations, `logs.${stream}: prohibited ${category} across capture`);
    }
    const searchable = markerText(joined);
    for (const canary of manifest.canaries) {
      if (canaryEncodings(canary.value).some((value) => searchable.includes(markerText(value)))) {
        addViolation(violations, `logs.${stream}: configured canary disclosed`);
      }
    }
  }
  const coveredTags = new Set();
  for (const records of streams.values()) {
    for (const record of records) coveredTags.add(record.tag);
  }
  return {
    violations, observation: null,
    summary: {
      scope: 'orcasql-filesink-v1', completeWithinScope: true,
      coverage: structuredClone(MYSQL_V1_LOG_AUDIT_COVERAGE), fileCount: manifest.files.length,
      recordCount, byteLength, activeFiles: 2,
      rotatedFiles: manifest.files.length - 2,
      canaryCategories: MYSQL_V1_LOG_CANARY_CATEGORIES.length,
      coveredTags: coveredTags.size
    }
  };
}

function parseFileRecords(text, stream, binding) {
  evidenceCheck(text.endsWith('\n') && !text.includes('\r') && !text.includes('\t'),
    'capture: truncated record or unsupported line delimiters');
  const lines = text.slice(0, -1).split('\n');
  evidenceCount(lines.length, 1, 200000, 'capture.recordCount');
  return lines.map((line) => {
    evidenceCheck(Buffer.byteLength(line, 'utf8') <= 16384, 'capture: record exceeds UTF-8 limit');
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) {2}([DIWEF]) {2}((?:Orcas|ArkDB)\.[A-Za-z]+)( +)(\S.*)$/.exec(line);
    evidenceCheck(match !== null, 'capture: malformed structured record');
    const [, timestamp, , tag, padding, message] = match;
    evidenceCheck(TAGS[stream].includes(tag) && padding.length === Math.max(0, 14 - tag.length) + 2,
      'capture: unknown tag, wrong stream, or malformed column padding');
    evidenceTimeInBinding(timestamp, binding, 'capture.recordTimestamp');
    return { timestamp, tag, message };
  });
}

function validateCanaries(canaries, files, binding) {
  evidenceArray(canaries, MYSQL_V1_LOG_CANARY_CATEGORIES.length,
    MYSQL_V1_LOG_CANARY_CATEGORIES.length, 'capture.canaries');
  const categories = new Set();
  const values = new Set();
  for (const canary of canaries) {
    evidenceObject(canary, ['category', 'value', 'exercisedAtUtc', 'anchor'], 'capture.canary');
    evidenceCheck(MYSQL_V1_LOG_CANARY_CATEGORIES.includes(canary.category) &&
      !categories.has(canary.category), 'capture.canary: missing, duplicate, or unknown category');
    evidenceText(canary.value, 512, 'capture.canary.value');
    const normalized = markerText(canary.value);
    evidenceCheck(normalized.length >= 8 && !values.has(normalized) &&
      !/[\r\n\t]/.test(canary.value), 'capture.canary: weak or duplicate marker');
    categories.add(canary.category);
    values.add(normalized);
    const exercised = evidenceTimeInBinding(canary.exercisedAtUtc, binding, 'capture.canary.time');
    evidenceObject(canary.anchor, ['stream', 'rotation', 'line'], 'capture.canary.anchor');
    evidenceCheck(['main', 'engine'].includes(canary.anchor.stream), 'capture.canary: unknown stream');
    evidenceCount(canary.anchor.rotation, 0, 16, 'capture.canary.rotation');
    evidenceCount(canary.anchor.line, 1, 200000, 'capture.canary.line');
    const record = files.get(`${canary.anchor.stream}:${canary.anchor.rotation}`)?.[canary.anchor.line - 1];
    evidenceCheck(record !== undefined && CANARY_TAGS[canary.category].includes(record.tag),
      'capture.canary: no corresponding subsystem observation');
    const observed = Date.parse(record.timestamp);
    evidenceCheck(observed >= exercised && observed - exercised <= 10000,
      'capture.canary: exercise is not linked to its recorded observation');
  }
}

function decodeDiagnosticEscapes(value) {
  let decoded = value;
  for (let round = 0; round < 2; round++) {
    decoded = decoded.replace(/\\u\{([a-f0-9]{1,6})\}|(\\u\{)|\\u([a-f0-9]{4})|\\x([a-f0-9]{2})/gi,
      (_match, scalar, invalidBrace, unicode, hex) => {
        evidenceCheck(invalidBrace === undefined, 'capture: invalid brace-form Unicode diagnostic');
        if (scalar !== undefined) {
          const codePoint = Number.parseInt(scalar, 16);
          evidenceCheck(codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff),
            'capture: invalid brace-form Unicode diagnostic');
          return String.fromCodePoint(codePoint);
        }
        return String.fromCharCode(Number.parseInt(unicode ?? hex, 16));
      });
    decoded = decoded.replace(/(?:%[a-f0-9]{2})+/gi, (sequence) => {
      try {
        return decodeURIComponent(sequence);
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        evidenceCheck(false, 'capture: invalid percent-encoded diagnostic');
      }
    });
  }
  return decoded.normalize('NFKC');
}

function markerText(value) {
  return decodeDiagnosticEscapes(value).replace(/[\p{White_Space}\p{Cf}]+/gu, '').toLowerCase();
}

function canaryEncodings(value) {
  const bytes = Buffer.from(value, 'utf8');
  return [
    value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value),
    bytes.toString('hex'), bytes.toString('base64'), bytes.toString('base64url'),
    [...bytes].map((byte) => `0x${byte.toString(16).padStart(2, '0')}`).join(' '),
    [...value].map((character) => `\\u{${character.codePointAt(0).toString(16)}}`).join('')
  ];
}

function sensitivePatterns(message, recordBoundariesIntact = true) {
  const violations = new Set();
  const decoded = decodeDiagnosticEscapes(message).replace(/\p{Cf}/gu, '');
  const statements = [withoutBlockComments(decoded, ' '), withoutBlockComments(decoded, '')];
  const sql = /(?:^|[\s;:=>'"([{])(?:select(?:\s+|\s*\()\S|insert\s+(?:ignore\s+)?into\b|replace\s+into\b|update\s+\S+\s+set\b|delete\s+from\b|(?:create|alter|drop|truncate)\s+(?:temporary\s+)?(?:table|database|schema|user|view|index|procedure|function|trigger)\b|with\s+\S+\s+as\s*\(|call\s+\S|show\s+(?:databases|tables|processlist|variables|status)\b|explain\s+(?:select|insert|update|delete)\b|use(?:\s+|(?=[`"]))[`"a-z0-9_]+|(?:grant|revoke)\s+\S|set\s+[@a-z0-9_.]+\s*=)/i;
  if (statements.some((value) => sql.test(value))) violations.add('sql-text');
  const labels = /["']?\b([A-Za-z_][A-Za-z0-9_-]{0,63})["']?\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;)}\]]*)/g;
  for (const match of recordBoundariesIntact && /[:=]/.test(decoded) ? decoded.matchAll(labels) : []) {
    const key = match[1].replace(/[_-]/g, '').toLowerCase();
    const value = match[2].replace(/^(['"])(.*)\1$/s, '$2');
    if (SECRET_FIELDS.has(key)) violations.add('credential-or-auth-material');
    if (KEY_FIELDS.has(key)) violations.add('key-material');
    if (SERVER_VERSION_FIELDS.has(key)) violations.add('server-version-field');
    if (IDENTIFIER_FIELDS.has(key) && !TOKEN.test(value)) violations.add('raw-identifier');
    if (SQL_FIELDS.has(key) && !TOKEN.test(value)) violations.add('sql-text');
    if (VALUE_FIELDS.has(key)) violations.add('result-metric-or-process-detail');
    if (ERROR_FIELDS.has(key) && !TOKEN.test(value)) violations.add('raw-error-text');
    if (key === 'plugin' && !new RegExp(`^${PLUGIN}$`).test(value)) {
      violations.add('unmasked-auth-plugin');
    }
  }
  if (/-----\s*(?:begin|end)\s+[a-z0-9 ]*(?:key|certificate)[a-z0-9 ]*\s*-----/i.test(decoded)) {
    violations.add('key-material');
  }
  if (decoded.includes('://') ||
    /\b(?:file|content|datashare):\S/i.test(decoded)) violations.add('raw-uri');
  for (const match of decoded.matchAll(/[a-z0-9.-]+/gi)) {
    const token = match[0].replace(/^\.+|\.+$/g, '');
    if (!token.includes('.')) continue;
    if (token.length > 253) {
      if (recordBoundariesIntact) violations.add('oversized-dotted-identifier');
      continue;
    }
    const parts = token.split('.');
    if (/^[a-z]{2,63}$/i.test(parts.at(-1)) &&
      parts.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
      violations.add('raw-hostname');
    }
  }
  for (const pattern of [/(?:\d{1,3}\.){3}\d{1,3}/g, /[a-f0-9:.]+/gi]) {
    for (const match of decoded.matchAll(pattern)) {
      if (match[0].length <= 45 && isIP(match[0]) !== 0) violations.add('raw-ip-address');
    }
  }
  if (/(?:orcasql|mysql)[-_]canary/i.test(decoded)) violations.add('synthetic-canary');
  return violations;
}

function withoutBlockComments(value, replacement) {
  const parts = [];
  let offset = 0;
  let start = value.indexOf('/*');
  while (start !== -1) {
    const end = value.indexOf('*/', start + 2);
    if (end === -1) break;
    parts.push(value.slice(offset, start), replacement);
    offset = end + 2;
    start = value.indexOf('/*', offset);
  }
  parts.push(value.slice(offset));
  return parts.join('');
}

function addViolation(violations, violation) {
  if (violations.length < 128 && !violations.includes(violation)) violations.push(violation);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runMysqlV1VerifierCli(process.argv.slice(2), auditMysqlV1Logs, 'evidence/audit-mysql-v1-logs.mjs');
}
