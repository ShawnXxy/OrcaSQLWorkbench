import { RpcEvent, RpcResponse } from './RpcMessages';

export class PendingRpcRequest {
  id: number;
  op: string;
  resolve: (response: RpcResponse) => void;
  reject: (error: Object) => void;
  onEvent?: (event: RpcEvent) => void;
  started: number;
  timerId: number;

  constructor(id: number, op: string, resolve: (response: RpcResponse) => void,
    reject: (error: Object) => void, started: number, timerId: number,
    onEvent?: (event: RpcEvent) => void) {
    this.id = id;
    this.op = op;
    this.resolve = resolve;
    this.reject = reject;
    this.started = started;
    this.timerId = timerId;
    this.onEvent = onEvent;
  }
}

export class PendingRpcRegistry {
  private requests: Map<number, PendingRpcRequest> = new Map();

  get size(): number {
    return this.requests.size;
  }

  add(request: PendingRpcRequest): void {
    if (!Number.isSafeInteger(request.id) || request.id < 1 || request.op.length === 0 ||
      this.requests.has(request.id)) {
      throw new Error('A unique pending RPC identity is required.');
    }
    this.requests.set(request.id, request);
  }

  get(id: number): PendingRpcRequest | null {
    const request = this.requests.get(id);
    return request !== undefined ? request : null;
  }

  take(id: number): PendingRpcRequest | null {
    const request = this.get(id);
    if (request !== null) this.requests.delete(id);
    return request;
  }

  drain(): PendingRpcRequest[] {
    const requests: PendingRpcRequest[] = [];
    this.requests.forEach((request: PendingRpcRequest): void => {
      requests.push(request);
    });
    this.requests.clear();
    return requests;
  }
}