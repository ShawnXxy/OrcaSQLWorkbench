import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { Logger, LogTag } from '@arkdb/mysql';
import { activateTabCommand, EditorBridgeEvent, EditorCommand } from '../model/EditorBridgeMessages';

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

  private controller: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: EditorEventProxy = new EditorEventProxy((payload: string): void => {
    this.handleEditorEvent(payload);
  });
  private pageReady: boolean = false;

  private handleEditorEvent(payload: string): void {
    try {
      const event = JSON.parse(payload) as EditorBridgeEvent;
      this.onEditorEvent(event);
    } catch (error) {
      Logger.w(LogTag.App, 'editor bridge event rejected: ' + (error as Error).message);
    }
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