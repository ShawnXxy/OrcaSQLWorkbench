import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('signingReady', async (adapter) => {
  const {
    providerCall, readApprovedContract, requireProviderMethods, requireRelease,
    resolveOperationAdapter, sameIdentity, signVerifiedArtifact, validateArtifact, validateIdentity
  } = await import('./release-credentials.mjs');
  const operations = await resolveOperationAdapter(adapter);
  const { input, provider } = operations;
  const contract = await readApprovedContract(operations.root, 'signing', input.binding);
  requireRelease(input.binding.mechanism === contract.primaryMechanism,
    'RELEASE_CONTRACT_INVALID', 'Primary mechanism must match the approved signing contract');
  const identity = validateIdentity(input.identity);
  const artifact = validateArtifact(input.artifact);
  requireProviderMethods(provider, ['checkAvailability', 'resolveIdentity']);
  sameIdentity(identity, await providerCall('Release identity resolution',
    () => provider.resolveIdentity(identity)));
  const availability = await providerCall('Primary signing availability',
    () => provider.checkAvailability({ mechanism: contract.primaryMechanism }));
  requireRelease(typeof availability?.available === 'boolean',
    'RELEASE_PROVIDER_INVALID', 'Signing availability must be an explicit observation');
  if (!availability.available) {
    requireRelease(typeof contract.fallbackTrigger === 'string' &&
      availability.trigger === contract.fallbackTrigger,
    'RELEASE_PRIMARY_UNAVAILABLE', 'Primary signing is unavailable without an approved fallback trigger');
    const outcome = {
      status: 'not-started', signingAttempted: false, trigger: availability.trigger,
      mechanism: contract.primaryMechanism, identity, artifactSha256: artifact.sha256
    };
    if (availability.observation !== undefined) {
      const { isAbsolute } = await import('node:path');
      requireRelease(availability.observation?.kind === 'missing-file' &&
        typeof availability.observation.path === 'string' && isAbsolute(availability.observation.path),
      'RELEASE_PROVIDER_INVALID', 'A pre-signing missing-tool observation must identify an absolute file path');
      outcome.observation = { kind: 'missing-file', path: availability.observation.path };
    }
    return outcome;
  }
  return signVerifiedArtifact(operations, contract, contract.primaryMechanism);
});
