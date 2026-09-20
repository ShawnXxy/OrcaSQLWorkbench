import { describe, expect, it } from '@ohos/hypium';
import { SslMode } from '@arkdb/mysql';
import { CredentialSaveError } from '../../main/ets/features/connections/data/CredentialPersistence';
import { DbKind, ConnectionProfile } from '../../main/ets/features/connections/model/ConnectionProfile';
import { ConnectionProfileLifecycleCoordinator, ConnectionProfileLifecyclePort, ConnectionSaveRequest,
  ProfileTeardownOutcome } from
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

class FakeConnectionProfileLifecyclePort implements ConnectionProfileLifecyclePort {
  readonly operations: string[] = [];
  storedPassword: string = 'old-password';
  storedProfile: ConnectionProfile | null = profile('profile', 'old-host');
  previousProfile: ConnectionProfile | null = null;
  serializedProfile: string = '';
  failRead: boolean = false;
  restoreResults: Promise<void>[] = [];
  closeResults: Promise<void>[] = [];
  passwordResults: Promise<void>[] = [];
  persistenceResults: Promise<void>[] = [];
  persistProfileAction: ((profile: ConnectionProfile) => Promise<void>) | null = null;
  authorizeEndpointChangeAction: (() => Promise<void>) | null = null;
  beginProfileTeardownAction: (() => void) | null = null;

  authorizeEndpointChange(profileId: string): Promise<void> {
    return this.authorizeEndpointChangeAction === null ?
      Promise.resolve() : this.authorizeEndpointChangeAction();
  }

  beginProfileTeardown(profileId: string): void {
    this.operations.push('begin:' + profileId);
    if (this.beginProfileTeardownAction !== null) this.beginProfileTeardownAction();
  }

  closeProfile(profileId: string): Promise<void> {
    this.operations.push('close:' + profileId);
    return this.next(this.closeResults);
  }

  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void {
    this.operations.push('project:' + profileId + ':' + String(outcome));
  }

  savePassword(profileId: string, password: string): Promise<void> {
    this.operations.push('password:' + profileId);
    return this.next(this.passwordResults).then((): void => { this.storedPassword = password; });
  }

  readPassword(profileId: string): Promise<string | null> {
    if (this.failRead) return Promise.reject(new Error('synthetic unreadable credential'));
    return Promise.resolve(this.storedPassword.length === 0 ? null : this.storedPassword);
  }

  restoreProfiles(): Promise<void> {
    this.operations.push('restore:profiles');
    return this.next(this.restoreResults).then((): void => { this.storedProfile = this.previousProfile; });
  }

  persistProfile(profile: ConnectionProfile): Promise<void> {
    this.operations.push('persist:' + profile.id);
    this.previousProfile = this.storedProfile;
    this.storedProfile = profile;
    this.serializedProfile = JSON.stringify(profile);
    if (this.persistProfileAction !== null) {
      return this.persistProfileAction(profile);
    }
    return this.next(this.persistenceResults);
  }

  connectProfile(profile: ConnectionProfile): void {
    this.operations.push('connect:' + profile.id);
  }

  private next(results: Promise<void>[]): Promise<void> {
    return results.length > 0 ? results.shift()! : Promise.resolve();
  }
}

