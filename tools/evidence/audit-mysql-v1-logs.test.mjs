import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  auditMysqlV1Logs, MYSQL_V1_LOG_AUDIT_COVERAGE, MYSQL_V1_LOG_CANARY_CATEGORIES
} from './audit-mysql-v1-logs.mjs';
import {
  productionQueryDiagnostics, replaceSyntheticLog, syntheticLogBundle, syntheticLogLine,
  writeSyntheticEvidence, writeSyntheticJson
} from '../test-fixtures/mysql-v1-verifier-test-fixtures.mjs';

const script = fileURLToPath(new URL('./audit-mysql-v1-logs.mjs', import.meta.url));
const makeBundle = (t) => syntheticLogBundle(t, MYSQL_V1_LOG_CANARY_CATEGORIES);
const invalidLogTokens = [
  '#abc', '#abcde', '#ABCD', '#zzzz', 'abcd', '#1234-private', 'raw-server-message',
  '#empt', '#empty0', '#empty-private', '#EMPTY', '#Empty', 'empty', '#empty#abcd'
];

function appendMessage(bundle, message, stream = 'main', rotation = 0, tag = 'Orcas.App') {
  const file = bundle.manifest.files.find((item) => item.stream === stream && item.rotation === rotation);
  const text = readFileSync(join(bundle.root, ...file.file.path.split(/[\\/]/)), 'utf8');
  replaceSyntheticLog(bundle, stream, rotation,
    text + syntheticLogLine(tag, message, rotation === 0 ? 20 : 10));
  bundle.save();
}

test('complete benign active and rotated logs pass with bounded non-sensitive summary', (t) => {
  const bundle = makeBundle(t);
  const before = readFileSync(join(bundle.root, 'manifest.json'));
  const result = auditMysqlV1Logs(bundle.options);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.binding, bundle.binding);
  assert.equal(result.observation, null);
  assert.equal(result.summary.activeFiles, 2);
  assert.equal(result.summary.rotatedFiles, 2);
  assert.equal(result.summary.canaryCategories, 18);
  assert.equal(result.summary.coveredTags, 10);
  assert.equal(result.summary.completeWithinScope, true);
  assert.deepEqual(result.summary.coverage, {
    requiredSources: ['main-file', 'engine-file', 'native-hilog'],
    supportedSources: ['main-file', 'engine-file'],
    unsupportedSources: ['native-hilog'],
    complete: false
  });
  assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
  assert.deepEqual(readFileSync(join(bundle.root, 'manifest.json')), before);
});

test('handshake logs accept only safe family and allowlisted or masked plugin metadata', (t) => {
  const bundle = makeBundle(t);
  for (const family of ['MySQL', 'MariaDB']) {
    for (const plugin of ['mysql_native_password', 'caching_sha2_password', '#abcd', '#empty']) {
      appendMessage(bundle, `handshake family=${family} plugin=${plugin}`, 'engine', 0, 'Orcas.Conn');
    }
  }
  const result = auditMysqlV1Logs(bundle.options);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
});

test('handshake formats reject server versions, arbitrary suffixes and unsafe metadata', (t) => {
  const messages = [
    ...['8.0.44', '8.0.44-version-private-canary', '8.0.44 version-private-canary',
      '#abcd', '#empty', '#abcd version-private-canary'].map((version) =>
      `handshake server=${version} family=MySQL plugin=mysql_native_password`),
    'handshake family=MySQL plugin=mysql_native_password version-private-canary',
    'handshake family=MySQL plugin=mysql_native_password serverVersion=8.0.44',
    'handshake family=MySQL-version-private-canary plugin=mysql_native_password',
    'handshake family=Unknown plugin=mysql_native_password',
    'handshake family=MySQL plugin=plugin-private-canary',
    ...invalidLogTokens.map((token) => `handshake family=MySQL plugin=${token}`)
  ];
  for (const message of messages) {
    const bundle = makeBundle(t);
    appendMessage(bundle, message, 'engine', 0, 'Orcas.Conn');
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false, message);
    assert.match(result.violations.join(' '), /unsafe handshake format/);
    assert.equal(result.summary, null);
    assert.equal(result.observation, null);
    assert.equal(JSON.stringify(result).includes(message), false);
    assert.equal(JSON.stringify(result).includes('version-private-canary'), false);
  }
});

