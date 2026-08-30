import { describe, expect, it } from '@ohos/hypium';
import { Logger } from '../../../main/ets/core/diagnostics/Logger';
import { OrcaSqlError, OrcaSqlErrorKind } from '../../../main/ets/core/model/OrcaSqlError';
import { authPluginLogValue, queryFailureDiagnostic } from
  '../../../main/ets/mysql/MySqlConnection';

export default function connectionDiagnosticsTest(): void {
  describe('connection diagnostics', () => {
    it('logsOnlyKnownAuthenticationPluginNames', 0, () => {
      expect(authPluginLogValue('mysql_native_password'))
        .assertEqual('mysql_native_password');
      expect(authPluginLogValue('caching_sha2_password'))
        .assertEqual('caching_sha2_password');

      const canary = 'canary-private-plugin';
      const masked = authPluginLogValue(canary);
      expect(masked.startsWith('#')).assertTrue();
      expect(masked.includes(canary)).assertFalse();
    });

    it('formatsServerQueryFailuresWithoutMessageOrSqlText', 0, () => {
      const messageCanary = 'server-message-canary';
      const sqlCanary = 'SELECT private_query_canary';
      const error = OrcaSqlError.server(
        messageCanary + ' sql=' + sqlCanary, 1064, '42000');
      const diagnostic = queryFailureDiagnostic(error, 25);

      expect(diagnostic.includes(
        'kind=Server code=1064 sqlState=42000 dur=25ms')).assertTrue();
      expect(diagnostic.includes('error=' + Logger.errorToken(error))).assertTrue();
      expect(diagnostic.includes(messageCanary)).assertFalse();
      expect(diagnostic.includes(sqlCanary)).assertFalse();
    });

    it('omitsUnavailableQueryMetadataAndBoundsDuration', 0, () => {
      const canary = 'network-message-canary';
      const error = new OrcaSqlError(OrcaSqlErrorKind.Network, canary);
      const diagnostic = queryFailureDiagnostic(error, -17.5);

      expect(diagnostic.includes('kind=Network dur=0ms')).assertTrue();
      expect(diagnostic.includes(' code=')).assertFalse();
      expect(diagnostic.includes(' sqlState=')).assertFalse();
      expect(diagnostic.includes(canary)).assertFalse();
      expect(queryFailureDiagnostic(error, 25.9).includes('dur=25ms')).assertTrue();
      expect(queryFailureDiagnostic(error, Number.POSITIVE_INFINITY)
        .includes('dur=0ms')).assertTrue();
    });

    it('omitsSqlStateValuesOutsideTheSafeProtocolAlphabet', 0, () => {
      const controlCharacterState = OrcaSqlError.server(
        'server-message-canary', 1064, '42\n00');
      const lowercaseState = OrcaSqlError.server(
        'server-message-canary', 1064, '42a00');

      expect(queryFailureDiagnostic(controlCharacterState, 1)
        .includes(' sqlState=')).assertFalse();
      expect(queryFailureDiagnostic(controlCharacterState, 1)
        .includes('\n')).assertFalse();
      expect(queryFailureDiagnostic(lowercaseState, 1)
        .includes(' sqlState=')).assertFalse();
    });
  });
}
