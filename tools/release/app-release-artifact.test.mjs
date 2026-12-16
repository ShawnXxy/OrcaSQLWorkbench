import assert from 'node:assert/strict';
import test from 'node:test';
import { makeApp as appFixture, makeZip } from '../test-fixtures/toolchain-test-fixtures.mjs';
import { sha256 } from '../shared/release-io.mjs';

const api = await import('./app-release-artifact.mjs').catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  assert.fail('APP artifact validation is not implemented');
});
const application = {
  bundleName: 'dev.orcas.orcasql', vendor: 'Orcas', versionName: '0.1.0',
  versionCode: 1000001, product: 'default', buildMode: 'release'
};
const identity = {
  releaseTag: 'v0.1.0', tagObject: 'a'.repeat(40), sourceCommit: 'b'.repeat(40),
  sourceFingerprint: 'c'.repeat(64)
};

test('valid APP metadata matches the approved release', () => {
  const result = api.inspectAppArchive(appFixture(), application);
  assert.deepEqual(result.application, application);
  assert.deepEqual(result.modules, [{
    fileName: 'entry-default.hap', name: 'entry', type: 'entry', deviceTypes: ['tablet', '2in1']
  }]);
});

test('APP inspection collects actual module permission names for Profile checks', () => {
  const permissions = ['ohos.permission.INTERNET', 'ohos.permission.FILE_ACCESS_PERSIST'];
  const result = api.inspectAppArchive(appFixture({
    requestPermissions: permissions.map((name) => ({ name }))
  }), application);
  assert.deepEqual(result.requestedPermissions, [...permissions].sort());
  assert.deepEqual(api.inspectAppArchive(appFixture(), application).requestedPermissions, []);
});

test('APP inspection rejects malformed or duplicate permission declarations', () => {
  for (const requestPermissions of [
    null, 'ohos.permission.FILE_ACCESS_PERSIST', [{}], [{ name: 1 }], [{ name: '' }],
    [{ name: 'ohos.permission.FILE_ACCESS_PERSIST\n' }],
    [{ name: 'ohos.permission.INTERNET' }, { name: 'ohos.permission.INTERNET' }]
  ]) {
    assert.throws(() => api.inspectAppArchive(appFixture({ requestPermissions }), application));
  }
});

test('APP metadata rejects renamed HAPs and inconsistent nested identities', () => {
  assert.throws(() => api.inspectAppArchive(makeZip([{ name: 'module.json', data: '{}' }]), application));
  for (const [field, value] of [
    ['bundleName', 'dev.example.foreign'], ['vendor', 'Foreign'], ['versionName', '0.2.0'],
    ['versionCode', 1000002], ['debug', true], ['buildMode', 'debug'],
    ['compileSdkVersion', '6.1.1.125'], ['compileSdkVersion', 'other'], ['minAPIVersion', 60101023]
  ]) {
    assert.throws(() => api.inspectAppArchive(appFixture({ moduleApp: { [field]: value } }), application),
      /APP|module|release/);
  }
  assert.throws(() => api.inspectAppArchive(appFixture({ packVersionCode: 1000002 }), application));
  assert.throws(() => api.inspectAppArchive(appFixture({ moduleName: 'other' }), application));
  assert.throws(() => api.inspectAppArchive(appFixture({ devices: ['phone'] }), application));
});

test('APP structures reject duplicate metadata, unlisted members and incomplete package inventories', () => {
  for (const options of [
    { missing: 'entry-default.hap' }, { missing: 'pack.info' },
    { extra: { name: 'extra.hap', data: 'foreign' } },
    { extra: { name: '../escape', data: 'foreign' } },
    { extra: { name: 'pack.info', data: '{}' } },
    { duplicatePackage: true }, { duplicateModule: true },
    { moduleJson: '{"app":{"bundleName":"foreign","bundleName":"dev.orcas.orcasql"},"module":{}}' },
    { packJson: '{"summary":{},"summary":{},"packages":[]}' }
  ]) {
    assert.throws(() => api.inspectAppArchive(appFixture(options), application));
  }
});

test('APP nested expansion rejects oversized declarations before allocating the member', () => {
  const bytes = appFixture();
  const oversized = Buffer.from(bytes);
  let position = oversized.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert(position >= 0);
  oversized.writeUInt32LE(512 * 1024 * 1024 + 1, position + 24);
  assert.throws(() => api.inspectAppArchive(oversized, application), /oversized|limit/);
});

test('APP manifests project runtime paths out and preserve the unsigned and signed stages', () => {
  const bytes = appFixture();
  const artifact = { role: 'app', path: 'C:\\private\\local.app',
    fileName: 'OrcaSQL-0.1.0.app', byteLength: bytes.length, sha256: sha256(bytes) };
  const unsigned = api.createAppManifest({ identity, application, artifact, signature: null });
  assert.equal(unsigned.signature, null);
  assert.equal(unsigned.published, false);
  assert.equal(unsigned.artifact.path, undefined);
  assert.deepEqual(api.validateAppManifest(JSON.parse(JSON.stringify(unsigned)), { signed: false }), unsigned);
  const signature = { state: 'signed', signerSha256: 'd'.repeat(64), profileSha256: 'e'.repeat(64),
    verifier: 'harmonyos-hap-sign-tool-26.0.0.105' };
  const signed = api.createAppManifest({ identity, application, artifact, signature });
  assert.deepEqual(api.validateAppManifest(signed, { signed: true }).signature, signature);
  assert.throws(() => api.validateAppManifest({
    ...signed, signature: { ...signature, verifier: 'harmonyos-hap-sign-tool-6.1.1.125' }
  }, { signed: true }));
  assert.throws(() => api.validateAppManifest(signed, { signed: false }));
  assert.throws(() => api.validateAppManifest(unsigned, { signed: true }));
});

test('APP manifests reject false publication, hidden fields and malformed release identities', () => {
  const bytes = appFixture();
  const original = api.createAppManifest({ identity, application,
    artifact: { role: 'app', fileName: 'OrcaSQL.app', byteLength: bytes.length, sha256: sha256(bytes) },
    signature: null });
  for (const mutate of [
    (v) => { v.published = true; }, (v) => { v.secret = 'must-not-appear'; },
    (v) => { v.artifact.path = 'C:\\private\\file.app'; }, (v) => { v.artifact.role = 'hap'; },
    (v) => { v.artifact.fileName = '../foreign.app'; }, (v) => { v.artifact.byteLength = 0; },
    (v) => { v.artifact.sha256 = '0'.repeat(64); }, (v) => { v.schemaVersion = 2; },
    (v) => { v.identity.releaseTag = 'v0.2.0'; }, (v) => { v.identity.tagObject = 'branch'; },
    (v) => { v.identity.path = 'private'; }, (v) => { v.application.versionCode = 2147483648; },
    (v) => { v.application.product = 'other'; }, (v) => { v.application.buildMode = 'debug'; },
    (v) => { v.signature = { state: 'signed' }; }
  ]) {
    const value = structuredClone(original);
    mutate(value);
    assert.throws(() => api.validateAppManifest(value, { signed: false }));
  }
});
