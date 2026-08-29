import { Logger, LogTag, OrcaSqlError, OrcaSqlErrorKind } from '@arkdb/mysql';
import type { DbConnection, DbExecutionController, MetadataProvider, ServerMetricsProvider } from '@arkdb/mysql';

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

  wait(): Promise<void> {
    return this.tail;
  }
}

class SessionRecord {
  sessionId: string;
  profileId: string;
  kind: string;
  connectionHandle: string;
  connection: DbConnection;
  metadata: MetadataProvider | null;
  metrics: ServerMetricsProvider | null;
  controller: DbExecutionController | null;
  controlReferences: number = 0;
  state: string = 'ready';
  openGeneration: number;

  constructor(sessionId: string, profileId: string, kind: string,
    connection: DbConnection, metadata: MetadataProvider | null,
    controller: DbExecutionController | null, metrics: ServerMetricsProvider | null = null,
    openGeneration: number = -1) {
    this.sessionId = sessionId;
    this.profileId = profileId;
    this.kind = kind;
    this.connectionHandle = connection.serverInfo.connectionHandle;
    this.connection = connection;
    this.metadata = metadata;
    this.controller = controller;
    this.metrics = metrics;
    this.openGeneration = openGeneration;
  }
}

class MetricsLifecycle {
  sessionId: string;
  profileId: string;
  queue: SessionQueue = new SessionQueue();
  closeGeneration: number = 0;
  pendingOpens: number = 0;
  closePromise: Promise<void> | null = null;
  closeError: Error | null = null;

  constructor(sessionId: string, profileId: string) {
    this.sessionId = sessionId;
    this.profileId = profileId;
  }
}

class ProfileOpening {
  sessionId: string;
  generation: number;
  completion: Promise<void> | null = null;

  constructor(sessionId: string, generation: number) {
    this.sessionId = sessionId;
    this.generation = generation;
  }
}

class ProfileLifecycle {
  profileId: string;
  openGeneration: number = 0;
  closingCount: number = 0;
  closePromise: Promise<void> | null = null;
  openings: ProfileOpening[] = [];

  constructor(profileId: string) {
    this.profileId = profileId;
  }
}

export class SessionRegistry {
  private records: Map<string, SessionRecord> = new Map();
  private queues: Map<string, SessionQueue> = new Map();
  private metricsLifecycles: Map<string, MetricsLifecycle> = new Map();
  private profileLifecycles: Map<string, ProfileLifecycle> = new Map();

  get size(): number {
    return this.records.size;
  }

  open(sessionId: string, connection: DbConnection, metadata: MetadataProvider): Promise<void> {
    return this.openBrowser(sessionId, sessionId, connection, metadata);
  }

  openBrowser(sessionId: string, profileId: string,
    connection: DbConnection, metadata: MetadataProvider, openGeneration: number = -1): Promise<void> {
    return this.openRecord(sessionId, profileId, 'browser', connection, metadata,
      this.resolveProfileOpenGeneration(profileId, openGeneration));
  }

  openEditor(sessionId: string, profileId: string, connection: DbConnection,
    openGeneration: number = -1): Promise<void> {
    return this.openRecord(sessionId, profileId, 'editor', connection, null,
      this.resolveProfileOpenGeneration(profileId, openGeneration));
  }

  captureProfileOpenGeneration(profileId: string): number {
    const lifecycle = this.profileLifecycleFor(profileId);
    if (lifecycle.closingCount > 0) {
      throw OrcaSqlError.cancelled('Profile is closing.');
    }
    return lifecycle.openGeneration;
  }

