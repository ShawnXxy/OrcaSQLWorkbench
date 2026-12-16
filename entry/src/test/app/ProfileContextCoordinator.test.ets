import { describe, expect, it } from '@ohos/hypium';
import { ArkDbError, DatabaseSessionStatus, SslMode } from '@arkdb/mysql';
import { ProfileContextAction, ProfileContextCoordinator, ProfileContextPort, ProfileContextState } from
  '../../main/ets/app/services/ProfileContextCoordinator';
import { ConnectionProfile, DbKind } from '../../main/ets/features/connections/model/ConnectionProfile';
import { ConnectionProfileDeletionPort, ConnectionProfileLifecycleCoordinator, ConnectionProfileLifecyclePort,
  ConnectionSaveRequest, ProfileTeardownOutcome } from
  '../../main/ets/features/connections/services/ConnectionProfileLifecycleCoordinator';
import { EditorTab } from '../../main/ets/features/sql-editor/model/EditorTab';
import { WorkspaceExecutionState, WorkspaceSessionState, WorkspaceViewModel } from
  '../../main/ets/features/sql-editor/services/WorkspaceViewModel';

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

class ProfileContextHarness implements ConnectionProfileLifecyclePort, ConnectionProfileDeletionPort,
  ProfileContextPort {
  readonly workspace: WorkspaceViewModel = new WorkspaceViewModel();
  state: ProfileContextState = new ProfileContextState();
  onStateChanged: ((state: ProfileContextState) => void) | null = null;
  readonly context: ProfileContextCoordinator = new ProfileContextCoordinator(this.workspace,
    (state: ProfileContextState): void => {
      this.state = state;
      if (this.onStateChanged !== null) this.onStateChanged(state);
    });
  readonly lifecycle: ConnectionProfileLifecycleCoordinator = new ConnectionProfileLifecycleCoordinator();
  readonly commands: string[] = [];
  readonly transaction: Deferred<DatabaseSessionStatus> = new Deferred<DatabaseSessionStatus>();
  readonly transactionResults: Promise<DatabaseSessionStatus>[] = [];
  closeCount: number = 0;
  passwordReadCount: number = 0;
  passwordCount: number = 0;
  lastSavedPassword: string | undefined = undefined;
  reconnectCount: number = 0;
  saved: ConnectionProfile | null = null;
  readonly profile: ConnectionProfile = endpointProfile();
  profiles: ConnectionProfile[] = [this.profile];
  deletePasswordCount: number = 0;
  deletePersistCount: number = 0;
  deleteProjectionCount: number = 0;
  exists: boolean = true;
  forceDisconnectPending: boolean = false;

  addTransaction(tabId: string): void {
    const tab = new EditorTab();
    tab.id = tabId;
    tab.title = tabId;
    tab.profileId = 'profile';
    this.workspace.openTab(tab);
    this.workspace.setSessionState(tabId, WorkspaceSessionState.Ready,
      'editor:profile:' + tabId, true, false, true);
  }

  save(): Promise<void> {
    return this.lifecycle.save(new ConnectionSaveRequest('profile', endpointProfile(), 'synthetic', true), this);
  }

  authorizeEndpointChange(profileId: string): Promise<void> {
    return this.context.request(profileId, ProfileContextAction.SaveEndpoint, this);
  }

  authorizeDeletion(profileId: string): Promise<void> {
    return this.context.request(profileId, ProfileContextAction.Delete, this);
  }

  isCurrentProfile(profile: ConnectionProfile): boolean {
    return this.exists && this.profiles.indexOf(profile) >= 0;
  }

  getProfiles(): ConnectionProfile[] {
    return this.profiles;
  }

  deletePassword(profileId: string): Promise<void> {
    this.deletePasswordCount++;
    return Promise.resolve();
  }

  persistProfiles(profiles: ConnectionProfile[]): Promise<void> {
    this.deletePersistCount++;
    return Promise.resolve();
  }

  projectProfileDeleted(profile: ConnectionProfile, profiles: ConnectionProfile[]): void {
    this.profiles = profiles;
    this.deleteProjectionCount++;
  }

  isCurrent(profileId: string): boolean {
    return this.exists;
  }

  hasPendingForceDisconnect(profileId: string): boolean {
    return this.forceDisconnectPending;
  }

  resolveTransaction(profileId: string, sessionId: string, commit: boolean): Promise<DatabaseSessionStatus> {
    this.commands.push((commit ? 'commit:' : 'rollback:') + sessionId);
    return this.transactionResults.length > 0 ? this.transactionResults.shift()! : this.transaction.promise;
  }

  beginProfileTeardown(profileId: string): void {
    this.context.assertReady(profileId, this);
  }

  closeProfile(profileId: string): Promise<void> {
    this.closeCount++;
    return Promise.resolve();
  }

  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void {
    this.workspace.markProfileDisconnected(profileId);
  }

  readPassword(profileId: string): Promise<string | null> {
    this.passwordReadCount++;
    return Promise.resolve('previous-synthetic');
  }

  savePassword(profileId: string, password: string): Promise<void> {
    this.passwordCount++;
    this.lastSavedPassword = password;
    return Promise.resolve();
  }

  restoreProfiles(): Promise<void> {
    return Promise.resolve();
  }

  persistProfile(profile: ConnectionProfile): Promise<void> {
    this.saved = profile;
    return Promise.resolve();
  }

  connectProfile(profile: ConnectionProfile): void {
    this.reconnectCount++;
  }
}

