import { describe, expect, it } from '@ohos/hypium';
import { ConnectionState } from '../main/ets/core/model/ServerInfo';
import { OrcaSqlError, OrcaSqlErrorKind } from '../main/ets/core/model/OrcaSqlError';
import { MAX_STATEMENT_TIMEOUT_MS, QueryOptions } from '../main/ets/core/model/QueryStream';
import { connectionStateAfterQueryFailure } from '../main/ets/mysql/MySqlConnection';
import { validateQueryOptions } from '../main/ets/mysql/command/Query';

export default function connectionStateTest() {
  describe('query connection state', () => {
    it('keepsOnlyConsumedServerErrorsReadyAfterACommandWrite', 0, () => {
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Server))
        .assertEqual(ConnectionState.Ready);
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Validation))
        .assertEqual(ConnectionState.Error);
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Network))
        .assertEqual(ConnectionState.Error);
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Protocol))
        .assertEqual(ConnectionState.Error);
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Cancelled))
        .assertEqual(ConnectionState.Error);
      expect(connectionStateAfterQueryFailure(OrcaSqlErrorKind.Timeout))
        .assertEqual(ConnectionState.Error);
    });

    it('rejectsInvalidOptionsDuringPreflight', 0, () => {
      const options = new QueryOptions();
      options.maxRows = -1;
      let caught: OrcaSqlError | null = null;
      try {
        validateQueryOptions(options);
      } catch (error) {
        caught = error as OrcaSqlError;
      }
      expect(caught !== null).assertTrue();
      expect(caught!.kind).assertEqual(OrcaSqlErrorKind.Validation);
    });

    it('rejectsTimeoutsOutsideTheWorkerContract', 0, () => {
      const negative = new QueryOptions();
      negative.statementTimeoutMs = -1;
      expectValidation(negative);
      const excessive = new QueryOptions();
      excessive.statementTimeoutMs = MAX_STATEMENT_TIMEOUT_MS + 1;
      expectValidation(excessive);
    });

    it('snapshotsValidatedOptionsBeforeAsyncExecution', 0, () => {
      const options = new QueryOptions();
      options.statementTimeoutMs = 15000;
      options.maxRows = 5000;
      options.maxResultBytes = 1024;
      const snapshot = options.clone();

      options.maxRows = -1;
      options.maxResultBytes = 0;

      validateQueryOptions(snapshot);
      expect(snapshot.statementTimeoutMs).assertEqual(15000);
      expect(snapshot.maxRows).assertEqual(5000);
      expect(snapshot.maxResultBytes).assertEqual(1024);
    });
  });
}

function expectValidation(options: QueryOptions): void {
  let rejected = false;
  try {
    validateQueryOptions(options);
  } catch (error) {
    rejected = (error as OrcaSqlError).kind === OrcaSqlErrorKind.Validation;
  }
  expect(rejected).assertTrue();
}