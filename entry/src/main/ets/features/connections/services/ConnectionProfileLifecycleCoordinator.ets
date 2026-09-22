import { ConnectionProfile } from '../model/ConnectionProfile';
import { CredentialIntent, credentialIntent, CredentialSaveError } from '../data/CredentialPersistence';

export enum ProfileTeardownOutcome {
  Closed = 'closed',
  CloseFailed = 'close-failed'
}

export class ProfileLifecycleError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class ProfileDeletionError extends ProfileLifecycleError {
  constructor(credentialRemoved: boolean) {
    super(credentialRemoved ?
      'The saved password was removed, but connection deletion could not be completed. Retry Delete.' :
      'Saved password removal could not be confirmed. Retry Delete.');
  }
}

export class ConnectionProfileDeletionState {
  readonly pendingProfileIds: string[];
  readonly errors: Map<string, string>;

  constructor(pendingProfileIds: string[] = [], errors: Map<string, string> = new Map<string, string>()) {
    this.pendingProfileIds = pendingProfileIds;
    this.errors = errors;
  }

  isPending(profileId: string): boolean {
    return this.pendingProfileIds.indexOf(profileId) >= 0;
  }

  needsRetry(profileId: string): boolean {
    return this.errors.has(profileId);
  }

  message(profileId: string): string {
    const message = this.errors.get(profileId);
    return message === undefined ? '' : message;
  }
}

export interface ConnectionProfileTeardownPort {
  beginProfileTeardown(profileId: string): void;
  closeProfile(profileId: string): Promise<void>;
  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void;
}

export interface ConnectionProfileDeletionPort extends ConnectionProfileTeardownPort {
  authorizeDeletion(profileId: string): Promise<void>;
  isCurrentProfile(profile: ConnectionProfile): boolean;
  getProfiles(): ConnectionProfile[];
  persistProfiles(profiles: ConnectionProfile[]): Promise<void>;
  deletePassword(profileId: string): Promise<void>;
  projectProfileDeleted(profile: ConnectionProfile, profiles: ConnectionProfile[]): void;
}

export interface ConnectionProfileLifecyclePort extends ConnectionProfileTeardownPort {
  authorizeEndpointChange(profileId: string): Promise<void>;
  readPassword(profileId: string): Promise<string | null>;
  /** Restores on rejection, or reports failed restoration with CredentialSaveError. */
  savePassword(profileId: string, password: string): Promise<void>;
  persistProfile(profile: ConnectionProfile): Promise<void>;
  restoreProfiles(): Promise<void>;
  connectProfile(profile: ConnectionProfile): void;
}

export class ConnectionSaveRequest {
  previousProfileId: string;
  profile: ConnectionProfile;
  password: string | undefined;
  reconnect: boolean;

  constructor(previousProfileId: string, profile: ConnectionProfile, password: string | undefined,
    reconnect: boolean) {
    this.previousProfileId = previousProfileId;
    this.profile = profile;
    this.password = password;
    this.reconnect = reconnect;
  }
}

export class ConnectionProfileLifecycleCoordinator {
  private profileTeardownIds: Set<string> = new Set<string>();
  private endpointSavePendingProfileIds: Set<string> = new Set<string>();
  private profileSavePendingProfileIds: Set<string> = new Set<string>();
  private profileDeletePendingIds: Set<string> = new Set<string>();
  private profileDeleteErrors: Map<string, string> = new Map<string, string>();
  private onDeletionChanged: (state: ConnectionProfileDeletionState) => void;
  private saveTail: Promise<void> = Promise.resolve();

  constructor(onDeletionChanged: (state: ConnectionProfileDeletionState) => void =
    (state: ConnectionProfileDeletionState): void => {}) {
    this.onDeletionChanged = onDeletionChanged;
  }

  deletionState(): ConnectionProfileDeletionState {
    return new ConnectionProfileDeletionState(Array.from(this.profileDeletePendingIds),
      new Map<string, string>(this.profileDeleteErrors));
  }

