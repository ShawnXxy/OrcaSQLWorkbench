import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('harReleaseReady', async (adapter) => {
  const operations = typeof adapter === 'function' ? await adapter() : adapter;
  const { object, integer, relativePath, readFileWithin, readJsonWithin, inspectArchive, sha256 } =
    await import('../shared/release-io.mjs');
  const { parseJson5Document } = await import('./check-release-readiness.mjs');
  const { run: versionOperation } = await import('./set-app-version.mjs');
  const { execFileSync } = await import('node:child_process');
  const { computeProductionSourceFingerprint, computeProductionSourceFingerprintAtCommit } =
    await import('../shared/source-fingerprint.mjs');
  const { posix } = await import('node:path');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { root, input, environment = {} } = object(operations, 'HAR adapter');
  object(input, 'HAR input');
  await operations.verifyRoot();
  if (input.schemaVersion !== 1 || typeof root !== 'string' ||
    !/^[0-9a-f]{40}$/.test(input.tagObject) || !/^[0-9a-f]{40}$/.test(input.commit) ||
    !/^[0-9a-f]{64}$/.test(input.sourceFingerprint) || !/^[0-9a-f]{64}$/.test(input.artifactSha256)) {
    throw new Error('HAR input requires explicit immutable tag, commit, source, and artifact identities');
  }
  relativePath(input.artifactPath);
  const name = posix.basename(input.artifactPath);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.har$/.test(name)) {
    throw new Error('HAR asset name must be a portable .har filename');
  }
  const contract = object((await readJsonWithin(root,
    'release/config/release-prerequisites.json')).githubRelease, 'GitHub Release contract');
  const provider = object(contract.provider, 'GitHub provider binding (not yet configured)');
  const archive = object(contract.har, 'approved HAR layout');
  if (contract.approved !== true || contract.idempotencyRule !== 'reuse-identical-draft-v1' ||
    provider.id !== 'github-rest-v1' || provider.apiVersion !== '2026-03-10' ||
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider.repository) ||
    !/^[A-Z][A-Z0-9_]{0,127}$/.test(provider.tokenVariable)) {
    throw new Error('unsupported GitHub provider or draft idempotency contract');
  }
  integer(provider.maximumPages, 'page limit', 20);
  integer(provider.maximumRequests, 'request limit', 100);
  integer(provider.maximumRetries, 'retry limit', 3, 0);
  integer(provider.retryDelayMs, 'retry delay', 5000, 0);
  integer(provider.requestTimeoutMs, 'request timeout', 60_000);
  integer(provider.maximumResponseBytes, 'response size limit', 4 * 1024 * 1024);
  integer(archive.maximumBytes, 'HAR size limit', 512 * 1024 * 1024);
  relativePath(archive.manifestPath);
  relativePath(archive.entryPointPath);
  const version = await versionOperation({ root }, {
    root, input: { schemaVersion: 1, tag: input.tag, checkOnly: true }
  });
  const sourceEnvironment = {};
  for (const key of ['PATH', 'SystemRoot', 'HOME', 'TEMP', 'TMP']) {
    if (typeof environment[key] === 'string') sourceEnvironment[key] = environment[key];
  }
  const git = operations.git ?? ((args) => {
    try {
      return execFileSync('git', args, {
        cwd: root, env: sourceEnvironment, encoding: 'utf8', windowsHide: true,
        timeout: 30_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
      }).trim();
    } catch {
      throw new Error('cannot resolve the immutable local release identity');
    }
  });
  const fingerprint = operations.fingerprint ?? {
    working: () => computeProductionSourceFingerprint(root),
    commit: () => computeProductionSourceFingerprintAtCommit(root, input.commit)
  };
  await assertLocalIdentity();
  const manifestDecoder = new TextDecoder('utf-8', { fatal: true });
  const appFile = await readFileWithin(root, 'AppScope/app.json5');
  const app = parseJson5Document(manifestDecoder.decode(appFile.bytes));
  if (app.app?.versionName !== version.versionName || app.app?.versionCode !== version.versionCode) {
    throw new Error('app manifest must already contain the approved tag version');
  }
  const coreFile = await readFileWithin(root, 'orcasql_core/oh-package.json5');
  const core = parseJson5Document(manifestDecoder.decode(coreFile.bytes));
  const expectedPackageVersion = version.corePackageVersion ?? core.version;
  const { bytes } = await readFileWithin(root, input.artifactPath, archive.maximumBytes);
  if (sha256(bytes) !== input.artifactSha256) throw new Error('HAR artifact SHA-256 mismatch');
  const entries = inspectArchive(bytes, archive);
  const manifest = entries.find((entry) => entry.type === 'file' && entry.path === archive.manifestPath);
  const entryPoint = entries.find((entry) => entry.type === 'file' && entry.path === archive.entryPointPath);
  if (!manifest || !entryPoint || entryPoint.bytes.length === 0) {
    throw new Error('HAR is missing approved manifest or entry point');
  }
  const packaged = parseJson5Document(manifestDecoder.decode(manifest.bytes));
  relativePath(packaged.main);
  const expectedEntry = posix.dirname(archive.manifestPath) === '.'
    ? packaged.main : `${posix.dirname(archive.manifestPath)}/${packaged.main}`;
  if (packaged.name !== '@arkdb/mysql' || packaged.version !== expectedPackageVersion ||
    expectedEntry !== archive.entryPointPath) {
    throw new Error('HAR package identity does not match the approved source/layout');
  }
  const identity = { schemaVersion: 1, tag: input.tag, tagObject: input.tagObject,
    commit: input.commit, sourceFingerprint: input.sourceFingerprint,
    artifact: { name, sha256: input.artifactSha256, byteLength: bytes.length },
    packageVersion: expectedPackageVersion };
  const marker = `OrcaSQL HAR identity\n\n${JSON.stringify(identity)}`;
  await operations.verifyRoot();
  const token = environment[provider.tokenVariable];
  if (typeof token !== 'string' || token.length === 0 || /[\r\n]/.test(token)) {
    throw new Error('the approved GitHub credential is unavailable');
  }
  const requestFetch = operations.fetch ?? fetch;
  const sleep = operations.sleep ?? delay;
  const base = `https://api.github.com/repos/${provider.repository}`;
  let requests = 0;
  await assertRemoteTag();
  let release = await findRelease();
  const reusedRelease = release !== null;
  if (release === null) {
    await assertLocalIdentity();
    await assertRemoteTag();
    try {
      const response = await request('POST', `${base}/releases`, {
        tag_name: input.tag, target_commitish: input.commit, name: input.tag,
        body: marker, draft: true, prerelease: version.prerelease, make_latest: 'false'
      });
      if (response.status !== 201) throw new Error(`draft creation failed (HTTP ${response.status})`);
      release = validateRelease(response.data);
    } catch (error) {
      // A timed-out POST may have succeeded. Reconcile, never blindly repeat a write.
      release = await findRelease();
      if (release === null) throw error;
    }
  }
  let asset = await findAsset(release.id);
  let uploaded = false;
  if (asset === null) {
    const upload = uploadUrl(release);
    await assertLocalIdentity();
    await assertRemoteTag();
    const beforeUpload = await request('GET', `${base}/releases/${release.id}`);
    if (beforeUpload.status !== 200) throw new Error('cannot verify the draft before upload');
    validateRelease(beforeUpload.data, release.id);
    try {
      const response = await request('POST', upload, bytes);
      if (response.status !== 201) throw new Error(`HAR upload failed (HTTP ${response.status})`);
      asset = validateAsset(response.data);
      uploaded = true;
    } catch (error) {
      asset = await findAsset(release.id);
      if (asset === null) throw error;
    }
  }
  const finalRelease = await request('GET', `${base}/releases/${release.id}`);
  if (finalRelease.status !== 200) throw new Error('cannot verify the draft after upload');
  validateRelease(finalRelease.data, release.id);
  const finalAsset = await findAsset(release.id);
  if (finalAsset === null || finalAsset.id !== asset.id) throw new Error('uploaded HAR identity changed');
  await assertRemoteTag();
  await assertLocalIdentity();
  return { releaseId: release.id, assetId: asset.id, draft: true, reusedRelease, uploaded, identity };

  async function assertLocalIdentity() {
    await operations.verifyRoot();
    if (await git(['rev-parse', '--verify', `refs/tags/${input.tag}^{tag}`]) !== input.tagObject ||
      await git(['rev-parse', '--verify', `${input.tagObject}^{commit}`]) !== input.commit ||
      await git(['rev-parse', '--verify', 'HEAD']) !== input.commit ||
      await fingerprint.working() !== input.sourceFingerprint ||
      await fingerprint.commit() !== input.sourceFingerprint) {
      throw new Error('release tag, checkout, or production source identity changed');
    }
    await operations.verifyRoot();
  }

  async function assertRemoteTag() {
    const ref = await request('GET', `${base}/git/ref/tags/${encodeURIComponent(input.tag)}`);
    const tag = await request('GET', `${base}/git/tags/${input.tagObject}`);
    if (ref.status !== 200 || ref.data?.ref !== `refs/tags/${input.tag}` ||
      ref.data?.object?.type !== 'tag' || ref.data.object.sha !== input.tagObject ||
      tag.status !== 200 || tag.data?.sha !== input.tagObject || tag.data.tag !== input.tag ||
      tag.data?.object?.type !== 'commit' || tag.data.object.sha !== input.commit) {
      throw new Error('remote annotated tag must already match the immutable local tag and commit');
    }
  }

  function validateRelease(value, expectedId) {
    if (!value || !Number.isSafeInteger(value.id) || value.id < 1 ||
      (expectedId !== undefined && value.id !== expectedId) ||
      value.tag_name !== input.tag || value.name !== input.tag || value.draft !== true ||
      value.prerelease !== version.prerelease || value.body !== marker) {
      throw new Error('same-tag release is not an identical draft; refusing to overwrite');
    }
    return value;
  }

  function validateAsset(value) {
    if (!value || !Number.isSafeInteger(value.id) || value.id < 1 ||
      value.name !== name || value.state !== 'uploaded' || value.size !== bytes.length ||
      value.digest !== `sha256:${input.artifactSha256}`) {
      throw new Error('HAR asset digest/size/state is absent or conflicting; refusing to overwrite');
    }
    return value;
  }

  async function list(path) {
    const values = [];
    for (let page = 1; page <= provider.maximumPages; page += 1) {
      const response = await request('GET', `${path}?per_page=100&page=${page}`);
      if (response.status !== 200 || !Array.isArray(response.data) || response.data.length > 100 ||
        response.data.some((value) => value === null || typeof value !== 'object' || Array.isArray(value))) {
        throw new Error('GitHub list response is invalid');
      }
      values.push(...response.data);
      if (response.data.length < 100) return values;
    }
    throw new Error('GitHub listing exceeded its page bound; completeness is unknown');
  }

  async function findRelease() {
    const matches = (await list(`${base}/releases`)).filter((value) => value.tag_name === input.tag);
    if (matches.length > 1) throw new Error('multiple same-tag releases prevent safe idempotency');
    return matches.length === 0 ? null : validateRelease(matches[0]);
  }

  async function findAsset(id) {
    const matches = (await list(`${base}/releases/${id}/assets`)).filter((value) => value.name === name);
    if (matches.length > 1) throw new Error('multiple same-name assets prevent safe idempotency');
    return matches.length === 0 ? null : validateAsset(matches[0]);
  }

  function uploadUrl(value) {
    if (typeof value.upload_url !== 'string') throw new Error('release upload_url is missing');
    const url = new URL(value.upload_url.replace(/\{\?name,label\}$/, ''));
    if (url.origin !== 'https://uploads.github.com' || url.username || url.password ||
      url.search || url.hash || url.pathname !== `/repos/${provider.repository}/releases/${value.id}/assets`) {
      throw new Error('release upload_url is outside the approved GitHub endpoint');
    }
    url.searchParams.set('name', name);
    return url.href;
  }

  async function request(method, url, body) {
    await operations.verifyRoot();
    for (let retry = 0; ; retry += 1) {
      if (++requests > provider.maximumRequests) throw new Error('GitHub request budget exhausted');
      const controller = new AbortController();
      let timer;
      let response;
      try {
        response = await Promise.race([
          readResponse(),
          new Promise((resolve, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error('GitHub request timed out; reconcile before any repeated write'));
            }, provider.requestTimeoutMs);
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (method !== 'GET' || ![429, 502, 503, 504].includes(response.status) ||
        retry >= provider.maximumRetries) return response;
      await sleep(provider.retryDelayMs);

      async function readResponse() {
        let status;
        let responseBody;
        try {
          const response = await requestFetch(url, {
            method, redirect: 'error', signal: controller.signal,
            headers: {
              Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': provider.apiVersion,
              ...(body === undefined ? {} : {
                'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
              })
            },
            ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) })
          });
          status = response.status;
          if (Number.isInteger(status) && status >= 200 && status < 300) responseBody = response.body;
        } catch {
          controller.abort();
          throw new Error('GitHub transport failed; reconcile before any repeated write');
        }
        if (!Number.isInteger(status) || status < 100 || status > 599) {
          controller.abort();
          throw new Error('GitHub response is invalid');
        }
        if (status < 200 || status >= 300) {
          controller.abort();
          return { status, data: null };
        }
        if (!responseBody) {
          controller.abort();
          throw new Error('GitHub response is invalid');
        }
        const chunks = [];
        let size = 0;
        try {
          const { types } = await import('node:util');
          const byteLength = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(Uint8Array.prototype), 'byteLength').get;
          const copyBytes = Uint8Array.prototype.set;
          for await (const chunk of responseBody) {
            if (!types.isUint8Array(chunk)) throw new Error('GitHub response chunk must contain bytes');
            const length = byteLength.call(chunk);
            if (!Number.isSafeInteger(length) || length < 0 || length > provider.maximumResponseBytes - size) {
              throw new Error('GitHub response size limit exceeded');
            }
            if (length === 0) continue;
            // Native typed-array operations bypass chunk-owned size and conversion hooks.
            const bytes = Buffer.alloc(length);
            copyBytes.call(bytes, chunk);
            size += length;
            chunks.push(bytes);
          }
        } catch {
          controller.abort();
          throw new Error('GitHub response could not be read within its bounds');
        }
        try {
          return { status, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
        } catch {
          throw new Error('GitHub response must contain bounded JSON');
        }
      }
    }
  }
});
