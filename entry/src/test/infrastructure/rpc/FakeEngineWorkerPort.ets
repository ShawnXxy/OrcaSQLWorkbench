import { ErrorEvent, MessageEvents } from '@kit.ArkTS';
import { EngineWorkerPort } from '../../../main/ets/infrastructure/rpc/EngineWorkerPort';
import { RpcRequest } from '../../../main/ets/infrastructure/rpc/RpcMessages';

class FakeMessageEvents implements MessageEvents {
  readonly type: string = 'message';
  readonly timeStamp: number = 0;
  readonly data: Object;

  constructor(data: Object) {
    this.data = data;
  }
}

class FakeErrorEvent implements ErrorEvent {
  readonly type: string = 'error';
  readonly timeStamp: number = 0;
  readonly message: string;
  readonly filename: string = '';
  readonly lineno: number = 0;
  readonly colno: number = 0;
  readonly error: Object;

  constructor(message: string) {
    this.message = message;
    this.error = new Error(message);
  }
}

export class FakeEngineWorkerPort extends EngineWorkerPort {
  private messageHandler: (event: MessageEvents) => void = (event: MessageEvents): void => {};
  private errorHandler: (event: ErrorEvent) => void = (event: ErrorEvent): void => {};
  private messageErrorHandler: (event: MessageEvents) => void = (event: MessageEvents): void => {};
  private exitHandler: (code: number) => void = (code: number): void => {};
  private posted: RpcRequest[] = [];
  private terminations: number = 0;
  private rejectNextPost: boolean = false;

  setMessageHandler(handler: (event: MessageEvents) => void): void {
    this.messageHandler = handler;
  }

  setErrorHandler(handler: (event: ErrorEvent) => void): void {
    this.errorHandler = handler;
  }

  setMessageErrorHandler(handler: (event: MessageEvents) => void): void {
    this.messageErrorHandler = handler;
  }

  setExitHandler(handler: (code: number) => void): void {
    this.exitHandler = handler;
  }

  postMessage(message: RpcRequest): void {
    if (this.rejectNextPost) {
      this.rejectNextPost = false;
      throw new Error('Fake Worker post failed.');
    }
    this.posted.push(message);
  }

  terminate(): void {
    this.terminations++;
  }

  emitMessage(data: Object): void {
    this.messageHandler(new FakeMessageEvents(data));
  }

  emitError(message: string): void {
    this.errorHandler(new FakeErrorEvent(message));
  }

  emitMessageError(): void {
    this.messageErrorHandler(new FakeMessageEvents(new Error('Fake Worker message error.')));
  }

  emitExit(code: number): void {
    this.exitHandler(code);
  }

  failNextPost(): void {
    this.rejectNextPost = true;
  }

  postedCount(): number {
    return this.posted.length;
  }

  postedRequest(index: number): RpcRequest {
    return this.posted[index];
  }

  terminationCount(): number {
    return this.terminations;
  }
}