  isProfileTeardownPending(profileId: string): boolean {
    return this.profileTeardownIds.has(profileId);
  }

  isEndpointSavePending(profileId: string): boolean {
    return this.endpointSavePendingProfileIds.has(profileId);
  }

  isProfileSavePending(profileId: string): boolean {
    return this.profileSavePendingProfileIds.has(profileId);
  }

  enqueueProfileStoreMutation(mutation: () => Promise<void>): Promise<void> {
    const queued = this.saveTail.then(mutation);
    this.saveTail = queued.then(
      (): void => {},
      (): void => {}
    );
    return queued;
  }

  async teardownProfile(profileId: string, port: ConnectionProfileTeardownPort,
    canProject: () => boolean = (): boolean => true): Promise<void> {
    if (this.profileTeardownIds.has(profileId)) {
      throw new Error('Profile teardown is already pending.');
    }
    this.profileTeardownIds.add(profileId);
    try {
      port.beginProfileTeardown(profileId);
    } catch (error) {
      this.profileTeardownIds.delete(profileId);
      throw error as Error;
    }
    try {
      await port.closeProfile(profileId);
    } catch (error) {
      try {
        if (canProject()) port.projectProfileDisconnected(profileId, ProfileTeardownOutcome.CloseFailed);
      } finally {
        this.profileTeardownIds.delete(profileId);
      }
      throw error as Error;
    }
    try {
      if (canProject()) port.projectProfileDisconnected(profileId, ProfileTeardownOutcome.Closed);
    } finally {
      this.profileTeardownIds.delete(profileId);
    }
  }

  deleteProfile(profile: ConnectionProfile, port: ConnectionProfileDeletionPort): Promise<void> {
    if (this.profileDeletePendingIds.has(profile.id) || this.profileSavePendingProfileIds.has(profile.id) ||
      this.profileTeardownIds.has(profile.id)) {
      return Promise.reject(new ProfileLifecycleError('Finish the pending connection change first.'));
    }
    if (!port.isCurrentProfile(profile)) {
      return Promise.reject(new ProfileLifecycleError('The connection context changed. Retry the connection change.'));
    }
    this.profileDeletePendingIds.add(profile.id);
    this.onDeletionChanged(this.deletionState());
    return this.enqueueProfileStoreMutation((): Promise<void> => this.deleteInternal(profile, port));
  }

  private async deleteInternal(profile: ConnectionProfile, port: ConnectionProfileDeletionPort): Promise<void> {
    let credentialRemoved = false;
    try {
      this.requireCurrentDeletion(profile, port);
      await port.authorizeDeletion(profile.id);
      this.requireCurrentDeletion(profile, port);
      await this.teardownProfile(profile.id, port, (): boolean => port.isCurrentProfile(profile));
      this.requireCurrentDeletion(profile, port);
      try {
        await port.deletePassword(profile.id);
        credentialRemoved = true;
      } catch (error) {
        throw new ProfileDeletionError(false);
      }
      this.requireCurrentDeletion(profile, port);
      const next = port.getProfiles().filter((candidate: ConnectionProfile): boolean => candidate.id !== profile.id);
      try {
        await port.persistProfiles(next);
      } catch (error) {
        throw new ProfileDeletionError(true);
      }
      this.requireCurrentDeletion(profile, port);
      port.projectProfileDeleted(profile, next);
      this.profileDeleteErrors.delete(profile.id);
    } catch (error) {
      if (port.getProfiles().indexOf(profile) < 0) {
        this.profileDeleteErrors.delete(profile.id);
        throw new ProfileLifecycleError('The connection context changed. Retry the connection change.');
      }
      if (error instanceof ProfileDeletionError) {
        this.profileDeleteErrors.set(profile.id, error.message);
      } else if (credentialRemoved) {
        this.profileDeleteErrors.set(profile.id, new ProfileDeletionError(true).message);
      }
      throw error instanceof ProfileLifecycleError ? error :
        new ProfileLifecycleError('The connection could not be closed. Retry Delete.');
    } finally {
      this.profileDeletePendingIds.delete(profile.id);
      this.onDeletionChanged(this.deletionState());
    }
  }

