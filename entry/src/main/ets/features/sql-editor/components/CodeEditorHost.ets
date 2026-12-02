import { AppLogTag } from '../../../infrastructure/logging/AppLogTag';
import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { Logger } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { resolvedEditorTheme } from '../../../shared/theme/SystemTheme';
import { AppLanguage } from '../../../shared/i18n/AppLanguage';
import { localizedText } from '../../../shared/i18n/LocalizedText';
import { activateTabCommand, closeTabCommand, dialectContextCommand, insertTextCommand,
  diagnosticsCommand, keymapCommand, languageCommand, requestExecutionCommand, snapshotCommand,
  revealRangeCommand, themeCommand, EditorBridgeEvent, EditorCommand,
  CompletionMetadataEnvelope, EditorCompletionMetadataRequestPayload, EditorExecutePayload,
  EditorExecutionRequest, EditorExecutionStatement,
  EditorPlannedStatementPayload, EditorSnapshotPayload, EDITOR_BRIDGE_VERSION } from
  '../model/EditorBridgeMessages';
import { EditorFailureKind, editorFailureMessage } from '../services/WorkspaceFailurePolicy';

const EDITOR_PROXY_NAME: string = 'orcasqlHost';
const EDITOR_PROXY_METHODS: string[] = ['postMessage'];

class EditorEventProxy {
  private handler: (payload: string) => void;

  constructor(handler: (payload: string) => void) {
    this.handler = handler;
  }

  postMessage(payload: string): void {
    this.handler(payload);
  }
}

@Component
export struct CodeEditorHost {
  @StorageProp('appLanguage') @Watch('onAppLanguageChanged') private appLanguage: AppLanguage =
    AppLanguage.Chinese;
  @StorageProp('currentColorMode') @Watch('onSystemColorModeChanged')
  private currentColorMode: ConfigurationConstant.ColorMode =
    ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  @Prop tabId: string;
  @Prop closedTabId: string;
  @Prop closedTabVersion: number;
  @Prop @Watch('onCloseChanged') closeRevision: number;
  @Prop saveRequestId: string;
  @Prop saveTabId: string;
  @Prop saveDocumentVersion: number;
  @Prop @Watch('onSaveChanged') saveRevision: number;
  @Prop revealRequestId: string;
  @Prop revealTabId: string;
  @Prop revealDocumentVersion: number;
  @Prop revealFrom: number;
  @Prop revealTo: number;
  @Prop @Watch('onRevealChanged') revealRevision: number;
  @Prop insertRequestId: string;
  @Prop insertTabId: string;
  @Prop insertDocumentVersion: number;
  @Prop insertValue: string;
  @Prop @Watch('onInsertChanged') insertRevision: number;
  @Prop executionRequestId: string;
  @Prop executionTabId: string;
  @Prop executionDocumentVersion: number;
  @Prop executionMode: string;
  @Prop @Watch('onExecutionChanged') executionRevision: number;
  @Prop initialText: string;
  @Prop documentVersion: number;
  @Prop initialSelectionAnchor: number;
  @Prop initialSelectionHead: number;
  @Prop initialScrollLeft: number;
  @Prop initialScrollTop: number;
  @Prop @Watch('onActivationChanged') activationRevision: number;
  @Prop codeMirrorDialect: string;
  @Prop formatterLanguage: string;
  @Prop @Watch('onDefaultSchemaChanged') defaultSchema: string;
  @Prop defaultDelimiter: string;
  @Prop supportsDelimiterCommand: boolean;
  @Prop @Watch('onKeywordCaseChanged') keywordCase: string;
  @Prop @Watch('onMetadataRefreshChanged') metadataRefreshToken: string;
  @Prop @Watch('onThemeChanged') editorTheme: string;
  @Prop @Watch('onKeymapChanged') tabKeyBehavior: string;
  @Prop diagnosticsJson: string;
  @Prop @Watch('onDiagnosticsChanged') diagnosticsRevision: number;
  onEditorEvent: (event: EditorBridgeEvent) => void = (event: EditorBridgeEvent): void => {};
  onExecuteRequested: (request: EditorExecutionRequest) => void =
    (request: EditorExecutionRequest): void => {};
  onExecuteRejected: (message: string) => void = (message: string): void => {};
  onEditorUnavailable: (message: string) => void = (message: string): void => {};
  onInsertRejected: (message: string) => void = (message: string): void => {};
  onToolbarExecutionRejected: (message: string) => void = (message: string): void => {};
  onEditorPreferenceRejected: (message: string) => void = (message: string): void => {};
  onServerDiagnosticsRejected: (message: string) => void = (message: string): void => {};
  loadCompletionMetadata: (schema: string, objectName: string) => Promise<string> =
    (schema: string, objectName: string): Promise<string> => Promise.resolve('');

