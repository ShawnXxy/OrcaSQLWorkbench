import { RpcEvent, RpcRequest, RpcResponse } from './RpcMessages';

export class PendingRpcRequest {
  id: number;
  op: string;
  resolve: (response: RpcResponse) => void;
  reject: (error: Object) => void;
  onEvent?: (event: RpcEvent) => void;
  started: number;
  timerId: number;
  profileId: string = '';
  sessionId: string = '';
  sessionKind: string = '';
  runId: string = '';
  statementId: string = '';
  private nextRowChunkSequence: number = 1;
  private nextResultIndex: number = 0;
  private activeResultIndex: number = -1;
  private activeResultSetId: string = '';

  constructor(id: number, op: string, resolve: (response: RpcResponse) => void,
    reject: (error: Object) => void, started: number, timerId: number,
    onEvent?: (event: RpcEvent) => void, request?: RpcRequest) {
    this.id = id;
    this.op = op;
    this.resolve = resolve;
    this.reject = reject;
    this.started = started;
    this.timerId = timerId;
    this.onEvent = onEvent;
    if (request !== undefined) {
      this.profileId = request.profileId;
      this.sessionId = request.sessionId;
      this.sessionKind = request.sessionKind;
      this.runId = request.runId;
      this.statementId = request.statementId;
    }
  }

  matchesResponse(response: RpcResponse): boolean {
    return response.op === this.op &&
      response.profileId === this.profileId &&
      response.sessionId === this.sessionId &&
      response.sessionKind === this.sessionKind &&
      response.runId === this.runId &&
      response.statementId === this.statementId &&
      (this.op !== 'executeStatement' || this.activeResultSetId.length === 0 || !response.ok);
  }

  matchesEvent(event: RpcEvent): boolean {
    return event.op === this.op &&
      event.profileId === this.profileId &&
      event.sessionId === this.sessionId &&
      event.sessionKind === this.sessionKind &&
      event.runId === this.runId &&
      event.statementId === this.statementId;
  }

  acceptEventLifecycle(event: RpcEvent): boolean {
    if (event.event === 'progress') return true;
    if (event.event === 'resultStart') {
      if (this.activeResultSetId.length > 0 || event.resultIndex !== this.nextResultIndex) {
        return false;
      }
      this.activeResultSetId = event.resultSetId;
      this.activeResultIndex = event.resultIndex;
      return true;
    }
    if (event.resultSetId !== this.activeResultSetId ||
      event.resultIndex !== this.activeResultIndex) {
      return false;
    }
    if (event.event === 'rowChunk') {
      if (event.sequence !== this.nextRowChunkSequence) return false;
      this.nextRowChunkSequence++;
      return true;
    }
    if (event.event === 'resultEnd') {
      this.activeResultSetId = '';
      this.activeResultIndex = -1;
      this.nextResultIndex++;
      return true;
    }
    return false;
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