test('handshake captures with server-supplied controls fail without echoing the suffix', (t) => {
  for (const control of ['\r', '\n', '\t', '\u001b', '\u007f']) {
    const bundle = makeBundle(t);
    appendMessage(bundle,
      `handshake server=8.0.44-${control}version-private-canary family=MySQL plugin=mysql_native_password`,
      'engine', 0, 'Orcas.Conn');
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.equal(JSON.stringify(result).includes('version-private-canary'), false);
    assert.equal(result.summary, null);
    assert.equal(result.observation, null);
  }
});

test('connection records reject server version fields even when masked', (t) => {
  for (const [stream, tag, prefix, suffix] of [
    ['engine', 'Orcas.Worker', 'connect OK connId=42', ' sessions=1'],
    ['main', 'Orcas.Rpc', '<- connect id=42 ok=true dur=85ms', ''],
    ['main', 'Orcas.App', 'openSession ok=true conn=42', '']
  ]) {
    for (const field of [
      'server', 'serverVersion', 'server_version', 'SERVER', 'Server_Version', 'server-version'
    ]) {
      for (const version of ['8.0.44', '8.0.44-version-private-canary', '#abcd', '#empty']) {
        const bundle = makeBundle(t);
        const message = `${prefix} ${field}=${version}${suffix}`;
        appendMessage(bundle, message, stream, 0, tag);
        const result = auditMysqlV1Logs(bundle.options);
        assert.equal(result.passed, false, message);
        assert.match(result.violations.join(' '), /prohibited server-version-field/);
        assert.equal(result.summary, null);
        assert.equal(result.observation, null);
        assert.equal(JSON.stringify(result).includes(version), false);
      }
    }
  }
});

test('production query failure diagnostics pass the complete FileSink audit', async (t) => {
  const { OrcaSqlError, queryFailureDiagnostic } = productionQueryDiagnostics();
  for (const [operation, error] of [
    ['query', OrcaSqlError.server('server-message-canary sql=SELECT private_query_canary', 1064, '42000')],
    ['query stream', OrcaSqlError.network('network-message-canary')]
  ]) {
    await t.test(operation, (t) => {
      const bundle = makeBundle(t);
      const message = `${operation} failed ${queryFailureDiagnostic(error, 25)}`;
      replaceSyntheticLog(bundle, 'engine', 0,
        syntheticLogLine('Orcas.Worker', 'op=serverMetrics sessions=1', 20) +
        syntheticLogLine('Orcas.Query', message, 20));
      bundle.save();
      const result = auditMysqlV1Logs(bundle.options);
      assert.equal(result.passed, true, `${message}: ${JSON.stringify(result)}`);
      assert.deepEqual(result.violations, []);
      assert.equal(result.summary.completeWithinScope, true);
      assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
      assert.equal(result.observation, null);
    });
  }
});

test('production empty-message query failures pass the complete FileSink audit', async (t) => {
  const { OrcaSqlError, queryFailureDiagnostic } = productionQueryDiagnostics();
  for (const operation of ['query', 'query stream']) {
    await t.test(operation, (t) => {
      const bundle = makeBundle(t);
      const diagnostic = queryFailureDiagnostic(OrcaSqlError.server('', 1064, '42000'), 25);
      assert.equal(diagnostic, 'kind=Server code=1064 sqlState=42000 dur=25ms error=#empty');
      appendMessage(bundle, `${operation} failed ${diagnostic}`, 'engine', 0, 'Orcas.Query');
      const networkDiagnostic = queryFailureDiagnostic(OrcaSqlError.network(''), 0);
      assert.equal(networkDiagnostic, 'kind=Network dur=0ms error=#empty');
      appendMessage(bundle, `${operation} failed ${networkDiagnostic}`, 'engine', 0, 'Orcas.Query');
      const result = auditMysqlV1Logs(bundle.options);
      assert.equal(result.passed, true, JSON.stringify(result));
      assert.deepEqual(result.violations, []);
      assert.equal(result.summary.completeWithinScope, true);
      assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
      assert.equal(result.observation, null);
    });
  }
});

