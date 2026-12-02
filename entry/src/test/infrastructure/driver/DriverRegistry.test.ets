import { describe, expect, it } from '@ohos/hypium';
import { ArkDbError, ArkDbErrorKind, ConnectionConfig, ConnectionState, DatabaseContext,
  ServerFamily, SslMode } from '@arkdb/mysql';
import { driverFactoryById, driverUsesConnectionBoundCancel } from
  '../../../main/ets/infrastructure/driver/DriverRegistry';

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

    it('createsRealPostgresHarConnectionsAndTranslatesPackageLocalContracts', 0, async () => {
      const factory = driverFactoryById('postgresql');
      expect(factory.driverId).assertEqual('postgresql');
      expect(driverUsesConnectionBoundCancel('postgresql')).assertTrue();
      expect(driverUsesConnectionBoundCancel('mysql')).assertFalse();
      expect(factory.capabilities.supportsTransactions).assertTrue();
      expect(factory.capabilities.supportsCatalogs).assertTrue();
      expect(factory.capabilities.supportsSchemas).assertTrue();
      expect(factory.capabilities.supportsStreamingResults).assertTrue();
      expect(factory.capabilities.supportsMultipleResults).assertTrue();
      expect(factory.capabilities.supportsGracefulCancel).assertTrue();
      expect(factory.capabilities.supportsMetadata).assertTrue();
      expect(factory.capabilities.supportsServerMetrics).assertFalse();

      const options = connectionOptions();
      options.port = 5432;
      options.ssl.mode = SslMode.VERIFY_IDENTITY;
      const connection = factory.createConnection(options, '');
      try {
        expect(connection.state).assertEqual(ConnectionState.Idle);
        expect(connection.serverInfo.productName).assertEqual('PostgreSQL');
        expect(connection.serverInfo.family).assertEqual(ServerFamily.PostgreSQL);
        expect(connection.features?.streaming !== undefined).assertTrue();
        expect(connection.features?.cancellation !== undefined).assertTrue();
        expect(connection.features?.cancellation?.isInterruptionError(
          ArkDbError.server('canceling statement due to user request', '57014', '57014'))).assertTrue();
        expect(connection.features?.cancellation?.isInterruptionError(
          ArkDbError.server('syntax error', '42601', '42601'))).assertFalse();
        expect(connection.features?.cancellation?.isInterruptionError(
          ArkDbError.network('network error'))).assertFalse();

        const metadata = factory.createMetadataProvider(connection);
        expect(metadata !== null).assertTrue();

        let queryErrorTranslated = false;
        try {
          await connection.query('SELECT 1');
        } catch (error) {
          queryErrorTranslated = error instanceof ArkDbError;
        }
        expect(queryErrorTranslated).assertTrue();

        let metadataErrorTranslated = false;
        try {
          await metadata.listSchemas('');
        } catch (error) {
          metadataErrorTranslated = error instanceof ArkDbError;
        }
        expect(metadataErrorTranslated).assertTrue();

        let contextErrorTranslated = false;
        try {
          const ctx = new DatabaseContext();
          ctx.schema = 'public';
          await connection.changeContext(ctx);
        } catch (error) {
          contextErrorTranslated = error instanceof ArkDbError;
        }
        expect(contextErrorTranslated).assertTrue();

        let autocommitUnsupported = false;
        try {
          await connection.setAutocommit(false);
        } catch (error) {
          autocommitUnsupported = error instanceof ArkDbError &&
            error.kind === ArkDbErrorKind.Unsupported;
        }
        expect(autocommitUnsupported).assertTrue();

        let metricsUnsupported = false;
        try {
          factory.createServerMetricsProvider(connection);
        } catch (error) {
          metricsUnsupported = error instanceof ArkDbError &&
            error.kind === ArkDbErrorKind.Unsupported;
        }
        expect(metricsUnsupported).assertTrue();
      } finally {
        await connection.close();
      }
      expect(connection.state).assertEqual(ConnectionState.Closed);
    });

    it('rejectsPreferredSslModeForPostgresWithoutSilentDowngrade', 0, () => {
      const factory = driverFactoryById('postgresql');
      const options = connectionOptions();
      options.port = 5432;
      options.ssl.mode = SslMode.PREFERRED;
      let rejected = false;
      try {
        factory.createConnection(options, '');
      } catch (error) {
        rejected = error instanceof ArkDbError && error.kind === ArkDbErrorKind.Validation;
      }
      expect(rejected).assertTrue();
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
