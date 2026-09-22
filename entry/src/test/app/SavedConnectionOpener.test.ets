import { describe, expect, it } from '@ohos/hypium';
import { applySavedConnectionFailure, openSavedConnection } from
  '../../main/ets/app/services/SavedConnectionOpener';
import { TreeNode, beginConnectionLoad, cancelConnectionLoad, flatten, isCurrentConnectionLoad } from
  '../../main/ets/features/object-browser/model/ObjectTree';
import { TestResult } from '../../main/ets/infrastructure/rpc/EngineRpcClient';

class DeferredPassword {
  readonly promise: Promise<string | null>;
  private resolvePromise: (value: string | null) => void = (value: string | null): void => {};
  private rejectPromise: (error: Object) => void = (error: Object): void => {};

  constructor() {
    this.promise = new Promise<string | null>(
      (resolve: (value: string | null) => void, reject: (error: Object) => void): void => {
        this.resolvePromise = resolve;
        this.rejectPromise = reject;
      });
  }

  resolve(value: string | null): void {
    this.resolvePromise(value);
  }

  reject(error: Object): void {
    this.rejectPromise(error);
  }
}

class FakeSavedConnection {
  readonly node: TreeNode = savedNode();
  forest: TreeNode[] = [this.node];
  readonly openedPasswords: string[] = [];
  readonly result: TestResult = new TestResult();
  openFailure: Error | null = null;
  failureUpdates: number = 0;

  constructor() {
    this.result.ok = true;
  }

  connect(readPassword: () => Promise<string | null>): Promise<TestResult> {
    const version = beginConnectionLoad(this.node);
    return openSavedConnection(readPassword,
      (): boolean => isCurrentConnectionLoad(this.forest, this.node, version),
      (password: string): Promise<TestResult> => {
        this.openedPasswords.push(password);
        return this.openFailure === null ? Promise.resolve(this.result) : Promise.reject(this.openFailure);
      }).catch((error: Error): TestResult => {
      if (applySavedConnectionFailure(this.forest, this.node, version, error)) this.failureUpdates++;
      throw error;
    });
  }
}

