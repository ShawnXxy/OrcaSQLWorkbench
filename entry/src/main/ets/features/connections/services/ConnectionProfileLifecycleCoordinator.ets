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

export interface ConnectionProfileLifecyclePort {
  authorizeEndpointChange(profileId: string): Promise<void>;
  beginProfileTeardown(profileId: string): void;
  closeProfile(profileId: string): Promise<void>;
  projectProfileDisconnected(profileId: string, outcome: ProfileTeardownOutcome): void;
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
  private saveTail: Promise<void> = Promise.resolve();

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

  async teardownProfile(profileId: string, port: ConnectionProfileLifecyclePort): Promise<void> {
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
        port.projectProfileDisconnected(profileId, ProfileTeardownOutcome.CloseFailed);
      } finally {
        this.profileTeardownIds.delete(profileId);
      }
      throw error as Error;
    }
    try {
      port.projectProfileDisconnected(profileId, ProfileTeardownOutcome.Closed);
    } finally {
      this.profileTeardownIds.delete(profileId);
    }
  }

  save(request: ConnectionSaveRequest, port: ConnectionProfileLifecyclePort): Promise<void> {
    const previousProfileId = request.previousProfileId;
    const profileId = request.profile.id;
    if (this.profileSavePendingProfileIds.has(profileId) ||
      this.profileTeardownIds.has(profileId) ||
      (previousProfileId.length > 0 && this.profileSavePendingProfileIds.has(previousProfileId)) ||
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