  @State private editorFailureKind: EditorFailureKind = EditorFailureKind.None;
  @State private editorRecovering: boolean = false;
  @State private resolvedTheme: string = 'light';

  private controller: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: EditorEventProxy = new EditorEventProxy((payload: string): void => {
    this.handleEditorEvent(payload);
  });
  private pageReady: boolean = false;
  private pendingExecution: EditorExecutionRequest | null = null;
  private snapshotSequence: number = 0;
  private activationSequence: number = 0;
  private contextSequence: number = 0;
  private metadataGeneration: number = 0;
  private metadataRequestEpoch: number = 0;
  private pendingToolbarExecutionRequestId: string = '';
  private toolbarExecutionTimerId: number = 0;
  private pageEpoch: number = 0;
  private recoveryRequestId: string = '';
  private backgroundHandler: () => void = (): void => {
    this.requestPersistenceSnapshot('persist-background');
  };

  private handleEditorEvent(payload: string): void {
    try {
      const event = JSON.parse(payload) as EditorBridgeEvent;
      if (event.version !== EDITOR_BRIDGE_VERSION) throw new Error('Unsupported editor bridge version.');
      if (event.event === 'ready') {
        if (!this.editorRecovering) this.clearEditorFailure();
      } else if (event.event === 'executeRequested') {
        this.clearToolbarExecutionTimer();
        this.pendingToolbarExecutionRequestId = '';
        this.onEditorEvent(event);
        this.requestExecutionSnapshot(event);
        return;
      } else if (event.event === 'snapshot') {
        this.completeExecutionSnapshot(event);
      } else if (event.event === 'completionMetadataRequested') {
        this.requestCompletionMetadata(event);
      } else if (event.event === 'commandComplete' && this.editorRecovering &&
        event.requestId === this.recoveryRequestId) {
        this.clearEditorFailure();
      } else if (event.event === 'bridgeError' && event.requestId.length === 0) {
        this.markEditorFailure(EditorFailureKind.Bridge);
      } else if (event.event === 'bridgeError' &&
        event.requestId === this.pendingToolbarExecutionRequestId) {
        this.clearToolbarExecutionTimer();
        this.pendingToolbarExecutionRequestId = '';
        this.onToolbarExecutionRejected('SQL execution could not be planned');
      } else if (event.event === 'bridgeError' && event.requestId.startsWith('preference-')) {
        this.onEditorPreferenceRejected('Editor preference could not be applied');
      } else if (event.event === 'bridgeError' && event.requestId.startsWith('diagnostics-')) {
        this.onServerDiagnosticsRejected('Server diagnostic could not be displayed');
      }
      this.onEditorEvent(event);
    } catch (error) {
      Logger.w(AppLogTag.App, 'editor bridge event rejected error=' + Logger.errorToken(error as Object));
      this.markEditorFailure(EditorFailureKind.Bridge);
    }
  }

