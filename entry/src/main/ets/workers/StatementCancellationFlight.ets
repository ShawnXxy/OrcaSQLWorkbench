export class StatementCancellationFlight {
  private operation: Promise<void> | null = null;
  private completed: boolean = false;

  get succeeded(): boolean {
    return this.completed;
  }

  async request(cancel: () => Promise<void>, retryAfterFailure: boolean): Promise<void> {
    if (this.completed) return;
    const current = this.operation !== null ? this.operation : this.start(cancel);
    try {
      await current;
    } catch (error) {
      if (!retryAfterFailure || this.completed) throw error as Error;
      const retry = this.operation !== null ? this.operation : this.start(cancel);
      await retry;
    }
  }

  private start(cancel: () => Promise<void>): Promise<void> {
    const operation = this.execute(cancel);
    this.operation = operation;
    return operation;
  }

  private async execute(cancel: () => Promise<void>): Promise<void> {
    try {
      await cancel();
      this.completed = true;
    } finally {
      this.operation = null;
    }
  }
}
