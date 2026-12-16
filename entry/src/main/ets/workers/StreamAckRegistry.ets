class PendingChunkAck {
  requestId: number;
  sessionId: string;
  sequence: number;
  resolve: () => void;
  reject: (error: Object) => void;

  constructor(requestId: number, sessionId: string, sequence: number,
    resolve: () => void, reject: (error: Object) => void) {
    this.requestId = requestId;
    this.sessionId = sessionId;
    this.sequence = sequence;
    this.resolve = resolve;
    this.reject = reject;
  }
}

export class StreamAckRegistry {
  private waiters: Map<number, PendingChunkAck> = new Map();
  private releasedRequests: Map<number, string> = new Map();

  get size(): number {
    return this.waiters.size;
  }

  wait(requestId: number, sessionId: string, sequence: number): Promise<void> {
    const releasedSession = this.releasedRequests.get(requestId);
    if (releasedSession !== undefined) {
      if (releasedSession.length === 0 || releasedSession === sessionId) return Promise.resolve();
      return Promise.reject(new Error('Released result chunk session does not match.'));
    }
    if (this.waiters.has(requestId)) {
      return Promise.reject(new Error('A result chunk is already awaiting acknowledgement.'));
    }
    return new Promise<void>((resolve: () => void, reject: (error: Object) => void): void => {
      this.waiters.set(requestId, new PendingChunkAck(requestId, sessionId, sequence, resolve, reject));
    });
  }

  acknowledge(requestId: number, sequence: number): boolean {
    const waiter = this.waiters.get(requestId);
    if (waiter === undefined || waiter.sequence !== sequence) {
      return false;
    }
    this.waiters.delete(requestId);
    waiter.resolve();
    return true;
  }

  releaseRequest(requestId: number, sessionId: string = ''): boolean {
    const waiter = this.waiters.get(requestId);
    const alreadyReleased = this.releasedRequests.has(requestId);
    if (!alreadyReleased) {
      this.releasedRequests.set(requestId,
        waiter !== undefined ? waiter.sessionId : sessionId);
    }
    if (waiter !== undefined) {
      this.waiters.delete(requestId);
      waiter.resolve();
    }
    return !alreadyReleased || waiter !== undefined;
  }

  rejectRequest(requestId: number, reason: string): boolean {
    const released = this.releasedRequests.delete(requestId);
    const waiter = this.waiters.get(requestId);
    if (waiter === undefined) {
      return released;
    }
    this.waiters.delete(requestId);
    waiter.reject(new Error(reason));
    return true;
  }

  rejectSession(sessionId: string, reason: string): void {
    const requestIds: number[] = [];
    this.waiters.forEach((waiter: PendingChunkAck): void => {
      if (waiter.sessionId === sessionId) {
        requestIds.push(waiter.requestId);
      }
    });
    for (const requestId of requestIds) {
      this.rejectRequest(requestId, reason);
    }
    const releasedRequestIds: number[] = [];
    this.releasedRequests.forEach((releasedSession: string, requestId: number): void => {
      if (releasedSession === sessionId) releasedRequestIds.push(requestId);
    });
    for (const requestId of releasedRequestIds) this.releasedRequests.delete(requestId);
  }
}