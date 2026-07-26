import { describe, expect, it } from '@ohos/hypium';
import { ConnectionState } from '../main/ets/core/model/ServerInfo';
import { OrcaSqlError, OrcaSqlErrorKind } from '../main/ets/core/model/OrcaSqlError';
import { MAX_QUERY_DRAIN_TIME_MS, MAX_STATEMENT_TIMEOUT_MS, QueryOptions } from
  '../main/ets/core/model/QueryStream';
import { connectionStateAfterQueryFailure, remainingSynchronizationTimeMs,
  synchronizationRefreshFailure } from
  '../main/ets/mysql/MySqlConnection';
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
      const excessiveDrain = new QueryOptions();
      excessiveDrain.maxDrainTimeMs = MAX_QUERY_DRAIN_TIME_MS + 1;
      expectValidation(excessiveDrain);
    });

    it('snapshotsValidatedOptionsBeforeAsyncExecution', 0, () => {
      const options = new QueryOptions();
      options.statementTimeoutMs = 15000;
      options.maxRows = 5000;
      options.maxResultBytes = 1024;
      options.maxDrainTimeMs = 7000;
      const snapshot = options.clone();

      options.maxRows = -1;
      options.maxResultBytes = 0;
      options.maxDrainTimeMs = 0;

      validateQueryOptions(snapshot);
      expect(snapshot.statementTimeoutMs).assertEqual(15000);
      expect(snapshot.maxRows).assertEqual(5000);
      expect(snapshot.maxResultBytes).assertEqual(1024);
      expect(snapshot.maxDrainTimeMs).assertEqual(7000);
    });

    it('usesOnlyTheRemainingSynchronizationBudgetForStatusRefresh', 0, () => {
      expect(remainingSynchronizationTimeMs(5100, 5000)).assertEqual(100);
      expect(remainingSynchronizationTimeMs(5000, 5000)).assertEqual(0);
      expect(remainingSynchronizationTimeMs(-1, 5000)).assertEqual(0);
    });

    it('poisonsTheConnectionWhenSynchronizationStatusRefreshFails', 0, () => {
      const failure = synchronizationRefreshFailure(
        OrcaSqlError.server('PING rejected', 1047, '08S01'));

      expect(failure.kind).assertEqual(OrcaSqlErrorKind.Protocol);
      expect(connectionStateAfterQueryFailure(failure.kind)).assertEqual(ConnectionState.Error);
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