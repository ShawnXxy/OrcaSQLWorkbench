import { util } from '@kit.ArkTS';
import { QueryOptions } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { StatementExecutionHandle, TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { RpcEvent, RpcResponse } from '../../../infrastructure/rpc/RpcMessages';
import { EditorBridgeEvent, EditorExecutionRequest, EditorExecutionStatement } from '../model/EditorBridgeMessages';
import { SqlDialectProfile } from '../model/SqlDialectProfile';
import { decodeExecutionSummary, decodeResultEnd, decodeResultStart } from '../services/ResultEventCodec';
import { requireSqlDialectProfile } from '../services/SqlDialectRegistry';
import { WorkspaceResultStore } from '../services/WorkspaceResultStore';
import { CodeEditorHost } from './CodeEditorHost';
import { ResultPane } from './ResultPane';

@Component
export struct SqlWorkspace {
  @Prop profileId: string;
  @Prop profileName: string;
  @Prop driverId: string;
  @Prop schema: string;
  @State private editorStatus: string = 'Loading local editor...';
  @State private loadedRows: number = 0;
  @State private running: boolean = false;
  @State private resultRevision: number = 0;
  @State private retentionBlocked: boolean = false;
  openEditorSession: (sessionId: string, tabId: string) => Promise<TestResult> =
    (sessionId: string, tabId: string): Promise<TestResult> => Promise.resolve(new TestResult());
  executeStatement: (sessionId: string, runId: string, statementId: string, sql: string,
    options: QueryOptions, onEvent: (event: RpcEvent) => void) => StatementExecutionHandle | null =
    (sessionId: string, runId: string, statementId: string, sql: string,
      options: QueryOptions, onEvent: (event: RpcEvent) => void): StatementExecutionHandle | null => null;
  closeEditorSession: (sessionId: string) => Promise<void> =
    (sessionId: string): Promise<void> => Promise.resolve();
  loadCompletionMetadata: (schema: string, objectName: string) => Promise<string> =
    (schema: string, objectName: string): Promise<string> => Promise.resolve('');

  private sessionReady: boolean = false;
  private sessionOpening: Promise<TestResult> | null = null;
  private activeExecution: StatementExecutionHandle | null = null;
  private runId: string = '';
  private runStatements: EditorExecutionStatement[] = [];
  private nextStatementIndex: number = 0;
  private activeStatementIndex: number = -1;
  private activeStatementId: string = '';
  private lifecycleVersion: number = 0;
  private resultStore: WorkspaceResultStore = new WorkspaceResultStore();
  private pendingChunkEvent: RpcEvent | null = null;
  private pendingChunkExecution: StatementExecutionHandle | null = null;

  private initialSql(): string {
    const context = this.schema.length > 0 ? this.schema : 'your database';
    return '-- ' + this.profileName + ' / ' + context + '\n' +
      '\nSELECT 1;';
  }

  private dialectProfile(): SqlDialectProfile {
    return requireSqlDialectProfile(this.driverId);
  }

  private onEditorEvent(event: EditorBridgeEvent): void {
    if (event.event === 'ready') {
      this.editorStatus = 'MySQL editor ready';
    } else if (event.event === 'documentChanged') {
      this.editorStatus = 'Draft changed locally';
    } else if (event.event === 'executeRequested') {
      this.editorStatus = 'Preparing statement...';
    } else if (event.event === 'bridgeError') {
      this.editorStatus = 'Editor bridge error';
    }
  }

  private tabId(): string {
    return 'query-' + this.profileId;
  }

  private sessionId(): string {
    return 'editor:' + this.profileId + ':' + this.tabId();
  }

  private ensureSession(): Promise<TestResult> {
    if (this.sessionReady) {
      const ready = new TestResult();
      ready.ok = true;
      return Promise.resolve(ready);
    }
    if (this.sessionOpening !== null) {
      return this.sessionOpening;
    }
    const opening = this.openEditorSession(this.sessionId(), this.tabId());
    this.sessionOpening = opening;
    return opening.then(
      (result: TestResult): TestResult => {
        this.sessionOpening = null;
        this.sessionReady = result.ok;
        return result;
      },
      (error: Object): TestResult => {
        this.sessionOpening = null;
        throw error as Error;
      }
    );
  }

  private onExecute(request: EditorExecutionRequest): void {
    if (this.running) {
      this.editorStatus = 'A statement is already running';
      return;
    }
    if (request.statements.length === 0) {
      this.editorStatus = 'Nothing to execute';
      return;
    }
    const lifecycle = this.lifecycleVersion;
    this.running = true;
    this.loadedRows = 0;
    this.editorStatus = 'Opening editor session...';
    this.ensureSession()
      .then((result: TestResult): void => {
        if (lifecycle !== this.lifecycleVersion) {
          return;
        }
        if (!result.ok) {
          throw new Error(result.errorMessage.length > 0 ? result.errorMessage : 'Editor session failed to open');
        }
        this.beginRun(request.statements);
      })
      .catch((error: Object): void => {
        if (lifecycle !== this.lifecycleVersion) {
          return;
        }
        this.running = false;
        this.editorStatus = (error as Error).message;
      });
  }

  private beginRun(statements: EditorExecutionStatement[]): void {
    this.runId = util.generateRandomUUID(true);
    this.resultStore.beginRun(this.runId);
    this.bumpResultRevision();
    this.runStatements = statements;
    this.nextStatementIndex = 0;
    this.activeStatementIndex = -1;
    this.executeNextStatement();
  }

  private executeNextStatement(): void {
    if (this.nextStatementIndex >= this.runStatements.length) {
      const statementCount = this.runStatements.length;
      this.clearRun();
      this.running = false;
      this.editorStatus = 'Completed ' + statementCount + ' statement' +
        (statementCount === 1 ? '' : 's') + ' · ' + this.loadedRows + ' rows';
      return;
    }
    this.activeStatementIndex = this.nextStatementIndex;
    this.nextStatementIndex++;
    const statement = this.runStatements[this.activeStatementIndex];
    const statementId = util.generateRandomUUID(true);
    this.activeStatementId = statementId;
    this.resultStore.beginStatement(this.runId, statementId, statement.ordinal,
      statement.startLine, statement.endLine);
    this.bumpResultRevision();
    const options = new QueryOptions();
    options.maxRows = 1000;
    let execution: StatementExecutionHandle | null = null;
    execution = this.executeStatement(this.sessionId(), this.runId, statementId, statement.sql, options,
      (event: RpcEvent): void => {
        this.onStreamEvent(event, execution);
      });
    if (execution === null) {
      this.resultStore.failStatement(this.runId, statementId, 'protocol', 0, '',
        'Execution service is unavailable');
      this.bumpResultRevision();
      this.failRun('Execution service is unavailable');
      return;
    }
    this.activeExecution = execution;
    this.editorStatus = this.statementProgress('Running');
    execution.finalResponse.then(
      (response: RpcResponse): void => { this.finishExecution(execution!.requestId, response); },
      (error: Object): void => { this.failExecution(execution!.requestId, (error as Error).message); }
    );
  }

  private onStreamEvent(event: RpcEvent, execution: StatementExecutionHandle | null): void {
    if (this.activeExecution === null || event.requestId !== this.activeExecution.requestId) {
      return;
    }
    try {
      if (event.event === 'resultStart') {
        this.resultStore.startResult(event.runId, event.statementId, event.resultSetId,
          event.resultIndex, decodeResultStart(event.dataJson));
        this.bumpResultRevision();
        this.editorStatus = this.statementProgress('Receiving result ' + (event.resultIndex + 1));
      } else if (event.event === 'rowChunk') {
        this.processRowChunk(event, execution);
      } else if (event.event === 'resultEnd') {
        this.resultStore.finishResult(event.runId, event.statementId, event.resultSetId,
          decodeResultEnd(event.dataJson));
        this.bumpResultRevision();
        this.editorStatus = this.statementProgress('Finalizing ' + this.loadedRows + ' rows');
      }
    } catch (error) {
      this.sessionReady = false;
      this.failActiveStatement('protocol', (error as Error).message);
      this.failRun('Result protocol error; closing editor session');
      this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
    }
  }

  private processRowChunk(event: RpcEvent, execution: StatementExecutionHandle | null): void {
    const rows = ResultCodec.decodeRows(event.dataJson,
      this.resultStore.columnCount(event.runId, event.statementId, event.resultSetId));
    const decision = this.resultStore.appendChunk(event.runId, event.statementId,
      event.resultSetId, event.rowOffset, rows);
    this.bumpResultRevision();
    if (!decision.accepted) {
      this.pendingChunkEvent = event;
      this.pendingChunkExecution = execution;
      this.retentionBlocked = true;
      this.editorStatus = 'Result memory limit reached · release older results to continue';
      return;
    }
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.loadedRows = this.loadedRows + rows.length;
    this.editorStatus = this.statementProgress('Streaming ' + this.loadedRows + ' rows');
    if (execution !== null) execution.acknowledge(event.sequence);
  }

  private releaseOlderResultsAndContinue(): void {
    const event = this.pendingChunkEvent;
    const execution = this.pendingChunkExecution;
    if (event === null || execution === null) return;
    this.resultStore.releaseOtherResults(event.runId, event.statementId, event.resultSetId);
    this.bumpResultRevision();
    try {
      this.processRowChunk(event, execution);
    } catch (error) {
      this.sessionReady = false;
      this.failActiveStatement('protocol', (error as Error).message);
      this.failRun('Result protocol error; closing editor session');
      this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
    }
  }

  private toggleRunPin(runId: string): void {
    const run = this.resultStore.runById(runId);
    if (run === null) return;
    this.resultStore.setPinned(run.runId, !run.pinned);
    this.bumpResultRevision();
  }

  private finishExecution(requestId: number, response: RpcResponse): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    if (response.ok) {
      try {
        this.resultStore.finishStatement(response.runId, response.statementId,
          decodeExecutionSummary(response.dataJson));
        this.bumpResultRevision();
        this.executeNextStatement();
      } catch (error) {
        this.sessionReady = false;
        this.failActiveStatement('protocol', (error as Error).message);
        this.failRun('Result protocol error; closing editor session');
        this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
      }
    } else {
      this.resultStore.failStatement(response.runId, response.statementId, response.errorKind,
        response.errorCode, response.errorSqlState, response.errorMessage);
      this.bumpResultRevision();
      this.failRun(response.errorMessage.length > 0 ? response.errorMessage : 'Statement failed');
    }
  }

  private failExecution(requestId: number, message: string): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    this.failActiveStatement('protocol', message);
    this.failRun(message);
  }

  private failActiveStatement(errorKind: string, message: string): void {
    if (this.runId.length === 0 || this.activeStatementId.length === 0) return;
    try {
      this.resultStore.failStatement(this.runId, this.activeStatementId, errorKind, 0, '', message);
      this.bumpResultRevision();
    } catch (error) {
    }
  }

  private bumpResultRevision(): void {
    this.resultRevision = this.resultRevision + 1;
  }

  private statementProgress(action: string): string {
    return action + ' · statement ' + (this.activeStatementIndex + 1) + ' / ' + this.runStatements.length;
  }

  private failRun(message: string): void {
    const progress = this.activeStatementIndex >= 0 && this.runStatements.length > 1 ?
      ' · statement ' + (this.activeStatementIndex + 1) + ' / ' + this.runStatements.length : '';
    this.clearRun();
    this.running = false;
    this.editorStatus = message + progress;
  }

  private clearRun(): void {
    this.activeExecution = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.runId = '';
    this.runStatements = [];
    this.nextStatementIndex = 0;
    this.activeStatementIndex = -1;
    this.activeStatementId = '';
  }

  aboutToAppear(): void {
    this.lifecycleVersion++;
  }

  aboutToDisappear(): void {
    this.lifecycleVersion++;
    if (this.sessionReady || this.sessionOpening !== null || this.activeExecution !== null) {
      this.closeEditorSession(this.sessionId()).catch((error: Object): void => {});
    }
    this.sessionReady = false;
    this.sessionOpening = null;
    this.pendingChunkEvent = null;
    this.pendingChunkExecution = null;
    this.retentionBlocked = false;
    this.clearRun();
    this.running = false;
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        Text('SQL Editor')
          .fontSize(AppFonts.lg)
          .fontWeight(FontWeight.Bold)
          .fontColor(AppColors.ocean)
        Text(this.profileName + (this.schema.length > 0 ? ' / ' + this.schema : ''))
          .fontSize(AppFonts.sm)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Blank()
        Text(this.editorStatus)
          .fontSize(AppFonts.xs)
          .fontColor(AppColors.muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(38)
      .padding({ left: 12, right: 12 })
      .backgroundColor(AppColors.panel2)
      .border({ width: { bottom: 1 }, color: AppColors.border })

      CodeEditorHost({
        tabId: this.tabId(),
        initialText: this.initialSql(),
        documentVersion: 0,
        codeMirrorDialect: this.dialectProfile().codeMirrorDialect,
        formatterLanguage: this.dialectProfile().formatterLanguage,
        defaultSchema: this.schema,
        defaultDelimiter: this.dialectProfile().defaultDelimiter,
        supportsDelimiterCommand: this.dialectProfile().supportsDelimiterCommand,
        keywordCase: this.dialectProfile().keywordCase,
        loadCompletionMetadata: (schema: string, objectName: string): Promise<string> => {
          return this.loadCompletionMetadata(schema, objectName);
        },
        onEditorEvent: (event: EditorBridgeEvent): void => { this.onEditorEvent(event); },
        onExecuteRequested: (request: EditorExecutionRequest): void => { this.onExecute(request); },
        onExecuteRejected: (message: string): void => { this.editorStatus = message; }
      })
        .layoutWeight(1)
        .width('100%')

      if (this.resultRevision >= 0 && this.resultStore.activeRun() !== null) {
        ResultPane({
          store: this.resultStore,
          revision: this.resultRevision,
          retentionBlocked: this.retentionBlocked,
          onReleaseOlder: (): void => { this.releaseOlderResultsAndContinue(); },
          onTogglePin: (runId: string): void => { this.toggleRunPin(runId); }
        })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel)
  }
}