export default function connectionProfileLifecycleCoordinatorTest(): void {
  describe('ConnectionProfileLifecycleCoordinator', () => {
    it('waitsForEndpointAuthorizationBeforeClosingOrSavingAnything', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const authorization = new Deferred<void>();
      port.authorizeEndpointChangeAction = (): Promise<void> => authorization.promise;
      const request = new ConnectionSaveRequest('profile', profile('profile', 'new-host'), 'password', true);
      const saving = coordinator.save(request, port);
      await flush();

      expect(port.operations.length).assertEqual(0);
      expect(coordinator.isEndpointSavePending('profile')).assertTrue();
      expect(coordinator.isProfileTeardownPending('profile')).assertFalse();

      authorization.resolve();
      await saving;
      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:closed,password:profile,persist:profile,connect:profile');
      expect(coordinator.isProfileSavePending('profile')).assertFalse();
    });

    it('releasesPendingStateWithoutProjectingADisconnectWhenTheFinalGuardRejects', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.beginProfileTeardownAction = (): void => { throw new Error('authorization is stale'); };
      let rejected = false;
      await coordinator.save(new ConnectionSaveRequest('profile', profile('profile', 'new-host'),
        'password', false), port).then(
        (): void => {},
        (): void => { rejected = true; });

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual('begin:profile');
      expect(coordinator.isProfileTeardownPending('profile')).assertFalse();
      expect(coordinator.isProfileSavePending('profile')).assertFalse();
    });

    it('restoresThePreviousCredentialWhenProfilePersistenceRejects', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.persistenceResults.push(Promise.reject(new Error('synthetic persistence rejection')));
      let rejected = false;
      await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
        'new-password', false), port).catch((): void => { rejected = true; });
      expect(rejected).assertTrue();
      expect(port.storedPassword).assertEqual('old-password');
      expect(port.storedProfile!.host).assertEqual('old-host');
    });

    it('keepsCredentialsUntouchedForDisplayOnlySaveEvenIfReadingWouldFail', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.failRead = true;
      await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'old-host'),
        undefined, true), port);
      expect(port.operations.join(',')).assertEqual('persist:profile,connect:profile');
      expect(port.storedPassword).assertEqual('old-password');
    });

    it('abortsReplaceAndRemoveWhenReadingThePreviousCredentialFails', 0, async () => {
      for (const password of ['', 'new-password']) {
        const coordinator = new ConnectionProfileLifecycleCoordinator();
        const port = new FakeConnectionProfileLifecyclePort();
        port.failRead = true;
        let rejected = false;
        await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'host'),
          password, true), port).catch((): void => { rejected = true; });
        expect(rejected).assertTrue();
        expect(port.operations.length).assertEqual(0);
        expect(port.storedPassword).assertEqual('old-password');
        expect(coordinator.isProfileSavePending('profile')).assertFalse();
      }
    });

    it('restoresRemovedCredentialsAndRemovesNewCredentialsWhenProfileWriteFails', 0, async () => {
      for (const isNew of [true, false]) {
        const coordinator = new ConnectionProfileLifecycleCoordinator();
        const port = new FakeConnectionProfileLifecyclePort();
        if (isNew) {
          port.storedPassword = '';
          port.storedProfile = null;
        }
        port.persistenceResults.push(Promise.reject(new Error('synthetic partial profile write')));
        let rejected = false;
        await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
          isNew ? 'new-password' : '', true), port).catch((): void => { rejected = true; });
        expect(rejected).assertTrue();
        expect(port.storedPassword).assertEqual(isNew ? '' : 'old-password');
        expect(isNew ? port.storedProfile === null : port.storedProfile!.host === 'old-host').assertTrue();
        expect(port.operations.indexOf('connect:profile')).assertEqual(-1);
        expect(port.serializedProfile.indexOf('password')).assertEqual(-1);
      }
    });

    it('restoresProfilesWithoutAccessingCredentialsWhenKeepPersistenceFails', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.failRead = true;
      port.persistenceResults.push(Promise.reject(new Error('synthetic partial write')));
      let rejected = false;
      await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
        undefined, false), port).catch((): void => { rejected = true; });
      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual('persist:profile,restore:profiles');
      expect(port.storedProfile!.host).assertEqual('old-host');
    });

    it('reportsEachCompensationFailureAndStillAttemptsBothRecoveriesWithoutReconnect', 0, async () => {
      for (const failProfileRecovery of [true, false]) {
        const coordinator = new ConnectionProfileLifecycleCoordinator();
        const port = new FakeConnectionProfileLifecyclePort();
        port.persistenceResults.push(Promise.reject(new Error('synthetic secret in error')));
        if (failProfileRecovery) {
          port.restoreResults.push(Promise.reject(new Error('synthetic profile restore rejection')));
        } else {
          port.passwordResults.push(Promise.resolve());
          port.passwordResults.push(Promise.reject(new Error('synthetic credential restore rejection')));
        }
        let failed = false;
        await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
          'new-password', true), port).catch((error: Object): void => {
          failed = true;
          expect(error instanceof CredentialSaveError).assertTrue();
          const saveError = error as CredentialSaveError;
          expect(saveError.profileRecoveryFailed).assertEqual(failProfileRecovery);
          expect(saveError.credentialRecoveryFailed).assertEqual(!failProfileRecovery);
          expect(saveError.message.indexOf('could not be restored') >= 0).assertTrue();
          expect(saveError.message.indexOf('synthetic')).assertEqual(-1);
        });
        expect(failed).assertTrue();
        expect(port.operations.join(',')).assertEqual(
          'password:profile,persist:profile,restore:profiles,password:profile');
        expect(coordinator.isProfileSavePending('profile')).assertFalse();
      }
    });

    it('reportsBothFailedRecoveriesWithoutLeakingEitherBackendError', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.persistenceResults.push(Promise.reject(new Error('synthetic profile write')));
      port.restoreResults.push(Promise.reject(new Error('synthetic profile restore')));
      port.passwordResults.push(Promise.resolve());
      port.passwordResults.push(Promise.reject(new Error('synthetic credential restore')));
      let failed = false;
      await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
        'new-password', true), port).catch((error: Object): void => {
        failed = true;
        const saveError = error as CredentialSaveError;
        expect(saveError.profileRecoveryFailed).assertTrue();
        expect(saveError.credentialRecoveryFailed).assertTrue();
        expect(saveError.message.indexOf('synthetic')).assertEqual(-1);
      });
      expect(failed).assertTrue();
      expect(port.operations.indexOf('connect:profile')).assertEqual(-1);
    });

    it('holdsPendingStateUntilBothCompensationsFinish', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const restoreProfiles = new Deferred<void>();
      const restorePassword = new Deferred<void>();
      port.persistenceResults.push(Promise.reject(new Error('synthetic persistence rejection')));
      port.restoreResults.push(restoreProfiles.promise);
      port.passwordResults.push(Promise.resolve());
      port.passwordResults.push(restorePassword.promise);
      let rejected = false;
      const saving = coordinator.save(new ConnectionSaveRequest('', profile('profile', 'new-host'),
        'new-password', true), port).catch((): void => { rejected = true; });
      await flush();
      expect(coordinator.isProfileSavePending('profile')).assertTrue();
      expect(rejected).assertFalse();
      restoreProfiles.resolve();
      await flush();
      expect(coordinator.isProfileSavePending('profile')).assertTrue();
      expect(rejected).assertFalse();
      restorePassword.resolve();
      await saving;
      expect(coordinator.isProfileSavePending('profile')).assertFalse();
      expect(rejected).assertTrue();
      expect(port.storedPassword).assertEqual('old-password');
      expect(port.operations.indexOf('connect:profile')).assertEqual(-1);
    });

    it('awaitsEndpointTeardownPasswordPersistenceAndReconnectForTheSameProfileId', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const close = new Deferred<void>();
      const password = new Deferred<void>();
      const persistence = new Deferred<void>();
      port.closeResults.push(close.promise);
      port.passwordResults.push(password.promise);
      port.persistenceResults.push(persistence.promise);
      const request = new ConnectionSaveRequest('profile', profile('profile', 'new-host'), 'password', true);

      const saving = coordinator.save(request, port);
      await flush();
      expect(port.operations.join(',')).assertEqual('begin:profile,close:profile');
      expect(coordinator.isProfileTeardownPending('profile')).assertTrue();
      expect(coordinator.isEndpointSavePending('profile')).assertTrue();
      expect(coordinator.isProfileSavePending('profile')).assertTrue();

      close.resolve();
      await flush();
      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:closed,password:profile');
      expect(coordinator.isProfileTeardownPending('profile')).assertFalse();
      expect(coordinator.isEndpointSavePending('profile')).assertTrue();

      password.resolve();
      await flush();
      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:closed,password:profile,persist:profile');
      persistence.resolve();
      await saving;

      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:closed,password:profile,persist:profile,connect:profile');
      expect(coordinator.isEndpointSavePending('profile')).assertFalse();
      expect(coordinator.isProfileSavePending('profile')).assertFalse();
    });

    it('projectsFinalTeardownFailureAndDoesNotPersistOrReconnect', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.closeResults.push(Promise.reject(new Error('raw close failure')));
      const request = new ConnectionSaveRequest('profile', profile('profile', 'new-host'), 'password', true);
      let rejected = false;

      await coordinator.save(request, port).then(
        (): void => {},
        (): void => { rejected = true; }
      );

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:close-failed');
      expect(coordinator.isProfileTeardownPending('profile')).assertFalse();
      expect(coordinator.isEndpointSavePending('profile')).assertFalse();
    });

    it('doesNotPersistOrReconnectWhenPasswordSaveFailsAfterFinalTeardown', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.passwordResults.push(Promise.reject(new Error('raw password failure')));
      const request = new ConnectionSaveRequest('profile', profile('profile', 'new-host'), 'password', true);
      let rejected = false;

      await coordinator.save(request, port).then(
        (): void => {},
        (): void => { rejected = true; }
      );

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual(
        'begin:profile,close:profile,project:profile:closed,password:profile');
      expect(coordinator.isEndpointSavePending('profile')).assertFalse();
    });

    it('doesNotReconnectWhenProfilePersistenceFails', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.persistenceResults.push(Promise.reject(new Error('raw persistence failure')));
      const request = new ConnectionSaveRequest('', profile('new-profile', 'host'), 'password', true);
      let rejected = false;

      await coordinator.save(request, port).then(
        (): void => {},
        (): void => { rejected = true; }
      );

      expect(rejected).assertTrue();
      expect(port.operations.join(',')).assertEqual(
        'password:new-profile,persist:new-profile,restore:profiles,password:new-profile');
      expect(coordinator.isProfileSavePending('new-profile')).assertFalse();
    });

    it('keepsNewAndDisplayOnlySavesIndependentOfProfileTeardown', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      port.authorizeEndpointChangeAction = (): Promise<void> =>
        Promise.reject(new Error('An open transaction must not block display-only saves.'));

      await coordinator.save(new ConnectionSaveRequest('', profile('new-profile', 'host'), 'password', false), port);
      await coordinator.save(new ConnectionSaveRequest('', profile('profile', 'same-host'), 'password', true), port);

      expect(port.operations.join(',')).assertEqual(
        'password:new-profile,persist:new-profile,password:profile,persist:profile,connect:profile');
    });

    it('serializesQueuedProfileSavesAndKeepsTheirPendingStateAccurate', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const firstClose = new Deferred<void>();
      const secondClose = new Deferred<void>();
      const firstPersistence = new Deferred<void>();
      port.closeResults.push(firstClose.promise);
      port.closeResults.push(secondClose.promise);
      port.persistenceResults.push(firstPersistence.promise);

      const first = coordinator.save(new ConnectionSaveRequest('first', profile('first', 'first-new'),
        'password', false), port);
      const second = coordinator.save(new ConnectionSaveRequest('second', profile('second', 'second-new'),
        'password', false), port);
      await flush();

      expect(port.operations.join(',')).assertEqual('begin:first,close:first');
      expect(coordinator.isEndpointSavePending('first')).assertTrue();
      expect(coordinator.isEndpointSavePending('second')).assertTrue();
      expect(coordinator.isProfileSavePending('first')).assertTrue();
      expect(coordinator.isProfileSavePending('second')).assertTrue();
      expect(coordinator.isProfileTeardownPending('second')).assertFalse();

      firstClose.resolve();
      await flush();
      expect(port.operations.join(',')).assertEqual(
        'begin:first,close:first,project:first:closed,password:first,persist:first');

      firstPersistence.resolve();
      await first;
      await flush();
      expect(coordinator.isEndpointSavePending('first')).assertFalse();
      expect(coordinator.isProfileSavePending('first')).assertFalse();
      expect(coordinator.isEndpointSavePending('second')).assertTrue();
      expect(coordinator.isProfileTeardownPending('second')).assertTrue();

      secondClose.resolve();
      await second;
      expect(coordinator.isEndpointSavePending('second')).assertFalse();
      expect(coordinator.isProfileSavePending('second')).assertFalse();
      expect(port.operations.join(',')).assertEqual(
        'begin:first,close:first,project:first:closed,password:first,persist:first,' +
        'begin:second,close:second,project:second:closed,password:second,persist:second');
    });

    it('continuesQueuedSavesAfterPersistenceRejectsAndClearsTheirPendingState', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const firstPersistence = new Deferred<void>();
      port.persistenceResults.push(firstPersistence.promise);
      const first = coordinator.save(new ConnectionSaveRequest('', profile('first', 'first-host'),
        'password', false), port);
      const second = coordinator.save(new ConnectionSaveRequest('', profile('second', 'second-host'),
        'password', false), port);
      await flush();

      expect(port.operations.join(',')).assertEqual('password:first,persist:first');
      expect(coordinator.isProfileSavePending('first')).assertTrue();
      expect(coordinator.isProfileSavePending('second')).assertTrue();

      firstPersistence.reject(new Error('persistence failed'));
      let firstRejected = false;
      await first.then(
        (): void => {},
        (): void => { firstRejected = true; }
      );
      await second;

      expect(firstRejected).assertTrue();
      expect(port.operations.join(',')).assertEqual(
        'password:first,persist:first,restore:profiles,password:first,password:second,persist:second');
      expect(coordinator.isProfileSavePending('first')).assertFalse();
      expect(coordinator.isProfileSavePending('second')).assertFalse();
    });

    it('runsDeletePersistenceAfterAnInProgressSaveAndUsesTheCurrentProfiles', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const savePersistence = new Deferred<void>();
      const deletePersistence = new Deferred<void>();
      let profiles: ConnectionProfile[] = [profile('deleted', 'deleted-host'), profile('other', 'old-host')];
      let deleteObservedHost = '';
      port.persistProfileAction = (saved: ConnectionProfile): Promise<void> => {
        return savePersistence.promise.then((): void => {
          profiles = [profiles[0], saved];
        });
      };

      const saving = coordinator.save(new ConnectionSaveRequest('', profile('other', 'new-host'), 'password', false),
        port);
      await flush();
      const deleting = coordinator.enqueueProfileStoreMutation((): Promise<void> => {
        port.operations.push('delete:persist');
        deleteObservedHost = profiles[1].host;
        const next = profiles.filter((candidate: ConnectionProfile): boolean => candidate.id !== 'deleted');
        return deletePersistence.promise.then((): void => {
          profiles = next;
        });
      });
      await flush();
      expect(port.operations.join(',')).assertEqual('password:other,persist:other');

      savePersistence.resolve();
      await flush();
      expect(port.operations.join(',')).assertEqual('password:other,persist:other,delete:persist');
      expect(deleteObservedHost).assertEqual('new-host');
      deletePersistence.resolve();
      await saving;
      await deleting;
      expect(profiles.length).assertEqual(1);
      expect(profiles[0].id).assertEqual('other');
      expect(profiles[0].host).assertEqual('new-host');
    });

    it('runsAnotherProfileSaveAfterQueuedDeletionWithoutLosingEitherMutation', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const deletePersistence = new Deferred<void>();
      let profiles: ConnectionProfile[] = [profile('deleted', 'deleted-host'), profile('other', 'old-host')];
      port.persistProfileAction = (saved: ConnectionProfile): Promise<void> => {
        profiles = [saved];
        return Promise.resolve();
      };

      const deleting = coordinator.enqueueProfileStoreMutation((): Promise<void> => {
        port.operations.push('delete:persist');
        const next = profiles.filter((candidate: ConnectionProfile): boolean => candidate.id !== 'deleted');
        return deletePersistence.promise.then((): void => {
          profiles = next;
        });
      });
      await flush();
      const saving = coordinator.save(new ConnectionSaveRequest('', profile('other', 'new-host'), 'password', false),
        port);
      await flush();
      expect(port.operations.join(',')).assertEqual('delete:persist');

      deletePersistence.resolve();
      await deleting;
      await saving;
      expect(port.operations.join(',')).assertEqual('delete:persist,password:other,persist:other');
      expect(profiles.length).assertEqual(1);
      expect(profiles[0].id).assertEqual('other');
      expect(profiles[0].host).assertEqual('new-host');
    });

    it('rejectsSavesForProfilesWhoseTeardownIsPending', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const port = new FakeConnectionProfileLifecyclePort();
      const close = new Deferred<void>();
      port.closeResults.push(close.promise);
      const deleting = coordinator.teardownProfile('deleted', port);
      await flush();
      let sameProfileRejected = false;
      let previousProfileRejected = false;

      await coordinator.save(new ConnectionSaveRequest('', profile('deleted', 'new-host'), 'password', false), port).then(
        (): void => {},
        (): void => { sameProfileRejected = true; }
      );
      await coordinator.save(new ConnectionSaveRequest('deleted', profile('replacement', 'new-host'),
        'password', false), port).then(
        (): void => {},
        (): void => { previousProfileRejected = true; }
      );
      expect(sameProfileRejected).assertTrue();
      expect(previousProfileRejected).assertTrue();

      close.resolve();
      await deleting;
    });

    it('continuesProfileStoreMutationsAfterDeletePersistenceRejects', 0, async () => {
      const coordinator = new ConnectionProfileLifecycleCoordinator();
      const rejectedPersistence = new Deferred<void>();
      const operations: string[] = [];
      const rejectedDelete = coordinator.enqueueProfileStoreMutation((): Promise<void> => {
        operations.push('delete:first');
        return rejectedPersistence.promise;
      });
      const followingDelete = coordinator.enqueueProfileStoreMutation((): Promise<void> => {
        operations.push('delete:second');
        return Promise.resolve();
      });
      await flush();
      expect(operations.join(',')).assertEqual('delete:first');

      rejectedPersistence.reject(new Error('delete persistence failed'));
      let rejected = false;
      await rejectedDelete.then(
        (): void => {},
        (): void => { rejected = true; }
      );
      await followingDelete;
      expect(rejected).assertTrue();
      expect(operations.join(',')).assertEqual('delete:first,delete:second');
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
  for (let index = 0; index < 16; index++) await Promise.resolve();
}
