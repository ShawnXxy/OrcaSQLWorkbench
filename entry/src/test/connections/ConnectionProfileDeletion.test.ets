import { describe, expect, it } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { ConnectionProfile, DbKind, upsertConnectionProfile } from
  '../../main/ets/features/connections/model/ConnectionProfile';
import { ConnectionProfileDeletionPort, ConnectionProfileDeletionState, ConnectionProfileLifecycleCoordinator,
  ConnectionProfileLifecyclePort, ConnectionSaveRequest, ProfileTeardownOutcome } from
  '../../main/ets/features/connections/services/ConnectionProfileLifecycleCoordinator';

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: (value: T) => void = (value: T): void => {};
  private rejectPromise: (error: Object) => void = (error: Object): void => {};

  constructor() {
    this.promise = new Promise<T>((resolve: (value: T) => void, reject: (error: Object) => void): void => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    this.resolvePromise(value);
  }

  reject(error: Object): void {
    this.rejectPromise(error);
  }
}

class FakeDeletionPort implements ConnectionProfileDeletionPort, ConnectionProfileLifecyclePort {
  readonly target: ConnectionProfile = profile('deleted', 'original');
  readonly other: ConnectionProfile = profile('other', 'other');
  profiles: ConnectionProfile[] = [this.target, this.other];
  storedProfiles: ConnectionProfile[] = this.profiles.slice();
  readonly passwords: Map<string, string> = new Map<string, string>();
  readonly operations: string[] = [];
  authorizationResult: Promise<void> = Promise.resolve();
  closeResult: Promise<void> = Promise.resolve();
  deletionResult: Promise<void> = Promise.resolve();
  persistenceResult: Promise<void> = Promise.resolve();
  deletionMutatesBeforeRejection: boolean = false;
  persistenceMutatesBeforeRejection: boolean = false;
  deletionProjections: number = 0;
  disconnectionProjections: number = 0;
  homeShown: boolean = false;
  current: boolean = true;
  beginError: Error | null = null;
  private previousProfiles: ConnectionProfile[] = [];

  constructor() {
    this.passwords.set(this.target.id, 'synthetic-target-secret');
    this.passwords.set(this.other.id, 'synthetic-other-secret');
  }

  beginProfileTeardown(profileId: string): void {
    this.operations.push('begin:' + profileId);
    if (this.beginError !== null) throw this.beginError;
  }

  closeProfile(profileId: string): Promise<void> {
    this.operations.push('close:' + profileId);
    return this.closeResult;
  }

  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void {
    this.disconnectionProjections++;
    this.operations.push('disconnected:' + profileId + ':' + String(outcome));
  }

  authorizeDeletion(profileId: string): Promise<void> {
    this.operations.push('authorize:' + profileId);
    return this.authorizationResult;
  }

  isCurrentProfile(profile: ConnectionProfile): boolean {
    return this.current && this.profiles.indexOf(profile) >= 0;
  }

  getProfiles(): ConnectionProfile[] {
    return this.profiles;
  }

  persistProfiles(profiles: ConnectionProfile[]): Promise<void> {
    this.operations.push('persist');
    if (this.persistenceMutatesBeforeRejection) this.storedProfiles = profiles;
    return this.persistenceResult.then((): void => { this.storedProfiles = profiles; });
  }

  deletePassword(profileId: string): Promise<void> {
    this.operations.push('credential:' + profileId);
    if (this.deletionMutatesBeforeRejection) this.passwords.delete(profileId);
    return this.deletionResult.then((): void => { this.passwords.delete(profileId); });
  }

  projectProfileDeleted(profile: ConnectionProfile, profiles: ConnectionProfile[]): void {
    this.profiles = profiles;
    this.deletionProjections++;
    this.homeShown = true;
  }

  authorizeEndpointChange(profileId: string): Promise<void> {
    return Promise.resolve();
  }

  readPassword(profileId: string): Promise<string | null> {
    const password = this.passwords.get(profileId);
    return Promise.resolve(password === undefined ? null : password);
  }

