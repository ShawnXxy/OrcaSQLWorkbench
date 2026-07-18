import { OrcaSqlError } from '@arkdb/mysql';
import type { DbConnection, MetadataProvider } from '@arkdb/mysql';

class SessionQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result: Promise<T> = this.tail.then(operation);
    this.tail = result.then(
      (): void => {},
      (error: Object): void => {}
    );
    return result;
  }
}

class SessionRecord {
  connection: DbConnection;
  metadata: MetadataProvider;

  constructor(connection: DbConnection, metadata: MetadataProvider) {
    this.connection = connection;
    this.metadata = metadata;
  }
}

export class SessionRegistry {
  private records: Map<string, SessionRecord> = new Map();
  private queues: Map<string, SessionQueue> = new Map();

  get size(): number {
    return this.records.size;
  }

  open(sessionId: string, connection: DbConnection, metadata: MetadataProvider): Promise<void> {
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const existing = this.records.get(sessionId);
      if (existing !== undefined) {
        this.records.delete(sessionId);
        try {
          await existing.connection.close();
        } catch (error) {
        }
      }
      await connection.connect();
      this.records.set(sessionId, new SessionRecord(connection, metadata));
    });
  }

  withConnection<T>(sessionId: string, operation: (connection: DbConnection) => Promise<T>): Promise<T> {
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      return await operation(this.require(sessionId).connection);
    });
  }

  withMetadata<T>(sessionId: string, operation: (metadata: MetadataProvider) => Promise<T>): Promise<T> {
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      return await operation(this.require(sessionId).metadata);
    });
  }

  close(sessionId: string): Promise<void> {
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      this.records.delete(sessionId);
      if (record !== undefined) {
        await record.connection.close();
      }
    });
  }

  private require(sessionId: string): SessionRecord {
    const record = this.records.get(sessionId);
    if (record === undefined) {
      throw OrcaSqlError.protocol('No active session — reconnect and try again.');
    }
    return record;
  }

  private queueFor(sessionId: string): SessionQueue {
    let queue = this.queues.get(sessionId);
    if (queue === undefined) {
      queue = new SessionQueue();
      this.queues.set(sessionId, queue);
    }
    return queue;
  }
}