test('production empty-value tokens are accepted for masked fields and authentication plugins', (t) => {
  const { authPluginLogValue } = productionQueryDiagnostics();
  const token = authPluginLogValue('');
  assert.equal(token, '#empty');
  const bundle = makeBundle(t);
  appendMessage(bundle,
    ['host', 'user', 'schema', 'table', 'object', 'sql', 'error'].map((field) => `${field}=${token}`).join(' '));
  appendMessage(bundle, `unsupported auth plugin=${token}`, 'engine', 0, 'Orcas.Auth');
  appendMessage(bundle, `auth-switch -> ${token}`, 'engine', 0, 'Orcas.Auth');
  const result = auditMysqlV1Logs(bundle.options);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
});

test('masked fields and authentication plugins reject malformed or extended tokens', (t) => {
  for (const token of invalidLogTokens) {
    const bundle = makeBundle(t);
    appendMessage(bundle, `host=${token} sql=${token} error=${token}`);
    appendMessage(bundle, `unsupported auth plugin=${token}`, 'engine', 0, 'Orcas.Auth');
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false, token);
    for (const category of ['raw-identifier', 'sql-text', 'raw-error-text', 'unmasked-auth-plugin']) {
      assert.ok(result.violations.some((violation) => violation.includes(`prohibited ${category}`)), token);
    }
    assert.match(result.violations.join(' '), /unsafe authentication\/protocol\/query format/);
    assert.equal(result.summary, null);
    assert.equal(result.observation, null);
    assert.equal(JSON.stringify(result).includes(token), false);
  }
});

test('production query failures cover every kind and optional metadata shape', async (t) => {
  const { OrcaSqlError, OrcaSqlErrorKind, queryFailureDiagnostic } = productionQueryDiagnostics();
  for (const operation of ['query', 'query stream']) {
    for (const [name, kind] of Object.entries(OrcaSqlErrorKind)) {
      await t.test(`${operation} ${name}`, (t) => {
        const bundle = makeBundle(t);
        for (const [code, sqlState] of [
          [undefined, undefined], [0, undefined], [undefined, 'HY000'],
          [65535, '42S02'], [Number.MAX_SAFE_INTEGER, '00000']
        ]) {
          const error = new OrcaSqlError(kind,
            'server-message-canary sql=SELECT private_query_canary password=private_password', code, sqlState);
          const diagnostic = queryFailureDiagnostic(error, 25);
          assert.equal(diagnostic.includes(' code='), code !== undefined);
          assert.equal(diagnostic.includes(' sqlState='), sqlState !== undefined);
          if (code !== undefined) assert.ok(diagnostic.includes(` code=${code} `));
          if (sqlState !== undefined) assert.ok(diagnostic.includes(` sqlState=${sqlState} `));
          appendMessage(bundle, `${operation} failed ${diagnostic}`, 'engine', 0, 'Orcas.Query');
        }
        const result = auditMysqlV1Logs(bundle.options);
        assert.equal(result.passed, true, JSON.stringify(result));
        assert.deepEqual(result.violations, []);
        assert.equal(result.summary.completeWithinScope, true);
        assert.deepEqual(result.summary.coverage, MYSQL_V1_LOG_AUDIT_COVERAGE);
      });
    }
  }
});

