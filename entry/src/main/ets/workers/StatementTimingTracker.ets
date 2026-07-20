export enum StatementTimingPhase {
  QueueComplete = 'queueComplete',
  FirstResponse = 'firstResponse',
  Complete = 'complete'
}

export class StatementTimingProgress {
  version: number = 1;
  kind: string = 'timing';
  phase: StatementTimingPhase = StatementTimingPhase.QueueComplete;
  queueTimeMs: number = 0;
  firstResponseTimeMs: number = 0;
  fetchTimeMs: number = 0;
  totalTimeMs: number = 0;
}

export class StatementTimingTracker {
  private receivedAtMs: number;
  private executionStartedAtMs: number = -1;
  private firstResponseAtMs: number = -1;
  private completedAtMs: number = -1;

  constructor(receivedAtMs: number) {
    if (!validTime(receivedAtMs)) throw new Error('Invalid statement receipt time.');
    this.receivedAtMs = receivedAtMs;
  }

  markExecutionStarted(nowMs: number): StatementTimingProgress {
    if (!validTime(nowMs) || nowMs < this.receivedAtMs || this.executionStartedAtMs >= 0 ||
      this.completedAtMs >= 0) {
      throw new Error('Invalid statement execution start time.');
    }
    this.executionStartedAtMs = nowMs;
    return this.progress(StatementTimingPhase.QueueComplete, nowMs);
  }

  markFirstResponse(nowMs: number): StatementTimingProgress | null {
    if (this.firstResponseAtMs >= 0) return null;
    if (!validTime(nowMs) || this.executionStartedAtMs < 0 ||
      nowMs < this.executionStartedAtMs || this.completedAtMs >= 0) {
      throw new Error('Invalid statement first response time.');
    }
    this.firstResponseAtMs = nowMs;
    return this.progress(StatementTimingPhase.FirstResponse, nowMs);
  }

  complete(nowMs: number): StatementTimingProgress {
    if (!validTime(nowMs) || this.executionStartedAtMs < 0 ||
      nowMs < this.executionStartedAtMs ||
      (this.firstResponseAtMs >= 0 && nowMs < this.firstResponseAtMs) ||
      this.completedAtMs >= 0) {
      throw new Error('Invalid statement completion time.');
    }
    this.completedAtMs = nowMs;
    return this.progress(StatementTimingPhase.Complete, nowMs);
  }

  private progress(phase: StatementTimingPhase, nowMs: number): StatementTimingProgress {
    const progress = new StatementTimingProgress();
    progress.phase = phase;
    progress.queueTimeMs = this.executionStartedAtMs - this.receivedAtMs;
    progress.firstResponseTimeMs = this.firstResponseAtMs >= 0 ?
      this.firstResponseAtMs - this.executionStartedAtMs :
      phase === StatementTimingPhase.Complete ? nowMs - this.executionStartedAtMs : 0;
    progress.fetchTimeMs = phase === StatementTimingPhase.Complete && this.firstResponseAtMs >= 0 ?
      nowMs - this.firstResponseAtMs : 0;
    progress.totalTimeMs = nowMs - this.receivedAtMs;
    return progress;
  }
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