  private markEditorFailure(kind: EditorFailureKind): void {
    if (kind === EditorFailureKind.Unresponsive &&
      this.editorFailureKind !== EditorFailureKind.None &&
      this.editorFailureKind !== EditorFailureKind.Unresponsive) return;
    const changed = this.editorFailureKind !== kind;
    this.pageReady = false;
    this.pageEpoch++;
    this.metadataRequestEpoch++;
    this.pendingExecution = null;
    this.clearToolbarExecutionTimer();
    this.pendingToolbarExecutionRequestId = '';
    this.metadataGeneration = 0;
    this.editorRecovering = false;
    this.recoveryRequestId = '';
    this.editorFailureKind = kind;
    if (changed) this.onEditorUnavailable(editorFailureMessage(kind));
  }

  private clearEditorFailure(): void {
    this.editorFailureKind = EditorFailureKind.None;
    this.editorRecovering = false;
    this.recoveryRequestId = '';
  }

  private recoverRespondingEditor(): void {
    if (this.editorFailureKind !== EditorFailureKind.Unresponsive || this.editorRecovering) return;
    this.clearEditorFailure();
    this.pageReady = true;
    this.activateCurrentTab();
  }

  private reloadEditor(): void {
    if (this.editorRecovering) return;
    this.editorRecovering = true;
    this.recoveryRequestId = '';
    this.pageEpoch++;
    try {
      this.controller.refresh(true);
    } catch (error) {
      this.markEditorFailure(EditorFailureKind.Bridge);
    }
  }

  private requestCompletionMetadata(event: EditorBridgeEvent): void {
    const payload = event.payload as EditorCompletionMetadataRequestPayload;
    if (typeof payload.schema !== 'string' || typeof payload.objectName !== 'string' ||
      payload.schema !== this.defaultSchema || payload.objectName.length === 0 ||
      !Number.isSafeInteger(payload.generation) || payload.generation < 1) {
      throw new Error('Invalid completion metadata request.');
    }
    if (payload.generation !== this.metadataGeneration) {
      this.refreshCompletionMetadata(this.defaultSchema, '', event.documentVersion);
      return;
    }
    this.refreshCompletionMetadata(payload.schema, payload.objectName, event.documentVersion);
  }

  private requestExecutionSnapshot(event: EditorBridgeEvent): void {
    const payload = event.payload as EditorExecutePayload;
    if (typeof payload.mode !== 'string' || typeof payload.from !== 'number' ||
      typeof payload.to !== 'number' || !Array.isArray(payload.statements)) {
      throw new Error('Invalid execution request payload.');
    }
    if (payload.statements.length === 0) {
      this.onExecuteRejected('No executable statement at the cursor or selection');
      return;
    }
    if (payload.statements.length > 10000) {
      throw new Error('Execution request contains too many statements.');
    }
    const request = new EditorExecutionRequest();
    request.tabId = event.tabId;
    request.documentVersion = event.documentVersion;
    request.mode = payload.mode;
    request.from = payload.from;
    request.to = payload.to;
    let previousTo = -1;
    for (const raw of payload.statements) {
      const planned = raw as EditorPlannedStatementPayload;
      if (!Number.isSafeInteger(planned.ordinal) || planned.ordinal !== request.statements.length ||
        !Number.isSafeInteger(planned.from) || !Number.isSafeInteger(planned.to) ||
        planned.from < 0 || planned.to <= planned.from || planned.from < previousTo ||
        !Number.isSafeInteger(planned.startLine) || !Number.isSafeInteger(planned.endLine) ||
        planned.startLine < 1 || planned.endLine < planned.startLine ||
        typeof planned.delimiter !== 'string' || planned.delimiter.length === 0 || planned.delimiter.length > 128) {
        throw new Error('Invalid planned statement range.');
      }
      const statement = new EditorExecutionStatement();
      statement.ordinal = planned.ordinal;
      statement.from = planned.from;
      statement.to = planned.to;
      statement.startLine = planned.startLine;
      statement.endLine = planned.endLine;
      statement.delimiter = planned.delimiter;
      request.statements.push(statement);
      previousTo = planned.to;
    }
    this.snapshotSequence++;
    request.requestId = 'execute-snapshot-' + this.snapshotSequence;
    this.pendingExecution = request;
    this.sendCommand(snapshotCommand(event.tabId, event.documentVersion, request.requestId));
  }