test('production query failures omit unsafe metadata and normalize duration before auditing', (t) => {
  const { OrcaSqlError, OrcaSqlErrorKind, queryFailureDiagnostic } = productionQueryDiagnostics();
  for (const operation of ['query', 'query stream']) {
    const bundle = makeBundle(t);
    for (const [duration, expectedDuration] of [
      [0, 0], [-17.5, 0], [0.9, 0], [25.9, 25],
      [NaN, 0], [Infinity, 0], [-Infinity, 0],
      [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      [Number.MAX_SAFE_INTEGER + 1024, Number.MAX_SAFE_INTEGER]
    ]) {
      const diagnostic = queryFailureDiagnostic(OrcaSqlError.network('network-message-canary'), duration);
      assert.ok(diagnostic.includes(` dur=${expectedDuration}ms error=`));
      appendMessage(bundle, `${operation} failed ${diagnostic}`, 'engine', 0, 'Orcas.Query');
    }
    for (const [code, sqlState] of [
      [NaN, '42a00'], [Infinity, '42\n00'], [-Infinity, '4200'], [1.5, '420000'], [NaN, '42_00']
    ]) {
      const error = new OrcaSqlError(OrcaSqlErrorKind.Server, 'server-message-canary', code, sqlState);
      const diagnostic = queryFailureDiagnostic(error, 25);
      assert.equal(diagnostic.includes(' code='), false);
      assert.equal(diagnostic.includes(' sqlState='), false);
      appendMessage(bundle, `${operation} failed ${diagnostic}`, 'engine', 0, 'Orcas.Query');
    }
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.deepEqual(result.violations, []);
  }
});

test('query failure formats reject case-mutated or unknown kinds and unsafe payloads', (t) => {
  const { OrcaSqlError, OrcaSqlErrorKind, queryFailureDiagnostic } = productionQueryDiagnostics();
  const diagnostic = queryFailureDiagnostic(OrcaSqlError.server('synthetic-query-failure', 1064, '42000'), 25);
  const invalid = [
    ...Object.keys(OrcaSqlErrorKind).flatMap((name) => [
      diagnostic.replace(/kind=\S+/, `kind=${name.toLowerCase()}`),
      diagnostic.replace(/kind=\S+/, `kind=${name.toUpperCase()}`),
      diagnostic.replace(/kind=\S+/, `kind=${name[0].toLowerCase()}${name[1].toUpperCase()}${name.slice(2)}`)
    ]),
    ...['Unknown', 'ServerError', 'NetworkServer', 'SeRvEr', ''].map((kind) =>
      diagnostic.replace(/kind=\S+/, `kind=${kind}`)),
    ...['-1', '+1064', '1.5', '1e3', 'NaN', 'Infinity', '12345678901234567', ''].map((code) =>
      diagnostic.replace(/code=\S+/, `code=${code}`)),
    ...['42s02', '4200', '420000', '42_00', '42-00', ''].map((sqlState) =>
      diagnostic.replace(/sqlState=\S+/, `sqlState=${sqlState}`)),
    ...['-1', '+25', '0.5', '1e3', 'NaN', 'Infinity', '12345678901234567', ''].map((duration) =>
      diagnostic.replace(/dur=\S+/, `dur=${duration}ms`)),
    ...invalidLogTokens.map((token) =>
      diagnostic.replace(/error=\S+/, `error=${token}`)),
    diagnostic.replace('code=1064 sqlState=42000', 'sqlState=42000 code=1064'),
    diagnostic.replace('code=1064', 'code=1064 code=1064'),
    diagnostic.replace('sqlState=42000', 'sqlState=42000 sqlState=42000'),
    ...[' private-payload', ' sql=SELECT private_query_canary', ' password=private_password',
      ' error=raw-server-message', ' server-message-canary', ' error=#1234'].map((suffix) => diagnostic + suffix)
  ];
  for (const operation of ['query', 'query stream']) {
    for (const message of new Set(invalid)) {
      const bundle = makeBundle(t);
      appendMessage(bundle, `${operation} failed ${message}`, 'engine', 0, 'Orcas.Query');
      const result = auditMysqlV1Logs(bundle.options);
      assert.equal(result.passed, false, `${operation}: ${message}`);
      assert.match(result.violations.join(' '), /unsafe authentication\/protocol\/query format/);
      assert.equal(result.summary, null);
      assert.equal(result.observation, null);
      assert.equal(JSON.stringify(result).includes(message), false);
    }
  }
});

test('privacy auditing rejects each forbidden category without echoing sensitive contents', (t) => {
  const messages = [
    ['password=synthetic-private-password', 'credential-or-auth-material'],
    ['rpc.auth_response=0123456789abcdef', 'credential-or-auth-material'],
    ['handshake_salt=0123456789abcdef', 'credential-or-auth-material'],
    ['rsa_ciphertext=0123456789abcdef', 'key-material'],
    ['private_key=synthetic-private-key', 'key-material'],
    ['credential=#abcd', 'credential-or-auth-material'],
    ['password=#empty', 'credential-or-auth-material'],
    ['credential=#empty', 'credential-or-auth-material'],
    ['auth_response=#empty', 'credential-or-auth-material'],
    ['rsa_ciphertext=#empty', 'key-material'],
    ['private_key=#empty', 'key-material'],
    ['result_value=#empty', 'result-metric-or-process-detail'],
    ['metric_value=#empty', 'result-metric-or-process-detail'],
    ['process_detail=#empty', 'result-metric-or-process-detail'],
    ['host=synthetic-private-host', 'raw-identifier'],
    ['user=synthetic-private-user', 'raw-identifier'],
    ['schema=synthetic-private-schema', 'raw-identifier'],
    ['table=synthetic-private-table', 'raw-identifier'],
    ['object=synthetic-private-object', 'raw-identifier'],
    ['error=synthetic-private-exception', 'raw-error-text'],
    ['payload=0123456789abcdef', 'credential-or-auth-material'],
    ['passphrase=synthetic-private-passphrase', 'credential-or-auth-material'],
    ['sql=SELECT private_fixture_value', 'sql-text'],
    ['SeLeCt/**/private_fixture_value', 'sql-text'],
    ['SEL/**/ECT private_fixture_value', 'sql-text'],
    ['diagnostic:SELECT(1)', 'sql-text'],
    ['->SELECT private_fixture_value', 'sql-text'],
    ['CREATE TEMPORARY TABLE fixture (id INT)', 'sql-text'],
    ['USE`private_fixture`', 'sql-text'],
    ['statement=DROP TABLE private_fixture', 'sql-text'],
    ['query=WITH fixture AS (SELECT 1) SELECT * FROM fixture', 'sql-text'],
    ['CALL private_fixture()', 'sql-text'],
    ['result_value=synthetic-private-result', 'result-metric-or-process-detail'],
    ['metricValue=987654321', 'result-metric-or-process-detail'],
    ['process_detail=private-fixture', 'result-metric-or-process-detail'],
    ['connectionString=mysql://private.invalid', 'credential-or-auth-material'],
    ['endpoint=tcp://synthetic.invalid:3306', 'raw-uri'],
    ['synthetic-private.internal', 'raw-hostname'],
    ['192.0.2.44', 'raw-ip-address'], ['[2001:db8::44]', 'raw-ip-address'],
    ['-----BEGIN PRIVATE KEY-----', 'key-material'],
    ['MYSQL_CANARY_ADVERSARIAL', 'synthetic-canary'],
    ['plugin=synthetic-private-plugin', 'unmasked-auth-plugin']
  ];
  for (const [message, category] of messages) {
    const bundle = makeBundle(t);
    appendMessage(bundle, message);
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false, message);
    assert.ok(result.violations.some((violation) => violation.includes(`prohibited ${category}`)), message);
    assert.equal(JSON.stringify(result).includes(message), false, message);
    assert.equal(result.summary, null);
  }
});

