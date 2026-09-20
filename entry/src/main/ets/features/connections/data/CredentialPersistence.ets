export enum CredentialIntent {
  Keep = 'keep',
  Replace = 'replace',
  Remove = 'remove'
}

export function credentialIntent(password: string | undefined): CredentialIntent {
  if (password === undefined) return CredentialIntent.Keep;
  return password.length === 0 ? CredentialIntent.Remove : CredentialIntent.Replace;
}

export function editedPassword(editing: boolean, initial: string, current: string): string | undefined {
  return editing && initial === current ? undefined : current;
}

export class CredentialSaveError extends Error {
  readonly credentialRecoveryFailed: boolean;
  readonly profileRecoveryFailed: boolean;

  constructor(credentialRecoveryFailed: boolean = false, profileRecoveryFailed: boolean = false) {
    super(credentialRecoveryFailed || profileRecoveryFailed ?
      'Connection save failed and previous settings or password could not be restored. ' +
      'Verify saved settings and password before connecting.' :
      'Connection could not be saved. Previous settings and password were preserved. Retry.');
    this.credentialRecoveryFailed = credentialRecoveryFailed;
    this.profileRecoveryFailed = profileRecoveryFailed;
  }
}

/** Null means absent; an unreadable asset must reject instead. */
export interface PasswordStorage {
  read(id: string): Promise<string | null>;
  add(id: string, password: string): Promise<void>;
  update(id: string, password: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export class PasswordPersistence {
  private storage: PasswordStorage;

  constructor(storage: PasswordStorage) {
    this.storage = storage;
  }

  async save(id: string, password: string): Promise<void> {
    let previous: string | null;
    try {
      previous = await this.storage.read(id);
    } catch (error) {
      throw new CredentialSaveError();
    }
    const next = password.length === 0 ? null : password;
    if (previous === next) return;
    try {
      await this.write(id, previous, next);
    } catch (error) {
      // IPC rejection does not establish whether the storage operation took effect.
      try {
        const current = await this.storage.read(id);
        await this.write(id, current, previous);
      } catch (recoveryError) {
        throw new CredentialSaveError(true);
      }
      throw new CredentialSaveError();
    }
  }

  private async write(id: string, current: string | null, next: string | null): Promise<void> {
    if (current === next) return;
    if (next === null) {
      await this.storage.remove(id);
    } else if (current === null) {
      await this.storage.add(id, next);
    } else {
      await this.storage.update(id, next);
    }
  }
}