  private completeExecutionSnapshot(event: EditorBridgeEvent): void {
    const pending = this.pendingExecution;
    if (pending === null || event.requestId !== pending.requestId || event.tabId !== pending.tabId) {
      return;
    }
    if (event.documentVersion !== pending.documentVersion) {
      this.pendingExecution = null;
      this.onExecuteRejected('Document changed while preparing execution; run it again');
      return;
    }
    const payload = event.payload as EditorSnapshotPayload;
    if (typeof payload.text !== 'string') {
      throw new Error('Invalid editor snapshot payload.');
    }
    for (const statement of pending.statements) {
      if (statement.to > payload.text.length) {
        this.pendingExecution = null;
        throw new Error('Execution range is outside the editor document.');
      }
      statement.sql = payload.text.substring(statement.from, statement.to);
      if (statement.sql.trim().length === 0) {
        this.pendingExecution = null;
        throw new Error('Planned statement is empty.');
      }
    }
    this.pendingExecution = null;
    this.onExecuteRequested(pending);
  }

  private onActivationChanged(): void {
    if (this.pageReady) this.activateCurrentTab();
  }

  private onMetadataRefreshChanged(): void {
    if (!this.pageReady || this.metadataRefreshToken.length === 0) return;
    this.metadataRequestEpoch++;
    this.refreshCompletionMetadata(this.defaultSchema, '', this.documentVersion);
  }

  private onKeywordCaseChanged(): void {
    if (!this.pageReady) return;
    this.metadataRequestEpoch++;
    this.metadataGeneration = 0;
    this.sendDialectContext('', this.documentVersion);
    this.refreshCompletionMetadata(this.defaultSchema, '', this.documentVersion);
  }

  private onThemeChanged(): void {
    const theme = resolvedEditorTheme(this.editorTheme, this.currentColorMode);
    if (theme === this.resolvedTheme) return;
    this.resolvedTheme = theme;
    if (this.pageReady) this.sendThemePreference();
  }

  private onSystemColorModeChanged(): void {
    if (this.editorTheme === 'system') this.onThemeChanged();
  }

  private onKeymapChanged(): void {
    if (this.pageReady) this.sendKeymapPreference();
  }

  private onAppLanguageChanged(): void {
    if (this.pageReady) this.sendLanguagePreference();
  }

  private onDiagnosticsChanged(): void {
    if (this.pageReady) this.sendServerDiagnostics();
  }

  private onDefaultSchemaChanged(): void {
    if (!this.pageReady) return;
    this.metadataRequestEpoch++;
    this.metadataGeneration = 0;
    this.sendDialectContext('', this.documentVersion);
    this.refreshCompletionMetadata(this.defaultSchema, '', this.documentVersion);
  }

  private onSaveChanged(): void {
    if (!this.pageReady || this.saveRequestId.length === 0 || this.saveTabId.length === 0) return;
    this.sendCommand(snapshotCommand(this.saveTabId, this.saveDocumentVersion, this.saveRequestId));
  }

  private onRevealChanged(): void {
    if (!this.pageReady || this.revealRequestId.length === 0 || this.revealTabId.length === 0) return;
    this.sendCommand(revealRangeCommand(this.revealRequestId, this.revealTabId,
      this.revealDocumentVersion, this.revealFrom, this.revealTo));
  }

  private onInsertChanged(): void {
    if (this.insertRequestId.length === 0 || this.insertTabId.length === 0 ||
      this.insertValue.length === 0) return;
    if (!this.pageReady || this.editorFailureKind !== EditorFailureKind.None) {
      this.onInsertRejected('SQL editor is unavailable; insert was not applied');
      return;
    }
    try {
      this.sendCommand(insertTextCommand(this.insertRequestId, this.insertTabId,
        this.insertDocumentVersion, this.insertValue));
    } catch (error) {
      this.onInsertRejected((error as Error).message);
    }
  }