test('canary checks cover encodings, Unicode and fragments across rotation boundaries', (t) => {
  const marker = 'opaque-synthetic-value-849572';
  for (const encode of [
    (value) => value,
    (value) => Buffer.from(value).toString('hex'),
    (value) => Buffer.from(value).toString('base64'),
    (value) => Buffer.from(value).toString('base64url'),
    (value) => [...Buffer.from(value)].map((byte) => `%${byte.toString(16)}`).join(''),
    (value) => [...value].map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''),
    (value) => [...value].map((char) => `\\x${char.charCodeAt(0).toString(16)}`).join(''),
    (value) => [...value].join('\u200b')
  ]) {
    const bundle = makeBundle(t);
    bundle.manifest.canaries[0].value = marker;
    appendMessage(bundle, encode(marker));
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.match(result.violations.join(' '), /configured canary/);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
  const bundle = makeBundle(t);
  bundle.manifest.canaries[0].value = 'opaque-\u79c1\u5bc6-value-\u2460';
  const split = 'opaque-\u79c1\u5bc6-';
  appendMessage(bundle, split, 'main', 1);
  const active = bundle.manifest.files.find((item) => item.stream === 'main' && item.rotation === 0);
  const original = readFileSync(join(bundle.root, ...active.file.path.split(/[\\/]/)), 'utf8');
  replaceSyntheticLog(bundle, 'main', 0, syntheticLogLine('Orcas.App', 'value-1', 20) + original);
  bundle.save();
  const result = auditMysqlV1Logs(bundle.options);
  assert.equal(result.passed, false);
  assert.match(result.violations.join(' '), /configured canary/);
});

test('canary matching decodes mixed and nested brace-form Unicode diagnostics', (t) => {
  const marker = 'opaque-\u{1f600}-synthetic-\u79c1';
  for (const encoded of [
    'opaque-\\u{1f600}-synthetic-\u79c1',
    'opaque-\\u{01F600}-synthetic-\\u{0079C1}',
    [...marker].map((character) => `\\u{${character.codePointAt(0).toString(16).padStart(6, '0')}}`).join(''),
    encodeURIComponent('opaque-\\u{1f600}-synthetic-\\u{79c1}'),
    'opaque-\\u{5c}u{1f600}-synthetic-\\u79c1',
    'opaque-\\ud83d\\ude00-synthetic-\\u{79c1}'
  ]) {
    const bundle = makeBundle(t);
    bundle.manifest.canaries[0].value = marker;
    appendMessage(bundle, encoded);
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.match(result.violations.join(' '), /configured canary/);
    assert.equal(result.summary, null);
    assert.equal(JSON.stringify(result).includes(marker), false);
    assert.equal(JSON.stringify(result).includes(encoded), false);
  }
});