export default function savedConnectionOpenerTest(): void {
  describe('SavedConnectionOpener', () => {
    it('rejectsUnreadableCredentialsWithoutOpeningAndSettlesTheConnectionError', 0, async () => {
      const connection = new FakeSavedConnection();
      const readFailure = new Error('Stored credential could not be read.');
      const error = await failure(connection.connect(
        (): Promise<string | null> => Promise.reject(readFailure)));

      expect(connection.openedPasswords.length).assertEqual(0);
      expect(error === readFailure).assertTrue();
      expect(connection.failureUpdates).assertEqual(1);
      expect(connection.node.loading).assertFalse();
      expect(connection.node.connState).assertEqual('error');
      expect(connection.node.error).assertEqual('Stored credential could not be read.');
      const rows = flatten(connection.forest);
      expect(rows.length).assertEqual(2);
      expect(rows[0].loading).assertFalse();
      expect(rows[1].isError).assertTrue();
      expect(rows[1].message).assertEqual('Stored credential could not be read.');
    });

    it('settlesSynchronousCredentialReadThrowsWithoutOpening', 0, async () => {
      const connection = new FakeSavedConnection();
      const readFailure = new Error('Stored credential could not be read.');
      const error = await failure(connection.connect(
        (): Promise<string | null> => { throw readFailure; }));

      expect(connection.openedPasswords.length).assertEqual(0);
      expect(error === readFailure).assertTrue();
      expect(connection.failureUpdates).assertEqual(1);
      expect(connection.node.loading).assertFalse();
      expect(connection.node.connState).assertEqual('error');
      expect(connection.node.error).assertEqual('Stored credential could not be read.');
    });

    it('opensWithAnEmptyPasswordOnlyAfterAnAbsentOrEmptyCredentialRead', 0, async () => {
      const values: (string | null)[] = [null, ''];
      for (const value of values) {
        const connection = new FakeSavedConnection();
        const result = await connection.connect(
          (): Promise<string | null> => Promise.resolve(value));

        expect(result === connection.result).assertTrue();
        expect(connection.openedPasswords.length).assertEqual(1);
        expect(connection.openedPasswords[0].length).assertEqual(0);
        expect(connection.failureUpdates).assertEqual(0);
      }
    });

    it('waitsForTheCredentialAndPassesItsExactValueToTheConnection', 0, async () => {
      const connection = new FakeSavedConnection();
      const read = new DeferredPassword();
      const operation = connection.connect((): Promise<string | null> => read.promise);

      expect(connection.openedPasswords.length).assertEqual(0);
      expect(connection.node.loading).assertTrue();
      const password = '  synthetic-password  ';
      read.resolve(password);
      const result = await operation;

      expect(result === connection.result).assertTrue();
      expect(connection.openedPasswords.length).assertEqual(1);
      expect(connection.openedPasswords[0] === password).assertTrue();
      expect(connection.failureUpdates).assertEqual(0);
    });

    it('preservesConnectionRejectionWithoutRetryingWithAnotherPassword', 0, async () => {
      const connection = new FakeSavedConnection();
      const openFailure = new Error('Connection failed.');
      connection.openFailure = openFailure;
      const password = 'synthetic-password';
      const error = await failure(connection.connect(
        (): Promise<string | null> => Promise.resolve(password)));

      expect(error === openFailure).assertTrue();
      expect(connection.openedPasswords.length).assertEqual(1);
      expect(connection.openedPasswords[0] === password).assertTrue();
      expect(connection.failureUpdates).assertEqual(1);
      expect(connection.node.loading).assertFalse();
      expect(connection.node.error).assertEqual('Connection failed.');
    });

    it('ignoresLateReadRejectionAfterProfileReplacementOrRemoval', 0, async () => {
      for (const replace of [true, false]) {
        const connection = new FakeSavedConnection();
        const read = new DeferredPassword();
        const operation = failure(connection.connect((): Promise<string | null> => read.promise));
        const replacement = savedNode();
        beginConnectionLoad(replacement);
        replacement.error = 'New connection status';
        connection.forest = replace ? [replacement] : [];
        const readFailure = new Error('Stored credential could not be read.');
        read.reject(readFailure);
        const error = await operation;

        expect(error === readFailure).assertTrue();
        expect(connection.openedPasswords.length).assertEqual(0);
        expect(connection.failureUpdates).assertEqual(0);
        expect(connection.node.connState).assertEqual('connecting');
        expect(connection.node.error).assertEqual('');
        expect(replacement.loading).assertTrue();
        expect(replacement.connState).assertEqual('connecting');
        expect(replacement.error).assertEqual('New connection status');
        expect(connection.forest.length).assertEqual(replace ? 1 : 0);
      }
    });

    it('doesNotOpenAfterALateSuccessfulReadForAReplacedOrRemovedProfile', 0, async () => {
      for (const replace of [true, false]) {
        const connection = new FakeSavedConnection();
        const read = new DeferredPassword();
        const operation = failure(connection.connect((): Promise<string | null> => read.promise));
        const replacement = savedNode();
        connection.forest = replace ? [replacement] : [];
        read.resolve('synthetic-password');
        const error = await operation;

        expect(error.message).assertEqual('Connection request superseded.');
        expect(connection.openedPasswords.length).assertEqual(0);
        expect(connection.failureUpdates).assertEqual(0);
        expect(replacement.loading).assertFalse();
        expect(replacement.connState).assertEqual('disconnected');
        expect(replacement.error).assertEqual('');
      }
    });

    it('ignoresLateReadRejectionAfterTheLoadIsCancelledOrRestarted', 0, async () => {
      for (const restart of [true, false]) {
        const connection = new FakeSavedConnection();
        const read = new DeferredPassword();
        const operation = failure(connection.connect((): Promise<string | null> => read.promise));
        cancelConnectionLoad(connection.node);
        if (restart) beginConnectionLoad(connection.node);
        connection.node.error = 'Current connection status';
        read.reject(new Error('Stored credential could not be read.'));
        await operation;

        expect(connection.openedPasswords.length).assertEqual(0);
        expect(connection.failureUpdates).assertEqual(0);
        expect(connection.node.loading).assertEqual(restart);
        expect(connection.node.connState).assertEqual(restart ? 'connecting' : 'disconnected');
        expect(connection.node.error).assertEqual('Current connection status');
      }
    });

    it('doesNotOpenAfterALateSuccessfulReadForACancelledOrRestartedLoad', 0, async () => {
      for (const restart of [true, false]) {
        const connection = new FakeSavedConnection();
        const read = new DeferredPassword();
        const operation = failure(connection.connect((): Promise<string | null> => read.promise));
        cancelConnectionLoad(connection.node);
        if (restart) beginConnectionLoad(connection.node);
        read.resolve('synthetic-password');
        const error = await operation;

        expect(error.message).assertEqual('Connection request superseded.');
        expect(connection.openedPasswords.length).assertEqual(0);
        expect(connection.failureUpdates).assertEqual(0);
        expect(connection.node.loading).assertEqual(restart);
        expect(connection.node.connState).assertEqual(restart ? 'connecting' : 'disconnected');
        expect(connection.node.error).assertEqual('');
      }
    });
  });
}

function savedNode(): TreeNode {
  const node = new TreeNode();
  node.key = 'profile';
  node.connId = 'profile';
  node.expandable = true;
  node.expanded = true;
  return node;
}

async function failure(operation: Promise<TestResult>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected saved connection to reject.');
}