  private onExecutionChanged(): void {
    if (this.executionRequestId.length === 0 || this.executionTabId.length === 0) return;
    if (!this.pageReady || this.editorFailureKind !== EditorFailureKind.None) {
      this.onToolbarExecutionRejected('SQL editor is unavailable; execution was not started');
      return;
    }
    try {
      this.pendingToolbarExecutionRequestId = this.executionRequestId;
      this.sendCommand(requestExecutionCommand(this.executionRequestId, this.executionTabId,
        this.executionDocumentVersion, this.executionMode));
      this.clearToolbarExecutionTimer();
      const requestId = this.executionRequestId;
      this.toolbarExecutionTimerId = setTimeout((): void => {
        if (this.pendingToolbarExecutionRequestId !== requestId) return;
        this.pendingToolbarExecutionRequestId = '';
        this.toolbarExecutionTimerId = 0;
        this.onToolbarExecutionRejected('SQL editor did not acknowledge the execution request');
      }, 3000);
    } catch (error) {
      this.clearToolbarExecutionTimer();
      this.pendingToolbarExecutionRequestId = '';
      this.onToolbarExecutionRejected((error as Error).message);
    }
  }

  private onCloseChanged(): void {
    if (!this.pageReady || this.closedTabId.length === 0) return;
    this.metadataRequestEpoch++;
    this.pendingExecution = null;
    this.clearToolbarExecutionTimer();
    this.pendingToolbarExecutionRequestId = '';
    this.metadataGeneration = 0;
    this.contextSequence++;
    const close = closeTabCommand(this.closedTabId, this.closedTabVersion);
    const activate = activateTabCommand(this.tabId, this.initialText, this.documentVersion,
      this.initialSelectionAnchor, this.initialSelectionHead,
      this.initialScrollLeft, this.initialScrollTop);
    const dialect = dialectContextCommand('dialect-' + this.tabId + '-' + this.contextSequence,
      this.tabId, this.documentVersion, this.codeMirrorDialect, this.formatterLanguage,
      this.defaultSchema, this.defaultDelimiter, this.supportsDelimiterCommand,
      this.keywordCase, '');
    this.sendCommands([close, activate, dialect]);
    this.sendEditorPreferences();
    this.sendServerDiagnostics();
    this.refreshCompletionMetadata(this.defaultSchema, '', this.documentVersion);
  }

  private activateCurrentTab(): void {
    this.metadataRequestEpoch++;
    this.metadataGeneration = 0;
    const command = activateTabCommand(this.tabId, this.initialText, this.documentVersion,
      this.initialSelectionAnchor, this.initialSelectionHead,
      this.initialScrollLeft, this.initialScrollTop);
    this.activationSequence++;
    command.requestId = command.requestId + '-' + this.activationSequence;
    if (this.editorRecovering) this.recoveryRequestId = command.requestId;
    this.contextSequence++;
    const dialect = dialectContextCommand('dialect-' + this.tabId + '-' + this.contextSequence,
      this.tabId, this.documentVersion, this.codeMirrorDialect, this.formatterLanguage,
      this.defaultSchema, this.defaultDelimiter, this.supportsDelimiterCommand,
      this.keywordCase, '');
    this.sendCommands([command, dialect]);
    this.sendEditorPreferences();
    this.sendServerDiagnostics();
    this.refreshCompletionMetadata(this.defaultSchema, '', this.documentVersion);
  }

  private sendEditorPreferences(): void {
    this.sendThemePreference();
    this.sendKeymapPreference();
    this.sendLanguagePreference();
  }

  private sendLanguagePreference(): void {
    this.contextSequence++;
    this.sendCommand(languageCommand('preference-language-' + this.contextSequence, this.tabId,
      this.documentVersion, this.appLanguage));
  }

  private sendThemePreference(): void {
    this.contextSequence++;
    this.sendCommand(themeCommand('preference-theme-' + this.contextSequence, this.tabId,
      this.documentVersion, this.resolvedTheme));
  }