  savePassword(profileId: string, password: string): Promise<void> {
    this.operations.push('save-credential:' + profileId);
    if (password.length === 0) this.passwords.delete(profileId);
    else this.passwords.set(profileId, password);
    return Promise.resolve();
  }

  async persistProfile(profile: ConnectionProfile): Promise<void> {
    this.previousProfiles = this.profiles.slice();
    const profiles = upsertConnectionProfile(this.profiles, profile);
    await this.persistProfiles(profiles);
    this.profiles = profiles;
  }

  async restoreProfiles(): Promise<void> {
    await this.persistProfiles(this.previousProfiles);
    this.profiles = this.previousProfiles;
  }

  connectProfile(profile: ConnectionProfile): void {
    this.operations.push('connect:' + profile.id);
  }
}

export default function connectionProfileDeletionTest(): void {
  describe('ConnectionProfileDeletion', () => {
    it('doesNotCompleteOrRemoveTheRetryRouteWhileCredentialDeletionIsPending', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const credential = new Deferred<void>();
      port.deletionResult = credential.promise;
      let completed = false;
      const deleting = coordinator.deleteProfile(port.target, port).then((): void => { completed = true; });
      await flush();
      const completedWhilePending = completed;
      const projectedWhilePending = port.deletionProjections;
      const retainedWhilePending = port.profiles.indexOf(port.target) >= 0;
      credential.resolve();
      await deleting;

      expect(completedWhilePending).assertFalse();
      expect(projectedWhilePending).assertEqual(0);
      expect(retainedWhilePending).assertTrue();
      expect(port.deletionProjections).assertEqual(1);
      expect(port.passwords.has(port.target.id)).assertFalse();
    });

    it('surfacesCredentialDeletionRejectionWithoutSuccessNavigationOrRemovingTheProfile', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const credential = new Deferred<void>();
      port.deletionResult = credential.promise;
      let rejected = false;
      const deleting = coordinator.deleteProfile(port.target, port).catch((): void => { rejected = true; });
      await flush();
      credential.reject(new Error('synthetic-secret-in-storage-error'));
      await deleting;
      await flush();

      expect(rejected).assertTrue();
      expect(port.profiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.storedProfiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.homeShown).assertFalse();
      expect(port.deletionProjections).assertEqual(0);
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
    });

    it('retainsAnExplicitSecretFreeRetryAfterCredentialRemovalTakesEffectThenRejects', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.deletionMutatesBeforeRejection = true;
      port.deletionResult = Promise.reject(new Error('synthetic-target-secret'));
      const error = await failure(coordinator.deleteProfile(port.target, port));

      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(error.message.indexOf('could not be confirmed') >= 0).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.profiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.storedProfiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.deletionProjections).assertEqual(0);
      expect(port.homeShown).assertFalse();

      port.deletionResult = Promise.resolve();
      await coordinator.deleteProfile(port.target, port);
      expect(port.deletionProjections).assertEqual(1);
      expect(port.profiles.length).assertEqual(1);
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
    });

    it('reportsRemovedCredentialsAndRetainsTheRetryRouteAfterAPartialProfileWrite', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.persistenceMutatesBeforeRejection = true;
      port.persistenceResult = Promise.reject(new Error('synthetic-secret-in-profile-error'));
      const error = await failure(coordinator.deleteProfile(port.target, port));

      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(error.message.indexOf('saved password was removed') >= 0).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.storedProfiles.indexOf(port.target)).assertEqual(-1);
      expect(port.profiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.deletionProjections).assertEqual(0);
      expect(port.homeShown).assertFalse();

      port.persistenceResult = Promise.resolve();
      await coordinator.deleteProfile(port.target, port);
      expect(port.deletionProjections).assertEqual(1);
      expect(port.storedProfiles.length).assertEqual(1);
      expect(port.storedProfiles[0] === port.other).assertTrue();
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
    });

    it('rejectsCredentialAndProfileSavesUntilTheFailedDeletionIsRetried', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.deletionResult = Promise.reject(new Error('synthetic-target-secret'));
      await failure(coordinator.deleteProfile(port.target, port));
      const operationsBeforeSave = port.operations.length;
      let rejected = false;
      await coordinator.save(new ConnectionSaveRequest('', profile(port.target.id, 'replacement'),
        'synthetic-replacement-secret', true), port).catch((): void => { rejected = true; });

      expect(rejected).assertTrue();
      expect(port.operations.length).assertEqual(operationsBeforeSave);
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(port.profiles[0] === port.target).assertTrue();
    });

    it('holdsTheDeletionGuardWhileAuthorizationIsPendingWithoutStartingTeardown', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const authorization = new Deferred<void>();
      port.authorizationResult = authorization.promise;
      const deleting = coordinator.deleteProfile(port.target, port);
      await flush();
      const pendingBeforeAuthorization = coordinator.deletionState().isPending(port.target.id);
      const operationsBeforeAuthorization = port.operations.join(',');
      authorization.resolve();
      await deleting;

      expect(pendingBeforeAuthorization).assertTrue();
      expect(operationsBeforeAuthorization).assertEqual('authorize:deleted');
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
      expect(port.deletionProjections).assertEqual(1);
    });

    it('rejectsRemovedAndReplacedRequestsBeforeAnyTeardownOrStorageOperation', 0, async () => {
      for (const removed of [false, true]) {
        const coordinator = new ConnectionProfileLifecycleCoordinator();
        const port = new FakeDeletionPort();
        port.profiles = removed ? [port.other] : [profile(port.target.id, 'replacement'), port.other];
        let rejected = false;
        await coordinator.deleteProfile(port.target, port).catch((): void => { rejected = true; });

        expect(rejected).assertTrue();
        expect(port.operations.length).assertEqual(0);
        expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
        expect(port.homeShown).assertFalse();
      }
    });

    it('dropsLateCallbacksForReplacedProfilesAtEveryDeletionStage', 0, async () => {
      for (const stage of ['authorization', 'close', 'credential', 'persistence']) {
        const coordinator = new ConnectionProfileLifecycleCoordinator();
        const port = new FakeDeletionPort();
        const pending = new Deferred<void>();
        if (stage === 'authorization') port.authorizationResult = pending.promise;
        if (stage === 'close') port.closeResult = pending.promise;
        if (stage === 'credential') port.deletionResult = pending.promise;
        if (stage === 'persistence') port.persistenceResult = pending.promise;
        let rejected = false;
        const deleting = coordinator.deleteProfile(port.target, port).catch((): void => { rejected = true; });
        await flush();
        const replacement = profile(port.target.id, 'replacement');
        port.profiles = [replacement, port.other];
        pending.resolve();
        await deleting;

        expect(rejected).assertTrue();
        expect(port.profiles[0] === replacement).assertTrue();
        expect(port.deletionProjections).assertEqual(0);
        expect(port.homeShown).assertFalse();
        expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
        expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
        expect(coordinator.deletionState().message(port.target.id)).assertEqual('');
        expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
        if (stage === 'authorization' || stage === 'close') {
          expect(port.disconnectionProjections).assertEqual(0);
          expect(port.operations.indexOf('credential:deleted')).assertEqual(-1);
          expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
        }
        if (stage === 'credential') expect(port.operations.indexOf('persist')).assertEqual(-1);
      }
    });

    it('doesNotAttachRetryStateWhenLateStorageRejectionsBelongToAReplacedProfile', 0, async () => {
      for (const stage of ['credential', 'persistence']) {
        let visibleState = new ConnectionProfileDeletionState();
        const coordinator = new ConnectionProfileLifecycleCoordinator(
          (state: ConnectionProfileDeletionState): void => { visibleState = state; });
        const port = new FakeDeletionPort();
        const pending = new Deferred<void>();
        if (stage === 'credential') port.deletionResult = pending.promise;
        else port.persistenceResult = pending.promise;
        const deleting = failure(coordinator.deleteProfile(port.target, port));
        await flush();
        const replacement = profile(port.target.id, 'replacement');
        port.profiles = [replacement, port.other];
        pending.reject(new Error('synthetic-secret-in-late-error'));
        const error = await deleting;

        expect(error.message.indexOf('context changed') >= 0).assertTrue();
        expect(error.message.indexOf('synthetic')).assertEqual(-1);
        expect(visibleState.isPending(replacement.id)).assertFalse();
        expect(visibleState.needsRetry(replacement.id)).assertFalse();
        expect(visibleState.message(replacement.id)).assertEqual('');
        expect(port.profiles[0] === replacement).assertTrue();
        expect(port.deletionProjections).assertEqual(0);
        expect(port.homeShown).assertFalse();

        port.deletionResult = Promise.resolve();
        port.persistenceResult = Promise.resolve();
        await coordinator.save(new ConnectionSaveRequest('', replacement, undefined, false), port);
        expect(port.storedProfiles[0] === replacement).assertTrue();
        expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
      }
    });

    it('discardsTheOriginalRetryStateWhenAPendingRetryLosesItsProfile', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.deletionResult = Promise.reject(new Error('synthetic-target-secret'));
      await failure(coordinator.deleteProfile(port.target, port));
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();

      const closing = new Deferred<void>();
      port.closeResult = closing.promise;
      port.deletionResult = Promise.resolve();
      const retrying = failure(coordinator.deleteProfile(port.target, port));
      await flush();
      const replacement = profile(port.target.id, 'replacement');
      port.profiles = [replacement, port.other];
      closing.resolve();
      const error = await retrying;

      expect(error.message.indexOf('context changed') >= 0).assertTrue();
      expect(coordinator.deletionState().needsRetry(replacement.id)).assertFalse();
      expect(coordinator.deletionState().message(replacement.id)).assertEqual('');
      expect(port.profiles[0] === replacement).assertTrue();
      expect(port.deletionProjections).assertEqual(0);
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
    });

    it('retainsPartialCleanupRecoveryWhenOnlyTheLiveContextChanges', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const credential = new Deferred<void>();
      port.deletionResult = credential.promise;
      const deleting = failure(coordinator.deleteProfile(port.target, port));
      await flush();
      port.current = false;
      credential.resolve();
      await deleting;

      expect(port.profiles[0] === port.target).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();
      expect(coordinator.deletionState().message(port.target.id).indexOf('saved password was removed') >= 0)
        .assertTrue();
      expect(port.operations.indexOf('persist')).assertEqual(-1);
      expect(port.homeShown).assertFalse();
      port.current = true;
      await coordinator.deleteProfile(port.target, port);
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
      expect(port.deletionProjections).assertEqual(1);
    });

    it('retainsUnconfirmedCleanupRecoveryWhenARejectionFollowsLiveContextInvalidation', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const credential = new Deferred<void>();
      port.deletionResult = credential.promise;
      const deleting = failure(coordinator.deleteProfile(port.target, port));
      await flush();
      port.current = false;
      credential.reject(new Error('synthetic-target-secret'));
      const error = await deleting;

      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();
      expect(coordinator.deletionState().message(port.target.id).indexOf('could not be confirmed') >= 0)
        .assertTrue();
      expect(port.profiles[0] === port.target).assertTrue();
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(port.homeShown).assertFalse();
    });

    it('waitsForCloseCredentialRemovalAndProfileFlushBeforeOneSuccessProjection', 0, async () => {
      let visibleState = new ConnectionProfileDeletionState();
      const coordinator = new ConnectionProfileLifecycleCoordinator((state: ConnectionProfileDeletionState): void => {
        visibleState = state;
      });
      const port = new FakeDeletionPort();
      const closing = new Deferred<void>();
      const credential = new Deferred<void>();
      const persistence = new Deferred<void>();
      port.closeResult = closing.promise;
      port.deletionResult = credential.promise;
      port.persistenceResult = persistence.promise;
      let completed = false;
      const deleting = coordinator.deleteProfile(port.target, port).then((): void => { completed = true; });
      expect(visibleState.isPending(port.target.id)).assertTrue();
      await flush();
      expect(port.operations.indexOf('credential:deleted')).assertEqual(-1);
      expect(coordinator.isProfileTeardownPending(port.target.id)).assertTrue();
      closing.resolve();
      await flush();
      expect(port.operations.indexOf('credential:deleted') >= 0).assertTrue();
      expect(port.operations.indexOf('persist')).assertEqual(-1);
      expect(coordinator.isProfileTeardownPending(port.target.id)).assertFalse();
      expect(visibleState.isPending(port.target.id)).assertTrue();
      expect(port.homeShown).assertFalse();
      credential.resolve();
      await flush();
      expect(port.operations.indexOf('persist') >= 0).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(completed).assertFalse();
      expect(visibleState.isPending(port.target.id)).assertTrue();
      expect(port.profiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.storedProfiles.indexOf(port.target) >= 0).assertTrue();
      expect(port.deletionProjections).assertEqual(0);
      persistence.resolve();
      await deleting;

      expect(completed).assertTrue();
      expect(port.deletionProjections).assertEqual(1);
      expect(visibleState.isPending(port.target.id)).assertFalse();
      expect(visibleState.needsRetry(port.target.id)).assertFalse();
      expect(port.profiles.length).assertEqual(1);
      expect(port.storedProfiles[0] === port.other).assertTrue();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
    });

    it('retainsProfilesAndReportsRemovedCredentialsWhenProfilePersistenceRejectsBeforeMutation', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.persistenceResult = Promise.reject(new Error('synthetic-profile-storage-error'));
      const error = await failure(coordinator.deleteProfile(port.target, port));

      expect(error.message.indexOf('saved password was removed') >= 0).assertTrue();
      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.storedProfiles[0] === port.target).assertTrue();
      expect(port.profiles[0] === port.target).assertTrue();
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();
      expect(port.deletionProjections).assertEqual(0);

      port.persistenceResult = Promise.resolve();
      await coordinator.deleteProfile(port.target, port);
      expect(port.deletionProjections).assertEqual(1);
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
    });

    it('keepsRetryFailuresVisibleUntilBothStoresCompleteWithoutRecreatingSecrets', 0, async () => {
      let visibleState = new ConnectionProfileDeletionState();
      const coordinator = new ConnectionProfileLifecycleCoordinator((state: ConnectionProfileDeletionState): void => {
        visibleState = state;
      });
      const port = new FakeDeletionPort();
      port.deletionMutatesBeforeRejection = true;
      port.deletionResult = Promise.reject(new Error('synthetic-target-secret'));
      await failure(coordinator.deleteProfile(port.target, port));
      expect(visibleState.message(port.target.id).indexOf('could not be confirmed') >= 0).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();

      port.deletionResult = Promise.resolve();
      port.persistenceMutatesBeforeRejection = true;
      port.persistenceResult = Promise.reject(new Error('synthetic-profile-storage-error'));
      await failure(coordinator.deleteProfile(port.target, port));
      expect(visibleState.message(port.target.id).indexOf('saved password was removed') >= 0).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.profiles[0] === port.target).assertTrue();
      expect(port.homeShown).assertFalse();
      expect(port.deletionProjections).assertEqual(0);
      expect(visibleState.isPending(port.target.id)).assertFalse();
      expect(Array.from(visibleState.errors.values()).join(',').indexOf('synthetic')).assertEqual(-1);
      expect(port.operations.join(',').indexOf('synthetic')).assertEqual(-1);

      port.persistenceResult = Promise.resolve();
      await coordinator.deleteProfile(port.target, port);
      expect(visibleState.errors.size).assertEqual(0);
      expect(port.deletionProjections).assertEqual(1);
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
    });

    it('deletesAnAbsentCredentialIdempotentlyWithoutTouchingOtherAliases', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.passwords.delete(port.target.id);
      await coordinator.deleteProfile(port.target, port);

      expect(port.profiles.length).assertEqual(1);
      expect(port.storedProfiles.length).assertEqual(1);
      expect(port.passwords.size).assertEqual(1);
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
      expect(port.deletionProjections).assertEqual(1);
    });

    it('rejectsDuplicateAndSaveRequestsWithoutReleasingTheActiveDeletionGuard', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const credential = new Deferred<void>();
      port.deletionResult = credential.promise;
      const deleting = coordinator.deleteProfile(port.target, port);
      await flush();
      const operationCount = port.operations.length;
      await failure(coordinator.deleteProfile(port.target, port));
      await failure(coordinator.save(new ConnectionSaveRequest('', profile(port.target.id, 'changed'),
        undefined, true), port));
      await failure(coordinator.save(new ConnectionSaveRequest(port.target.id, profile('replacement', 'changed'),
        'synthetic-new-secret', true), port));
      expect(port.operations.length).assertEqual(operationCount);
      expect(coordinator.deletionState().isPending(port.target.id)).assertTrue();
      credential.resolve();
      await deleting;
      const completedOperationCount = port.operations.length;
      await failure(coordinator.deleteProfile(port.target, port));
      expect(port.operations.length).assertEqual(completedOperationCount);
      expect(port.deletionProjections).assertEqual(1);
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
    });

    it('usesEarlierSavedProfilesWhenDeletionReachesTheSharedStoreQueue', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const persistence = new Deferred<void>();
      port.persistenceResult = persistence.promise;
      const updatedOther = profile(port.other.id, 'updated-other');
      const saving = coordinator.save(new ConnectionSaveRequest('', updatedOther, undefined, false), port);
      await flush();
      const deleting = coordinator.deleteProfile(port.target, port);
      await flush();
      expect(port.operations.join(',')).assertEqual('persist');
      expect(coordinator.deletionState().isPending(port.target.id)).assertTrue();
      port.persistenceResult = Promise.resolve();
      persistence.resolve();
      await saving;
      await deleting;

      expect(port.profiles.length).assertEqual(1);
      expect(port.profiles[0] === updatedOther).assertTrue();
      expect(port.storedProfiles[0] === updatedOther).assertTrue();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
      expect(port.passwords.has(port.target.id)).assertFalse();
    });

    it('queuesOtherProfileSavesUntilDeletionSettlesWithoutResurrectingTheDeletedProfile', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const persistence = new Deferred<void>();
      port.persistenceResult = persistence.promise;
      const deleting = coordinator.deleteProfile(port.target, port);
      await flush();
      const operationCount = port.operations.length;
      const updatedOther = profile(port.other.id, 'updated-other');
      const saving = coordinator.save(new ConnectionSaveRequest('', updatedOther, undefined, false), port);
      await flush();
      expect(port.operations.length).assertEqual(operationCount);
      expect(coordinator.isProfileSavePending(port.other.id)).assertTrue();
      port.persistenceResult = Promise.resolve();
      persistence.resolve();
      await deleting;
      await saving;

      expect(port.profiles.length).assertEqual(1);
      expect(port.storedProfiles[0] === updatedOther).assertTrue();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.deletionProjections).assertEqual(1);
    });

    it('rejectsDeletionWhileTheSameProfileHasAQueuedSave', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const persistence = new Deferred<void>();
      port.persistenceResult = persistence.promise;
      const saving = coordinator.save(new ConnectionSaveRequest('',
        profile(port.target.id, 'updated-target'), undefined, false), port);
      await flush();
      await failure(coordinator.deleteProfile(port.target, port));
      expect(port.operations.join(',')).assertEqual('persist');
      expect(coordinator.isProfileSavePending(port.target.id)).assertTrue();
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
      persistence.resolve();
      await saving;
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
    });

    it('allowsOtherProfileSavesAfterPartialDeletionWithoutLosingTheRetryRoute', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.persistenceMutatesBeforeRejection = true;
      port.persistenceResult = Promise.reject(new Error('synthetic-profile-storage-error'));
      await failure(coordinator.deleteProfile(port.target, port));
      port.persistenceResult = Promise.resolve();
      const updatedOther = profile(port.other.id, 'updated-other');
      await coordinator.save(new ConnectionSaveRequest('', updatedOther, undefined, false), port);

      expect(port.storedProfiles[0] === port.target).assertTrue();
      expect(port.storedProfiles[1] === updatedOther).assertTrue();
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertTrue();
      expect(port.passwords.has(port.target.id)).assertFalse();
      expect(port.passwords.get(port.other.id)).assertEqual('synthetic-other-secret');
      await coordinator.deleteProfile(port.target, port);
      expect(port.storedProfiles.length).assertEqual(1);
      expect(port.storedProfiles[0] === updatedOther).assertTrue();
      expect(port.deletionProjections).assertEqual(1);
    });

    it('rechecksQueuedDeletionIdentityBeforeAuthorizingOrClosingAnything', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      const priorMutation = new Deferred<void>();
      const queued = coordinator.enqueueProfileStoreMutation((): Promise<void> => priorMutation.promise);
      const deleting = coordinator.deleteProfile(port.target, port).then(
        (): boolean => false, (): boolean => true);
      await flush();
      port.profiles = [profile(port.target.id, 'replacement'), port.other];
      priorMutation.resolve();
      await queued;

      expect(await deleting).assertTrue();
      expect(port.operations.length).assertEqual(0);
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
    });

    it('projectsCloseFailureWithoutStorageChangesOrDeletionSuccessAndAllowsRetry', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.closeResult = Promise.reject(new Error('synthetic-secret-in-close-error'));
      const error = await failure(coordinator.deleteProfile(port.target, port));
      expect(error.message.indexOf('could not be closed') >= 0).assertTrue();
      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(port.operations.join(',')).assertEqual('authorize:deleted,begin:deleted,close:deleted,' +
        'disconnected:deleted:close-failed');
      expect(coordinator.isProfileTeardownPending(port.target.id)).assertFalse();
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
      expect(coordinator.deletionState().needsRetry(port.target.id)).assertFalse();
      expect(port.profiles[0] === port.target).assertTrue();
      expect(port.storedProfiles[0] === port.target).assertTrue();
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(port.deletionProjections).assertEqual(0);
      expect(port.homeShown).assertFalse();

      port.closeResult = Promise.resolve();
      await coordinator.deleteProfile(port.target, port);
      expect(port.deletionProjections).assertEqual(1);
    });

    it('keepsTheLiveProjectionAndStorageUntouchedWhenTheFinalPreCloseGuardFails', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeDeletionPort();
      port.beginError = new Error('synthetic-secret-in-guard-error');
      const error = await failure(coordinator.deleteProfile(port.target, port));
      expect(error.message.indexOf('synthetic')).assertEqual(-1);
      expect(port.operations.join(',')).assertEqual('authorize:deleted,begin:deleted');
      expect(port.disconnectionProjections).assertEqual(0);
      expect(port.deletionProjections).assertEqual(0);
      expect(port.homeShown).assertFalse();
      expect(port.passwords.get(port.target.id)).assertEqual('synthetic-target-secret');
      expect(coordinator.isProfileTeardownPending(port.target.id)).assertFalse();
      expect(coordinator.deletionState().isPending(port.target.id)).assertFalse();
    });
  });
}

function profile(id: string, host: string): ConnectionProfile {
  return {
    id: id,
    name: id,
    host: host,
    port: 3306,
    user: 'user',
    kind: DbKind.MySQL,
    ssl: SslMode.PREFERRED,
    lastUsed: '',
    glyph: '',
    driverId: 'mysql',
    schema: ''
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index++) await Promise.resolve();
}

async function failure(action: Promise<void>): Promise<Error> {
  try {
    await action;
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected connection deletion to reject.');
}
