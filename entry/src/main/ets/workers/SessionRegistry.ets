import { OrcaSqlError } from '@arkdb/mysql';
import type { DbConnection, DbExecutionController, MetadataProvider } from '@arkdb/mysql';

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
  sessionId: string;
  profileId: string;
  kind: string;
  connectionHandle: string;
  connection: DbConnection;
  metadata: MetadataProvider | null;
  controller: DbExecutionController | null;
  controlReferences: number = 0;

  constructor(sessionId: string, profileId: string, kind: string,
    connection: DbConnection, metadata: MetadataProvider | null,
    controller: DbExecutionController | null) {
    this.sessionId = sessionId;
    this.profileId = profileId;
    this.kind = kind;
    this.connectionHandle = connection.serverInfo.connectionHandle;
    this.connection = connection;
    this.metadata = metadata;
    this.controller = controller;
  }
}

export class SessionRegistry {
  private records: Map<string, SessionRecord> = new Map();
  private queues: Map<string, SessionQueue> = new Map();

  get size(): number {
    return this.records.size;
  }

  open(sessionId: string, connection: DbConnection, metadata: MetadataProvider): Promise<void> {
    return this.openBrowser(sessionId, sessionId, connection, metadata);
  }

  openBrowser(sessionId: string, profileId: string,
    connection: DbConnection, metadata: MetadataProvider): Promise<void> {
    return this.openRecord(sessionId, profileId, 'browser', connection, metadata);
  }

  openEditor(sessionId: string, profileId: string, connection: DbConnection): Promise<void> {
    return this.openRecord(sessionId, profileId, 'editor', connection, null);
  }

  retainControl(profileId: string, connection: DbConnection,
    controller: DbExecutionController): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const existing = this.records.get(sessionId);
      if (existing !== undefined) {
        existing.controlReferences++;
        await connection.close();
        return;
      }
      await connection.connect();
      const record = new SessionRecord(sessionId, profileId, 'control', connection, null, controller);
      record.controlReferences = 1;
      this.records.set(sessionId, record);
    });
  }

  releaseControl(profileId: string): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      if (record === undefined) {
        return;
      }
      record.controlReferences--;
      if (record.controlReferences <= 0) {
        this.records.delete(sessionId);
        await record.connection.close();
      }
    });
  }

  private openRecord(sessionId: string, profileId: string, kind: string,
    connection: DbConnection, metadata: MetadataProvider | null): Promise<void> {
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
      this.records.set(sessionId, new SessionRecord(sessionId, profileId, kind, connection, metadata, null));
    });
  }

  withConnection<T>(sessionId: string, operation: (connection: DbConnection) => Promise<T>,
    onDequeued?: () => void): Promise<T> {
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      if (onDequeued !== undefined) {
        try {
          onDequeued();
        } catch (error) {
        }
      }
      return await operation(this.require(sessionId).connection);
    });
  }

  withMetadata<T>(sessionId: string, operation: (metadata: MetadataProvider) => Promise<T>): Promise<T> {
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      const metadata = this.require(sessionId).metadata;
      if (metadata === null) {
        throw OrcaSqlError.protocol('Session does not provide metadata.');
      }
      return await operation(metadata);
    });
  }

  cancel(profileId: string, editorSessionId: string): Promise<void> {
    const targetHandle = this.connectionHandle(editorSessionId);
    const controlSessionId = this.controlSessionId(profileId);
    return this.queueFor(controlSessionId).run(async (): Promise<void> => {
      const record = this.require(controlSessionId);
      if (record.controller === null) {
        throw OrcaSqlError.protocol('Control session is unavailable.');
      }
      await record.controller.cancel(targetHandle);
    });
  }

  hasControl(profileId: string): boolean {
    const record = this.records.get(this.controlSessionId(profileId));
    return record !== undefined && record.controller !== null;
  }

  isInterruptionError(profileId: string, error: OrcaSqlError): boolean {
    const record = this.records.get(this.controlSessionId(profileId));
    return record !== undefined && record.controller !== null &&
      record.controller.isInterruptionError(error);
  }

  connectionHandle(sessionId: string): string {
    const record = this.require(sessionId);
    if (record.kind !== 'editor' || record.connectionHandle.length === 0) {
      throw OrcaSqlError.protocol('Editor connection handle is unavailable.');
    }
    return record.connectionHandle;
  }

  sessionIdsForProfile(profileId: string): string[] {
    const sessionIds: string[] = [];
    this.records.forEach((record: SessionRecord): void => {
      if (record.profileId === profileId) {
        sessionIds.push(record.sessionId);
      }
    });
    return sessionIds;
  }

  async closeProfile(profileId: string): Promise<void> {
    const sessionIds = this.sessionIdsForProfile(profileId);
    let closeError: Error | null = null;
    for (const sessionId of sessionIds) {
      try {
        await this.close(sessionId);
      } catch (error) {
        if (closeError === null) closeError = error as Error;
      }
    }
    if (closeError !== null) throw closeError;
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

  async closeEditor(sessionId: string): Promise<void> {
    let profileId = '';
    await this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      this.records.delete(sessionId);
      if (record !== undefined) {
        profileId = record.profileId;
        await record.connection.close();
      }
    });
    if (profileId.length > 0) {
      await this.releaseControl(profileId);
    }
  }

  async forceCloseEditor(sessionId: string): Promise<void> {
    const record = this.records.get(sessionId);
    if (record === undefined) return;
    if (record.kind !== 'editor') {
      throw OrcaSqlError.protocol('Only editor sessions can be force-disconnected.');
    }
    this.records.delete(sessionId);
    try {
      await record.connection.close();
    } finally {
      await this.releaseControl(record.profileId);
    }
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

  private controlSessionId(profileId: string): string {
    return 'control:' + profileId;
  }
}