import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { Logger, LogTag } from '@arkdb/mysql';
import { activateTabCommand, snapshotCommand, EditorBridgeEvent, EditorCommand,
  EditorExecutePayload, EditorExecutionRequest, EditorSnapshotPayload } from '../model/EditorBridgeMessages';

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
  @Prop tabId: string;
  @Prop initialText: string;
  @Prop documentVersion: number;
  onEditorEvent: (event: EditorBridgeEvent) => void = (event: EditorBridgeEvent): void => {};
  onExecuteRequested: (request: EditorExecutionRequest) => void =
    (request: EditorExecutionRequest): void => {};
  onExecuteRejected: (message: string) => void = (message: string): void => {};

  private controller: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: EditorEventProxy = new EditorEventProxy((payload: string): void => {
    this.handleEditorEvent(payload);
  });
  private pageReady: boolean = false;
  private pendingExecution: EditorExecutionRequest | null = null;
  private snapshotSequence: number = 0;

  private handleEditorEvent(payload: string): void {
    try {
      const event = JSON.parse(payload) as EditorBridgeEvent;
      if (event.event === 'executeRequested') {
        this.requestExecutionSnapshot(event);
      } else if (event.event === 'snapshot') {
        this.completeExecutionSnapshot(event);
      }
      this.onEditorEvent(event);
    } catch (error) {
      Logger.w(LogTag.App, 'editor bridge event rejected: ' + (error as Error).message);
    }
  }

  private requestExecutionSnapshot(event: EditorBridgeEvent): void {
    const payload = event.payload as EditorExecutePayload;
    if (typeof payload.mode !== 'string' || typeof payload.from !== 'number' || typeof payload.to !== 'number') {
      throw new Error('Invalid execution request payload.');
    }
    const request = new EditorExecutionRequest();
    request.tabId = event.tabId;
    request.documentVersion = event.documentVersion;
    request.mode = payload.mode;
    request.from = payload.from;
    request.to = payload.to;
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
    pending.text = payload.text;
    if (pending.from < 0 || pending.to < pending.from || pending.to > pending.text.length) {
      this.pendingExecution = null;
      throw new Error('Execution range is outside the editor document.');
    }
    this.pendingExecution = null;
    this.onExecuteRequested(pending);
  }

  private activateInitialTab(): void {
    const command = activateTabCommand(this.tabId, this.initialText, this.documentVersion);
    this.sendCommand(command);
  }

  private sendCommand(command: EditorCommand): void {
    if (!this.pageReady) {
      return;
    }
    try {
      const json = JSON.stringify(command);
      const encoded = new util.Base64Helper().encodeToStringSync(new util.TextEncoder().encodeInto(json));
      const script = "window.OrcaSqlEditor.receiveBase64('" + encoded + "')";
      this.controller.runJavaScript(script).catch((error: Object): void => {
        Logger.e(LogTag.App, 'editor command failed: ' + (error as Error).message);
      });
    } catch (error) {
      Logger.e(LogTag.App, 'editor command encode failed: ' + (error as Error).message);
    }
  }

  build() {
    Web({ src: $rawfile('editor/index.html'), controller: this.controller })
      .width('100%')
      .height('100%')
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
        this.pageReady = true;
        this.activateInitialTab();
      })
  }
}