  private requireCurrentDeletion(profile: ConnectionProfile, port: ConnectionProfileDeletionPort): void {
    if (!port.isCurrentProfile(profile)) {
      throw new ProfileLifecycleError('The connection context changed. Retry the connection change.');
    }
  }

  save(request: ConnectionSaveRequest, port: ConnectionProfileLifecyclePort): Promise<void> {
    const previousProfileId = request.previousProfileId;
    const profileId = request.profile.id;
    if (this.profileDeleteErrors.has(profileId) || this.profileDeleteErrors.has(previousProfileId)) {
      return Promise.reject(new ProfileLifecycleError('Retry Delete before saving changes to this connection.'));
    }
    if (this.profileSavePendingProfileIds.has(profileId) ||
      this.profileDeletePendingIds.has(profileId) ||
      this.profileTeardownIds.has(profileId) ||
      (previousProfileId.length > 0 && this.profileSavePendingProfileIds.has(previousProfileId)) ||
      (previousProfileId.length > 0 && this.profileDeletePendingIds.has(previousProfileId)) ||
      (previousProfileId.length > 0 && this.profileTeardownIds.has(previousProfileId)) ||
      (previousProfileId.length > 0 && this.endpointSavePendingProfileIds.has(previousProfileId))) {
      return Promise.reject(new Error('Connection update is already pending.'));
    }
    this.profileSavePendingProfileIds.add(profileId);
    if (previousProfileId.length > 0) {
      this.profileSavePendingProfileIds.add(previousProfileId);
      this.endpointSavePendingProfileIds.add(previousProfileId);
    }
    return this.enqueueProfileStoreMutation(
      (): Promise<void> => this.saveInternal(request, port)
    );
  }

  private async saveInternal(request: ConnectionSaveRequest,
    port: ConnectionProfileLifecyclePort): Promise<void> {
    const previousProfileId = request.previousProfileId;
    let savePending = true;
    try {
      if (previousProfileId.length > 0) {
        await port.authorizeEndpointChange(previousProfileId);
        await this.teardownProfile(previousProfileId, port);
      }
      await this.persistWithCredential(request, port);
      if (request.reconnect) {
        this.clearSavePending(request);
        savePending = false;
        port.connectProfile(request.profile);
      }
    } finally {
      if (savePending) this.clearSavePending(request);
    }
  }

  private async persistWithCredential(request: ConnectionSaveRequest,
    port: ConnectionProfileLifecyclePort): Promise<void> {
    const changesCredential = credentialIntent(request.password) !== CredentialIntent.Keep;
    let previousPassword: string | null = null;
    if (changesCredential) {
      try {
        previousPassword = await port.readPassword(request.profile.id);
      } catch (error) {
        throw new CredentialSaveError();
      }
      await port.savePassword(request.profile.id, request.password!);
    }
    try {
      await port.persistProfile(request.profile);
    } catch (error) {
      let profileRecoveryFailed = false;
      let credentialRecoveryFailed = false;
      try {
        await port.restoreProfiles();
      } catch (recoveryError) {
        profileRecoveryFailed = true;
      }
      if (changesCredential) {
        try {
          await port.savePassword(request.profile.id, previousPassword === null ? '' : previousPassword);
        } catch (recoveryError) {
          credentialRecoveryFailed = true;
        }
      }
      throw new CredentialSaveError(credentialRecoveryFailed, profileRecoveryFailed);
    }
  }

  private clearSavePending(request: ConnectionSaveRequest): void {
    this.profileSavePendingProfileIds.delete(request.profile.id);
    if (request.previousProfileId.length > 0) {
      this.profileSavePendingProfileIds.delete(request.previousProfileId);
      this.endpointSavePendingProfileIds.delete(request.previousProfileId);
    }
  }
}
