import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('signingReady', async (adapter) => {
  const {
    inspectSigningArtifact, providerCall, readApprovedContract, requireProviderMethods, requireRelease,
    resolveOperationAdapter, sameIdentity, signVerifiedArtifact, validateIdentity
  } = await import('./release-credentials.mjs');
  const operations = await resolveOperationAdapter(adapter);
  const { input, provider } = operations;
  const contract = await readApprovedContract(operations.root, 'signing', input.binding, operations.verifyRoot);
  requireRelease(input.binding.mechanism === contract.primaryMechanism,
    'RELEASE_CONTRACT_INVALID', 'Primary mechanism must match the approved signing contract');
  const identity = validateIdentity(input.identity);
  const artifact = await inspectSigningArtifact(input.artifact, operations.fs);
  requireProviderMethods(provider, ['checkAvailability', 'resolveIdentity']);
  await providerCall('Release identity resolution',
    () => provider.resolveIdentity(identity), (value) => sameIdentity(identity, value));
  const availability = await providerCall('Primary signing availability',
    () => provider.checkAvailability({ mechanism: contract.primaryMechanism }), async (value) => {
      const available = value?.available;
      requireRelease(typeof available === 'boolean',
        'RELEASE_PROVIDER_INVALID', 'Signing availability must be an explicit observation');
      if (available) return { available };
      const trigger = value.trigger;
      requireRelease(typeof contract.fallbackTrigger === 'string' && trigger === contract.fallbackTrigger,
        'RELEASE_PRIMARY_UNAVAILABLE', 'Primary signing is unavailable without an approved fallback trigger');
      const observation = value.observation;
      if (observation === undefined) return { available, trigger };
      const kind = observation?.kind;
      requireRelease(kind === 'missing-file',
        'RELEASE_PROVIDER_INVALID', 'A pre-signing observation must identify a missing file');
      const path = observation.path;
      const { isAbsolute } = await import('node:path');
      requireRelease(typeof path === 'string' && isAbsolute(path),
        'RELEASE_PROVIDER_INVALID', 'A pre-signing missing-tool observation must identify an absolute file path');
      return { available, trigger, observation: { kind, path } };
    });
  if (!availability.available) {
    const outcome = {
      status: 'not-started', signingAttempted: false, trigger: availability.trigger,
      mechanism: contract.primaryMechanism, identity, artifactSha256: artifact.sha256
    };
    if (availability.observation !== undefined) {
      outcome.observation = { kind: 'missing-file', path: availability.observation.path };
    }
    return outcome;
  }
  return signVerifiedArtifact(operations, contract, contract.primaryMechanism);
});
