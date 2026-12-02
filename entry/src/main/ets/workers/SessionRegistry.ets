import { AppLogTag } from '../infrastructure/logging/AppLogTag';
import { CancellationOutcome, ConnectionDeadline, ConnectionReuse, QueryCancellationResult,
  SystemConnectionTimerPort, connectionCleanupError, Logger, ArkDbError, ArkDbErrorKind } from '@arkdb/mysql';
import type { DbConnection, DbExecutionController, MetadataProvider, ServerMetricsProvider } from '@arkdb/mysql';
import type { ConnectionTimerPort } from '@arkdb/mysql';
import { ActiveStatementRecord, StatementInterruptKind,
  StatementInterruptSettlement } from './ActiveStatementRegistry';
import { isDefinitiveCancellationError } from './StatementInterruptionPolicy';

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

export interface ConnectionCancellationController {
  cancel(): Promise<QueryCancellationResult>;
  isInterruptionError(error: ArkDbError): boolean;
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
  selfCancelController: ConnectionCancellationController | null = null;
  controlReferences: number = 0;
  state: string = 'ready';
  openGeneration: number;
  openRequestId: number = 0;
  controlReference: SessionRecord | null = null;
  latestStatement: ActiveStatementRecord | null = null;
  dispatchedCancellation: Promise<void> | null = null;
  closePromise: Promise<void> | null = null;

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

class OpeningRequest {
  readonly requestId: number;
  readonly deadline: ConnectionDeadline;
  readonly connections: DbConnection[];
  readonly retired: SessionRecord[] = [];
  opened: SessionRecord | null = null;
  control: SessionRecord | null = null;
  completion: Promise<void> | null = null;
  cancelled: boolean = false;
  private timers: ConnectionTimerPort;
  private closes: Map<DbConnection, Promise<void>> = new Map();

  constructor(requestId: number, connections: DbConnection[], timeoutMs: number,
    expiresAtMs: number, timers: ConnectionTimerPort) {
    this.requestId = requestId;
    this.connections = connections;
    this.timers = timers;
    this.deadline = new ConnectionDeadline(timeoutMs, timers, expiresAtMs);
  }

  close(connection: DbConnection): Promise<void> {
    const existing = this.closes.get(connection);
    if (existing !== undefined) return existing;
    const deadline = new ConnectionDeadline(3000, this.timers);
    const closing = deadline.wait((): Promise<void> => connection.close()).then(
      (): void => { deadline.dispose(); },
      (error: Object): void => {
        deadline.dispose();
        Logger.w(AppLogTag.Worker, 'Connection opening cleanup failed');
        throw ArkDbError.network(error instanceof ArkDbError &&
          error.kind === ArkDbErrorKind.Timeout ? 'Connection cleanup timed out.' :
          'Connection cleanup failed.');
      });
    this.closes.set(connection, closing);
    return closing;
  }
}

export class SessionOpeningOptions {
  requestId: number;
  timeoutMs: number;
  expiresAtMs: number;
  controlConnection: DbConnection | null;
  controller: DbExecutionController | null;
  selfCancelController: ConnectionCancellationController | null;
  afterConnect: ((connection: DbConnection) => Promise<void>) | null;

  constructor(requestId: number, timeoutMs: number, expiresAtMs: number = 0,
    controlConnection: DbConnection | null = null, controller: DbExecutionController | null = null,
    selfCancelController: ConnectionCancellationController | null = null,
    afterConnect: ((connection: DbConnection) => Promise<void>) | null = null) {
    this.requestId = requestId;
    this.timeoutMs = timeoutMs;
    this.expiresAtMs = expiresAtMs;
    this.controlConnection = controlConnection;
    this.controller = controller;
    this.selfCancelController = selfCancelController;
    this.afterConnect = afterConnect;
  }
}

export class SessionRegistry {
  private records: Map<string, SessionRecord> = new Map();
  private queues: Map<string, SessionQueue> = new Map();
  private metricsLifecycles: Map<string, MetricsLifecycle> = new Map();
  private profileLifecycles: Map<string, ProfileLifecycle> = new Map();
  private openingRequests: Map<number, OpeningRequest> = new Map();
  private openingTimers: ConnectionTimerPort;

  constructor(openingTimers: ConnectionTimerPort = new SystemConnectionTimerPort()) {
    this.openingTimers = openingTimers;
  }

  get size(): number {
    return this.records.size;
  }

