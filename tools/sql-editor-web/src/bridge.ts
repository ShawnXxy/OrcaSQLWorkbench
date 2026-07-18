import { EditorEvent } from './protocol';

interface ArkTsProxy { postMessage(payload: string): void; }

declare global {
  interface Window {
    orcasqlHost?: ArkTsProxy;
  }
}

export class EditorBridge {
  private port: MessagePort | null = null;

  constructor(private readonly receiveCommand: (command: unknown) => void) {
    window.addEventListener('message', (message: MessageEvent) => {
      if (message.ports.length > 0) {
        this.attachPort(message.ports[0]);
        return;
      }
      this.receiveCommand(message.data);
    });
  }

  emit(event: EditorEvent): void {
    if (this.port !== null) {
      this.port.postMessage(event);
      return;
    }
    const serialized = JSON.stringify(event);
    if (window.orcasqlHost?.postMessage !== undefined) {
      window.orcasqlHost.postMessage(serialized);
      return;
    }
    if (window.location.protocol === 'file:') {
      window.dispatchEvent(new CustomEvent('orcasql:outbound', { detail: event }));
    }
  }

  private attachPort(port: MessagePort): void {
    this.port?.close();
    this.port = port;
    this.port.onmessage = (message: MessageEvent) => this.receiveCommand(message.data);
    this.port.start();
  }
}