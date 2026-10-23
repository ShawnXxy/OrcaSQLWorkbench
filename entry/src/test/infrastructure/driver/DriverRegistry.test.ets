import { describe, expect, it } from '@ohos/hypium';
import { ArkDbError, ArkDbErrorKind, ConnectionConfig, ConnectionState } from '@arkdb/mysql';
import { driverFactoryById } from '../../../main/ets/infrastructure/driver/DriverRegistry';

export default function driverRegistryTest(): void {
  describe('DriverRegistry', () => {
    it('createsRealHarConnectionsAndProvidersBeforeConnecting', 0, async () => {
      const options = connectionOptions();
      expect(options.validate().length).assertEqual(0);
      const factory = driverFactoryById('mysql');
      expect(factory.driverId).assertEqual('mysql');
      expect(factory.capabilities.supportsStreamingResults).assertTrue();
      const connection = factory.createConnection(options, '');
      try {
        expect(connection.state).assertEqual(ConnectionState.Idle);
        expect(factory.createMetadataProvider(connection) !== null).assertTrue();
        expect(factory.createServerMetricsProvider(connection) !== null).assertTrue();
      } finally {
        await connection.close();
      }
      expect(connection.state).assertEqual(ConnectionState.Closed);
    });

    it('usesTheHarErrorIdentityForExecutionControlWithoutCompatibilityAliases', 0, async () => {
      const factory = driverFactoryById('mysql');
      const control = factory.createConnection(connectionOptions(), '');
      try {
        const controller = factory.createExecutionController(control);
        expect(controller.isInterruptionError(
          ArkDbError.server('Synthetic interruption', 1317, '70100'))).assertTrue();
        expect(controller.isInterruptionError(
          ArkDbError.server('Synthetic syntax error', 1064, '42000'))).assertFalse();
        expect(controller.isInterruptionError(
          ArkDbError.network('Synthetic network error'))).assertFalse();
      } finally {
        await control.close();
      }
    });

    it('rejectsAnUnregisteredDriverWithoutFallingBackToMysql', 0, () => {
      let rejected = false;
      try {
        driverFactoryById('not-installed');
      } catch (error) {
        rejected = error instanceof ArkDbError && error.kind === ArkDbErrorKind.Validation;
      }
      expect(rejected).assertTrue();
    });
  });
}

function connectionOptions(): ConnectionConfig {
  const options = new ConnectionConfig();
  options.host = 'synthetic.invalid';
  options.user = 'synthetic';
  return options;
}