  testConnectionRequest(requestId: number, connection: DbConnection,
    timeoutMs: number, expiresAtMs: number = 0,
    onVerified?: (connection: DbConnection) => void): Promise<void> {
    return this.runOpening(requestId, [connection], timeoutMs, expiresAtMs,
      async (opening: OpeningRequest): Promise<void> => {
        await opening.deadline.wait((): Promise<void> => connection.connect());
        await opening.deadline.wait((): Promise<void> => connection.ping());
        if (onVerified !== undefined) onVerified(connection);
      }, true);
  }

  async cancelOpeningRequest(requestId: number): Promise<void> {
    const opening = this.openingRequests.get(requestId);
    if (opening !== undefined) {
      opening.cancelled = true;
      opening.deadline.cancel();
      if (opening.completion !== null) {
        try {
          await opening.completion;
        } catch (error) {
          // The original opening response reports the timeout and any cleanup failure.
        }
      }
      return;
    }
    // A watchdog may expire after the Worker committed success but before the UI received it.
    const records: SessionRecord[] = [];
    this.records.forEach((record: SessionRecord): void => {
      if (record.openRequestId === requestId && record.kind !== 'control') records.push(record);
    });
    for (const record of records) {
      const cleanup = new OpeningRequest(requestId, [record.connection], 3000, 0, this.openingTimers);
      cleanup.deadline.dispose();
      await this.cleanupOpening(cleanup);
    }
  }

  private async runOpening(requestId: number, connections: DbConnection[], timeoutMs: number,
    expiresAtMs: number, operation: (opening: OpeningRequest) => Promise<void>,
    transient: boolean = false): Promise<void> {
    if (!Number.isSafeInteger(requestId) || requestId <= 0 || this.openingRequests.has(requestId)) {
      throw ArkDbError.protocol('A unique connection opening request is required.');
    }
    const opening = new OpeningRequest(requestId, connections, timeoutMs, expiresAtMs, this.openingTimers);
    this.openingRequests.set(requestId, opening);
    const completion = this.finishOpening(opening, operation, transient);
    opening.completion = completion;
    return completion;
  }

  private async finishOpening(opening: OpeningRequest,
    operation: (opening: OpeningRequest) => Promise<void>, transient: boolean): Promise<void> {
    try {
      await opening.deadline.wait((): Promise<void> => operation(opening));
      opening.deadline.remainingMs();
      if (!transient && (opening.opened === null ||
        this.records.get(opening.opened.sessionId) !== opening.opened ||
        opening.opened.state !== 'ready')) {
        throw ArkDbError.cancelled('Session closed before opening completed.');
      }
      opening.deadline.dispose();
      if (transient) await this.cleanupOpening(opening);
      if (opening.cancelled) throw ArkDbError.timeout('Connection opening timed out.');
    } catch (error) {
      opening.deadline.cancel(error instanceof ArkDbError ? error :
        ArkDbError.protocol('Connection opening failed.'));
      try {
        await this.cleanupOpening(opening);
      } catch (cleanup) {
        throw connectionCleanupError(error as Object);
      }
      throw error as Error;
    } finally {
      opening.deadline.dispose();
      this.openingRequests.delete(opening.requestId);
    }
  }

  private async cleanupOpening(opening: OpeningRequest): Promise<void> {
    const controls: SessionRecord[] = [];
    if (opening.control !== null) {
      controls.push(opening.control);
      opening.control = null;
    }
    const owned = opening.retired.slice();
    this.records.forEach((record: SessionRecord): void => {
      if (record.openRequestId === opening.requestId && record.kind !== 'control') owned.push(record);
    });
    for (const record of owned) {
      if (this.records.get(record.sessionId) === record) this.records.delete(record.sessionId);
      if (opening.connections.indexOf(record.connection) < 0) opening.connections.push(record.connection);
      if (record.controlReference !== null) {
        controls.push(record.controlReference);
        record.controlReference = null;
      }
    }
    for (const control of controls) this.releaseOpeningControl(opening, control);
    const cleanupErrors: Error[] = [];
    const closes: Promise<void>[] = [];
    for (const connection of opening.connections) {
      let retained = false;
      this.records.forEach((record: SessionRecord): void => {
        if (record.connection === connection && record.kind === 'control' &&
          record.controlReferences > 0) retained = true;
      });
      if (!retained) {
        closes.push(opening.close(connection).catch((error: Object): void => {
          cleanupErrors.push(error as Error);
        }));
      }
    }
    await Promise.all(closes);
    if (cleanupErrors.length > 0) throw cleanupErrors[0];
  }

