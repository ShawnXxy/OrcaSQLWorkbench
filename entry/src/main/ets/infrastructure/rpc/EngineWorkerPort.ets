import { ErrorEvent, MessageEvents, worker } from '@kit.ArkTS';
import { RpcRequest } from './RpcMessages';

export abstract class EngineWorkerPort {
  abstract setMessageHandler(handler: (event: MessageEvents) => void): void;
  abstract setErrorHandler(handler: (event: ErrorEvent) => void): void;
  abstract setMessageErrorHandler(handler: (event: MessageEvents) => void): void;
  abstract setExitHandler(handler: (code: number) => void): void;
  abstract postMessage(message: RpcRequest): void;
  abstract terminate(): void;
}

export class ThreadEngineWorkerPort extends EngineWorkerPort {
  private worker: worker.ThreadWorker;

  constructor(scriptUrl: string) {
    super();
    this.worker = new worker.ThreadWorker(scriptUrl);
  }

  setMessageHandler(handler: (event: MessageEvents) => void): void {
    this.worker.onmessage = handler;
  }

  setErrorHandler(handler: (event: ErrorEvent) => void): void {
    this.worker.onerror = handler;
  }

  setMessageErrorHandler(handler: (event: MessageEvents) => void): void {
    this.worker.onmessageerror = handler;
  }

  setExitHandler(handler: (code: number) => void): void {
    this.worker.onexit = handler;
  }

  postMessage(message: RpcRequest): void {
    this.worker.postMessage(message);
  }

  terminate(): void {
    this.worker.terminate();
  }
}