export default function profileContextCoordinatorTest(): void {
  describe('ProfileContextCoordinator', () => {
    it('authorizesDeletionInExecutionCommandTransactionOrderBeforeTeardownAndStorage', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('first');
      harness.addTransaction('second');
      harness.workspace.setCommandPending('first', true);
      harness.workspace.setExecutionState('second', WorkspaceExecutionState.Running);
      const executing = await harness.lifecycle.deleteProfile(harness.profile, harness).then(
        (): string => 'deleted',
        (error: Object): string => (error as Error).message);
      expect(executing).assertEqual('Stop the running statement before deleting this connection.');
      expect(harness.closeCount).assertEqual(0);
      expect(harness.deletePasswordCount).assertEqual(0);

      harness.workspace.setExecutionState('second', WorkspaceExecutionState.Idle);
      const commandPending = await harness.lifecycle.deleteProfile(harness.profile, harness).then(
        (): string => 'deleted',
        (error: Object): string => (error as Error).message);
      expect(commandPending).assertEqual('Wait for the pending session command before deleting this connection.');
      expect(harness.closeCount).assertEqual(0);
      expect(harness.deletePersistCount).assertEqual(0);

      harness.workspace.setCommandPending('first', false);
      const deleting = harness.lifecycle.deleteProfile(harness.profile, harness);
      await flush();
      expect(harness.state.action).assertEqual(ProfileContextAction.Delete);
      expect(harness.lifecycle.deletionState().isPending('profile')).assertTrue();
      expect(harness.closeCount).assertEqual(0);
      expect(harness.commands.length).assertEqual(0);
      harness.transaction.resolve(resolvedStatus());
      await harness.context.resolve(false);
      await deleting;

      expect(harness.commands.join(',')).assertEqual('rollback:editor:profile:first,rollback:editor:profile:second');
      expect(harness.closeCount).assertEqual(1);
      expect(harness.deletePasswordCount).assertEqual(1);
      expect(harness.passwordReadCount).assertEqual(0);
      expect(harness.deletePersistCount).assertEqual(1);
      expect(harness.deleteProjectionCount).assertEqual(1);
      expect(harness.profiles.length).assertEqual(0);
    });

    it('cancelsHeldDeletionWithoutAccessingCredentialsOrChangingProfiles', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const deleting = harness.lifecycle.deleteProfile(harness.profile, harness).then(
        (): string => 'deleted',
        (error: Object): string => (error as Error).message);
      await flush();
      harness.context.cancel();

      expect((await deleting).indexOf('cancelled') >= 0).assertTrue();
      expect(harness.lifecycle.deletionState().isPending('profile')).assertFalse();
      expect(harness.lifecycle.deletionState().needsRetry('profile')).assertFalse();
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordReadCount).assertEqual(0);
      expect(harness.deletePasswordCount).assertEqual(0);
      expect(harness.deletePersistCount).assertEqual(0);
      expect(harness.deleteProjectionCount).assertEqual(0);
      expect(harness.workspace.runtime('query').inTransaction).assertTrue();
    });

    it('retainsEndpointSaveUntilTheExplicitTransactionChoiceCompletes', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = harness.save();
      await flush();

      expect(harness.state.action).assertEqual(ProfileContextAction.SaveEndpoint);
      expect(harness.lifecycle.isProfileSavePending('profile')).assertTrue();
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordReadCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
      expect(harness.saved).assertNull();
      expect(harness.commands.length).assertEqual(0);

      const resolving = harness.context.resolve(false);
      await flush();
      expect(harness.commands.join(',')).assertEqual('rollback:editor:profile:query');
      expect(harness.workspace.runtime('query').commandPending).assertTrue();
      expect(harness.closeCount).assertEqual(0);

      harness.transaction.resolve(resolvedStatus());
      await resolving;
      await saving;
      expect(harness.closeCount).assertEqual(1);
      expect(harness.passwordCount).assertEqual(1);
      expect(harness.saved!.host).assertEqual('new-host');
      expect(harness.reconnectCount).assertEqual(1);
      expect(harness.state.action).assertEqual(ProfileContextAction.None);
      expect(harness.lifecycle.isProfileSavePending('profile')).assertFalse();
    });

    it('preservesKeepRemoveAndReplaceAfterEndpointAuthorization', 0, async () => {
      const passwords: (string | undefined)[] = [undefined, '', 'replacement-synthetic'];
      for (const password of passwords) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('query');
        const saving = harness.lifecycle.save(
          new ConnectionSaveRequest('profile', endpointProfile(), password, true), harness);
        await flush();
        expect(harness.passwordReadCount).assertEqual(0);
        expect(harness.passwordCount).assertEqual(0);
        expect(harness.closeCount).assertEqual(0);

        harness.transaction.resolve(resolvedStatus());
        await harness.context.resolve(false);
        await saving;
        expect(harness.passwordReadCount).assertEqual(password === undefined ? 0 : 1);
        expect(harness.passwordCount).assertEqual(password === undefined ? 0 : 1);
        expect(harness.lastSavedPassword === password).assertTrue();
        expect(harness.saved!.host).assertEqual('new-host');
        expect(harness.closeCount).assertEqual(1);
        expect(harness.reconnectCount).assertEqual(1);
      }
    });

    it('cancelsEveryCredentialIntentBeforeAnyCredentialAccess', 0, async () => {
      const passwords: (string | undefined)[] = [undefined, '', 'replacement-synthetic'];
      for (const password of passwords) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('query');
        const saving = harness.lifecycle.save(
          new ConnectionSaveRequest('profile', endpointProfile(), password, true), harness).then(
          (): string => '',
          (error: Object): string => (error as Error).message);
        await flush();
        harness.context.cancel();
        expect((await saving).includes('cancelled')).assertTrue();
        expect(harness.passwordReadCount).assertEqual(0);
        expect(harness.passwordCount).assertEqual(0);
        expect(harness.saved).assertNull();
        expect(harness.closeCount).assertEqual(0);
        expect(harness.workspace.runtime('query').inTransaction).assertTrue();
      }
    });

    it('rejectsPendingCommandsBeforeAnyCredentialIntentCanReadOrWrite', 0, async () => {
      const passwords: (string | undefined)[] = [undefined, '', 'replacement-synthetic'];
      for (const password of passwords) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('query');
        harness.workspace.setCommandPending('query', true);
        const outcome = await harness.lifecycle.save(
          new ConnectionSaveRequest('profile', endpointProfile(), password, true), harness).then(
          (): string => '',
          (error: Object): string => (error as Error).message);
        expect(outcome).assertEqual('Wait for the pending session command before saving endpoint changes.');
        expect(harness.passwordReadCount).assertEqual(0);
        expect(harness.passwordCount).assertEqual(0);
        expect(harness.saved).assertNull();
        expect(harness.closeCount).assertEqual(0);
        expect(harness.lifecycle.isProfileSavePending('profile')).assertFalse();
      }
    });

    it('ignoresAReplyFromThePreviousSessionEvenWhenItsIdIsReused', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = harness.save().then(
        (): string => 'saved',
        (error: Object): string => 'rejected');
      await flush();
      const resolving = harness.context.resolve(true);
      await flush();

      harness.workspace.markProfileDisconnected('profile');
      harness.workspace.setSessionState('query', WorkspaceSessionState.Ready,
        'editor:profile:query', true, false, true);
      harness.transaction.resolve(resolvedStatus());
      await resolving;
      await flush();
      const transactionStillOpen = harness.workspace.runtime('query').inTransaction;
      const resolutionError = harness.state.error;
      harness.context.cancel();

      expect(await saving).assertEqual('rejected');
      expect(transactionStillOpen).assertTrue();
      expect(resolutionError.length > 0).assertTrue();
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
    });

    it('cancelsTheHeldSaveWithoutTouchingTheSessionCredentialsOrConfig', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = saveResult(harness);
      await flush();
      harness.context.cancel();

      expect((await saving).includes('cancelled')).assertTrue();
      expect(harness.workspace.runtime('query').inTransaction).assertTrue();
      expect(harness.workspace.runtime('query').sessionState).assertEqual(WorkspaceSessionState.Ready);
      expect(harness.commands.length).assertEqual(0);
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
      expect(harness.saved).assertNull();
      expect(harness.reconnectCount).assertEqual(0);
      expect(harness.lifecycle.isProfileSavePending('profile')).assertFalse();
      expect(harness.state.action).assertEqual(ProfileContextAction.None);
    });

    it('clearsAbortedPostgresTransactionStateWhenCommitRejectsWith25P02', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = saveResult(harness);
      await flush();
      harness.transactionResults.push(Promise.reject(
        ArkDbError.server('PostgreSQL cannot commit a failed transaction; transaction was rolled back.',
          '25P02', '25P02')));
      await harness.context.resolve(true);

      expect(harness.workspace.runtime('query').inTransaction).assertFalse();
      expect(harness.workspace.runtime('query').commandPending).assertFalse();
      expect(harness.state.transactionCount).assertEqual(0);
      expect(harness.state.error).assertContain('rolled back');
      expect(harness.saved).assertNull();
      harness.context.cancel();
      expect((await saving).includes('cancelled')).assertTrue();

      expect(await saveResult(harness)).assertEqual('');
      expect(harness.saved !== null).assertTrue();
    });

    it('checksAllTabsForExecutionBeforePendingCommandsAndTransactions', 0, async () => {
      const executionStates: WorkspaceExecutionState[] = [
        WorkspaceExecutionState.Planning, WorkspaceExecutionState.Running, WorkspaceExecutionState.CancelRequested
      ];
      for (const state of executionStates) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('first');
        harness.addTransaction('second');
        harness.workspace.setCommandPending('first', true);
        harness.workspace.setExecutionState('second', state);

        expect(await saveResult(harness)).assertEqual('Stop the running statement before saving endpoint changes.');
        expect(harness.state.action).assertEqual(ProfileContextAction.None);
        expect(harness.commands.length).assertEqual(0);
        expect(harness.closeCount).assertEqual(0);
        expect(harness.passwordCount).assertEqual(0);
        expect(harness.lifecycle.isProfileSavePending('profile')).assertFalse();
      }
    });

    it('waitsForPendingCommandsBeforeOfferingTransactionResolution', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      harness.workspace.setCommandPending('query', true);

      expect(await saveResult(harness)).assertEqual(
        'Wait for the pending session command before saving endpoint changes.');
      expect(harness.state.action).assertEqual(ProfileContextAction.None);
      expect(harness.workspace.runtime('query').commandPending).assertTrue();
      expect(harness.commands.length).assertEqual(0);
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
      expect(harness.saved).assertNull();
    });

    it('treatsForceDisconnectAsAPendingCommandWithoutHidingActiveExecution', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      harness.forceDisconnectPending = true;
      expect(await saveResult(harness)).assertEqual(
        'Wait for the pending session command before saving endpoint changes.');

      harness.workspace.setExecutionState('query', WorkspaceExecutionState.Running);
      expect(await saveResult(harness)).assertEqual('Stop the running statement before saving endpoint changes.');
      expect(harness.commands.length).assertEqual(0);
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
    });

    it('doesNotDispatchTransactionCommandsIfWorkStartedWhileTheChoiceWasOpen', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = saveResult(harness);
      await flush();
      harness.workspace.setExecutionState('query', WorkspaceExecutionState.Running);
      await harness.context.resolve(false);

      expect(harness.state.error).assertEqual('Stop the running statement before continuing.');
      expect(harness.state.pending).assertFalse();
      expect(harness.commands.length).assertEqual(0);
      expect(harness.closeCount).assertEqual(0);
      harness.context.cancel();
      expect((await saving).includes('cancelled')).assertTrue();
    });

    it('doesNotCancelOrRepeatATransactionCommandAlreadyInFlight', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = harness.save();
      await flush();
      const resolving = harness.context.resolve(true);
      await flush();
      harness.context.cancel();
      await harness.context.resolve(false);

      expect(harness.state.pending).assertTrue();
      expect(harness.commands.join(',')).assertEqual('commit:editor:profile:query');
      expect(harness.passwordCount).assertEqual(0);
      harness.transaction.resolve(resolvedStatus());
      await resolving;
      await saving;
      expect(harness.reconnectCount).assertEqual(1);
    });

    it('keepsFailedResolutionVisibleAndRetriesOnlyRemainingTransactions', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('first');
      harness.addTransaction('second');
      harness.addTransaction('third');
      const failedCommand = new Deferred<DatabaseSessionStatus>();
      harness.transactionResults.push(Promise.resolve(resolvedStatus()), failedCommand.promise);
      const saving = harness.save();
      await flush();
      const resolving = harness.context.resolve(true);
      await flush();
      failedCommand.reject(new Error('untrusted database details'));
      await resolving;

      expect(harness.workspace.runtime('first').inTransaction).assertFalse();
      expect(harness.workspace.runtime('second').inTransaction).assertTrue();
      expect(harness.workspace.runtime('third').inTransaction).assertTrue();
      expect(harness.workspace.runtime('second').commandPending).assertFalse();
      expect(harness.state.pending).assertFalse();
      expect(harness.state.error).assertEqual(
        'The transaction could not be resolved. Retry or cancel the connection change.');
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
      harness.transactionResults.push(Promise.resolve(resolvedStatus()), Promise.resolve(resolvedStatus()));
      await harness.context.resolve(false);
      await saving;

      expect(harness.commands.join(',')).assertEqual(
        'commit:editor:profile:first,commit:editor:profile:second,' +
        'rollback:editor:profile:second,rollback:editor:profile:third');
      expect(harness.closeCount).assertEqual(1);
      expect(harness.reconnectCount).assertEqual(1);
    });

    it('doesNotTreatAnOpenTransactionReplyAsAuthorization', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('query');
      const saving = saveResult(harness);
      await flush();
      const status = resolvedStatus();
      status.inTransaction = true;
      harness.transaction.resolve(status);
      await harness.context.resolve(false);

      expect(harness.state.error.length > 0).assertTrue();
      expect(harness.workspace.runtime('query').inTransaction).assertTrue();
      expect(harness.closeCount).assertEqual(0);
      expect(harness.passwordCount).assertEqual(0);
      harness.context.cancel();
      expect((await saving).includes('cancelled')).assertTrue();
    });

    it('invalidatesOldWorkerRepliesWithoutContinuingOrChangingANewRequest', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('first');
      harness.addTransaction('second');
      const saving = saveResult(harness);
      await flush();
      const resolving = harness.context.resolve(true);
      await flush();
      harness.workspace.markAllDisconnected();
      harness.context.invalidate();
      expect((await saving).includes('interrupted')).assertTrue();

      harness.workspace.setSessionState('first', WorkspaceSessionState.Ready,
        'editor:profile:first', true, false, true);
      harness.workspace.setSessionState('second', WorkspaceSessionState.Ready,
        'editor:profile:second', true, false, true);
      const nextSave = saveResult(harness);
      await flush();
      harness.transaction.resolve(resolvedStatus());
      await resolving;

      expect(harness.commands.join(',')).assertEqual('commit:editor:profile:first');
      expect(harness.workspace.runtime('first').inTransaction).assertTrue();
      expect(harness.workspace.runtime('second').inTransaction).assertTrue();
      expect(harness.state.action).assertEqual(ProfileContextAction.SaveEndpoint);
      expect(harness.state.error).assertEqual('');
      expect(harness.state.pending).assertFalse();
      expect(harness.closeCount).assertEqual(0);
      harness.context.cancel();
      expect((await nextSave).includes('cancelled')).assertTrue();
    });

    it('doesNotApplyRepliesToAReboundTabOrRunTheNextTransaction', 0, async () => {
      const harness = new ProfileContextHarness();
      harness.addTransaction('first');
      harness.addTransaction('second');
      const saving = saveResult(harness);
      await flush();
      const resolving = harness.context.resolve(true);
      await flush();
      harness.workspace.updateBinding('first', 'another-profile', '');
      harness.workspace.setSessionState('first', WorkspaceSessionState.Ready,
        'editor:another-profile:first', true, false, true);
      harness.workspace.setCommandPending('first', true);
      harness.transaction.resolve(resolvedStatus());
      await resolving;

      expect(harness.workspace.runtime('first').inTransaction).assertTrue();
      expect(harness.workspace.runtime('first').commandPending).assertTrue();
      expect(harness.commands.join(',')).assertEqual('commit:editor:profile:first');
      expect(harness.state.error.length > 0).assertTrue();
      expect(harness.passwordCount).assertEqual(0);
      harness.context.cancel();
      expect((await saving).includes('cancelled')).assertTrue();
    });

    it('rechecksWorkAndIdentityImmediatelyBeforeEndpointTeardown', 0, async () => {
      const changes: string[] = ['execution', 'command', 'transaction', 'forceDisconnect', 'identity'];
      for (const change of changes) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('query');
        const saving = saveResult(harness);
        await flush();
        let changed = false;
        harness.onStateChanged = (state: ProfileContextState): void => {
          if (state.action !== ProfileContextAction.None || changed) return;
          changed = true;
          if (change === 'execution') {
            harness.workspace.setExecutionState('query', WorkspaceExecutionState.Running);
          } else if (change === 'command') {
            harness.workspace.setCommandPending('query', true);
          } else if (change === 'transaction') {
            harness.workspace.setSessionState('query', WorkspaceSessionState.Ready,
              'editor:profile:query', true, false, true);
          } else if (change === 'forceDisconnect') {
            harness.forceDisconnectPending = true;
          } else {
            harness.exists = false;
          }
        };
        harness.transaction.resolve(resolvedStatus());
        await harness.context.resolve(false);

        expect((await saving).length > 0).assertTrue();
        expect(harness.closeCount).assertEqual(0);
        expect(harness.passwordCount).assertEqual(0);
        expect(harness.saved).assertNull();
        expect(harness.reconnectCount).assertEqual(0);
        expect(harness.lifecycle.isProfileTeardownPending('profile')).assertFalse();
        expect(harness.lifecycle.isProfileSavePending('profile')).assertFalse();
      }
    });

    it('usesTheSameTransactionDecisionForDisconnectAndDelete', 0, async () => {
      const actions: ProfileContextAction[] = [ProfileContextAction.Disconnect, ProfileContextAction.Delete];
      for (const action of actions) {
        const harness = new ProfileContextHarness();
        harness.addTransaction('query');
        let authorized = false;
        const requested = harness.context.request('profile', action, harness).then(
          (): void => { authorized = true; });
        await flush();
        expect(authorized).assertFalse();
        expect(harness.state.action).assertEqual(action);
        harness.transaction.resolve(resolvedStatus());
        await harness.context.resolve(true);
        await requested;
        expect(authorized).assertTrue();
        expect(harness.commands.join(',')).assertEqual('commit:editor:profile:query');
        expect(harness.workspace.runtime('query').inTransaction).assertFalse();
        expect(harness.passwordCount).assertEqual(0);
      }
    });
  });
}

function saveResult(harness: ProfileContextHarness): Promise<string> {
  return harness.save().then(
    (): string => '',
    (error: Object): string => (error as Error).message);
}

function endpointProfile(): ConnectionProfile {
  return {
    id: 'profile', name: 'Profile', host: 'new-host', port: 3306, user: 'synthetic',
    kind: DbKind.MySQL, ssl: SslMode.PREFERRED, lastUsed: '', glyph: '', driverId: 'mysql', schema: ''
  };
}

function resolvedStatus(): DatabaseSessionStatus {
  const status = new DatabaseSessionStatus();
  status.autocommit = false;
  status.inTransaction = false;
  return status;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index++) await Promise.resolve();
}
