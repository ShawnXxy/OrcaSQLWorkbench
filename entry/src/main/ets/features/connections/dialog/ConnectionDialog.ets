import { AppColors, AppDimens, AppFonts } from '../../../shared/theme/Tokens';
import { DbDriver, DbCategory } from '../model/DbDriver';
import { visibleCategories, availableDriversByCategory, driverById, driverDefaultSslMode,
  driverSslModes } from '../data/DbDrivers';
import { ConnectionProfile, sslModeLabel } from '../model/ConnectionProfile';
import { profileFromConfig } from '../model/ConnectionProfileMapper';
import { TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { CredentialSaveError, editedPassword } from '../data/CredentialPersistence';
import {
  ConnectionConfig,
  ConnectionConfigField,
  ArkDbErrorKind,
  SslConfig,
  SslMode
} from '@arkdb/mysql';
import { common } from '@kit.AbilityKit';
import { fileShare, picker } from '@kit.CoreFileKit';
import {
  ConnectionFormFeedbackState,
  ConnectionFormIssue,
  ConnectionProfileField,
  connectionFormIssues,
  clearEditedConnectionFieldFeedback,
  dispatchConnectionActionIfValid,
  firstInvalidConnectionTab,
  parseConnectionInteger
} from '../services/ConnectionFormValidation';
import { ProfileLifecycleError } from '../services/ConnectionProfileLifecycleCoordinator';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';

@Extend(TextInput) function inputBox() {
  .height(36)
  .fontSize(AppFonts.md)
  .borderRadius(AppDimens.radiusSm)
  .backgroundColor(AppColors.panel)
  .fontColor(AppColors.text)
  .placeholderColor(AppColors.muted)
  .border({ width: 1, color: AppColors.border })
  .padding({ left: 10, right: 10 })
  .width('100%')
}

function optionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function invokeConnectionSave(action: () => Promise<void>): Promise<void> {
  return Promise.resolve().then((): Promise<void> => action());
}

export function connectionSaveErrorMessage(error: Object,
  fallback: string = 'Connection could not be saved. Retry.'): string {
  return error instanceof ProfileLifecycleError || error instanceof CredentialSaveError ?
    error.message : fallback;
}

export function connectionValidationMessageForField(
  issues: ConnectionFormIssue[],
  field: ConnectionConfigField | ConnectionProfileField,
  resolve: ((message: ResourceStr) => string) | null = null
): string {
  for (const issue of issues) {
    if (issue.field === field) {
      return resolve === null ? issue.error.message : resolve(connectionValidationResource(issue));
    }
  }
  return '';
}

export function connectionValidationResource(issue: ConnectionFormIssue): ResourceStr {
  if (issue.error.kind !== ArkDbErrorKind.Validation) return issue.error.message;
  switch (issue.field) {
    case ConnectionProfileField.Name: return $r('app.string.validation_name_required');
    case ConnectionConfigField.Host: return $r('app.string.validation_host_required');
    case ConnectionConfigField.Port: return $r('app.string.validation_port_range');
    case ConnectionConfigField.User: return $r('app.string.validation_username_required');
    case ConnectionConfigField.ConnectTimeoutMs: return $r('app.string.validation_timeout_integer');
    case ConnectionConfigField.ClientCredentials: return $r('app.string.validation_client_credentials');
    case ConnectionConfigField.TlsVersions:
      return issue.invalidValue === undefined ? issue.error.message :
        $r('app.string.validation_tls_version', issue.invalidValue);
  }
  return issue.error.message;
}

@Extend(Text) function fieldLabel() {
  .fontSize(AppFonts.sm)
  .fontColor(AppColors.muted)
  .fontWeight(FontWeight.Medium)
  .margin({ bottom: 5 })
  .width('100%')
}

@Extend(Button) function dlgBtn() {
  .height(34)
  .fontSize(AppFonts.md)
  .borderRadius(AppDimens.radiusSm)
  .padding({ left: 14, right: 14 })
}

/**
 * The tabbed dialog used to create, edit, and test a connection.
 */
@CustomDialog
export struct ConnectionDialog {
  @StorageProp('appLanguage') private appLanguage: AppLanguage = AppLanguage.Chinese;
  controller: CustomDialogController;
  onCancel: () => void = () => {};
  onSaved: (profile: ConnectionProfile, password: string | undefined, connect: boolean) => Promise<void> =
    (profile: ConnectionProfile, password: string | undefined, connect: boolean): Promise<void> => Promise.resolve();
  onTest: (cfg: ConnectionConfig, password: string, driverId: string) => Promise<TestResult> =
    (cfg: ConnectionConfig, password: string, driverId: string): Promise<TestResult> =>
      Promise.resolve(new TestResult());
  initialDriverId: string = 'mysql';
  startAtForm: boolean = false;
  editTarget: ConnectionProfile | null = null;
  initialPassword: string = '';
  @Prop endpointResolutionRequired: boolean = false;
  @Prop endpointResolutionPending: boolean = false;
  @Prop endpointResolutionError: string = '';
  @Prop endpointTransactionCount: number = 0;
  onResolveEndpoint: (commit: boolean) => void = (commit: boolean): void => {};
  onCancelEndpoint: () => void = (): void => {};

  @State private step: number = 0; // 0 = choose engine · 1 = settings
  @State private driverId: string = 'mysql';
  @State private editingId: string = '';
  @State private activeTab: string = 'general';
  @State private connName: string = '';
  @State private host: string = '';
  @State private port: string = '';
  @State private user: string = '';
  @State private password: string = '';
  @State private schema: string = '';
  @State private autocommit: boolean = true;
  @State private connectTimeout: string = '';
  @State private sslIndex: number = 1;
  @State private caCertPath: string = '';
  @State private clientCertPath: string = '';
  @State private clientKeyPath: string = '';
  @State private tlsVersionIndex: number = 0;
  @State private cipherSuites: string = '';
  @State private testState: number = 0; // 0 idle · 1 testing · 2 success · 3 failure
  @State private testMessage: string = '';
  @State private savePending: boolean = false;
  @State private nameError: string = '';
  @State private hostError: string = '';
  @State private portError: string = '';
  @State private userError: string = '';
  @State private timeoutError: string = '';
  @State private clientCredentialsError: string = '';
  @State private tlsVersionsError: string = '';

  private tlsVersionOptions: SelectOption[] = [
    { value: 'TLSv1.2' },
    { value: 'TLSv1.3' }
  ];
  private tlsVersionLabels: string[] = ['TLSv1.2', 'TLSv1.3'];
  private appliedDriverId: string = '';

  private activeSslModes(): SslMode[] {
    return driverSslModes(this.driverId);
  }

  private defaultSslIndexFor(driverId: string): number {
    const modes = driverSslModes(driverId);
    const defaultIndex = modes.indexOf(driverDefaultSslMode(driverId));
    return defaultIndex >= 0 ? defaultIndex : 0;
  }

  private sslIndexFor(driverId: string, mode: SslMode): number {
    const modes = driverSslModes(driverId);
    const index = modes.indexOf(mode);
    return index >= 0 ? index : this.defaultSslIndexFor(driverId);
  }

  private currentSslMode(): SslMode {
    const modes = this.activeSslModes();
    return this.sslIndex >= 0 && this.sslIndex < modes.length ?
      modes[this.sslIndex] : driverDefaultSslMode(this.driverId);
  }

  private activeSslOptions(): SelectOption[] {
    const options: SelectOption[] = [];
    for (const mode of this.activeSslModes()) {
      options.push({ value: sslModeLabel(mode) });
    }
    return options;
  }

  aboutToAppear(): void {
    this.step = this.startAtForm ? 1 : 0;
    this.activeTab = 'general';
    this.testState = 0;
    this.testMessage = '';
    this.savePending = false;
    this.clearFieldErrors();
    const target = this.editTarget;
    if (target !== null) {
      this.editingId = target.id;
      this.driverId = target.driverId;
      this.connName = target.name;
      this.host = target.host;
      this.port = target.port.toString();
      this.user = target.user;
      this.schema = target.schema;
      this.autocommit = target.autocommit !== undefined ? target.autocommit : true;
      this.connectTimeout = target.connectTimeoutMs !== undefined ?
        target.connectTimeoutMs.toString() : '10000';
      this.sslIndex = this.sslIndexFor(target.driverId, target.ssl);
      this.caCertPath = target.caCertPath !== undefined ? target.caCertPath : '';
      this.clientCertPath = target.clientCertPath !== undefined ? target.clientCertPath : '';
      this.clientKeyPath = target.clientKeyPath !== undefined ? target.clientKeyPath : '';
      this.tlsVersionIndex = target.tlsVersions === 'TLSv1.3' ? 1 : 0;
      this.cipherSuites = target.cipherSuites !== undefined ? target.cipherSuites : '';
      this.password = this.initialPassword;
    } else {
      this.editingId = '';
      this.driverId = this.initialDriverId;
      this.connName = '';
      this.host = '';
      this.port = this.currentDriver().defaultPort.toString();
      this.user = '';
      this.password = this.initialPassword;
      this.schema = '';
      this.autocommit = true;
      this.connectTimeout = '10000';
      this.sslIndex = this.defaultSslIndexFor(this.initialDriverId);
      this.caCertPath = '';
      this.clientCertPath = '';
      this.clientKeyPath = '';
      this.tlsVersionIndex = 0;
      this.cipherSuites = '';
    }
    this.appliedDriverId = this.driverId;
  }

  currentDriver(): DbDriver {
    return driverById(this.driverId);
  }

  goToForm(): void {
    if (this.driverId !== this.appliedDriverId) {
      this.port = this.currentDriver().defaultPort.toString();
      this.sslIndex = this.defaultSslIndexFor(this.driverId);
      this.autocommit = true;
      this.appliedDriverId = this.driverId;
    }
    this.testState = 0;
    this.testMessage = '';
    this.clearFieldErrors();
    this.step = 1;
  }

  buildConfig(): ConnectionConfig {
    const cfg = new ConnectionConfig();
    cfg.host = this.host.trim();
    const parsedPort = parseConnectionInteger(this.port, 1, 65535);
    cfg.port = parsedPort === null ? Number.NaN : parsedPort;
    cfg.user = this.user;
    cfg.autocommit = this.currentDriver().supportsAutocommitToggle ? this.autocommit : true;
    const parsedTimeout = parseConnectionInteger(this.connectTimeout, 1, Number.MAX_SAFE_INTEGER);
    cfg.connectTimeoutMs = parsedTimeout === null ? Number.NaN : parsedTimeout;
    if (this.schema.length > 0) {
      cfg.defaultSchema = this.schema;
    }
    const ssl = new SslConfig();
    ssl.mode = this.currentSslMode();
    ssl.caCertPath = optionalText(this.caCertPath);
    ssl.clientCertPath = optionalText(this.clientCertPath);
    ssl.clientKeyPath = optionalText(this.clientKeyPath);
    ssl.tlsVersions = [this.tlsVersionLabels[this.tlsVersionIndex]];
    ssl.cipherSuites = optionalText(this.cipherSuites);
    cfg.ssl = ssl;
    return cfg;
  }

  runTest(): void {
    this.beginValidationAttempt();
    const config = this.buildConfig();
    const issues = this.validateConfig(config);
    dispatchConnectionActionIfValid(issues, (): void => {
      this.startConnectionTest(config);
    });
  }

  private startConnectionTest(config: ConnectionConfig): void {
    this.testState = 1;
    this.onTest(config, this.password, this.driverId)
      .then((r: TestResult): void => {
        if (r.ok) {
          this.testState = 2;
          this.testMessage = localizedText(this.appLanguage, $r('app.string.connected_test'),
            r.serverProduct, r.serverVersion,
            r.tlsActive ? 'TLS' : localizedText(this.appLanguage, $r('app.string.plain_tcp')));
        } else {
          this.testState = 3;
          this.testMessage = r.errorMessage.length > 0 ? r.errorMessage :
            localizedText(this.appLanguage, $r('app.string.connection_failed'));
        }
      })
      .catch((e: Object): void => {
        this.testState = 3;
        const ex = e as Error;
        this.testMessage = ex !== null && ex !== undefined && ex.message !== undefined ? ex.message :
          localizedText(this.appLanguage, $r('app.string.connection_failed'));
      });
  }

  private saveConnection(connect: boolean): void {
    if (this.savePending) return;
    this.beginValidationAttempt();
    const config = this.buildConfig();
    const issues = this.validateConfig(config);
    dispatchConnectionActionIfValid(issues, (): void => {
      this.startConnectionSave(config, connect);
    });
  }

  private startConnectionSave(config: ConnectionConfig, connect: boolean): void {
    this.savePending = true;
    invokeConnectionSave(
      (): Promise<void> => this.onSaved(
        profileFromConfig(config, this.editingId, this.connName, this.driverId),
        editedPassword(this.editTarget !== null, this.initialPassword, this.password), connect)
    ).then(
      (): void => {
        this.savePending = false;
        this.controller.close();
      },
      (error: Object): void => {
        this.savePending = false;
        this.testState = 3;
        this.testMessage = connectionSaveErrorMessage(error,
          localizedText(this.appLanguage, $r('app.string.connection_save_failed')));
      }
    );
  }

  private validateConfig(config: ConnectionConfig): ConnectionFormIssue[] {
    const issues = connectionFormIssues(this.connName, config);
    const resolve = (message: ResourceStr): string => localizedText(this.appLanguage, message);
    this.nameError = connectionValidationMessageForField(issues, ConnectionProfileField.Name, resolve);
    this.hostError = connectionValidationMessageForField(issues, ConnectionConfigField.Host, resolve);
    this.portError = connectionValidationMessageForField(issues, ConnectionConfigField.Port, resolve);
    this.userError = connectionValidationMessageForField(issues, ConnectionConfigField.User, resolve);
    this.timeoutError =
      connectionValidationMessageForField(issues, ConnectionConfigField.ConnectTimeoutMs, resolve);
    this.clientCredentialsError =
      connectionValidationMessageForField(issues, ConnectionConfigField.ClientCredentials, resolve);
    this.tlsVersionsError =
      connectionValidationMessageForField(issues, ConnectionConfigField.TlsVersions, resolve);
    const invalidTab = firstInvalidConnectionTab(issues);
    if (invalidTab.length > 0) this.activeTab = invalidTab;
    return issues;
  }

  private beginValidationAttempt(): void {
    this.testState = 0;
    this.testMessage = '';
    this.clearFieldErrors();
  }

  private clearFieldErrors(): void {
    this.nameError = '';
    this.hostError = '';
    this.portError = '';
    this.userError = '';
    this.timeoutError = '';
    this.clientCredentialsError = '';
    this.tlsVersionsError = '';
  }

  private currentFeedbackState(): ConnectionFormFeedbackState {
    const state = new ConnectionFormFeedbackState();
    state.nameError = this.nameError;
    state.hostError = this.hostError;
    state.portError = this.portError;
    state.userError = this.userError;
    state.timeoutError = this.timeoutError;
    state.clientCredentialsError = this.clientCredentialsError;
    state.tlsVersionsError = this.tlsVersionsError;
    state.testMessage = this.testMessage;
    return state;
  }

  private applyFeedbackState(state: ConnectionFormFeedbackState): void {
    this.nameError = state.nameError;
    this.hostError = state.hostError;
    this.portError = state.portError;
    this.userError = state.userError;
    this.timeoutError = state.timeoutError;
    this.clientCredentialsError = state.clientCredentialsError;
    this.tlsVersionsError = state.tlsVersionsError;
    this.testMessage = state.testMessage;
  }

  private clearEditedField(field: ConnectionConfigField | ConnectionProfileField): void {
    this.applyFeedbackState(clearEditedConnectionFieldFeedback(this.currentFeedbackState(), field));
  }

  private selectTlsFile(target: string): void {
    const options = new picker.DocumentSelectOptions();
    options.fileSuffixFilters = target === 'key' ?
      ['PEM private key|.pem,.key'] : ['PEM certificate|.pem,.crt,.cer'];
    options.maxSelectNumber = 1;
    new picker.DocumentViewPicker(getContext(this) as common.Context).select(options).then(
      (uris: string[]): void => {
        if (uris.length === 0) return;
        const policy: fileShare.PolicyInfo = {
          uri: uris[0],
          operationMode: fileShare.OperationMode.READ_MODE
        };
        fileShare.persistPermission([policy]).then(
          (): void => {
            if (target === 'ca') {
              this.caCertPath = uris[0];
            } else if (target === 'cert') {
              this.clientCertPath = uris[0];
              this.clearEditedField(ConnectionConfigField.ClientCredentials);
            } else {
              this.clientKeyPath = uris[0];
              this.clearEditedField(ConnectionConfigField.ClientCredentials);
            }
          },
          (error: Object): void => {
            this.testState = 3;
            this.testMessage = 'Could not retain access to TLS file: ' + (error as Error).message;
          }
        );
      },
      (error: Object): void => {
        this.testState = 3;
        this.testMessage = 'Could not select TLS file: ' + (error as Error).message;
      }
    );
  }

  @Builder
  tabButton(label: ResourceStr, key: string) {
    Column() {
      Text(label)
        .fontSize(AppFonts.md)
        .fontColor(this.activeTab === key ? AppColors.accent : AppColors.muted)
        .fontWeight(this.activeTab === key ? FontWeight.Bold : FontWeight.Medium)
        .padding({ left: 14, right: 14, top: 8, bottom: 10 })
    }
    .border({ width: { bottom: 2 }, color: this.activeTab === key ? AppColors.accent : Color.Transparent })
    .onClick((): void => { this.activeTab = key; })
  }

  @Builder
  validationMessage(message: string) {
    Text(message)
      .fontSize(AppFonts.xs)
      .fontColor(AppColors.warn)
      .width('100%')
      .margin({ top: 4 })
  }

  @Builder
  generalPane() {
    Column() {
      Text($r('app.string.connection_name')).fieldLabel()
      TextInput({ text: this.connName })
        .inputBox()
        .border({ width: 1, color: this.nameError.length > 0 ? AppColors.warn : AppColors.border })
        .onChange((value: string): void => {
          this.connName = value;
          this.clearEditedField(ConnectionProfileField.Name);
        })
        .margin({ bottom: this.nameError.length > 0 ? 0 : 14 })
      if (this.nameError.length > 0) {
        this.validationMessage(this.nameError)
        Blank().height(10)
      }

      Row({ space: 14 }) {
        Column() {
          Text($r('app.string.host')).fieldLabel()
          TextInput({ text: this.host })
            .inputBox()
            .border({ width: 1, color: this.hostError.length > 0 ? AppColors.warn : AppColors.border })
            .onChange((value: string): void => {
              this.host = value;
              this.clearEditedField(ConnectionConfigField.Host);
            })
          if (this.hostError.length > 0) {
            this.validationMessage(this.hostError)
          }
        }.layoutWeight(3).alignItems(HorizontalAlign.Start)
        Column() {
          Text($r('app.string.port')).fieldLabel()
          TextInput({ text: this.port })
            .type(InputType.Number)
            .inputBox()
            .border({ width: 1, color: this.portError.length > 0 ? AppColors.warn : AppColors.border })
            .onChange((value: string): void => {
              this.port = value;
              this.clearEditedField(ConnectionConfigField.Port);
            })
          if (this.portError.length > 0) {
            this.validationMessage(this.portError)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').margin({ bottom: 14 })

      Row({ space: 14 }) {
        Column() {
          Text($r('app.string.username')).fieldLabel()
          TextInput({ text: this.user })
            .inputBox()
            .border({ width: 1, color: this.userError.length > 0 ? AppColors.warn : AppColors.border })
            .onChange((value: string): void => {
              this.user = value;
              this.clearEditedField(ConnectionConfigField.User);
            })
          if (this.userError.length > 0) {
            this.validationMessage(this.userError)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Column() {
          Text($r('app.string.password')).fieldLabel()
          TextInput({ text: this.password }).type(InputType.Password).inputBox().onChange((v: string): void => { this.password = v; })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').margin({ bottom: 14 })

      Text(this.currentDriver().catalogIsDatabase ?
        $r('app.string.default_database_optional') : $r('app.string.default_schema_optional')).fieldLabel()
      TextInput({
        placeholder: this.currentDriver().catalogIsDatabase ?
          $r('app.string.database_example') : $r('app.string.schema_example'),
        text: this.schema
      }).inputBox().onChange((v: string): void => { this.schema = v; })
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  @Builder
  sslPane() {
    Column() {
      Text($r('app.string.ssl_mode')).fieldLabel()
      Select(this.activeSslOptions())
        .selected(this.sslIndex)
        .value(sslModeLabel(this.currentSslMode()))
        .font({ size: AppFonts.md })
        .width('100%')
        .onSelect((index: number, value: string): void => {
          this.sslIndex = index;
          this.clearEditedField(ConnectionConfigField.ClientCredentials);
          this.clearEditedField(ConnectionConfigField.TlsVersions);
        })
      Text(this.driverId === 'postgresql' ?
        $r('app.string.ssl_description_postgres') : $r('app.string.ssl_description'))
        .fontSize(AppFonts.xs)
        .fontColor(AppColors.muted)
        .margin({ top: 6, bottom: 14 })

      if (this.currentSslMode() !== SslMode.DISABLED) {
        Text($r('app.string.ca_certificate')).fieldLabel()
        Row({ space: 8 }) {
          TextInput({ placeholder: $r('app.string.system_ca_placeholder'), text: this.caCertPath })
            .inputBox()
            .layoutWeight(1)
            .onChange((value: string): void => { this.caCertPath = value; })
          Button($r('app.string.browse'))
            .dlgBtn()
            .height(36)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => { this.selectTlsFile('ca'); })
        }.width('100%')
        Text($r('app.string.ca_modes_description'))
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .margin({ top: 6, bottom: 14 })

        Text($r('app.string.client_certificate')).fieldLabel()
        Row({ space: 8 }) {
          TextInput({ placeholder: 'client-cert.pem', text: this.clientCertPath })
            .inputBox()
            .border({
              width: 1,
              color: this.clientCredentialsError.length > 0 ? AppColors.warn : AppColors.border
            })
            .layoutWeight(1)
            .onChange((value: string): void => {
              this.clientCertPath = value;
              this.clearEditedField(ConnectionConfigField.ClientCredentials);
            })
          Button($r('app.string.browse'))
            .dlgBtn()
            .height(36)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => { this.selectTlsFile('cert'); })
        }.width('100%').margin({ bottom: 14 })

        Text($r('app.string.client_private_key')).fieldLabel()
        Row({ space: 8 }) {
          TextInput({ placeholder: 'client-key.pem', text: this.clientKeyPath })
            .inputBox()
            .border({
              width: 1,
              color: this.clientCredentialsError.length > 0 ? AppColors.warn : AppColors.border
            })
            .layoutWeight(1)
            .onChange((value: string): void => {
              this.clientKeyPath = value;
              this.clearEditedField(ConnectionConfigField.ClientCredentials);
            })
          Button($r('app.string.browse'))
            .dlgBtn()
            .height(36)
            .backgroundColor(AppColors.panel)
            .fontColor(AppColors.text)
            .border({ width: 1, color: AppColors.border })
            .onClick((): void => { this.selectTlsFile('key'); })
        }.width('100%').margin({ bottom: this.clientCredentialsError.length > 0 ? 0 : 14 })
        if (this.clientCredentialsError.length > 0) {
          this.validationMessage(this.clientCredentialsError)
          Blank().height(10)
        }

        Text($r('app.string.tls_version')).fieldLabel()
        Select(this.tlsVersionOptions)
          .selected(this.tlsVersionIndex)
          .value(this.tlsVersionLabels[this.tlsVersionIndex])
          .font({ size: AppFonts.md })
          .width('100%')
          .border({
            width: 1,
            color: this.tlsVersionsError.length > 0 ? AppColors.warn : AppColors.border
          })
          .onSelect((index: number, value: string): void => {
            this.tlsVersionIndex = index;
            this.clearEditedField(ConnectionConfigField.TlsVersions);
          })
          .margin({ bottom: this.tlsVersionsError.length > 0 ? 0 : 14 })
        if (this.tlsVersionsError.length > 0) {
          this.validationMessage(this.tlsVersionsError)
          Blank().height(10)
        }

        Text($r('app.string.cipher_suites')).fieldLabel()
        TextInput({ placeholder: $r('app.string.platform_defaults_placeholder'), text: this.cipherSuites })
          .inputBox()
          .onChange((value: string): void => { this.cipherSuites = value; })
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  @Builder
  advancedPane() {
    Column() {
      Text($r('app.string.connect_timeout')).fieldLabel()
      TextInput({ text: this.connectTimeout })
        .type(InputType.Number)
        .inputBox()
        .border({ width: 1, color: this.timeoutError.length > 0 ? AppColors.warn : AppColors.border })
        .onChange((value: string): void => {
          this.connectTimeout = value;
          this.clearEditedField(ConnectionConfigField.ConnectTimeoutMs);
        })
        .margin({ bottom: this.timeoutError.length > 0 ? 0 : 14 })
      if (this.timeoutError.length > 0) {
        this.validationMessage(this.timeoutError)
        Blank().height(10)
      }

      Text($r('app.string.autocommit')).fieldLabel()
      if (this.currentDriver().supportsAutocommitToggle) {
        Row({ space: 10 }) {
          Toggle({ type: ToggleType.Switch, isOn: this.autocommit })
            .selectedColor(AppColors.accent)
            .onChange((enabled: boolean): void => { this.autocommit = enabled; })
          Text(this.autocommit ? $r('app.string.enabled') : $r('app.string.disabled')).fontSize(AppFonts.md).fontColor(AppColors.text)
        }.width('100%')
      } else {
        Text($r('app.string.autocommit_postgres_note'))
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .width('100%')
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  @Builder
  engineCard(driver: DbDriver) {
    Row({ space: 10 }) {
      Text(driver.glyph)
        .width(34).height(34).borderRadius(8).textAlign(TextAlign.Center).fontSize(18)
        .backgroundColor(AppColors.panel2)
      Column() {
        Row({ space: 6 }) {
          Text(driver.name)
            .fontSize(AppFonts.md)
            .fontColor(driver.available ? AppColors.text : AppColors.muted)
            .fontWeight(FontWeight.Medium)
          if (!driver.available) {
            Text($r('app.string.coming_soon'))
              .fontSize(AppFonts.xs).fontColor(AppColors.warn).backgroundColor(AppColors.warnBg)
              .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(999)
          }
        }
        Text(driver.tagline)
          .fontSize(AppFonts.xs).fontColor(AppColors.muted)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).margin({ top: 1 })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
    }
    .width('100%')
    .padding(10)
    .backgroundColor(this.driverId === driver.id ? AppColors.select : AppColors.panel)
    .borderRadius(AppDimens.radiusMd)
    .border({ width: 1, color: this.driverId === driver.id ? AppColors.accent : AppColors.border })
    .opacity(driver.available ? 1 : 0.55)
    .enabled(driver.available)
    .onClick((): void => { this.driverId = driver.id; })
  }

  @Builder
  pickerStep() {
    Column() {
      Column() {
        Text($r('app.string.new_database_connection')).fontSize(16).fontColor(AppColors.heading).fontWeight(FontWeight.Bold)
        Text($r('app.string.choose_database_engine')).fontSize(AppFonts.sm).fontColor(AppColors.muted).margin({ top: 2 })
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ left: 20, right: 20, top: 18, bottom: 14 })

      Divider().color(AppColors.border)

      Scroll() {
        Column() {
          ForEach(visibleCategories(), (cat: DbCategory) => {
            Column() {
              Text(cat === DbCategory.Popular ? $r('app.string.popular') :
                cat === DbCategory.Embedded ? $r('app.string.embedded') : cat)
                .fontSize(AppFonts.xs).fontColor(AppColors.muted).fontWeight(FontWeight.Bold)
                .width('100%').margin({ top: 8, bottom: 4 })
              Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Start }) {
                ForEach(availableDriversByCategory(cat), (driver: DbDriver) => {
                  Column() {
                    this.engineCard(driver)
                  }.width('50%').padding(5)
                }, (driver: DbDriver): string => driver.id)
              }
              .width('100%')
            }
            .width('100%')
          }, (cat: DbCategory): string => cat)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 6, bottom: 12 })
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .width('100%')

      Divider().color(AppColors.border)

      Row({ space: 10 }) {
        Text(this.currentDriver().available
          ? $r('app.string.default_port', this.currentDriver().name, this.currentDriver().defaultPort)
          : $r('app.string.engine_unavailable'))
          .fontSize(AppFonts.sm).fontColor(AppColors.muted).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button($r('app.string.cancel'))
          .dlgBtn().backgroundColor(Color.Transparent).fontColor(AppColors.muted)
          .enabled(!this.savePending)
          .onClick((): void => { this.controller.close(); this.onCancel(); })
        Button($r('app.string.continue'))
          .dlgBtn().backgroundColor(AppColors.accent).fontColor(AppColors.onAccent)
          .enabled(this.currentDriver().available)
          .opacity(this.currentDriver().available ? 1 : 0.5)
          .onClick((): void => { this.goToForm(); })
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 14, bottom: 16 })
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  endpointResolutionPanel() {
    Column({ space: 8 }) {
      Text($r('app.string.resolve_endpoint_transactions', this.endpointTransactionCount))
        .fontSize(AppFonts.md)
        .fontColor(AppColors.warn)
        .width('100%')
      Text(this.endpointResolutionPending ? $r('app.string.resolving_transactions') :
        (this.endpointResolutionError.length > 0 ? this.endpointResolutionError :
          $r('app.string.save_waiting')))
        .fontSize(AppFonts.sm)
        .fontColor(this.endpointResolutionError.length > 0 ? AppColors.err : AppColors.muted)
        .width('100%')
      Row({ space: 10 }) {
        Button($r('app.string.cancel_save'))
          .dlgBtn().backgroundColor(AppColors.panel).fontColor(AppColors.text)
          .enabled(!this.endpointResolutionPending)
          .onClick((): void => this.onCancelEndpoint())
        Button($r('app.string.rollback_all'))
          .dlgBtn().backgroundColor(AppColors.panel).fontColor(AppColors.text)
          .enabled(!this.endpointResolutionPending)
          .onClick((): void => this.onResolveEndpoint(false))
        Button($r('app.string.commit_all'))
          .dlgBtn().backgroundColor(AppColors.accent).fontColor(AppColors.onAccent)
          .enabled(!this.endpointResolutionPending)
          .onClick((): void => this.onResolveEndpoint(true))
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 10, bottom: 10 })
    .backgroundColor(AppColors.warnBg)
  }

  @Builder
  settingsStep() {
    Column() {
      Row({ space: 10 }) {
        Text(this.currentDriver().glyph).fontSize(20)
        Column() {
          Text(this.editingId.length > 0 ? $r('app.string.edit_engine_connection', this.currentDriver().name) :
            $r('app.string.new_engine_connection', this.currentDriver().name))
            .fontSize(16).fontColor(AppColors.heading).fontWeight(FontWeight.Bold)
          Text($r('app.string.configure_connection',
            this.getUIContext().getHostContext()!.resourceManager.getStringSync($r('app.string.app_name').id)))
          .fontSize(AppFonts.sm).fontColor(AppColors.muted).margin({ top: 2 })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 18, bottom: 14 })

      Divider().color(AppColors.border)

      Row({ space: 4 }) {
        this.tabButton($r('app.string.general'), 'general')
        if (this.currentDriver().supportsSsl) {
          this.tabButton('SSL / TLS', 'ssl')
        }
        this.tabButton($r('app.string.advanced'), 'advanced')
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8 })
      .alignItems(VerticalAlign.Bottom)
      .enabled(!this.savePending)

      Divider().color(AppColors.border)

      Scroll() {
        Column() {
          if (this.activeTab === 'ssl' && this.currentDriver().supportsSsl) {
            this.sslPane()
          } else if (this.activeTab === 'advanced') {
            this.advancedPane()
          } else {
            this.generalPane()
          }
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 18, bottom: 10 })
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .width('100%')
      .enabled(!this.savePending)

      if (this.savePending && this.endpointResolutionRequired) {
        this.endpointResolutionPanel()
      } else if (this.testState > 0 || this.savePending) {
        Column() {
          Row({ space: 8 }) {
            Text(this.savePending ? '⏳' : (this.testState === 1 ? '⏳' :
              (this.testState === 2 ? '✓' : '✕')))
              .fontSize(14)
              .fontColor(this.savePending || this.testState === 1 ? AppColors.info :
                (this.testState === 2 ? AppColors.ok : AppColors.warn))
            Text(this.savePending ? $r('app.string.saving_connection') :
              (this.testState === 1 ? $r('app.string.testing_connection') : this.testMessage))
              .fontSize(AppFonts.md)
              .fontColor(this.savePending || this.testState === 1 ? AppColors.info :
                (this.testState === 2 ? AppColors.ok : AppColors.warn))
              .layoutWeight(1)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .backgroundColor(this.savePending || this.testState === 1 ? AppColors.infoBg :
            (this.testState === 2 ? AppColors.okBg : AppColors.warnBg))
          .borderRadius(8)
        }
        .width('100%')
        .padding({ left: 20, right: 20, bottom: 6 })
      }

      Divider().color(AppColors.border)

      Row({ space: 10 }) {
        Button($r('app.string.back'))
          .dlgBtn()
          .backgroundColor(Color.Transparent)
          .fontColor(AppColors.muted)
          .enabled(!this.savePending)
          .onClick((): void => { this.step = 0; })
        Button($r('app.string.test_connection'))
          .dlgBtn()
          .backgroundColor(AppColors.panel)
          .fontColor(AppColors.text)
          .border({ width: 1, color: AppColors.border })
          .enabled(!this.savePending)
          .onClick((): void => { this.runTest(); })
        Blank()
        Button($r('app.string.cancel'))
          .dlgBtn()
          .backgroundColor(Color.Transparent)
          .fontColor(AppColors.muted)
          .enabled(!this.savePending)
          .onClick((): void => { this.controller.close(); this.onCancel(); })
        Button($r('app.string.save'))
          .dlgBtn()
          .backgroundColor(AppColors.panel)
          .fontColor(AppColors.text)
          .border({ width: 1, color: AppColors.border })
          .enabled(!this.savePending)
          .onClick((): void => { this.saveConnection(false); })
        Button($r('app.string.save_connect'))
          .dlgBtn()
          .backgroundColor(AppColors.accent)
          .fontColor(AppColors.onAccent)
          .enabled(!this.savePending)
          .onClick((): void => { this.saveConnection(true); })
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 14, bottom: 16 })
    }
    .width('100%')
    .height('100%')
  }

  build() {
    Column() {
      if (this.step === 0) {
        this.pickerStep()
      } else {
        this.settingsStep()
      }
    }
    .width(560)
    .height(600)
    .backgroundColor(AppColors.panel)
    .borderRadius(12)
    .clip(true)
  }
}
