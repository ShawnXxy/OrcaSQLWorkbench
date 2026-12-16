import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('appGalleryReady', async (adapter) => {
  const { createHash } = await import('node:crypto');
  const { performance } = await import('node:perf_hooks');
  const {
    boundedInteger, hashRegularArtifact, providerCall, readApprovedContract,
    ReleaseOperationError, requireProviderMethods, requireRelease, resolveOperationAdapter,
    sameIdentity, takeProviderBuffer, usingSecrets, validateArtifact, validateIdentity, validateSignature,
    verifyPublicationEvidence
  } = await import('./release-credentials.mjs');
  const operations = await resolveOperationAdapter(adapter);
  const { input, provider } = operations;
  const contract = await readApprovedContract(operations.root, 'appGallery', input.binding, operations.verifyRoot);
  const binding = input.binding;
  const identity = validateIdentity(input.identity);
  const artifact = validateArtifact(input.artifact);
  const steps = ['authenticate', 'lookup', 'createUpload', 'upload', 'publish', 'status', 'verifyPublication'];
  requireProviderMethods(provider, [...steps, 'resolveIdentity', 'inspectSignature']);
  requireRelease(binding.applicationId === contract.applicationId &&
    binding.destination === contract.destination && artifact.role === contract.acceptedArtifactType &&
    binding.clientIdentity === contract.clientIdentity &&
    binding.authenticationProcedure === contract.authenticationProcedure &&
    binding.successVerification === contract.successVerification &&
    binding.idempotencyRule === contract.idempotencyRule &&
    binding.idempotencyScope === 'application-destination-tag' &&
    binding.atomicIdempotency === true,
  'RELEASE_CONTRACT_INVALID', 'The provider must implement the approved identity, authentication, verification, and atomic idempotency contract');
  boundedInteger(contract.artifactSizeLimitBytes, 1, Number.MAX_SAFE_INTEGER, 'Artifact size limit');
  requireRelease(artifact.byteLength <= contract.artifactSizeLimitBytes,
    'RELEASE_ARTIFACT_TOO_LARGE', 'Signed artifact exceeds the approved AppGallery size limit');
  const maximumRetries = boundedInteger(contract.maximumRetries, 1, 10, 'Retry count');
  const replayableReadbacks = new Set(['lookup', 'status', 'verifyPublication']);
  const selectedRetrySteps = binding.retrySafeSteps;
  requireRelease(Array.isArray(selectedRetrySteps),
    'RELEASE_CONTRACT_INVALID', 'Publication retry selection must be an explicit readback subset');
  const retrySafeSteps = new Set();
  for (const step of selectedRetrySteps) {
    requireRelease(replayableReadbacks.has(step),
      'RELEASE_CONTRACT_INVALID', 'Automatic publication retries are limited to readback steps');
    retrySafeSteps.add(step);
  }
  requireRelease(Array.isArray(contract.retryableStatuses) && contract.retryableStatuses.length > 0 &&
    contract.retryableStatuses.every((status) => Number.isInteger(status) && status >= 400 && status <= 599 &&
      status !== 401 && status !== 403) &&
    new Set(contract.retryableStatuses).size === contract.retryableStatuses.length &&
    Array.isArray(binding.pendingStatuses) && binding.pendingStatuses.length > 0 &&
    Array.isArray(binding.failureStatuses) && binding.failureStatuses.length > 0 &&
    [...binding.pendingStatuses, ...binding.failureStatuses, contract.successStatus].every(
      (status) => typeof status === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(status)) &&
    new Set([...binding.pendingStatuses, ...binding.failureStatuses, contract.successStatus]).size ===
      binding.pendingStatuses.length + binding.failureStatuses.length + 1,
  'RELEASE_CONTRACT_INVALID', 'Explicit disjoint publication states and safe retry mappings are required');
  const timeoutMs = boundedInteger(input.limits?.requestTimeoutMs, 1, 120_000, 'Request timeout');
  const maximumElapsedMs = boundedInteger(input.limits?.maximumElapsedMs, 1, 3_600_000, 'Publication duration');
  const maximumPolls = boundedInteger(input.limits?.maximumPolls, 1, 60, 'Status poll count');
  const delayMs = boundedInteger(input.limits?.delayMs, 1, 30_000, 'Retry and poll delay');
  const maximumDelayMs = boundedInteger(input.limits?.maximumDelayMs, delayMs, 120_000, 'Maximum retry delay');
  requireRelease(Array.isArray(contract.endpoints) && contract.endpoints.length > 0,
    'RELEASE_CONTRACT_INVALID', 'Approved provider endpoints are required');
  const endpointOrigins = new Set(contract.endpoints.map((endpoint) => safeEndpoint(endpoint).origin));
  const suppliedOrigins = binding.uploadOrigins;
  requireRelease(Array.isArray(suppliedOrigins) && suppliedOrigins.length > 0,
  'RELEASE_CONTRACT_INVALID', 'Upload origins must be explicitly present in the approved endpoint contract');
  const uploadOrigins = new Set(suppliedOrigins.map((value) => {
    const url = safeEndpoint(value);
    requireRelease(/^https:\/\/[^/?#\\@\s]+\/?$/i.test(value) &&
      url.pathname === '/' && url.search === '' && endpointOrigins.has(url.origin),
    'RELEASE_CONTRACT_INVALID', 'Upload origins must be approved HTTPS origins without paths or queries');
    return url.origin;
  }));

  const now = operations.now ?? Date.now;
  const monotonicNow = operations.monotonicNow ?? (() => performance.now());
  requireRelease(typeof monotonicNow === 'function',
    'RELEASE_INPUT_INVALID', 'Publication monotonic clock must be a function');
  let lastMonotonicTime;
  const sleep = operations.sleep ?? ((milliseconds) => new Promise((done) => setTimeout(done, milliseconds)));
  const startedAt = elapsedTime();
  const deadline = startedAt + maximumElapsedMs;
  requireRelease(Number.isFinite(deadline) && deadline > startedAt,
    'RELEASE_INPUT_INVALID', 'Publication monotonic clock cannot represent the duration bound');
  const idempotencyKey = createHash('sha256').update(JSON.stringify([
    contract.applicationId, contract.destination, identity.releaseTag
  ])).digest('hex');
  const target = {
    applicationId: contract.applicationId, destination: contract.destination,
    releaseTag: identity.releaseTag, sourceCommit: identity.sourceCommit,
    sourceFingerprint: identity.sourceFingerprint, artifactSha256: artifact.sha256,
    byteLength: artifact.byteLength, idempotencyKey
  };
  await providerCall('Release identity resolution',
    () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
  await hashRegularArtifact(artifact.path, artifact, operations.fs);
  await verifyPublicationEvidence(operations, identity, artifact);
  await providerCall('Signed artifact inspection',
    () => provider.inspectSignature({ artifact }),
    (value) => validateSignature(value, artifact, binding.expectedSignerSha256, 'signed'));

  let accessToken;
  let expiresAtMs;
  let publication;
  let reused = false;
  try {
    await operations.verifyRoot();
    await usingSecrets(contract.secretNames, operations.readSecret, async (credentials) => {
      const authentication = await request('authenticate', {
        clientIdentity: contract.clientIdentity, credentials,
        authenticationProcedure: contract.authenticationProcedure
      }, false);
      accessToken = authentication.accessToken;
      expiresAtMs = authentication.expiresAtMs;
    });
    const existing = await request('lookup', target);
    if (existing !== null) {
      publication = existing;
      reused = true;
    } else {
      const upload = await request('createUpload', target);
      await hashRegularArtifact(artifact.path, artifact, operations.fs);
      const uploaded = await request('upload', {
        ...target, uploadIdentifier: upload.uploadIdentifier,
        uploadUrl: upload.url, artifactPath: artifact.path
      });
      await hashRegularArtifact(artifact.path, artifact, operations.fs);
      await providerCall('Release identity recheck',
        () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
      publication = await request('publish', {
        ...target, artifactIdentifier: uploaded.artifactIdentifier
      });
    }
    for (let poll = 0; publication.resultStatus !== contract.successStatus; poll++) {
      requireRelease(!binding.failureStatuses.includes(publication.resultStatus),
        'RELEASE_PUBLICATION_FAILED', 'Provider reported a terminal publication failure');
      requireRelease(binding.pendingStatuses.includes(publication.resultStatus),
        'RELEASE_RESPONSE_INVALID', 'Provider returned an unmapped publication status');
      requireRelease(poll < maximumPolls, 'RELEASE_POLL_LIMIT', 'Publication did not reach success within the poll bound');
      await pause(delayMs);
      const observed = await request('status', { ...target, resultIdentifier: publication.resultIdentifier });
      publication = observed;
    }
    const verified = await request('verifyPublication', {
      ...target, resultIdentifier: publication.resultIdentifier,
      successVerification: contract.successVerification
    });
    requireRelease(verified.resultStatus === contract.successStatus,
      'RELEASE_PUBLICATION_UNVERIFIED', 'Independent publication verification did not confirm the approved success state');
    await hashRegularArtifact(artifact.path, artifact, operations.fs);
    await providerCall('Final release identity recheck',
      () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
    return {
      status: reused ? 'already-published' : 'published', identity,
      applicationId: contract.applicationId, destination: contract.destination,
      signedArtifactSha256: artifact.sha256, idempotencyKey,
      resultIdentifier: verified.resultIdentifier, resultStatus: verified.resultStatus
    };
  } finally {
    if (accessToken !== undefined) accessToken.fill(0);
  }

  function elapsedTime() {
    const value = monotonicNow();
    requireRelease(Number.isFinite(value) && value >= 0 &&
      (lastMonotonicTime === undefined || value >= lastMonotonicTime),
    'RELEASE_INPUT_INVALID', 'Publication monotonic clock must be finite and nondecreasing');
    lastMonotonicTime = value;
    return value;
  }

  function safeEndpoint(value) {
    requireRelease(typeof value === 'string',
      'RELEASE_ENDPOINT_INVALID', 'Provider endpoint must be an absolute HTTPS URL string');
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new ReleaseOperationError('RELEASE_ENDPOINT_INVALID', 'Provider endpoint must be an absolute HTTPS URL');
    }
    requireRelease(url.protocol === 'https:' && url.username === '' && url.password === '' &&
      url.hash === '' && !/[\r\n]/.test(value),
    'RELEASE_ENDPOINT_INVALID', 'Provider endpoint must use HTTPS without embedded credentials or fragments');
    return url;
  }

  function validatePublication(value, expectedIdentifier) {
    requireRelease(value !== null && typeof value === 'object' && !Array.isArray(value),
      'RELEASE_PUBLICATION_CONFLICT', 'Publication record does not match the requested release');
    for (const [key, expected] of Object.entries(target)) {
      requireRelease(value[key] === expected, 'RELEASE_PUBLICATION_CONFLICT',
        'Publication record does not match the application, destination, tag, and signed artifact');
    }
    const resultIdentifier = value.resultIdentifier;
    requireRelease(typeof resultIdentifier === 'string' && /^[A-Za-z0-9._-]{1,256}$/.test(resultIdentifier) &&
      (expectedIdentifier === undefined || resultIdentifier === expectedIdentifier),
    'RELEASE_PUBLICATION_CONFLICT', 'Publication identifier does not match the requested release');
    const resultStatus = value.resultStatus;
    requireRelease(typeof resultStatus === 'string',
      'RELEASE_PUBLICATION_CONFLICT', 'Publication status is invalid');
    return { ...target, resultIdentifier, resultStatus };
  }

  function validateResponse(step, response, payload, attempt) {
    const httpStatus = response?.httpStatus;
    requireRelease(Number.isInteger(httpStatus) && httpStatus >= 200 && httpStatus <= 599,
      'RELEASE_RESPONSE_INVALID', 'Provider transport must return a normalized HTTP status');
    if (httpStatus < 300) {
      const value = response.value;
      if (step === 'authenticate') return { httpStatus, value: validateAuthentication(value) };
      if (step === 'lookup') {
        requireRelease(value === null || (typeof value === 'object' && !Array.isArray(value)),
          'RELEASE_RESPONSE_INVALID', 'Publication lookup must explicitly return absence or a publication record');
        return { httpStatus, value: value === null ? null : validatePublication(value) };
      }
      if (step === 'createUpload') return { httpStatus, value: validateUploadDestination(value) };
      if (step === 'upload') return { httpStatus, value: validateUploadedArtifact(value) };
      requireRelease(['publish', 'status', 'verifyPublication'].includes(step),
        'RELEASE_RESPONSE_INVALID', 'Publication response step is not supported');
      return { httpStatus, value: validatePublication(value, payload.resultIdentifier) };
    }
    if (attempt >= maximumRetries || !contract.retryableStatuses.includes(httpStatus) ||
      !retrySafeSteps.has(step)) return { httpStatus };
    const retryAfterMs = response.retryAfterMs;
    if (retryAfterMs !== undefined) boundedInteger(retryAfterMs, 1, maximumDelayMs, 'Provider retry delay');
    return { httpStatus, retryAfterMs };
  }

  function validateAuthentication(value) {
    const token = takeProviderBuffer(value?.accessToken, 16 * 1024, 'RELEASE_AUTH_INVALID');
    try {
      const expiresAtMs = value.expiresAtMs;
      requireRelease(Number.isSafeInteger(expiresAtMs) && expiresAtMs > now(),
        'RELEASE_AUTH_INVALID', 'Authentication must return a future expiry');
      return { accessToken: token, expiresAtMs };
    } catch (error) {
      token.fill(0);
      throw error;
    }
  }

  function validateUploadDestination(value) {
    const uploadIdentifier = value?.uploadIdentifier;
    requireRelease(typeof uploadIdentifier === 'string' && /^[A-Za-z0-9._-]{1,256}$/.test(uploadIdentifier),
      'RELEASE_RESPONSE_INVALID', 'Upload negotiation must return a bounded opaque identifier');
    const url = safeEndpoint(value.url);
    requireRelease(uploadOrigins.has(url.origin),
      'RELEASE_UPLOAD_ORIGIN', 'Upload negotiation returned an origin outside the approved contract');
    return { uploadIdentifier, url: url.href };
  }

  function validateUploadedArtifact(value) {
    const artifactSha256 = value?.artifactSha256;
    requireRelease(artifactSha256 === artifact.sha256,
      'RELEASE_UPLOAD_MISMATCH', 'Uploaded digest must match the signed artifact');
    const byteLength = value.byteLength;
    requireRelease(byteLength === artifact.byteLength,
      'RELEASE_UPLOAD_MISMATCH', 'Uploaded size must match the signed artifact');
    const artifactIdentifier = value.artifactIdentifier;
    requireRelease(typeof artifactIdentifier === 'string' && /^[A-Za-z0-9._-]{1,256}$/.test(artifactIdentifier),
      'RELEASE_UPLOAD_MISMATCH', 'Upload must return a bounded opaque identifier');
    return { artifactSha256, byteLength, artifactIdentifier };
  }

  async function pause(milliseconds) {
    const remaining = deadline - elapsedTime();
    requireRelease(milliseconds <= maximumDelayMs && milliseconds < remaining,
      'RELEASE_DEADLINE', 'Provider delay exceeds the bounded publication deadline');
    let timer;
    try {
      await Promise.race([
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new ReleaseOperationError('RELEASE_DEADLINE', 'Publication exceeded its duration bound'));
          }, remaining);
        }),
        providerCall('Publication delay', () => sleep(milliseconds), () => undefined)
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(step, payload, authenticated = true) {
    for (let attempt = 0; attempt <= maximumRetries; attempt++) {
      await operations.verifyRoot();
      requireRelease(!authenticated || (accessToken !== undefined && expiresAtMs > now()),
        'RELEASE_AUTH_EXPIRED', 'AppGallery token expired; no further request was sent');
      const requestStartedAt = elapsedTime();
      const remaining = deadline - requestStartedAt;
      requireRelease(remaining > 0, 'RELEASE_DEADLINE', 'Publication exceeded its duration bound');
      const requestDeadline = Math.min(deadline, requestStartedAt + timeoutMs);
      const controller = new AbortController();
      let timer;
      let response;
      let abandoned = false;
      const expireRequest = () => {
        abandoned = true;
        controller.abort();
        return new ReleaseOperationError('RELEASE_REQUEST_TIMEOUT',
          'AppGallery request timed out; ambiguous mutations are not blindly retried');
      };
      try {
        response = await Promise.race([
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(expireRequest()), requestDeadline - requestStartedAt);
          }),
          providerCall('AppGallery request', () => provider[step]({
            ...payload, ...(authenticated ? { accessToken } : {}),
            signal: controller.signal
          }), (result) => validateResponse(step, result, payload, attempt)).then((result) => {
            if (abandoned && step === 'authenticate' && Buffer.isBuffer(result?.value?.accessToken)) {
              result.value.accessToken.fill(0);
            }
            return result;
          })
        ]);
        if (elapsedTime() >= requestDeadline) throw expireRequest();
      } catch (error) {
        if (step === 'authenticate' && Buffer.isBuffer(response?.value?.accessToken)) {
          response.value.accessToken.fill(0);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
      if (response.httpStatus >= 200 && response.httpStatus < 300) return response.value;
      requireRelease(attempt < maximumRetries &&
        contract.retryableStatuses.includes(response.httpStatus) &&
        retrySafeSteps.has(step),
      'RELEASE_REQUEST_FAILED', 'AppGallery request failed or exhausted its approved safe retry bound');
      const retryDelay = response.retryAfterMs === undefined
        ? Math.min(delayMs * (2 ** attempt), maximumDelayMs) : response.retryAfterMs;
      await pause(retryDelay);
    }
    throw new ReleaseOperationError('RELEASE_REQUEST_FAILED', 'AppGallery retry bound exhausted');
  }
});