  private releaseOpeningControl(opening: OpeningRequest, control: SessionRecord): DbConnection | null {
    if (this.records.get(control.sessionId) !== control) return null;
    control.controlReferences--;
    if (control.controlReferences > 0) return null;
    this.records.delete(control.sessionId);
    if (opening.connections.indexOf(control.connection) < 0) opening.connections.push(control.connection);
    return control.connection;
  }

  open(sessionId: string, connection: DbConnection, metadata: MetadataProvider): Promise<void> {
    return this.openBrowser(sessionId, sessionId, connection, metadata);
  }

  openBrowser(sessionId: string, profileId: string,
    connection: DbConnection, metadata: MetadataProvider, openGeneration: number = -1,
    options: SessionOpeningOptions | null = null): Promise<void> {
    if (options !== null) {
      return this.runOpening(options.requestId, [connection], options.timeoutMs, options.expiresAtMs,
        (opening: OpeningRequest): Promise<void> => this.openRecord(sessionId, profileId, 'browser',
          connection, metadata, this.resolveProfileOpenGeneration(profileId, openGeneration), opening));
    }
    return this.openRecord(sessionId, profileId, 'browser', connection, metadata,
      this.resolveProfileOpenGeneration(profileId, openGeneration));
  }

  openEditor(sessionId: string, profileId: string, connection: DbConnection,
    openGeneration: number = -1, options: SessionOpeningOptions | null = null): Promise<void> {
    if (options !== null) {
      const connections: DbConnection[] = [connection];
      const control = options.controlConnection;
      const controller = options.controller;
      if (control !== null) connections.push(control);
      return this.runOpening(options.requestId, connections, options.timeoutMs, options.expiresAtMs,
        async (opening: OpeningRequest): Promise<void> => {
          if ((control === null) !== (controller === null)) {
            throw ArkDbError.validation('Control connection and controller must be supplied together.');
          }
          const generation = this.resolveProfileOpenGeneration(profileId, openGeneration);
          if (control !== null && controller !== null) {
            await this.retainControl(profileId, control, controller, generation, opening);
          }
          await this.openRecord(sessionId, profileId, 'editor', connection, null, generation, opening,
            options.selfCancelController, options.afterConnect);
        });
    }
    return this.openRecord(sessionId, profileId, 'editor', connection, null,
      this.resolveProfileOpenGeneration(profileId, openGeneration));
  }

