import { describe, expect, it } from '@ohos/hypium';
import {
  ConnectionConfig,
  ConnectionConfigField,
  OrcaSqlErrorKind,
  SslMode
} from '../../../../Index';

export default function connectionConfigTest(): void {
  describe('ConnectionConfig', () => {
    it('reportsAllMissingIdentityFieldsInStableOrder', 0, () => {
      const config = new ConnectionConfig();

      const issues = config.validateIssues();

      expect(issues.length).assertEqual(3);
      expect(issues[0].field).assertEqual(ConnectionConfigField.Name);
      expect(issues[0].error.kind).assertEqual(OrcaSqlErrorKind.Validation);
      expect(issues[0].error.message).assertEqual('Connection name is required');
      expect(issues[0].invalidValue === undefined).assertTrue();
      expect(issues[1].field).assertEqual(ConnectionConfigField.Host);
      expect(issues[1].error.message).assertEqual('Host is required');
      expect(issues[2].field).assertEqual(ConnectionConfigField.User);
      expect(issues[2].error.message).assertEqual('Username is required');
    });

    it('rejectsInvalidPorts', 0, () => {
      const invalidPorts: number[] = [0, 65536, 3306.5, Number.NaN];

      for (const port of invalidPorts) {
        const config = validConfig();
        config.port = port;

        const issues = config.validateIssues();
        expect(issues.length).assertEqual(1);
        expect(issues[0].field).assertEqual(ConnectionConfigField.Port);
        expect(issues[0].error.message).assertEqual('Port must be between 1 and 65535');
      }
    });

    it('rejectsInvalidConnectTimeouts', 0, () => {
      const invalidTimeouts: number[] = [0, 1000.5, 9007199254740992, Number.NaN];

      for (const timeout of invalidTimeouts) {
        const config = validConfig();
        config.connectTimeoutMs = timeout;

        const issues = config.validateIssues();
        expect(issues.length).assertEqual(1);
        expect(issues[0].field).assertEqual(ConnectionConfigField.ConnectTimeoutMs);
        expect(issues[0].error.message).assertEqual('Connect timeout must be a positive integer');
      }
    });

    it('requiresClientCertificateAndKeyTogether', 0, () => {
      const certificateOnly = validConfig();
      certificateOnly.ssl.clientCertPath = '/data/client.pem';

      const keyOnly = validConfig();
      keyOnly.ssl.clientKeyPath = '/data/client-key.pem';

      expect(certificateOnly.validateIssues().length).assertEqual(1);
      expect(certificateOnly.validateIssues()[0].field)
        .assertEqual(ConnectionConfigField.ClientCredentials);
      expect(keyOnly.validateIssues().length).assertEqual(1);
      expect(keyOnly.validateIssues()[0].field)
        .assertEqual(ConnectionConfigField.ClientCredentials);
    });

    it('rejectsUnsupportedTlsVersions', 0, () => {
      const config = validConfig();
      config.ssl.tlsVersions = ['TLSv1.2', ' TLSv1.1 '];

      const issues = config.validateIssues();

      expect(issues.length).assertEqual(1);
      expect(issues[0].field).assertEqual(ConnectionConfigField.TlsVersions);
      expect(issues[0].error.message).assertEqual('Unsupported TLS version: TLSv1.1');
      expect(issues[0].invalidValue).assertEqual('TLSv1.1');
    });

    it('ignoresDormantTlsValuesWhenTlsIsDisabled', 0, () => {
      const config = validConfig();
      config.ssl.mode = SslMode.DISABLED;
      config.ssl.clientCertPath = '/data/client.pem';
      config.ssl.tlsVersions = ['TLSv1.1'];

      expect(config.validateIssues().length).assertEqual(0);
    });

    it('keepsValidateEquivalentToIssueErrors', 0, () => {
      const config = new ConnectionConfig();
      config.port = Number.NaN;
      config.connectTimeoutMs = 1000.5;
      config.ssl.clientKeyPath = '/data/client-key.pem';
      config.ssl.tlsVersions = ['TLSv1.1'];

      const issues = config.validateIssues();
      const errors = config.validate();

      expect(errors.length).assertEqual(issues.length);
      for (let index = 0; index < issues.length; index++) {
        expect(errors[index].kind).assertEqual(issues[index].error.kind);
        expect(errors[index].message).assertEqual(issues[index].error.message);
      }
    });
  });
}

function validConfig(): ConnectionConfig {
  const config = new ConnectionConfig();
  config.name = 'Local MySQL';
  config.host = '127.0.0.1';
  config.user = 'root';
  return config;
}