test('invalid brace-form code points fail closed without echoing diagnostic content', (t) => {
  for (const encoded of [
    '\\u{d800}', '\\u{DFFF}', '\\u{110000}', '\\u{ffffff}', '\\u{}',
    '\\u{0000000}', '\\u{not-hex}', '\\u{1234567}', '\\u{1f600', `\\u{${'f'.repeat(15000)}}`
  ]) {
    const bundle = makeBundle(t);
    appendMessage(bundle, `synthetic-private-${encoded}`);
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.match(result.violations.join(' '), /invalid brace-form Unicode/);
    assert.equal(result.summary, null);
    assert.equal(JSON.stringify(result).includes('synthetic-private'), false);
    assert.equal(JSON.stringify(result).includes(encoded), false);
  }
});

test('valid brace-form scalar boundaries preserve benign capture handling', (t) => {
  const bundle = makeBundle(t);
  appendMessage(bundle, 'bounded\\u{20}diagnostic-\\u{d7ff}-\\u{e000}-\\u{10ffff}');
  assert.equal(auditMysqlV1Logs(bundle.options).passed, true);
});

test('each active or rotated stream is audited, not just current main.log', (t) => {
  for (const [stream, rotation] of [['main', 0], ['main', 1], ['engine', 0], ['engine', 1]]) {
    const bundle = makeBundle(t);
    appendMessage(bundle, 'password=synthetic-leak', stream, rotation,
      stream === 'main' ? 'Orcas.App' : 'Orcas.Worker');
    assert.equal(auditMysqlV1Logs(bundle.options).passed, false, `${stream}:${rotation}`);
  }
});

test('the oldest retained rotation is covered and fragmented SQL is rejected', (t) => {
  const bundle = makeBundle(t);
  bundle.manifest.capture.rotationCounts = { main: 5, engine: 5 };
  for (const stream of ['main', 'engine']) {
    for (let rotation = 2; rotation <= 5; rotation++) {
      replaceSyntheticLog(bundle, stream, rotation,
        syntheticLogLine(stream === 'main' ? 'Orcas.App' : 'Orcas.Worker', 'startup', 5));
    }
  }
  bundle.save();
  assert.equal(auditMysqlV1Logs(bundle.options).passed, true);
  replaceSyntheticLog(bundle, 'engine', 5, syntheticLogLine('Orcas.Worker', 'password=synthetic', 5));
  bundle.save();
  assert.equal(auditMysqlV1Logs(bundle.options).passed, false);
  const split = makeBundle(t);
  appendMessage(split, 'SE');
  appendMessage(split, 'LECT private_fixture');
  assert.match(auditMysqlV1Logs(split.options).violations.join(' '), /sql-text at record boundary/);
});

test('safe auth metadata, masks and numeric query diagnostics are not secret disclosures', (t) => {
  const bundle = makeBundle(t);
  const { OrcaSqlError, queryFailureDiagnostic } = productionQueryDiagnostics();
  for (const message of [
    'scramble plugin=caching_sha2_password (fast)', 'unsupported auth plugin=#1234',
    'auth-switch -> #1234', 'caching_sha2 fast-auth ok', 'caching_sha2 full-auth required',
    'full-auth via TLS cleartext', 'full-auth via RSA public key'
  ]) appendMessage(bundle, message, 'engine', 0, 'Orcas.Auth');
  for (const message of [
    'LOCAL INFILE requested by server \u2014 rejected (security)', 'ok affectedRows=0 warnings=1',
    'result-set index=0 cols=3', 'query stream ok results=2 rows=50000/50001 dur=3.5ms',
    'query failed ' + queryFailureDiagnostic(OrcaSqlError.network('synthetic-query-failure'), 0)
  ]) appendMessage(bundle, message, 'engine', 0, 'Orcas.Query');
  appendMessage(bundle, 'host=#1234 user=#1234 schema=#1234 table=#1234 object=#1234 sql=#1234 error=#1234');
  assert.equal(auditMysqlV1Logs(bundle.options).passed, true);
});

