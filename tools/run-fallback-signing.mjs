import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('fallbackReady', async (adapter) => {
  const {
    inspectSigningArtifact, providerCall, readApprovedContract, requireProviderMethods, requireRelease,
    resolveOperationAdapter, sameIdentity, SDK_SIGNING_PROVIDER_ID, signVerifiedArtifact, validateIdentity
  } = await import('./release-credentials.mjs');
  const operations = await resolveOperationAdapter(adapter);
  const { input } = operations;
  const contract = await readApprovedContract(operations.root, 'signing', input.binding, operations.verifyRoot);
  requireRelease(input.binding.mechanism === contract.fallbackMechanism &&
    typeof contract.fallbackTrigger === 'string' && contract.fallbackTrigger.length > 0,
  'RELEASE_CONTRACT_INVALID', 'Fallback mechanism and trigger must match their separately approved contract');
  if (input.binding.providerId === SDK_SIGNING_PROVIDER_ID) {
    const { validateSdkFallbackContract } = await import('./sdk-signing-provider.mjs');
    validateSdkFallbackContract(contract, input);
  }
  const identity = validateIdentity(input.identity);
  const artifact = await inspectSigningArtifact(input.artifact, operations.fs);
  const previous = input.primaryOutcome;
  requireRelease(previous?.status === 'not-started' && previous.signingAttempted === false &&
    previous.trigger === contract.fallbackTrigger && previous.artifactSha256 === artifact.sha256 &&
    (contract.primaryMechanism === null || previous.mechanism === contract.primaryMechanism),
  'RELEASE_FALLBACK_REFUSED',
  'Fallback requires the approved explicit pre-signing trigger, never a failed or uncertain signing attempt');
  sameIdentity(identity, previous.identity);
  requireProviderMethods(operations.provider, ['confirmFallbackTrigger']);
  await providerCall('Fallback trigger confirmation',
    () => operations.provider.confirmFallbackTrigger({ previous, approvedTrigger: contract.fallbackTrigger }),
    (value) => {
      const confirmed = value?.confirmed;
      requireRelease(confirmed === true, 'RELEASE_FALLBACK_REFUSED',
        'The concrete fallback provider did not confirm its approved trigger');
      const trigger = value.trigger;
      requireRelease(trigger === contract.fallbackTrigger, 'RELEASE_FALLBACK_REFUSED',
        'The concrete fallback provider did not confirm its approved trigger');
      return { confirmed, trigger };
    });
  return signVerifiedArtifact(operations, contract, contract.fallbackMechanism);
});
