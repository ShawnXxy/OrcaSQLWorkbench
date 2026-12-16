import { describe, expect, it } from '@ohos/hypium';
import { ConnectionConfig, ConnectionConfigField,
  ArkDbError, ArkDbErrorKind, SslMode } from '@arkdb/mysql';
import { ConnectionProfile, DbKind, isCurrentConnectionEditTarget } from
  '../../main/ets/features/connections/model/ConnectionProfile';
import {
  connectionSaveErrorMessage,
  connectionValidationMessageForField,
  connectionValidationResource,
  invokeConnectionSave
} from '../../main/ets/features/connections/dialog/ConnectionDialog';
import { ProfileLifecycleError } from
  '../../main/ets/features/connections/services/ConnectionProfileLifecycleCoordinator';
import { CredentialSaveError } from '../../main/ets/features/connections/data/CredentialPersistence';
import {
  ConnectionFormFeedbackState,
  ConnectionFormIssue,
  ConnectionProfileField,
  connectionFormIssues,
  clearEditedConnectionFieldFeedback,
  dispatchConnectionActionIfValid,
  firstInvalidConnectionTab
} from '../../main/ets/features/connections/services/ConnectionFormValidation';

export default function connectionDialogTest(): void {
  describe('ConnectionDialog', () => {
    it('acceptsADistinctDialogReferenceForTheCapturedProfile', 0, () => {
      const requested = savedProfile();
      const dialogTarget = savedProfile();

      expect(requested === dialogTarget).assertFalse();
      expect(isCurrentConnectionEditTarget(requested, requested, dialogTarget)).assertTrue();
      expect(isCurrentConnectionEditTarget(requested, requested, requested)).assertTrue();
    });

    it('rejectsRemovedOrReplacedProfilesEvenWhenTheirIdsMatch', 0, () => {
      const requested = savedProfile();
      const replacement = savedProfile();

      expect(isCurrentConnectionEditTarget(requested, null, requested)).assertFalse();
      expect(isCurrentConnectionEditTarget(requested, replacement, requested)).assertFalse();
      expect(isCurrentConnectionEditTarget(requested, replacement, replacement)).assertFalse();
    });

    it('rejectsClearedOrRetargetedConnectionDialogs', 0, () => {
      const requested = savedProfile();
      const other = savedProfile();
      other.id = 'other-profile';

      expect(isCurrentConnectionEditTarget(requested, requested, null)).assertFalse();
      expect(isCurrentConnectionEditTarget(requested, requested, other)).assertFalse();
    });

    it('showsLifecycleAndCredentialFailuresButNotRawPersistenceErrors', 0, () => {
      expect(connectionSaveErrorMessage(new ProfileLifecycleError(
        'Stop the running statement before saving endpoint changes.')))
        .assertEqual('Stop the running statement before saving endpoint changes.');
      expect(connectionSaveErrorMessage(new ProfileLifecycleError(
        'Connection change cancelled. No settings or credentials were saved.')))
        .assertEqual('Connection change cancelled. No settings or credentials were saved.');
      expect(connectionSaveErrorMessage(new CredentialSaveError()))
        .assertEqual('Connection could not be saved. Previous settings and password were preserved. Retry.');
      expect(connectionSaveErrorMessage(new CredentialSaveError(true)))
        .assertEqual('Connection save failed and previous settings or password could not be restored. ' +
          'Verify saved settings and password before connecting.');
      expect(connectionSaveErrorMessage(new Error('untrusted persistence details')))
        .assertEqual('Connection could not be saved. Retry.');
    });

    it('convertsSynchronousSaveThrowsIntoPromiseRejections', 0, async () => {
      let rejected = false;

      try {
        await invokeConnectionSave((): Promise<void> => {
          throw new Error('synchronous save failure');
        });
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
    });

    it('preservesAsynchronousSaveRejections', 0, async () => {
      let rejected = false;

      try {
        await invokeConnectionSave(
          (): Promise<void> => Promise.reject(new Error('asynchronous save failure'))
        );
      } catch (error) {
        rejected = true;
      }

      expect(rejected).assertTrue();
    });

    it('mapsValidationIssuesToFieldLocalMessages', 0, () => {
      const config = new ConnectionConfig();
      config.port = 0;
      config.connectTimeoutMs = 0;
      config.ssl.clientCertPath = '/data/client.pem';
      config.ssl.tlsVersions = ['TLSv1.1'];

      const issues = connectionFormIssues('', config);

      expect(connectionValidationMessageForField(issues, ConnectionProfileField.Name))
        .assertEqual('Connection name is required');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.Host))
        .assertEqual('Host is required');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.Port))
        .assertEqual('Port must be between 1 and 65535');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.User))
        .assertEqual('Username is required');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.ConnectTimeoutMs))
        .assertEqual('Connect timeout must be a positive integer');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.ClientCredentials))
        .assertEqual('Client certificate and private key must be configured together');
      expect(connectionValidationMessageForField(issues, ConnectionConfigField.TlsVersions))
        .assertEqual('Unsupported TLS version: TLSv1.1');
    });

    it('mapsLocalValidationResourcesWithoutChangingDriverDiagnostics', 0, () => {
      const config = new ConnectionConfig();
      config.port = 0;
      config.connectTimeoutMs = 0;
      config.ssl.clientCertPath = '/data/client.pem';
      config.ssl.tlsVersions = [' TLSv1.1 '];
      const issues = connectionFormIssues('', config);
      const before = JSON.stringify(issues);
      const resources: Resource[] = [
        $r('app.string.validation_name_required'),
        $r('app.string.validation_host_required'),
        $r('app.string.validation_port_range'),
        $r('app.string.validation_username_required'),
        $r('app.string.validation_timeout_integer'),
        $r('app.string.validation_client_credentials'),
        $r('app.string.validation_tls_version', 'TLSv1.1')
      ];
      expect(issues.length).assertEqual(resources.length);
      for (let index = 0; index < issues.length; index++) {
        expect(JSON.stringify(connectionValidationResource(issues[index])))
          .assertEqual(JSON.stringify(resources[index]));
      }
      expect(connectionValidationMessageForField(issues, ConnectionProfileField.Name,
        (message: ResourceStr): string => {
          expect(JSON.stringify(message)).assertEqual(JSON.stringify(resources[0]));
          return '连接名称不能为空';
        })).assertEqual('连接名称不能为空');
      expect(JSON.stringify(issues)).assertEqual(before);
    });

    it('preservesNonValidationAndUnstructuredDiagnosticsVerbatim', 0, () => {
      const server = new ConnectionFormIssue(ConnectionProfileField.Name,
        new ArkDbError(ArkDbErrorKind.Server, 'Original server diagnostic'));
      expect(connectionValidationResource(server)).assertEqual('Original server diagnostic');
      const legacy = new ConnectionFormIssue(ConnectionConfigField.TlsVersions,
        new ArkDbError(ArkDbErrorKind.Validation, 'Unsupported TLS version: TLSv1.1'));
      expect(connectionValidationResource(legacy)).assertEqual('Unsupported TLS version: TLSv1.1');
    });

    it('preventsInvalidValidationFromDispatchingConnectionActions', 0, () => {
      const invalidIssues = connectionFormIssues('', new ConnectionConfig());
      let testCalls = 0;
      let saveCalls = 0;

      const testDispatched = dispatchConnectionActionIfValid(invalidIssues, (): void => {
        testCalls += 1;
      });
      const saveDispatched = dispatchConnectionActionIfValid(invalidIssues, (): void => {
        saveCalls += 1;
      });

      expect(testDispatched).assertFalse();
      expect(saveDispatched).assertFalse();
      expect(testCalls).assertEqual(0);
      expect(saveCalls).assertEqual(0);

      let validCalls = 0;
      const validDispatched = dispatchConnectionActionIfValid(
        connectionFormIssues('Local MySQL', validConfig()), (): void => {
        validCalls += 1;
      });
      expect(validDispatched).assertTrue();
      expect(validCalls).assertEqual(1);
    });

    it('clearsOnlyTheEditedFieldErrorAndPreservesAsyncFeedback', 0, () => {
      const current = new ConnectionFormFeedbackState();
      current.nameError = 'Connection name is required';
      current.hostError = 'Host is required';
      current.portError = 'Port must be between 1 and 65535';
      current.testMessage = 'TLS handshake failed';

      const next = clearEditedConnectionFieldFeedback(current, ConnectionProfileField.Name);

      expect(next.nameError).assertEqual('');
      expect(next.hostError).assertEqual('Host is required');
      expect(next.portError).assertEqual('Port must be between 1 and 65535');
      expect(next.testMessage).assertEqual('TLS handshake failed');
      expect(current.nameError).assertEqual('Connection name is required');
    });

    it('selectsTheTabForTheFirstInvalidField', 0, () => {
      const general = new ConnectionConfig();

      const ssl = validConfig();
      ssl.ssl.clientCertPath = '/data/client.pem';

      const advanced = validConfig();
      advanced.connectTimeoutMs = 0;
      advanced.ssl.clientCertPath = '/data/client.pem';

      expect(firstInvalidConnectionTab(connectionFormIssues('', general))).assertEqual('general');
      expect(firstInvalidConnectionTab(connectionFormIssues('TLS', ssl))).assertEqual('ssl');
      expect(firstInvalidConnectionTab(connectionFormIssues('Timeout', advanced))).assertEqual('advanced');
      expect(firstInvalidConnectionTab(connectionFormIssues('Valid', validConfig()))).assertEqual('');
    });

    it('requiresAProfileNameWithoutAddingItToDriverOptions', 0, () => {
      const config = validConfig();
      expect(config.validateIssues().length).assertEqual(0);
      const issues = connectionFormIssues('   ', config);
      expect(issues.length).assertEqual(1);
      expect(issues[0].field).assertEqual(ConnectionProfileField.Name);
      expect(firstInvalidConnectionTab(issues)).assertEqual('general');
    });
  });
}

function savedProfile(): ConnectionProfile {
  const profile: ConnectionProfile = {
    id: 'profile',
    name: 'Saved connection',
    host: 'localhost',
    port: 3306,
    user: 'user',
    kind: DbKind.MySQL,
    ssl: SslMode.PREFERRED,
    lastUsed: '',
    glyph: 'DB',
    driverId: 'mysql',
    schema: ''
  };
  return profile;
}

function validConfig(): ConnectionConfig {
  const config = new ConnectionConfig();
  config.host = '127.0.0.1';
  config.user = 'root';
  return config;
}