test('record byte limit is enforced on UTF-8 bytes rather than character count', (t) => {
  const bundle = makeBundle(t);
  const prefix = syntheticLogLine('Orcas.App', '', 20).slice(0, -1);
  const message = 'x'.repeat(16384 - Buffer.byteLength(prefix));
  appendMessage(bundle, message);
  assert.equal(auditMysqlV1Logs(bundle.options).passed, true);
  appendMessage(bundle, message + 'x');
  assert.match(auditMysqlV1Logs(bundle.options).violations.join(' '), /UTF-8 limit/);
});

test('long hexadecimal, dotted, and unterminated-comment inputs remain bounded', (t) => {
  const benign = makeBundle(t);
  appendMessage(benign, 'a'.repeat(15000));
  assert.equal(auditMysqlV1Logs(benign.options).passed, true);
  const dotted = makeBundle(t);
  appendMessage(dotted, 'a.'.repeat(7000));
  assert.match(auditMysqlV1Logs(dotted.options).violations.join(' '), /oversized-dotted-identifier/);
  const commented = makeBundle(t);
  appendMessage(commented, 'SELECT ' + '/* '.repeat(4000));
  assert.match(auditMysqlV1Logs(commented.options).violations.join(' '), /sql-text/);
});

test('invalid diagnostic percent encoding cannot be accepted as a clean normalization', (t) => {
  const bundle = makeBundle(t);
  appendMessage(bundle, 'synthetic-%ff-marker');
  const result = auditMysqlV1Logs(bundle.options);
  assert.equal(result.passed, false);
  assert.match(result.violations.join(' '), /invalid percent-encoded/);
  assert.equal(JSON.stringify(result).includes('%ff'), false);
});

test('authentication, packet and query diagnostic formats reject raw unlabeled payloads', (t) => {
  for (const [tag, message] of [
    ['Orcas.Auth', 'scramble 0123456789abcdef'],
    ['Orcas.Auth', 'auth-switch -> private_plugin'],
    ['Orcas.Auth', 'full-auth via RSA public key 0123456789abcdef'],
    ['Orcas.Proto', 'packet sequence gap expected=1 actual=2 extra-payload'],
    ['Orcas.Query', 'query stream ok results=1 rows=1/1 dur=2ms private-cell']
  ]) {
    const bundle = makeBundle(t);
    appendMessage(bundle, message, 'engine', 0, tag);
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.match(result.violations.join(' '), /unsafe authentication\/protocol\/query format/);
  }
});

test('coverage and source-completeness omissions are not evidence of a clean capture', (t) => {
  for (const mutate of [
    (m) => { delete m.capture.buffersDrained; },
    (m) => { m.capture.inventoryComplete = false; },
    (m) => { m.capture.writersQuiesced = false; },
    (m) => { m.capture.droppedRecords = 1; },
    (m) => { m.capture.prunedFiles = 1; },
    (m) => { m.capture.sourceReadErrors = 1; },
    (m) => { m.capture.sinkWriteErrors = 1; },
    (m) => { m.capture.initialFiles = ['main.log']; },
    (m) => { m.capture.level = 'INFO'; },
    (m) => { m.capture.format = 'native-hilog'; },
    (m) => { m.hilog = { complete: true }; },
    (m) => { m.capture.rotationCounts.engine = 0; },
    (m) => { m.files.pop(); },
    (m) => { m.files[0].recordCount++; },
    (m) => { m.files[0].firstRecordAtUtc = '2026-09-20T00:00:11.000Z'; },
    (m) => { m.files[0].rotation = 2; },
    (m) => { m.files[1] = m.files[0]; },
    (m) => { m.canaries.pop(); },
    (m) => { m.canaries[0].category = m.canaries[1].category; },
    (m) => { m.canaries[0].value = '#abcd'; },
    (m) => { m.canaries[0].anchor.line = 999; },
    (m) => { m.canaries[0].exercisedAtUtc = '2026-09-20T00:00:11.000Z'; },
    (m) => { m.canaries[0].anchor = { stream: 'engine', rotation: 1, line: 5 }; }
  ]) {
    const bundle = makeBundle(t);
    mutate(bundle.manifest);
    bundle.save();
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false, JSON.stringify(bundle.manifest.capture));
    assert.equal(result.summary, null);
  }
});