  captureProfileOpenGeneration(profileId: string): number {
    const lifecycle = this.profileLifecycleFor(profileId);
    if (lifecycle.closingCount > 0) {
      throw ArkDbError.cancelled('Profile is closing.');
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
          throw ArkDbError.cancelled('Metrics session closed before it opened.');
        }
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          if (existing.kind !== 'metrics' || existing.profileId !== profileId) {
            throw ArkDbError.protocol('Metrics session identity is unavailable.');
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
            throw ArkDbError.cancelled('Metrics session closed before it opened.');
          }
        }
        record = new SessionRecord(sessionId, profileId, 'metrics', connection, null, null, metrics);
        record.state = 'opening';
        this.records.set(sessionId, record);
        await connection.connect();
        if (this.records.get(sessionId) !== record ||
          lifecycle.closeGeneration !== openGeneration) {
          throw ArkDbError.cancelled('Metrics session closed before it opened.');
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
    controller: DbExecutionController, openGeneration: number = -1,
    request: OpeningRequest | null = null): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    const generation = this.resolveProfileOpenGeneration(profileId, openGeneration);
    const lifecycle = this.profileLifecycleFor(profileId);
    const opening = this.reserveProfileOpening(lifecycle, sessionId, generation);
    const operation = this.queueFor(sessionId).run(async (): Promise<void> => {
      let record: SessionRecord | null = null;
      let candidateCloseAttempted = false;
      try {
        this.ensureCurrentOpening(profileId, generation, request);
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          if (existing.kind !== 'control' || existing.profileId !== profileId) {
            throw ArkDbError.protocol('Control session identity is unavailable.');
          }
          candidateCloseAttempted = true;
          await this.waitForOpening(request, (): Promise<void> =>
            request === null ? connection.close() : request.close(connection));
          this.ensureCurrentOpening(profileId, generation, request);
          existing.controlReferences++;
          if (request !== null) request.control = existing;
          return;
        }
        record = new SessionRecord(sessionId, profileId, 'control', connection, null, controller, null,
          generation);
        record.state = 'opening';
        record.controlReferences = 1;
        if (request !== null) {
          record.openRequestId = request.requestId;
          request.control = record;
        }
        this.records.set(sessionId, record);
        await this.waitForOpening(request, (): Promise<void> => connection.connect());
        this.ensureCurrentOpening(profileId, generation, request);
        if (this.records.get(sessionId) !== record) {
          throw ArkDbError.cancelled('Profile closed before session opened.');
        }
        record.state = 'ready';
      } catch (error) {
        if (this.records.get(sessionId) === record) {
          this.records.delete(sessionId);
        }
        if (!candidateCloseAttempted && request === null) {
          await this.closeRejectedOpenCandidate(connection, error as Error);
        }
        throw error as Error;
      }
    });
    return this.trackProfileOpening(lifecycle, opening,
      this.waitForOpening(request, (): Promise<void> => operation));
  }

  releaseControl(profileId: string, openGeneration: number = -1,
    expectedConnection: DbConnection | null = null): Promise<void> {
    const sessionId = this.controlSessionId(profileId);
    return this.queueFor(sessionId).run(async (): Promise<void> => {
      const record = this.records.get(sessionId);
      if (record === undefined) {
        return;
      }
      if (openGeneration >= 0 && record.openGeneration !== openGeneration) {
        return;
      }
      if (expectedConnection !== null && record.connection !== expectedConnection) return;
      record.controlReferences--;
      if (record.controlReferences <= 0) {
        this.records.delete(sessionId);
        await record.connection.close();
      }
    });
  }

  private openRecord(sessionId: string, profileId: string, kind: string,
    connection: DbConnection, metadata: MetadataProvider | null, generation: number,
    request: OpeningRequest | null = null,
    selfCancelController: ConnectionCancellationController | null = null,
    afterConnect: ((connection: DbConnection) => Promise<void>) | null = null): Promise<void> {
    if (this.isMetricsSessionId(sessionId)) {
      if (request !== null) return Promise.reject(ArkDbError.protocol('Metrics session identity is reserved.'));
      return this.rejectReservedMetricsIdentity(connection);
    }
    const lifecycle = this.profileLifecycleFor(profileId);
    const opening = this.reserveProfileOpening(lifecycle, sessionId, generation);
    const operation = this.queueFor(sessionId).run(async (): Promise<void> => {
      let record: SessionRecord | null = null;
      try {
        this.ensureCurrentOpening(profileId, generation, request);
        const existing = this.records.get(sessionId);
        if (existing !== undefined) {
          this.records.delete(sessionId);
          if (request !== null) request.retired.push(existing);
          await this.waitForOpening(request, (): Promise<void> =>
            request === null ? existing.connection.close() : request.close(existing.connection));
          const control = existing.controlReference;
          if (control !== null) {
            existing.controlReference = null;
            if (request === null) {
              await this.releaseControl(existing.profileId, existing.openGeneration, control.connection);
            } else {
              const released = this.releaseOpeningControl(request, control);
              if (released !== null) await request.close(released);
            }
          }
        }
        this.ensureCurrentOpening(profileId, generation, request);
        record = new SessionRecord(sessionId, profileId, kind, connection, metadata, null, null,
          generation);
        record.selfCancelController = selfCancelController;
        record.state = 'opening';
        if (request !== null) {
          record.openRequestId = request.requestId;
          request.opened = record;
        }
        this.records.set(sessionId, record);
        await this.waitForOpening(request, (): Promise<void> => connection.connect());
        this.ensureCurrentOpening(profileId, generation, request);
        if (this.records.get(sessionId) !== record) {
          throw ArkDbError.cancelled('Profile closed before session opened.');
        }
        if (afterConnect !== null) {
          await this.waitForOpening(request, (): Promise<void> => afterConnect(connection));
          this.ensureCurrentOpening(profileId, generation, request);
          if (this.records.get(sessionId) !== record) {
            throw ArkDbError.cancelled('Profile closed before session opened.');
          }
        }
        record.connectionHandle = connection.serverInfo.connectionHandle;
        if (kind === 'editor' && request !== null) {
          record.controlReference = request.control;
          request.control = null;
        }
        record.state = 'ready';
      } catch (error) {
        if (this.records.get(sessionId) === record) {
          this.records.delete(sessionId);
        }
        if (request === null) await this.closeRejectedOpenCandidate(connection, error as Error);
        throw error as Error;
      }
    });
    return this.trackProfileOpening(lifecycle, opening,
      this.waitForOpening(request, (): Promise<void> => operation));
  }

  withConnection<T>(sessionId: string, operation: (connection: DbConnection) => Promise<T>,
    onDequeued?: () => void): Promise<T> {
    if (this.isMetricsSessionId(sessionId)) {
      return Promise.reject(ArkDbError.protocol('Metrics sessions accept only metrics operations.'));
    }
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      if (onDequeued !== undefined) {
        try {
          onDequeued();
        } catch (error) {
        }
      }
      const record = this.require(sessionId);
      record.latestStatement = null;
      return await operation(record.connection);
    });
  }

  async withStatement<T>(active: ActiveStatementRecord,
    operation: (connection: DbConnection) => Promise<T>, onDequeued?: () => void): Promise<T> {
    const record = this.require(active.sessionId);
    if (record.kind !== 'editor' || record.profileId !== active.profileId) {
      throw ArkDbError.protocol('Statement does not belong to this editor session.');
    }
    return await this.withConnection(active.sessionId, async (connection: DbConnection): Promise<T> => {
      if (this.records.get(active.sessionId) !== record) {
        throw ArkDbError.cancelled('Editor session changed before statement execution.');
      }
      if (active.interruptKind === StatementInterruptKind.Timeout) {
        throw ArkDbError.timeout('Statement timed out before execution.');
      }
      if (active.interruptKind === StatementInterruptKind.User ||
        active.interruptKind === StatementInterruptKind.Force) {
        throw ArkDbError.cancelled('Statement cancelled before execution.');
      }
      record.latestStatement = active;
      let completedSuccessfully = false;
      try {
        const result = await operation(connection);
        completedSuccessfully = true;
        return result;
      } finally {
        active.executionFinished = true;
        const cancellation = record.dispatchedCancellation;
        record.dispatchedCancellation = null;
        const settledInterruptKind = this.currentInterruptKind(active);
        if (completedSuccessfully && cancellation === null &&
          (settledInterruptKind === StatementInterruptKind.User ||
            settledInterruptKind === StatementInterruptKind.Timeout) &&
          active.interruptSettlement === StatementInterruptSettlement.Pending) {
          active.interruptKind = StatementInterruptKind.None;
          active.interruptSettlement = StatementInterruptSettlement.CompletionWon;
        } else if (cancellation !== null) {
          try {
            await cancellation;
          } catch (error) {
            // A definitive refusal belongs to the cancellation response, not the statement result.
            if (!isDefinitiveCancellationError(error as Object)) throw error as Error;
            if (this.cancellationOwnsCurrentInterrupt(active)) {
              active.interruptKind = StatementInterruptKind.None;
              active.interruptSettlement = StatementInterruptSettlement.Refused;
            }
          }
        }
      }
    }, onDequeued);
  }

  withMetadata<T>(sessionId: string, operation: (metadata: MetadataProvider) => Promise<T>): Promise<T> {
    if (this.isMetricsSessionId(sessionId)) {
      return Promise.reject(ArkDbError.protocol('Metrics sessions do not provide metadata.'));
    }
    return this.queueFor(sessionId).run(async (): Promise<T> => {
      const metadata = this.require(sessionId).metadata;
      if (metadata === null) {
        throw ArkDbError.protocol('Session does not provide metadata.');
      }
      return await operation(metadata);
    });
  }

  withServerMetrics<T>(profileId: string, sessionId: string,
    operation: (metrics: ServerMetricsProvider) => Promise<T>): Promise<T> {
    if (sessionId !== this.metricsSessionId(profileId)) {
      return Promise.reject(ArkDbError.protocol('No active metrics session — reconnect and try again.'));
    }
    const lifecycle = this.metricsLifecycles.get(sessionId);
    if (lifecycle === undefined) {
      return Promise.reject(ArkDbError.protocol('No active metrics session — reconnect and try again.'));
    }
    return lifecycle.queue.run(async (): Promise<T> => {
      const record = this.require(sessionId);
      if (record.kind !== 'metrics' || record.profileId !== profileId || record.metrics === null ||
        record.state !== 'ready') {
        throw ArkDbError.protocol('No active metrics session — reconnect and try again.');
      }
      return await operation(record.metrics);
    });
  }

  async cancel(active: ActiveStatementRecord): Promise<void> {
    if (active.cancellationFailure !== null &&
      !isDefinitiveCancellationError(active.cancellationFailure)) {
      active.interruptSettlement = StatementInterruptSettlement.Unknown;
      throw active.cancellationFailure;
    }
    const target = this.records.get(active.sessionId);
    if (target === undefined || !this.isCurrentStatement(target, active)) {
      if (active.cancellationFailure !== null) {
        if (this.cancellationOwnsCurrentInterrupt(active)) {
          active.interruptSettlement = StatementInterruptSettlement.Refused;
        }
        throw active.cancellationFailure;
      }
      this.settleUndispatchedCancellation(active);
      return;
    }
    if (target.selfCancelController !== null) {
      return this.cancelConnectionBound(target, target.selfCancelController, active);
    }
    const targetHandle = this.connectionHandle(active.sessionId);
    const controlSessionId = this.controlSessionId(active.profileId);
    const control = this.require(controlSessionId);
    let dispatched = false;
    const cancellation: Promise<void> = this.queueFor(controlSessionId).run(async (): Promise<void> => {
      if (!this.isCurrentStatement(target, active)) {
        if (active.cancellationFailure !== null) {
          if (this.cancellationOwnsCurrentInterrupt(active)) {
            active.interruptSettlement = StatementInterruptSettlement.Refused;
          }
          throw active.cancellationFailure;
        }
        this.settleUndispatchedCancellation(active);
        return;
      }
      const record = this.require(controlSessionId);
      if (record !== control || record.controller === null) {
        throw ArkDbError.protocol('Control session is unavailable.');
      }
      dispatched = true;
      active.dispatchedInterruptKind = active.interruptKind;
      active.interruptSettlement = StatementInterruptSettlement.Dispatched;
      target.dispatchedCancellation = cancellation;
      await record.controller.cancel(targetHandle);
      active.cancellationFailure = null;
      if (active.interruptSettlement === StatementInterruptSettlement.Dispatched &&
        this.cancellationOwnsCurrentInterrupt(active)) {
        active.interruptSettlement = StatementInterruptSettlement.Accepted;
      }
    }).catch(async (error: Object): Promise<void> => {
      if (!dispatched) throw error as Error;
      if (error instanceof ArkDbError && isDefinitiveCancellationError(error)) {
        active.cancellationFailure = error;
        if (this.cancellationOwnsCurrentInterrupt(active)) {
          active.interruptSettlement = StatementInterruptSettlement.Refused;
        }
        throw error;
      }
      active.cancellationFailure = ArkDbError.network(
        'Cancellation outcome is unknown; editor session was disconnected.');
      if (this.cancellationOwnsCurrentInterrupt(active)) {
        active.interruptSettlement = StatementInterruptSettlement.Unknown;
      }
      try {
        await this.retireEditor(target);
      } catch (cleanup) {
        Logger.w(AppLogTag.Worker, 'Uncertain cancellation cleanup failed');
        active.cancellationFailure = ArkDbError.network(
          'Cancellation outcome is unknown; editor session cleanup failed.');
      }
      throw active.cancellationFailure;
    });
    return cancellation;
  }

  private cancelConnectionBound(target: SessionRecord,
    controller: ConnectionCancellationController, active: ActiveStatementRecord): Promise<void> {
    const cancelQueueId = 'cancel:' + active.sessionId;
    let dispatched = false;
    const cancellation: Promise<void> = this.queueFor(cancelQueueId).run(async (): Promise<void> => {
      if (!this.isCurrentStatement(target, active)) {
        if (active.cancellationFailure !== null) {
          if (this.cancellationOwnsCurrentInterrupt(active)) {
            active.interruptSettlement = StatementInterruptSettlement.Refused;
          }
          throw active.cancellationFailure;
        }
        this.settleUndispatchedCancellation(active);
        return;
      }
      dispatched = true;
      active.dispatchedInterruptKind = active.interruptKind;
      active.interruptSettlement = StatementInterruptSettlement.Dispatched;
      target.dispatchedCancellation = cancellation;
      const result = await controller.cancel();
      if (result.connectionReuse === ConnectionReuse.RequiresSynchronization) {
        throw ArkDbError.network('Cancellation outcome is unknown; editor session requires synchronization.');
      }
      active.cancellationFailure = null;
      if (result.outcome === CancellationOutcome.NotRunning) {
        if (active.interruptSettlement === StatementInterruptSettlement.Dispatched &&
          this.cancellationOwnsCurrentInterrupt(active)) {
          active.interruptSettlement = StatementInterruptSettlement.NotDispatched;
        }
        return;
      }
      if (active.interruptSettlement === StatementInterruptSettlement.Dispatched &&
        this.cancellationOwnsCurrentInterrupt(active)) {
        active.interruptSettlement = StatementInterruptSettlement.Accepted;
      }
    }).catch(async (error: Object): Promise<void> => {
      if (!dispatched) throw error as Error;
      if (error instanceof ArkDbError && isDefinitiveCancellationError(error)) {
        active.cancellationFailure = error;
        if (this.cancellationOwnsCurrentInterrupt(active)) {
          active.interruptSettlement = StatementInterruptSettlement.Refused;
        }
        throw error;
      }
      active.cancellationFailure = ArkDbError.network(
        'Cancellation outcome is unknown; editor session was disconnected.');
      if (this.cancellationOwnsCurrentInterrupt(active)) {
        active.interruptSettlement = StatementInterruptSettlement.Unknown;
      }
      try {
        await this.retireEditor(target);
      } catch (cleanup) {
        Logger.w(AppLogTag.Worker, 'Uncertain cancellation cleanup failed');
        active.cancellationFailure = ArkDbError.network(
          'Cancellation outcome is unknown; editor session cleanup failed.');
      }
      throw active.cancellationFailure;
    });
    return cancellation;
  }

  private isCurrentStatement(record: SessionRecord, active: ActiveStatementRecord): boolean {
    return this.records.get(active.sessionId) === record && record.kind === 'editor' &&
      record.profileId === active.profileId && record.state === 'ready' &&
      record.latestStatement === active && !active.executionFinished &&
      active.interruptKind !== StatementInterruptKind.Force;
  }

  hasControl(profileId: string, sessionId: string = ''): boolean {
    const record = this.records.get(this.controlSessionId(profileId));
    if (record !== undefined && record.controller !== null) {
      return true;
    }
    if (sessionId.length > 0) {
      const target = this.records.get(sessionId);
      if (target !== undefined && target.profileId === profileId && target.selfCancelController !== null) {
        return true;
      }
    }
    let found = false;
    this.records.forEach((candidate: SessionRecord): void => {
      if (candidate.profileId === profileId && candidate.kind === 'editor' &&
        candidate.selfCancelController !== null) {
        found = true;
      }
    });
    return found;
  }

  isInterruptionError(profileId: string, error: ArkDbError, sessionId: string = ''): boolean {
    const record = this.records.get(this.controlSessionId(profileId));
    if (record !== undefined && record.controller !== null &&
      record.controller.isInterruptionError(error)) {
      return true;
    }
    if (sessionId.length > 0) {
      const target = this.records.get(sessionId);
      if (target !== undefined && target.profileId === profileId &&
        target.selfCancelController !== null &&
        target.selfCancelController.isInterruptionError(error)) {
        return true;
      }
    }
    let matched = false;
    this.records.forEach((candidate: SessionRecord): void => {
      if (!matched && candidate.profileId === profileId && candidate.kind === 'editor' &&
        candidate.selfCancelController !== null &&
        candidate.selfCancelController.isInterruptionError(error)) {
        matched = true;
      }
    });
    return matched;
  }

  connectionHandle(sessionId: string): string {
    const record = this.require(sessionId);
    if (record.kind !== 'editor' || record.connectionHandle.length === 0) {
      throw ArkDbError.protocol('Editor connection handle is unavailable.');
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

  private currentInterruptKind(active: ActiveStatementRecord): StatementInterruptKind {
    return active.interruptKind;
  }

  private settleUndispatchedCancellation(active: ActiveStatementRecord): void {
    if (active.interruptSettlement === StatementInterruptSettlement.Pending) {
      active.interruptSettlement = StatementInterruptSettlement.NotDispatched;
    }
  }

  private cancellationOwnsCurrentInterrupt(active: ActiveStatementRecord): boolean {
    const current = this.currentInterruptKind(active);
    if (active.dispatchedInterruptKind === current) return true;
    return active.dispatchedInterruptKind === StatementInterruptKind.Truncation &&
      (current === StatementInterruptKind.Truncation ||
        current === StatementInterruptKind.User ||
        current === StatementInterruptKind.Timeout);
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
      throw ArkDbError.protocol('Invalid metrics session identity.');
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
      throw ArkDbError.protocol('Metrics session identity is unavailable.');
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
      throw ArkDbError.protocol('Metrics sessions must be closed through the metrics lifecycle.');
    }
    let profileId = '';
    let openGeneration = -1;
    let controlConnection: DbConnection | null = null;
    try {
      await this.queueFor(sessionId).run(async (): Promise<void> => {
        const record = this.records.get(sessionId);
        this.records.delete(sessionId);
        if (record !== undefined) {
          profileId = record.profileId;
          openGeneration = record.openGeneration;
          if (record.controlReference !== null) {
            controlConnection = record.controlReference.connection;
            record.controlReference = null;
          }
          await record.connection.close();
        }
      });
    } finally {
      if (profileId.length > 0) {
        await this.releaseControl(profileId, openGeneration, controlConnection);
      }
    }
  }

  async forceCloseEditor(sessionId: string, expected: ActiveStatementRecord | null = null): Promise<void> {
    const record = this.records.get(sessionId);
    if (record === undefined) return;
    if (record.kind !== 'editor') {
      throw ArkDbError.protocol('Only editor sessions can be force-disconnected.');
    }
    if (expected !== null && (record.profileId !== expected.profileId ||
      record.latestStatement !== expected)) return;
    await this.retireEditor(record);
  }

  statementForForceDisconnect(profileId: string, sessionId: string,
    statementId: string): ActiveStatementRecord | null {
    const record = this.records.get(sessionId);
    if (record === undefined || record.profileId !== profileId || record.kind !== 'editor' ||
      record.latestStatement === null || record.latestStatement.statementId !== statementId) return null;
    return record.latestStatement;
  }

  private retireEditor(record: SessionRecord): Promise<void> {
    if (record.closePromise !== null) return record.closePromise;
    if (this.records.get(record.sessionId) !== record) return Promise.resolve();
    this.records.delete(record.sessionId);
    record.state = 'closing';
    const control = record.controlReference;
    record.controlReference = null;
    const closing = this.finishEditorRetirement(record, control);
    record.closePromise = closing;
    return closing;
  }

  private async finishEditorRetirement(record: SessionRecord, control: SessionRecord | null): Promise<void> {
    try {
      await record.connection.close();
    } finally {
      await this.releaseControl(record.profileId, record.openGeneration,
        control !== null ? control.connection : null);
    }
  }

  private require(sessionId: string): SessionRecord {
    const record = this.records.get(sessionId);
    if (record === undefined) {
      throw ArkDbError.protocol('No active session — reconnect and try again.');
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
      throw ArkDbError.cancelled('Profile closed before session opened.');
    }
  }

  private ensureCurrentOpening(profileId: string, generation: number,
    opening: OpeningRequest | null): void {
    if (opening !== null) opening.deadline.remainingMs();
    this.ensureCurrentProfileOpening(profileId, generation);
  }

  private waitForOpening<T>(opening: OpeningRequest | null, operation: () => Promise<T>): Promise<T> {
    return opening === null ? operation() : opening.deadline.wait(operation);
  }

  private async closeRejectedOpenCandidate(connection: DbConnection, primaryError: Error): Promise<void> {
    try {
      await connection.close();
    } catch (error) {
      if (primaryError instanceof ArkDbError && primaryError.kind === ArkDbErrorKind.Cancelled) {
        throw error as Error;
      }
      Logger.w(AppLogTag.Worker, 'Session opening cleanup failed');
    }
  }

  private async rejectReservedMetricsIdentity(connection: DbConnection): Promise<void> {
    const error: ArkDbError = ArkDbError.protocol('Metrics session identity is reserved.');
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
    return error instanceof ArkDbError && error.kind === ArkDbErrorKind.Cancelled;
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
      throw ArkDbError.protocol('Metrics session identity is unavailable.');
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
      if (preservePrimaryError || (primaryError instanceof ArkDbError &&
        primaryError.kind === ArkDbErrorKind.Cancelled)) {
        Logger.d(AppLogTag.Worker, 'metrics open cleanup failed error=' +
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