  openMetrics(profileId: string, connection: DbConnection,
    metrics: ServerMetricsProvider): Promise<void> {
    const sessionId = this.metricsSessionId(profileId);
    const lifecycle = this.reserveMetricsLifecycle(sessionId, profileId);
    const requestedGeneration = lifecycle.closeGeneration;
    return lifecycle.queue.run(async (): Promise<void> => {
      let record: SessionRecord | null = null;
      let openGeneration = requestedGeneration;
      let replacementCloseFailed = false;
      try {
        await this.waitForMetricsClose(lifecycle);
        if (lifecycle.closeGeneration !== requestedGeneration) {
          throw OrcaSqlError.cancelled('Metrics session closed before it opened.');
        }
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          if (existing.kind !== 'metrics' || existing.profileId !== profileId) {
            throw OrcaSqlError.protocol('Metrics session identity is unavailable.');
          }
          this.invalidateMetricsLifecycle(lifecycle);
          openGeneration = lifecycle.closeGeneration;
          try {
            await this.startMetricsClose(lifecycle, existing);
          } catch (error) {
            replacementCloseFailed = true;
            throw error as Error;
          }
          if (lifecycle.closeGeneration !== openGeneration) {
            throw OrcaSqlError.cancelled('Metrics session closed before it opened.');
          }
        }
        record = new SessionRecord(sessionId, profileId, 'metrics', connection, null, null, metrics);
        record.state = 'opening';
        this.records.set(sessionId, record);
        await connection.connect();
        if (this.records.get(sessionId) !== record ||
          lifecycle.closeGeneration !== openGeneration) {
          throw OrcaSqlError.cancelled('Metrics session closed before it opened.');
        }
        record.state = 'ready';
      } catch (error) {
        if (this.records.get(sessionId) === record) {
          this.records.delete(sessionId);
        }
        const primaryError = error as Error;
        const cleanupError = await this.closeMetricsOpenCandidate(connection, primaryError,
          replacementCloseFailed);
        if (cleanupError !== null) {
          throw cleanupError;
        }
        throw primaryError;
      } finally {
        this.releaseMetricsLifecycleReservation(lifecycle);
      }
    });
  }

  retainControl(profileId: string, connection: DbConnection,
    controller: DbExecutionController, openGeneration: number = -1): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    const generation = this.resolveProfileOpenGeneration(profileId, openGeneration);
    const lifecycle = this.profileLifecycleFor(profileId);
    const opening = this.reserveProfileOpening(lifecycle, sessionId, generation);
    const operation = this.queueFor(sessionId).run(async (): Promise<void> => {
      let record: SessionRecord | null = null;
      let candidateCloseAttempted = false;
      try {
        this.ensureCurrentProfileOpening(profileId, generation);
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          if (existing.kind !== 'control' || existing.profileId !== profileId) {
            throw OrcaSqlError.protocol('Control session identity is unavailable.');
          }
          candidateCloseAttempted = true;
          await connection.close();
          this.ensureCurrentProfileOpening(profileId, generation);
          existing.controlReferences++;
          return;
        }
        record = new SessionRecord(sessionId, profileId, 'control', connection, null, controller, null,
          generation);
        record.state = 'opening';
        record.controlReferences = 1;
        this.records.set(sessionId, record);
        await connection.connect();
        this.ensureCurrentProfileOpening(profileId, generation);
        if (this.records.get(sessionId) !== record) {
          throw OrcaSqlError.cancelled('Profile closed before session opened.');
        }
        record.state = 'ready';
      } catch (error) {
        if (this.records.get(sessionId) === record) {
          this.records.delete(sessionId);
        }
        if (!candidateCloseAttempted) {
          await this.closeRejectedOpenCandidate(connection, error as Error);
        }
        throw error as Error;
      }
    });
    return this.trackProfileOpening(lifecycle, opening, operation);
  }

  releaseControl(profileId: string, openGeneration: number = -1): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      if (record === undefined) {
        return;
      }
      if (openGeneration >= 0 && record.openGeneration !== openGeneration) {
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
    connection: DbConnection, metadata: MetadataProvider | null, generation: number): Promise<void> {
    if (this.isMetricsSessionId(sessionId)) {
      return this.rejectReservedMetricsIdentity(connection);
    }
    const lifecycle = this.profileLifecycleFor(profileId);
    const opening = this.reserveProfileOpening(lifecycle, sessionId, generation);
    const operation = this.queueFor(sessionId).run(async (): Promise<void> => {
      let record: SessionRecord | null = null;
      try {
        this.ensureCurrentProfileOpening(profileId, generation);
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          this.records.delete(sessionId);
          await existing.connection.close();
        }
        this.ensureCurrentProfileOpening(profileId, generation);
        record = new SessionRecord(sessionId, profileId, kind, connection, metadata, null, null,
          generation);
        record.state = 'opening';
        this.records.set(sessionId, record);
        await connection.connect();
        this.ensureCurrentProfileOpening(profileId, generation);
        if (this.records.get(sessionId) !== record) {
          throw OrcaSqlError.cancelled('Profile closed before session opened.');
        }
        record.state = 'ready';
      } catch (error) {
        if (this.records.get(sessionId) === record) {
          this.records.delete(sessionId);
        }
        await this.closeRejectedOpenCandidate(connection, error as Error);
        throw error as Error;
      }
    });
    return this.trackProfileOpening(lifecycle, opening, operation);
  }

  withConnection<T>(sessionId: string, operation: (connection: DbConnection) => Promise<T>,
    onDequeued?: () => void): Promise<T> {
    if (this.isMetricsSessionId(sessionId)) {
      return Promise.reject(OrcaSqlError.protocol('Metrics sessions accept only metrics operations.'));
    }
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
    if (this.isMetricsSessionId(sessionId)) {
      return Promise.reject(OrcaSqlError.protocol('Metrics sessions do not provide metadata.'));
    }
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      const metadata = this.require(sessionId).metadata;
      if (metadata === null) {
        throw OrcaSqlError.protocol('Session does not provide metadata.');
      }
      return await operation(metadata);
    });
  }

  withServerMetrics<T>(profileId: string, sessionId: string,
    operation: (metrics: ServerMetricsProvider) => Promise<T>): Promise<T> {
    if (sessionId !== this.metricsSessionId(profileId)) {
      return Promise.reject(OrcaSqlError.protocol('No active metrics session — reconnect and try again.'));
    }
    const lifecycle = this.metricsLifecycles.get(sessionId);
    if (lifecycle === undefined) {
      return Promise.reject(OrcaSqlError.protocol('No active metrics session — reconnect and try again.'));
    }
    return lifecycle.queue.run(async (): Promise<T> => {
      const record = this.require(sessionId);
      if (record.kind !== 'metrics' || record.profileId !== profileId || record.metrics === null ||
        record.state !== 'ready') {
        throw OrcaSqlError.protocol('No active metrics session — reconnect and try again.');
      }
      return await operation(record.metrics);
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
    this.records.forEach((record: SessionRecord | undefined): void => {
      if (record === undefined) return;
      if (record.profileId === profileId) {
        sessionIds.push(record.sessionId);
      }
    });
    return sessionIds;
  }

  closeProfile(profileId: string): Promise<void> {
    const lifecycle = this.profileLifecycleFor(profileId);
    if (lifecycle.closePromise !== null) return lifecycle.closePromise;
    const close = this.closeProfileInternal(profileId, lifecycle);
    lifecycle.closePromise = close;
    close.then(
      (): void => {
        if (lifecycle.closePromise === close) lifecycle.closePromise = null;
      },
      (error: Object): void => {
        if (lifecycle.closePromise === close) lifecycle.closePromise = null;
      }
    );
    return close;
  }

  private async closeProfileInternal(profileId: string, lifecycle: ProfileLifecycle): Promise<void> {
    lifecycle.closingCount++;
    lifecycle.openGeneration++;
    const closingGeneration = lifecycle.openGeneration;
    let closeError: Error | null = null;
    try {
      try {
        await this.closeMetricsSession(profileId, this.metricsSessionId(profileId));
      } catch (error) {
        if (closeError === null) closeError = error as Error;
      }
      closeError = await this.closeProfileSessionRecords(profileId, closeError);
      closeError = await this.waitForProfileOpenings(lifecycle, closingGeneration, closeError);
      closeError = await this.closeProfileSessionRecords(profileId, closeError);
      if (closeError !== null) throw closeError;
    } finally {
      lifecycle.closingCount--;
    }
  }

  close(sessionId: string): Promise<void> {
    const record = this.records.get(sessionId);
    if (record !== undefined && record.kind === 'metrics') {
      return this.closeMetricsSession(record.profileId, sessionId);
    }
    const lifecycle = this.metricsLifecycles.get(sessionId);
    if (lifecycle !== undefined) {
      return this.closeMetricsSession(lifecycle.profileId, sessionId);
    }
    if (this.isMetricsSessionId(sessionId)) {
      return Promise.resolve();
    }
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      this.records.delete(sessionId);
      if (record !== undefined) {
        await record.connection.close();
      }
    });
  }

  async closeMetricsSession(profileId: string, sessionId: string): Promise<void> {
    if (sessionId !== this.metricsSessionId(profileId)) {
      throw OrcaSqlError.protocol('Invalid metrics session identity.');
    }
    const lifecycle = this.metricsLifecycles.get(sessionId);
    if (lifecycle === undefined) {
      return;
    }
    this.invalidateMetricsLifecycle(lifecycle);
    const record = this.records.get(sessionId);
    if (record === undefined) {
      try {
        await this.waitForMetricsClose(lifecycle);
      } finally {
        this.scheduleMetricsLifecycleCleanup(lifecycle);
      }
      return;
    }
    if (record.kind !== 'metrics' || record.profileId !== profileId) {
      throw OrcaSqlError.protocol('Metrics session identity is unavailable.');
    }
    await this.startMetricsClose(lifecycle, record);
  }

  async closeAll(onDirectClose?: (profileId: string, sessionId: string) => void): Promise<void> {
    const profileLifecycles: ProfileLifecycle[] = [];
    this.profileLifecycles.forEach((lifecycle: ProfileLifecycle): void => {
      lifecycle.closingCount++;
      lifecycle.openGeneration++;
      profileLifecycles.push(lifecycle);
    });
    const lifecycles: MetricsLifecycle[] = [];
    this.metricsLifecycles.forEach((lifecycle: MetricsLifecycle): void => {
      lifecycles.push(lifecycle);
    });
    let closeError: Error | null = null;
    const metricsCloses: Promise<void>[] = [];
    try {
      for (const lifecycle of lifecycles) {
        metricsCloses.push(this.closeMetricsLifecycle(lifecycle, onDirectClose));
      }
      const remaining: SessionRecord[] = [];
      this.records.forEach((record: SessionRecord): void => {
        if (record.kind !== 'metrics') remaining.push(record);
      });
      for (const record of remaining) {
        if (this.records.get(record.sessionId) !== record) continue;
        this.records.delete(record.sessionId);
        try {
          if (onDirectClose !== undefined) onDirectClose(record.profileId, record.sessionId);
          await record.connection.close();
        } catch (error) {
          if (closeError === null) closeError = error as Error;
        }
      }
      for (const close of metricsCloses) {
        try {
          await close;
        } catch (error) {
          if (closeError === null) closeError = error as Error;
        }
      }
      for (const lifecycle of profileLifecycles) {
        closeError = await this.waitForProfileOpenings(lifecycle, lifecycle.openGeneration, closeError);
      }
      if (closeError !== null) throw closeError;
    } finally {
      for (const lifecycle of profileLifecycles) {
        lifecycle.closingCount--;
      }
    }
  }

  async closeEditor(sessionId: string): Promise<void> {
    if (this.isMetricsSessionId(sessionId)) {
      throw OrcaSqlError.protocol('Metrics sessions must be closed through the metrics lifecycle.');
    }
    let profileId = '';
    let openGeneration = -1;
    await this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      this.records.delete(sessionId);
      if (record !== undefined) {
        profileId = record.profileId;
        openGeneration = record.openGeneration;
        await record.connection.close();
      }
    });
    if (profileId.length > 0) {
      await this.releaseControl(profileId, openGeneration);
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
      await this.releaseControl(record.profileId, record.openGeneration);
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

  private profileLifecycleFor(profileId: string): ProfileLifecycle {
    let lifecycle = this.profileLifecycles.get(profileId);
    if (lifecycle === undefined) {
      lifecycle = new ProfileLifecycle(profileId);
      this.profileLifecycles.set(profileId, lifecycle);
    }
    return lifecycle;
  }

  private resolveProfileOpenGeneration(profileId: string, openGeneration: number): number {
    return openGeneration >= 0 ? openGeneration : this.captureProfileOpenGeneration(profileId);
  }

  private reserveProfileOpening(lifecycle: ProfileLifecycle, sessionId: string,
    generation: number): ProfileOpening {
    const opening = new ProfileOpening(sessionId, generation);
    lifecycle.openings.push(opening);
    return opening;
  }

  private trackProfileOpening(lifecycle: ProfileLifecycle, opening: ProfileOpening,
    operation: Promise<void>): Promise<void> {
    const completion = operation.then(
      (): void => { this.releaseProfileOpening(lifecycle, opening); },
      (error: Object): void => {
        this.releaseProfileOpening(lifecycle, opening);
        throw error as Error;
      }
    );
    opening.completion = completion;
    return completion;
  }

  private releaseProfileOpening(lifecycle: ProfileLifecycle, opening: ProfileOpening): void {
    const index = lifecycle.openings.indexOf(opening);
    if (index >= 0) lifecycle.openings.splice(index, 1);
  }

  private ensureCurrentProfileOpening(profileId: string, generation: number): void {
    const lifecycle = this.profileLifecycleFor(profileId);
    if (lifecycle.closingCount > 0 || lifecycle.openGeneration !== generation) {
      throw OrcaSqlError.cancelled('Profile closed before session opened.');
    }
  }

  private async closeRejectedOpenCandidate(connection: DbConnection, primaryError: Error): Promise<void> {
    try {
      await connection.close();
    } catch (error) {
      if (primaryError instanceof OrcaSqlError && primaryError.kind === OrcaSqlErrorKind.Cancelled) {
        throw error as Error;
      }
      Logger.w(LogTag.Worker, 'Session opening cleanup failed');
    }
  }

  private async rejectReservedMetricsIdentity(connection: DbConnection): Promise<void> {
    const error: OrcaSqlError = OrcaSqlError.protocol('Metrics session identity is reserved.');
    await this.closeRejectedOpenCandidate(connection, error as Error);
    throw error;
  }

  private async closeProfileSessionRecords(profileId: string,
    closeError: Error | null): Promise<Error | null> {
    const sessionIds = this.orderedSessionIdsForProfile(profileId);
    for (const sessionId of sessionIds) {
      try {
        await this.close(sessionId);
      } catch (error) {
        if (closeError === null) closeError = error as Error;
      }
    }
    return closeError;
  }

  private async waitForProfileOpenings(lifecycle: ProfileLifecycle, closingGeneration: number,
    closeError: Error | null): Promise<Error | null> {
    const openings = lifecycle.openings.slice();
    for (const opening of openings) {
      if (opening.generation >= closingGeneration || opening.completion === null) continue;
      try {
        await opening.completion;
      } catch (error) {
        const openingError = error as Error;
        if (!this.isExpectedProfileCloseCancellation(openingError) && closeError === null) {
          closeError = openingError;
        }
      }
    }
    return closeError;
  }

  private isExpectedProfileCloseCancellation(error: Error): boolean {
    return error instanceof OrcaSqlError && error.kind === OrcaSqlErrorKind.Cancelled;
  }

  private controlSessionId(profileId: string): string {
    return 'control:' + profileId;
  }

  private metricsSessionId(profileId: string): string {
    return 'metrics:' + profileId;
  }

  private isMetricsSessionId(sessionId: string): boolean {
    return sessionId.substring(0, 'metrics:'.length) === 'metrics:';
  }

  private reserveMetricsLifecycle(sessionId: string, profileId: string): MetricsLifecycle {
    let lifecycle = this.metricsLifecycles.get(sessionId);
    if (lifecycle === undefined) {
      lifecycle = new MetricsLifecycle(sessionId, profileId);
      this.metricsLifecycles.set(sessionId, lifecycle);
    }
    lifecycle.pendingOpens++;
    return lifecycle;
  }

  private releaseMetricsLifecycleReservation(lifecycle: MetricsLifecycle): void {
    lifecycle.pendingOpens--;
    this.scheduleMetricsLifecycleCleanup(lifecycle);
  }

  private invalidateMetricsLifecycle(lifecycle: MetricsLifecycle): void {
    lifecycle.closeGeneration++;
  }

  private async waitForMetricsClose(lifecycle: MetricsLifecycle): Promise<void> {
    const close = lifecycle.closePromise;
    if (close !== null) {
      await close;
    }
    if (lifecycle.closeError !== null) {
      throw lifecycle.closeError;
    }
  }

  private startMetricsClose(lifecycle: MetricsLifecycle, record: SessionRecord): Promise<void> {
    this.records.delete(record.sessionId);
    lifecycle.closeError = null;
    let close: Promise<void>;
    try {
      close = record.connection.close();
    } catch (error) {
      close = Promise.reject(error as Error);
    }
    const trackedClose = close.then(
      (): void => {
        lifecycle.closePromise = null;
        this.scheduleMetricsLifecycleCleanup(lifecycle);
      },
      (error: Object): void => {
        lifecycle.closePromise = null;
        lifecycle.closeError = error as Error;
        this.scheduleMetricsLifecycleCleanup(lifecycle);
        throw error as Error;
      }
    );
    lifecycle.closePromise = trackedClose;
    return trackedClose;
  }

  private async closeMetricsLifecycle(lifecycle: MetricsLifecycle,
    onDirectClose?: (profileId: string, sessionId: string) => void): Promise<void> {
    this.invalidateMetricsLifecycle(lifecycle);
    const record = this.records.get(lifecycle.sessionId);
    if (record === undefined) {
      try {
        await this.waitForMetricsClose(lifecycle);
      } finally {
        await lifecycle.queue.wait();
        this.scheduleMetricsLifecycleCleanup(lifecycle);
      }
      return;
    }
    if (record.kind !== 'metrics' || record.profileId !== lifecycle.profileId) {
      throw OrcaSqlError.protocol('Metrics session identity is unavailable.');
    }
    if (onDirectClose !== undefined) onDirectClose(record.profileId, record.sessionId);
    try {
      await this.startMetricsClose(lifecycle, record);
    } finally {
      await lifecycle.queue.wait();
      this.scheduleMetricsLifecycleCleanup(lifecycle);
    }
  }

  private scheduleMetricsLifecycleCleanup(lifecycle: MetricsLifecycle): void {
    const queueTail = lifecycle.queue.wait();
    queueTail.then((): void => {
      if (lifecycle.queue.wait() !== queueTail) {
        if (this.metricsLifecycles.get(lifecycle.sessionId) === lifecycle) {
          this.scheduleMetricsLifecycleCleanup(lifecycle);
        }
        return;
      }
      if (this.metricsLifecycles.get(lifecycle.sessionId) !== lifecycle ||
        this.records.has(lifecycle.sessionId) ||
        lifecycle.pendingOpens !== 0 ||
        lifecycle.closePromise !== null) {
        return;
      }
      this.metricsLifecycles.delete(lifecycle.sessionId);
    });
  }

  private async closeMetricsOpenCandidate(connection: DbConnection, primaryError: Error,
    preservePrimaryError: boolean): Promise<Error | null> {
    try {
      await connection.close();
      return null;
    } catch (error) {
      if (preservePrimaryError || (primaryError instanceof OrcaSqlError &&
        primaryError.kind === OrcaSqlErrorKind.Cancelled)) {
        Logger.d(LogTag.Worker, 'metrics open cleanup failed error=' +
          Logger.errorToken(error as Object));
        return null;
      }
      return error as Error;
    }
  }

  private orderedSessionIdsForProfile(profileId: string): string[] {
    const others: string[] = [];
    this.records.forEach((record: SessionRecord): void => {
      if (record.profileId === profileId && record.kind !== 'metrics') {
        others.push(record.sessionId);
      }
    });
    return others;
  }
}