test('all declared rotations and actual directory entries must match exactly', (t) => {
  const missing = makeBundle(t);
  unlinkSync(join(missing.root, 'logs', 'engine.1.log'));
  assert.match(auditMysqlV1Logs(missing.options).violations.join(' '), /missing/);
  const extra = makeBundle(t);
  writeSyntheticEvidence(extra.root, 'logs\\main.2.log', syntheticLogLine('Orcas.App', 'onCreate'));
  assert.match(auditMysqlV1Logs(extra.options).violations.join(' '), /unreferenced/);
  const stale = makeBundle(t);
  stale.manifest.files[0].file.sha256 = '9'.repeat(64);
  stale.save();
  assert.match(auditMysqlV1Logs(stale.options).violations.join(' '), /digest/);
});

test('malformed, truncated, oversized, out-of-window and misordered records fail closed', (t) => {
  for (const text of [
    syntheticLogLine('Orcas.App', 'onCreate').trimEnd(),
    syntheticLogLine('Orcas.App', 'onCreate') + 'partial\n',
    syntheticLogLine('Orcas.Unknown', 'onCreate'),
    syntheticLogLine('Orcas.App', 'onCreate').replace('  I  ', ' I '),
    syntheticLogLine('Orcas.App', 'onCreate').replace('2026-09-20', '2026-02-30'),
    syntheticLogLine('Orcas.App', 'onCreate').replace('00:00:10', '00:02:10'),
    syntheticLogLine('Orcas.App', 'line\r\ncontinuation'),
    syntheticLogLine('Orcas.App', '\u00e9'.repeat(9000)),
    syntheticLogLine('Orcas.App', 'onCreate', 30) + syntheticLogLine('Orcas.App', 'onCreate', 10)
  ]) {
    const bundle = makeBundle(t);
    replaceSyntheticLog(bundle, 'main', 0, text);
    bundle.save();
    assert.equal(auditMysqlV1Logs(bundle.options).passed, false);
  }
  const bundle = makeBundle(t);
  const rotated = bundle.manifest.files.find((file) => file.stream === 'main' && file.rotation === 1);
  const text = readFileSync(join(bundle.root, ...rotated.file.path.split(/[\\/]/)), 'utf8')
    .replaceAll('00:00:10', '00:00:30');
  replaceSyntheticLog(bundle, 'main', 1, text);
  bundle.save();
  assert.match(auditMysqlV1Logs(bundle.options).violations.join(' '), /out of order/);
});

test('CLI requires independent binding and emits sanitized results without writing artifacts', (t) => {
  const bundle = makeBundle(t);
  writeSyntheticJson(bundle.root, 'expected.json', bundle.binding);
  const child = spawnSync(process.execPath, [script, '--input', bundle.root,
    '--manifest', 'manifest.json', '--expected', 'expected.json'], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(JSON.parse(child.stdout).passed, true);
  const missing = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).passed, false);
  const duplicate = spawnSync(process.execPath, [script, '--input', 'synthetic-private-path',
    '--input', bundle.root], { encoding: 'utf8' });
  assert.equal(duplicate.status, 1);
  assert.equal(duplicate.stdout.includes('synthetic-private-path'), false);
});

test('stale run/artifact/device/repetition/procedure capture identity never satisfies caller binding', (t) => {
  for (const [field, value] of [
    ['attemptId', 'previous-attempt'], ['repetition', 2], ['deviceFixture', 'other-device'],
    ['sourceCommit', '9'.repeat(40)], ['sourceFingerprint', '9'.repeat(64)],
    ['productionHapSha256', '9'.repeat(64)], ['procedureId', 'other-procedure']
  ]) {
    const bundle = makeBundle(t);
    bundle.manifest.binding[field] = value;
    bundle.save();
    const result = auditMysqlV1Logs(bundle.options);
    assert.equal(result.passed, false);
    assert.deepEqual(result.binding, bundle.binding);
    assert.match(result.violations.join(' '), /manifest.binding/);
  }
});

test('module import performs no default capture discovery or command execution', (t) => {
  const bundle = makeBundle(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(new URL('./audit-mysql-v1-logs.mjs', import.meta.url).href)}); ` +
    'console.log(typeof m.auditMysqlV1Logs);'], { cwd: bundle.root, encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.equal(child.stdout.trim(), 'function');
  assert.equal(child.stderr, '');
});
