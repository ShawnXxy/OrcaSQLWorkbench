import { describe, expect, it } from '@ohos/hypium';
import { CredentialIntent, credentialIntent, CredentialSaveError, editedPassword,
  PasswordPersistence, PasswordStorage } from '../../main/ets/features/connections/data/CredentialPersistence';

class FakePasswordStorage implements PasswordStorage {
  value: string | null = 'synthetic-old';
  readonly operations: string[] = [];
  failOperation: string = '';
  failAfterMutation: boolean = false;
  failRecovery: boolean = false;
  failRead: boolean = false;
  failRecoveryRead: boolean = false;
  private failed: boolean = false;

  read(id: string): Promise<string | null> {
    this.operations.push('read');
    if (this.failRead || this.failed && this.failRecoveryRead) {
      return Promise.reject(new Error('synthetic-secret-in-backend-error'));
    }
    return Promise.resolve(this.value);
  }

  add(id: string, password: string): Promise<void> {
    return this.mutate('add', password);
  }

  update(id: string, password: string): Promise<void> {
    return this.mutate('update', password);
  }

  remove(id: string): Promise<void> {
    return this.mutate('remove', null);
  }

  private mutate(operation: string, value: string | null): Promise<void> {
    this.operations.push(operation);
    const fail = (!this.failed && this.failOperation === operation) || (this.failed && this.failRecovery);
    if (!fail || this.failAfterMutation && !this.failed) this.value = value;
    if (fail) {
      this.failed = true;
      return Promise.reject(new Error('synthetic-secret-in-backend-error'));
    }
    return Promise.resolve();
  }
}

export default function credentialPersistenceTest(): void {
  describe('CredentialPersistence', () => {
    it('distinguishesKeepReplaceAndIntentionalRemovalWithoutAddingSecretsToConfig', 0, () => {
      expect(credentialIntent(undefined)).assertEqual(CredentialIntent.Keep);
      expect(credentialIntent('')).assertEqual(CredentialIntent.Remove);
      expect(credentialIntent('synthetic-new')).assertEqual(CredentialIntent.Replace);
      expect(editedPassword(true, 'synthetic-old', 'synthetic-old') === undefined).assertTrue();
      expect(editedPassword(true, 'synthetic-old', '')).assertEqual('');
      expect(editedPassword(true, 'synthetic-old', 'synthetic-new')).assertEqual('synthetic-new');
      expect(editedPassword(false, '', '')).assertEqual('');
    });

    it('updatesExistingCredentialsWithoutRemovingTheAlias', 0, async () => {
      const storage = new FakePasswordStorage();
      await new PasswordPersistence(storage).save('profile', 'synthetic-new');
      expect(storage.value).assertEqual('synthetic-new');
      expect(storage.operations.join(',')).assertEqual('read,update');
    });

    it('addsAbsentCredentialsAndRemovesOnlyAnExplicitEmptyPassword', 0, async () => {
      const storage = new FakePasswordStorage();
      storage.value = null;
      const persistence = new PasswordPersistence(storage);
      await persistence.save('profile', 'synthetic-new');
      await persistence.save('profile', '');
      await persistence.save('profile', '');
      expect(storage.value === null).assertTrue();
      expect(storage.operations.join(',')).assertEqual('read,add,read,remove,read');
    });

    it('doesNotRewriteAnUnchangedCredential', 0, async () => {
      const storage = new FakePasswordStorage();
      await new PasswordPersistence(storage).save('profile', 'synthetic-old');
      expect(storage.operations.join(',')).assertEqual('read');
    });

    it('neverTreatsAReadFailureAsAbsenceOrPermissionToMutate', 0, async () => {
      const replacements: string[] = ['', 'synthetic-new'];
      for (const password of replacements) {
        const storage = new FakePasswordStorage();
        storage.failRead = true;
        const error = await failure(new PasswordPersistence(storage).save('profile', password));
        expect(error.credentialRecoveryFailed).assertFalse();
        expect(storage.value).assertEqual('synthetic-old');
        expect(storage.operations.join(',')).assertEqual('read');
      }
    });

    it('preservesPreviousStateOnAddUpdateAndRemoveRejectionBeforeMutation', 0, async () => {
      await rejectedMutation('add', false);
      await rejectedMutation('update', false);
      await rejectedMutation('remove', false);
    });

    it('restoresPreviousStateOnAddUpdateAndRemoveRejectionAfterMutation', 0, async () => {
      await rejectedMutation('add', true);
      await rejectedMutation('update', true);
      await rejectedMutation('remove', true);
    });

    it('reportsFailedCompensationWithoutExposingBackendErrorsOrSecretValues', 0, async () => {
      const operations: string[] = ['add', 'update', 'remove'];
      for (const operation of operations) {
        const storage = new FakePasswordStorage();
        if (operation === 'add') storage.value = null;
        storage.failOperation = operation;
        storage.failAfterMutation = true;
        storage.failRecovery = true;
        const error = await failure(new PasswordPersistence(storage).save('profile',
          operation === 'remove' ? '' : 'synthetic-new'));
        expect(error.credentialRecoveryFailed).assertTrue();
        expect(error.message.indexOf('could not be restored') >= 0).assertTrue();
        expect(error.message.indexOf('synthetic')).assertEqual(-1);
        expect(JSON.stringify(storage.operations).indexOf('synthetic')).assertEqual(-1);
      }
    });

    it('reportsUnknownStateWhenReadingAfterRejectedMutationAlsoFails', 0, async () => {
      const storage = new FakePasswordStorage();
      storage.failOperation = 'update';
      storage.failAfterMutation = true;
      storage.failRecoveryRead = true;
      const error = await failure(new PasswordPersistence(storage).save('profile', 'synthetic-new'));
      expect(error.credentialRecoveryFailed).assertTrue();
      expect(storage.operations.join(',')).assertEqual('read,update,read');
      expect(error.message.indexOf('synthetic')).assertEqual(-1);
    });
  });
}

async function rejectedMutation(operation: string, afterMutation: boolean): Promise<void> {
  const storage = new FakePasswordStorage();
  const previous = operation === 'add' ? null : 'synthetic-old';
  storage.value = previous;
  storage.failOperation = operation;
  storage.failAfterMutation = afterMutation;
  const error = await failure(new PasswordPersistence(storage).save('profile',
    operation === 'remove' ? '' : 'synthetic-new'));
  expect(storage.value === previous).assertTrue();
  expect(error.credentialRecoveryFailed).assertFalse();
  expect(error.message.indexOf('synthetic')).assertEqual(-1);
  expect(storage.operations.indexOf(operation) >= 0).assertTrue();
}

async function failure(action: Promise<void>): Promise<CredentialSaveError> {
  try {
    await action;
  } catch (error) {
    expect(error instanceof CredentialSaveError).assertTrue();
    return error as CredentialSaveError;
  }
  throw new Error('Expected credential save to reject.');
}
