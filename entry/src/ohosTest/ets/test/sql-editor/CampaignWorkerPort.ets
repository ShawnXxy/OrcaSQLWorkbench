import { ErrorEvent, MessageEvents } from '@kit.ArkTS';
import { EngineRpcTimerPort } from '../../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { EngineWorkerPort } from '../../../../main/ets/infrastructure/rpc/EngineWorkerPort';
import { RpcRequest } from '../../../../main/ets/infrastructure/rpc/RpcMessages';

export enum CampaignWorkerFailure {
  Exit,
  Error,
  MessageError
}

class CampaignMessage implements MessageEvents {
  readonly type: string = 'message';
  readonly timeStamp: number = 0;
  readonly data: Object;

  constructor(data: Object) {
    this.data = data;
  }
}

class CampaignError implements ErrorEvent {
  readonly type: string = 'error';
  readonly timeStamp: number = 0;
  readonly message: string = 'Injected campaign Worker failure.';
  readonly filename: string = '';
  readonly lineno: number = 0;
  readonly colno: number = 0;
  readonly error: Object = new Error('Injected campaign Worker failure.');
}

export class CampaignWorkerPort extends EngineWorkerPort {
  private onMessage: (event: MessageEvents) => void = (event: MessageEvents): void => {};
  private onError: (event: ErrorEvent) => void = (event: ErrorEvent): void => {};
  private onMessageError: (event: MessageEvents) => void = (event: MessageEvents): void => {};
  private onExit: (code: number) => void = (code: number): void => {};
  private posted: RpcRequest[] = [];
  terminations: number = 0;

  setMessageHandler(handler: (event: MessageEvents) => void): void { this.onMessage = handler; }
  setErrorHandler(handler: (event: ErrorEvent) => void): void { this.onError = handler; }
  setMessageErrorHandler(handler: (event: MessageEvents) => void): void { this.onMessageError = handler; }
  setExitHandler(handler: (code: number) => void): void { this.onExit = handler; }

  postMessage(message: RpcRequest): void {
    if (this.posted.length >= 32) throw new Error('Campaign Worker request bound exceeded.');
    this.posted.push(message);
  }

  terminate(): void { this.terminations++; }
  postedCount(): number { return this.posted.length; }
  request(index: number): RpcRequest { return this.posted[index]; }

  emit(data: Object): void { this.onMessage(new CampaignMessage(data)); }

  fail(kind: CampaignWorkerFailure): void {
    if (kind === CampaignWorkerFailure.Exit) this.onExit(1);
    else if (kind === CampaignWorkerFailure.Error) this.onError(new CampaignError());
    else this.onMessageError(new CampaignMessage(new Error('Injected message failure.')));
  }
}

export class CampaignRpcTimers implements EngineRpcTimerPort {
  nowMs(): number {
    return 1000;
  }

  private sequence: number = 0;
  private callbacks: Map<number, () => void> = new Map<number, () => void>();

  schedule(handler: () => void, timeoutMs: number): number {
    const id = ++this.sequence;
    this.callbacks.set(id, handler);
    return id;
  }

  cancel(timerId: number): void { this.callbacks.delete(timerId); }
  pendingCount(): number { return this.callbacks.size; }

  fireAll(): number {
    const pending: (() => void)[] = [];
    this.callbacks.forEach((handler: () => void): void => { pending.push(handler); });
    this.callbacks.clear();
    for (const handler of pending) handler();
    return pending.length;
  }
}