  private sendKeymapPreference(): void {
    this.contextSequence++;
    this.sendCommand(keymapCommand('preference-keymap-' + this.contextSequence, this.tabId,
      this.documentVersion, this.tabKeyBehavior));
  }

  private sendServerDiagnostics(): void {
    this.contextSequence++;
    try {
      this.sendCommand(diagnosticsCommand('diagnostics-' + this.contextSequence, this.tabId,
        this.documentVersion, this.diagnosticsJson));
    } catch (error) {
      this.onServerDiagnosticsRejected('Server diagnostic could not be displayed');
    }
  }

  private refreshCompletionMetadata(schema: string, objectName: string, documentVersion: number): void {
    const requestEpoch = this.metadataRequestEpoch;
    this.loadCompletionMetadata(schema, objectName).then(
      (metadataJson: string): void => {
        if (!this.pageReady || requestEpoch !== this.metadataRequestEpoch) return;
        if (metadataJson.length > 4 * 1024 * 1024) {
          Logger.w(AppLogTag.App, 'completion metadata snapshot rejected: payload too large');
          return;
        }
        this.sendDialectContext(metadataJson, documentVersion);
      },
      (error: Object): void => {
        Logger.w(AppLogTag.App, 'completion metadata unavailable');
      }
    );
  }

  private sendDialectContext(metadataJson: string, documentVersion: number): void {
    if (metadataJson.length > 0) {
      let envelope: CompletionMetadataEnvelope;
      try {
        envelope = JSON.parse(metadataJson) as CompletionMetadataEnvelope;
      } catch (error) {
        Logger.w(AppLogTag.App, 'completion metadata snapshot rejected: invalid JSON');
        return;
      }
      if (envelope.v !== 1 || !Number.isSafeInteger(envelope.generation) || envelope.generation < 1 ||
        envelope.schema !== this.defaultSchema) {
        Logger.w(AppLogTag.App, 'completion metadata snapshot rejected: invalid envelope');
        return;
      }
      if (envelope.generation < this.metadataGeneration) return;
      this.metadataGeneration = envelope.generation;
    }
    this.contextSequence++;
    this.sendCommand(dialectContextCommand('dialect-' + this.tabId + '-' + this.contextSequence,
      this.tabId, documentVersion, this.codeMirrorDialect, this.formatterLanguage, this.defaultSchema,
      this.defaultDelimiter, this.supportsDelimiterCommand, this.keywordCase, metadataJson));
  }

  private sendCommand(command: EditorCommand): void {
    this.sendCommands([command]);
  }

  private sendCommands(commands: EditorCommand[]): void {
    if (!this.pageReady) {
      return;
    }
    try {
      const pageEpoch = this.pageEpoch;
      let script = '';
      for (const command of commands) {
        const json = JSON.stringify(command);
        const encoded = new util.Base64Helper().encodeToStringSync(new util.TextEncoder().encodeInto(json));
        script += "window.OrcaSqlEditor.receiveBase64('" + encoded + "');";
      }
      this.controller.runJavaScript(script).catch((error: Object): void => {
        if (pageEpoch !== this.pageEpoch) return;
        Logger.e(AppLogTag.App, 'editor command failed error=' + Logger.errorToken(error));
        this.markEditorFailure(EditorFailureKind.Bridge);
      });
    } catch (error) {
      Logger.e(AppLogTag.App, 'editor command encode failed error=' + Logger.errorToken(error as Object));
      this.markEditorFailure(EditorFailureKind.Bridge);
    }
  }

  private requestPersistenceSnapshot(requestId: string): void {
    if (!this.pageReady) return;
    this.sendCommand(snapshotCommand(this.tabId, this.documentVersion, requestId));
  }

  private clearToolbarExecutionTimer(): void {
    if (this.toolbarExecutionTimerId === 0) return;
    clearTimeout(this.toolbarExecutionTimerId);
    this.toolbarExecutionTimerId = 0;
  }

