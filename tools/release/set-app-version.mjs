import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('tagVersionReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { integer, object, readJsonWithin, readFileForReplacement } =
    await import('../shared/release-io.mjs');
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const { resolveAppVersion, replaceVersionProperties } = await import('./release-version.mjs');
  const { root, input } = object(operations, 'version adapter');
  object(input, 'version input');
  await operations.verifyRoot();
  if (input.schemaVersion !== 1 || typeof root !== 'string' ||
    typeof input.tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.tag) ||
    input.tag.includes('..') || input.tag.endsWith('.') || input.tag.endsWith('.lock')) {
    throw new Error('version input requires schemaVersion 1, root, and a safe release tag');
  }
  const policy = object((await readJsonWithin(root,
    'release/config/release-prerequisites.json')).tagVersionPolicy, 'tag policy');
  const result = await resolveAppVersion(policy, input.tag);
  const { versionName, versionCode } = result;
  if (input.checkOnly === true) return { ...result, changed: [] };
  if (input.checkOnly !== undefined && input.checkOnly !== false) {
    throw new Error('checkOnly must be boolean');
  }

  const app = await operations.readAppProfile();
  const appText = decode(app.bytes);
  const appDocument = parseJson5Document(appText);
  object(appDocument.app, 'app manifest');
  integer(appDocument.app.versionCode, 'current versionCode', Number.MAX_SAFE_INTEGER);
  if (typeof appDocument.app.versionName !== 'string' || versionCode < appDocument.app.versionCode) {
    throw new Error('version mutation cannot downgrade the current versionCode');
  }
  const changes = [];
  stage('AppScope/app.json5', app, appText, [
    [['app', 'versionName'], versionName], [['app', 'versionCode'], versionCode]
  ]);
  if (policy.updateCorePackageVersion) {
    const core = await readFileForReplacement(root, 'orcasql_core/oh-package.json5');
    const coreText = decode(core.bytes);
    const coreDocument = parseJson5Document(coreText);
    if (coreDocument.name !== '@arkdb/mysql' || typeof coreDocument.version !== 'string') {
      throw new Error('core package must identify @arkdb/mysql and its existing version');
    }
    stage('orcasql_core/oh-package.json5', core, coreText, [[['version'], versionName]]);
  }
  await operations.replaceVersionFiles(changes, operations.rename);
  return { ...result, changed: changes.map((change) => change.path) };

  function decode(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  function stage(path, snapshot, text, replacements) {
    const before = snapshot.bytes;
    const after = Buffer.from(replaceVersionProperties(text, replacements, parseJson5Document));
    if (!before.equals(after)) changes.push({
      path, before, after, mode: snapshot.mode, identity: snapshot.identity,
      verifyParents: snapshot.verifyParents
    });
  }

});
