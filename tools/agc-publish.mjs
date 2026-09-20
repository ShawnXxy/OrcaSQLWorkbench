import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('appGalleryReady', async (adapter) => {
  const { createHash } = await import('node:crypto');
  const {
    boundedInteger, hashRegularArtifact, providerCall, readApprovedContract,
    ReleaseOperationError, requireProviderMethods, requireRelease, resolveOperationAdapter,
    sameIdentity, usingSecrets, validateArtifact, validateIdentity, validateSignature,
    verifyPublicationEvidence
  } = await import('./release-credentials.mjs');
  const operations = await resolveOperationAdapter(adapter);
  const { input, provider } = operations;
  const contract = await readApprovedContract(operations.root, 'appGallery', input.binding);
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
  requireRelease(Array.isArray(contract.retryableStatuses) && contract.retryableStatuses.length > 0 &&
    contract.retryableStatuses.every((status) => Number.isInteger(status) && status >= 400 && status <= 599 &&
      status !== 401 && status !== 403) &&
    new Set(contract.retryableStatuses).size === contract.retryableStatuses.length &&
    Array.isArray(binding.retrySafeSteps) &&
    binding.retrySafeSteps.every((step) => steps.includes(step)) &&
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
  requireRelease(Array.isArray(binding.uploadOrigins) && binding.uploadOrigins.length > 0 &&
    binding.uploadOrigins.every((origin) => endpointOrigins.has(safeEndpoint(origin).origin)),
  'RELEASE_CONTRACT_INVALID', 'Upload origins must be explicitly present in the approved endpoint contract');

  const now = operations.now ?? Date.now;
  const sleep = operations.sleep ?? ((milliseconds) => new Promise((done) => setTimeout(done, milliseconds)));
  const deadline = now() + maximumElapsedMs;
  const idempotencyKey = createHash('sha256').update(JSON.stringify([
    contract.applicationId, contract.destination, identity.releaseTag
  ])).digest('hex');
  const target = {
    applicationId: contract.applicationId, destination: contract.destination,
    releaseTag: identity.releaseTag, sourceCommit: identity.sourceCommit,
    sourceFingerprint: identity.sourceFingerprint, artifactSha256: artifact.sha256,
    byteLength: artifact.byteLength, idempotencyKey
  };
  sameIdentity(identity, await providerCall('Release identity resolution',
    () => provider.resolveIdentity(identity)));
  await hashRegularArtifact(artifact.path, artifact, operations.fs);
  await verifyPublicationEvidence(operations, identity, artifact);
  validateSignature(await providerCall('Signed artifact inspection',
    () => provider.inspectSignature({ artifact })), artifact, binding.expectedSignerSha256, 'signed');

  let accessToken;
  let expiresAtMs;
  let publication;
  let reused = false;
  try {
    await usingSecrets(contract.secretNames, operations.readSecret, async (credentials) => {
      const authentication = await request('authenticate', {
        clientIdentity: contract.clientIdentity, credentials,
        authenticationProcedure: contract.authenticationProcedure
      }, false);
      try {
        requireRelease(Buffer.isBuffer(authentication?.accessToken) &&
          authentication.accessToken.length > 0 && authentication.accessToken.length <= 16 * 1024 &&
          Number.isSafeInteger(authentication.expiresAtMs) && authentication.expiresAtMs > now(),
        'RELEASE_AUTH_INVALID', 'Authentication must return a bounded token and a future expiry');
        accessToken = Buffer.from(authentication.accessToken);
        expiresAtMs = authentication.expiresAtMs;
      } finally {
        if (Buffer.isBuffer(authentication?.accessToken)) authentication.accessToken.fill(0);
      }
    });
    const existing = await request('lookup', target);
    requireRelease(existing === null || (typeof existing === 'object' && !Array.isArray(existing)),
      'RELEASE_RESPONSE_INVALID', 'Publication lookup must explicitly return absence or a publication record');
    if (existing !== null) {
      validatePublication(existing);
      publication = existing;
      reused = true;
    } else {
      const upload = await request('createUpload', target);
      requireRelease(typeof upload?.uploadIdentifier === 'string' &&
        /^[A-Za-z0-9._-]{1,256}$/.test(upload.uploadIdentifier),
      'RELEASE_RESPONSE_INVALID', 'Upload negotiation must return a bounded opaque identifier');
      const uploadUrl = safeEndpoint(upload.url);
      requireRelease(binding.uploadOrigins.includes(uploadUrl.origin) &&
        endpointOrigins.has(uploadUrl.origin), 'RELEASE_UPLOAD_ORIGIN',
      'Upload negotiation returned an origin outside the approved contract');
      await hashRegularArtifact(artifact.path, artifact, operations.fs);
      const uploaded = await request('upload', {
        ...target, uploadIdentifier: upload.uploadIdentifier,
        uploadUrl: uploadUrl.href, artifactPath: artifact.path
      });
      requireRelease(uploaded?.artifactSha256 === artifact.sha256 &&
        uploaded?.byteLength === artifact.byteLength &&
        typeof uploaded?.artifactIdentifier === 'string' &&
        /^[A-Za-z0-9._-]{1,256}$/.test(uploaded.artifactIdentifier),
      'RELEASE_UPLOAD_MISMATCH', 'Provider-confirmed uploaded size and digest must match the signed artifact');
      await hashRegularArtifact(artifact.path, artifact, operations.fs);
      sameIdentity(identity, await providerCall('Release identity recheck',
        () => provider.resolveIdentity(identity)));
      publication = await request('publish', {
        ...target, artifactIdentifier: uploaded.artifactIdentifier
      });
      validatePublication(publication);
    }
    for (let poll = 0; publication.resultStatus !== contract.successStatus; poll++) {
      requireRelease(!binding.failureStatuses.includes(publication.resultStatus),
        'RELEASE_PUBLICATION_FAILED', 'Provider reported a terminal publication failure');
      requireRelease(binding.pendingStatuses.includes(publication.resultStatus),
        'RELEASE_RESPONSE_INVALID', 'Provider returned an unmapped publication status');
      requireRelease(poll < maximumPolls, 'RELEASE_POLL_LIMIT', 'Publication did not reach success within the poll bound');
      await pause(delayMs);
      const observed = await request('status', { ...target, resultIdentifier: publication.resultIdentifier });
      validatePublication(observed, publication.resultIdentifier);
      publication = observed;
    }
    const verified = await request('verifyPublication', {
      ...target, resultIdentifier: publication.resultIdentifier,
      successVerification: contract.successVerification
    });
    validatePublication(verified, publication.resultIdentifier);
    requireRelease(verified.resultStatus === contract.successStatus,
      'RELEASE_PUBLICATION_UNVERIFIED', 'Independent publication verification did not confirm the approved success state');
    await hashRegularArtifact(artifact.path, artifact, operations.fs);
    sameIdentity(identity, await providerCall('Final release identity recheck',
      () => provider.resolveIdentity(identity)));
    return {
      status: reused ? 'already-published' : 'published', identity,
      applicationId: contract.applicationId, destination: contract.destination,
      signedArtifactSha256: artifact.sha256, idempotencyKey,
      resultIdentifier: verified.resultIdentifier, resultStatus: verified.resultStatus
    };
  } finally {
    if (accessToken !== undefined) accessToken.fill(0);
  }

  function safeEndpoint(value) {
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
    requireRelease(value !== null && typeof value === 'object' &&
      Object.entries(target).every(([key, expected]) => value[key] === expected) &&
      typeof value.resultIdentifier === 'string' && /^[A-Za-z0-9._-]{1,256}$/.test(value.resultIdentifier) &&
      (expectedIdentifier === undefined || value.resultIdentifier === expectedIdentifier) &&
      typeof value.resultStatus === 'string',
    'RELEASE_PUBLICATION_CONFLICT', 'Publication record does not match the application, destination, tag, and signed artifact');
  }

  async function pause(milliseconds) {
    requireRelease(milliseconds <= maximumDelayMs && now() + milliseconds < deadline,
      'RELEASE_DEADLINE', 'Provider delay exceeds the bounded publication deadline');
    await providerCall('Publication delay', () => sleep(milliseconds));
  }

  async function request(step, payload, authenticated = true) {
    for (let attempt = 0; attempt <= maximumRetries; attempt++) {
      requireRelease(!authenticated || (accessToken !== undefined && expiresAtMs > now()),
        'RELEASE_AUTH_EXPIRED', 'AppGallery token expired; no further request was sent');
      const remaining = deadline - now();
      requireRelease(remaining > 0, 'RELEASE_DEADLINE', 'Publication exceeded its duration bound');
      const controller = new AbortController();
      let timer;
      let response;
      let abandoned = false;
      try {
        response = await Promise.race([
          providerCall('AppGallery request', () => provider[step]({
            ...payload, ...(authenticated ? { accessToken } : {}),
            signal: controller.signal
          })).then((result) => {
            if (abandoned && step === 'authenticate' && Buffer.isBuffer(result?.value?.accessToken)) {
              result.value.accessToken.fill(0);
            }
            return result;
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              abandoned = true;
              controller.abort();
              reject(new ReleaseOperationError('RELEASE_REQUEST_TIMEOUT',
                'AppGallery request timed out; ambiguous mutations are not blindly retried'));
            }, Math.min(timeoutMs, remaining));
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
      requireRelease(Number.isInteger(response?.httpStatus) &&
        response.httpStatus >= 200 && response.httpStatus <= 599,
      'RELEASE_RESPONSE_INVALID', 'Provider transport must return a normalized HTTP status');
      if (response.httpStatus >= 200 && response.httpStatus < 300) return response.value;
      requireRelease(attempt < maximumRetries &&
        contract.retryableStatuses.includes(response.httpStatus) &&
        binding.retrySafeSteps.includes(step),
      'RELEASE_REQUEST_FAILED', 'AppGallery request failed or exhausted its approved safe retry bound');
      const retryDelay = response.retryAfterMs === undefined
        ? Math.min(delayMs * (2 ** attempt), maximumDelayMs) : response.retryAfterMs;
      boundedInteger(retryDelay, 1, maximumDelayMs, 'Provider retry delay');
      await pause(retryDelay);
    }
    throw new ReleaseOperationError('RELEASE_REQUEST_FAILED', 'AppGallery retry bound exhausted');
  }
});
