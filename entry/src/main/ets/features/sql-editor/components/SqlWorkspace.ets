import { util } from '@kit.ArkTS';
import { QueryOptions } from '@arkdb/mysql';
import { AppColors, AppFonts } from '../../../shared/theme/Tokens';
import { EngineRpcClient, StatementExecutionHandle, TestResult } from '../../../infrastructure/rpc/EngineRpcClient';
import { ResultCodec } from '../../../infrastructure/rpc/ResultCodec';
import { RpcEvent, RpcResponse } from '../../../infrastructure/rpc/RpcMessages';
import { EditorBridgeEvent, EditorExecutionRequest } from '../model/EditorBridgeMessages';
import { CodeEditorHost } from './CodeEditorHost';

@Component
export struct SqlWorkspace {
  @Prop profileId: string;
  @Prop profileName: string;
  @Prop schema: string;
  @State private editorStatus: string = 'Loading local editor...';
  @State private loadedRows: number = 0;
  @State private running: boolean = false;
  openEditorSession: (sessionId: string, tabId: string) => Promise<TestResult> =
    (sessionId: string, tabId: string): Promise<TestResult> => Promise.resolve(new TestResult());
  executeStatement: (sessionId: string, runId: string, statementId: string, sql: string,
    options: QueryOptions, onEvent: (event: RpcEvent) => void) => StatementExecutionHandle | null =
    (sessionId: string, runId: string, statementId: string, sql: string,
      options: QueryOptions, onEvent: (event: RpcEvent) => void): StatementExecutionHandle | null => null;
  closeEditorSession: (sessionId: string) => Promise<void> =
    (sessionId: string): Promise<void> => Promise.resolve();

  private sessionReady: boolean = false;
  private sessionOpening: Promise<TestResult> | null = null;
  private activeExecution: StatementExecutionHandle | null = null;

  private initialSql(): string {
    const context = this.schema.length > 0 ? this.schema : 'your database';
    return '-- ' + this.profileName + ' / ' + context + '\n' +
      '\nSELECT 1;';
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
    const sql = (request.to > request.from ? request.text.substring(request.from, request.to) : request.text).trim();
    if (sql.length === 0) {
      this.editorStatus = 'Nothing to execute';
      return;
    }
    this.running = true;
    this.loadedRows = 0;
    this.editorStatus = 'Opening editor session...';
    this.ensureSession()
      .then((result: TestResult): void => {
        if (!result.ok) {
          throw new Error(result.errorMessage.length > 0 ? result.errorMessage : 'Editor session failed to open');
        }
        this.beginExecution(sql);
      })
      .catch((error: Object): void => {
        this.running = false;
        this.editorStatus = (error as Error).message;
      });
  }

  private beginExecution(sql: string): void {
    const runId = util.generateRandomUUID(true);
    const statementId = util.generateRandomUUID(true);
    const options = new QueryOptions();
    options.maxRows = 1000;
    let execution: StatementExecutionHandle | null = null;
    execution = this.executeStatement(this.sessionId(), runId, statementId, sql, options,
      (event: RpcEvent): void => {
        this.onStreamEvent(event, execution);
      });
    if (execution === null) {
      this.running = false;
      this.editorStatus = 'Execution service is unavailable';
      return;
    }
    this.activeExecution = execution;
    this.editorStatus = 'Running...';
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
        this.editorStatus = 'Receiving result ' + (event.resultIndex + 1) + '...';
      } else if (event.event === 'rowChunk') {
        const rows = ResultCodec.decodeRows(event.dataJson);
        this.loadedRows = this.loadedRows + rows.length;
        this.editorStatus = 'Streaming ' + this.loadedRows + ' rows...';
        if (execution !== null) {
          execution.acknowledge(event.sequence);
        }
      } else if (event.event === 'resultEnd') {
        this.editorStatus = 'Finalizing ' + this.loadedRows + ' rows...';
      }
    } catch (error) {
      this.sessionReady = false;
      this.editorStatus = 'Result protocol error; closing editor session';
      this.closeEditorSession(this.sessionId()).catch((closeError: Object): void => {});
    }
  }

  private finishExecution(requestId: number, response: RpcResponse): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    this.running = false;
    if (response.ok) {
      this.editorStatus = 'Completed · ' + this.loadedRows + ' rows';
    } else {
      this.editorStatus = response.errorMessage.length > 0 ? response.errorMessage : 'Statement failed';
    }
  }

  private failExecution(requestId: number, message: string): void {
    if (this.activeExecution === null || this.activeExecution.requestId !== requestId) {
      return;
    }
    this.activeExecution = null;
    this.running = false;
    this.editorStatus = message;
  }

  aboutToDisappear(): void {
    if (this.sessionReady || this.sessionOpening !== null || this.activeExecution !== null) {
      this.closeEditorSession(this.sessionId()).catch((error: Object): void => {});
    }
    this.sessionReady = false;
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
        onEditorEvent: (event: EditorBridgeEvent): void => { this.onEditorEvent(event); },
        onExecuteRequested: (request: EditorExecutionRequest): void => { this.onExecute(request); },
        onExecuteRejected: (message: string): void => { this.editorStatus = message; }
      })
        .layoutWeight(1)
        .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppColors.panel)
  }
}