  private failureDescription(): string {
    let message = $r('app.string.editor_unresponsive');
    if (this.editorFailureKind === EditorFailureKind.Load) message = $r('app.string.editor_load_failed');
    else if (this.editorFailureKind === EditorFailureKind.Render) message = $r('app.string.editor_render_failed');
    else if (this.editorFailureKind === EditorFailureKind.Bridge) message = $r('app.string.editor_bridge_failed');
    return localizedText(this.appLanguage, $r('app.string.editor_snapshot_preserved'),
      localizedText(this.appLanguage, message));
  }

  aboutToAppear(): void {
    this.resolvedTheme = resolvedEditorTheme(this.editorTheme, this.currentColorMode);
    const ctx = getContext(this) as common.Context;
    ctx.eventHub.on('orcasql.app.background', this.backgroundHandler);
  }

  aboutToDisappear(): void {
    this.requestPersistenceSnapshot('persist-disappear');
    const ctx = getContext(this) as common.Context;
    ctx.eventHub.off('orcasql.app.background', this.backgroundHandler);
    this.pageReady = false;
    this.pageEpoch++;
    this.metadataRequestEpoch++;
    this.pendingExecution = null;
    this.clearToolbarExecutionTimer();
    this.pendingToolbarExecutionRequestId = '';
    this.metadataGeneration = 0;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Web({ src: $rawfile('editor/index.html'), controller: this.controller })
        .width('100%')
        .height('100%')
        .darkMode(this.resolvedTheme === 'dark' ? WebDarkMode.On : WebDarkMode.Off)
        .forceDarkAccess(false)
        .backgroundColor(this.resolvedTheme === 'dark' ? '#151D24' : '#FBFCFE')
        .javaScriptAccess(true)
        .domStorageAccess(false)
        .fileAccess(false)
        .onlineImageAccess(false)
        .javaScriptProxy({
          object: this.bridgeProxy,
          name: EDITOR_PROXY_NAME,
          methodList: EDITOR_PROXY_METHODS,
          controller: this.controller
        })
        .onPageEnd((): void => {
          this.pageEpoch++;
          this.pageReady = true;
          this.activateCurrentTab();
          this.onSaveChanged();
          this.onRevealChanged();
        })
        .onErrorReceive((event: OnErrorReceiveEvent): void => {
          Logger.e(AppLogTag.App, 'editor resource load failed code=' + event.error.getErrorCode());
          this.markEditorFailure(EditorFailureKind.Load);
        })
        .onRenderExited((event: OnRenderExitedEvent): void => {
          Logger.e(AppLogTag.App, 'editor render process exited reason=' + String(event.renderExitReason));
          this.markEditorFailure(EditorFailureKind.Render);
        })
        .onRenderProcessNotResponding((data: RenderProcessNotRespondingData): void => {
          this.markEditorFailure(EditorFailureKind.Unresponsive);
        })
        .onRenderProcessResponding((): void => {
          this.recoverRespondingEditor();
        })

      if (this.editorFailureKind !== EditorFailureKind.None) {
        Column({ space: 10 }) {
          Text($r('app.string.editor_unavailable'))
            .fontSize(AppFonts.lg)
            .fontWeight(FontWeight.Bold)
            .fontColor(AppColors.err)
          Text(this.failureDescription())
            .fontSize(AppFonts.sm)
            .fontColor(AppColors.text)
            .textAlign(TextAlign.Center)
            .maxLines(3)
          Button(this.editorRecovering ? $r('app.string.reloading') : $r('app.string.reload_editor'))
            .height(34)
            .fontSize(AppFonts.sm)
            .enabled(!this.editorRecovering)
            .backgroundColor(AppColors.err)
            .fontColor(AppColors.onAccent)
            .onClick((): void => this.reloadEditor())
        }
        .width('100%')
        .height('100%')
        .padding(24)
        .justifyContent(FlexAlign.Center)
        .backgroundColor(AppColors.errBg)
      }
    }
    .width('100%')
    .height('100%')
  }
}