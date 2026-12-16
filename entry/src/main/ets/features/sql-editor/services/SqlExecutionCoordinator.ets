import { EditorExecutionStatement } from '../model/EditorBridgeMessages';

const MAX_SCRIPT_STATEMENTS: number = 10000;

export enum ScriptErrorPolicy {
  StopOnError = 'stopOnError',
  ContinueAfterError = 'continueAfterError'
}

export enum ExecutionCoordinatorState {
  Idle = 'idle',
  Running = 'running',
  CancelRequested = 'cancelRequested',
  Completed = 'completed',
  Failed = 'failed',
  Stopped = 'stopped'
}

export enum ExecutionAdvanceKind {
  Statement = 'statement',
  Completed = 'completed',
  CompletedWithErrors = 'completedWithErrors',
  Failed = 'failed',
  Stopped = 'stopped'
}

export class ExecutionDispatch {
  runId: string = '';
  statementId: string = '';
  statementIndex: number = -1;
  statementCount: number = 0;
  startedAtMs: number = 0;
  statement: EditorExecutionStatement = new EditorExecutionStatement();
}

export class ExecutionAdvance {
  kind: ExecutionAdvanceKind = ExecutionAdvanceKind.Failed;
  dispatch: ExecutionDispatch | null = null;
}

export class SqlExecutionCoordinator {
  private idFactory: () => string;
  private clock: () => number;
  private coordinatorState: ExecutionCoordinatorState = ExecutionCoordinatorState.Idle;
  private errorPolicy: ScriptErrorPolicy = ScriptErrorPolicy.StopOnError;
  private runIdentifier: string = '';
  private statements: EditorExecutionStatement[] = [];
  private nextStatementIndex: number = 0;
  private currentDispatch: ExecutionDispatch | null = null;
  private failures: number = 0;
  private usedIds: Set<string> = new Set<string>();

  constructor(idFactory: () => string, clock: () => number) {
    this.idFactory = idFactory;
    this.clock = clock;
  }

  get state(): ExecutionCoordinatorState {
    return this.coordinatorState;
  }

  get isActive(): boolean {
    return this.coordinatorState === ExecutionCoordinatorState.Running ||
      this.coordinatorState === ExecutionCoordinatorState.CancelRequested;
  }

  get runId(): string {
    return this.runIdentifier;
  }

  get statementCount(): number {
    return this.statements.length;
  }

  get activeStatementId(): string {
    return this.currentDispatch !== null ? this.currentDispatch.statementId : '';
  }

  get activeStatementIndex(): number {
    return this.currentDispatch !== null ? this.currentDispatch.statementIndex : -1;
  }

  get lastStatementIndex(): number {
    return this.nextStatementIndex > 0 ? this.nextStatementIndex - 1 : -1;
  }

  get activeStartedAtMs(): number {
    return this.currentDispatch !== null ? this.currentDispatch.startedAtMs : 0;
  }

  get activeStatement(): EditorExecutionStatement | null {
    return this.currentDispatch !== null ? copyStatement(this.currentDispatch.statement) : null;
  }

  get failureCount(): number {
    return this.failures;
  }

  get hasRemainingStatements(): boolean {
    return this.nextStatementIndex < this.statements.length;
  }

  start(statements: EditorExecutionStatement[],
    errorPolicy: ScriptErrorPolicy = ScriptErrorPolicy.StopOnError): ExecutionDispatch {
    if (this.isActive) throw new Error('An execution run is already active.');
    if (!Array.isArray(statements) || statements.length === 0 || statements.length > MAX_SCRIPT_STATEMENTS) {
      throw new Error('Execution requires between 1 and 10000 statements.');
    }
    const copied: EditorExecutionStatement[] = [];
    for (let index = 0; index < statements.length; index++) {
      copied.push(validatedStatement(statements[index], index));
    }
    this.reset();
    this.errorPolicy = errorPolicy;
    this.statements = copied;
    this.runIdentifier = this.nextUniqueId();
    this.coordinatorState = ExecutionCoordinatorState.Running;
    return this.startNextStatement();
  }

  requestStop(statementId: string): boolean {
    if (this.coordinatorState !== ExecutionCoordinatorState.Running ||
      this.currentDispatch === null || this.currentDispatch.statementId !== statementId) {
      return false;
    }
    this.coordinatorState = ExecutionCoordinatorState.CancelRequested;
    return true;
  }

  restoreAfterStopFailure(statementId: string): boolean {
    if (this.coordinatorState !== ExecutionCoordinatorState.CancelRequested ||
      this.currentDispatch === null || this.currentDispatch.statementId !== statementId) {
      return false;
    }
    this.coordinatorState = ExecutionCoordinatorState.Running;
    return true;
  }

  completeSuccess(statementId: string, allowNextStatement: boolean = true): ExecutionAdvance {
    this.requireActive(statementId);
    this.currentDispatch = null;
    if (this.coordinatorState === ExecutionCoordinatorState.CancelRequested &&
      this.nextStatementIndex < this.statements.length) {
      this.coordinatorState = ExecutionCoordinatorState.Stopped;
      return advance(ExecutionAdvanceKind.Stopped);
    }
    if (!allowNextStatement && this.nextStatementIndex < this.statements.length) {
      this.coordinatorState = ExecutionCoordinatorState.Stopped;
      return advance(ExecutionAdvanceKind.Stopped);
    }
    if (this.nextStatementIndex < this.statements.length) {
      return statementAdvance(this.startNextStatement());
    }
    this.coordinatorState = ExecutionCoordinatorState.Completed;
    return advance(this.failures > 0 ?
      ExecutionAdvanceKind.CompletedWithErrors : ExecutionAdvanceKind.Completed);
  }

  completeFailure(statementId: string, continuable: boolean,
    allowNextStatement: boolean = true): ExecutionAdvance {
    this.requireActive(statementId);
    this.failures++;
    this.currentDispatch = null;
    if (this.coordinatorState === ExecutionCoordinatorState.CancelRequested) {
      this.coordinatorState = ExecutionCoordinatorState.Stopped;
      return advance(ExecutionAdvanceKind.Stopped);
    }
    if (this.errorPolicy === ScriptErrorPolicy.ContinueAfterError && continuable) {
      if (this.nextStatementIndex < this.statements.length) {
        if (allowNextStatement) return statementAdvance(this.startNextStatement());
      } else {
        this.coordinatorState = ExecutionCoordinatorState.Completed;
        return advance(ExecutionAdvanceKind.CompletedWithErrors);
      }
    }
    this.coordinatorState = ExecutionCoordinatorState.Failed;
    return advance(ExecutionAdvanceKind.Failed);
  }

  abort(): void {
    this.reset();
  }

  private startNextStatement(): ExecutionDispatch {
    if (this.nextStatementIndex >= this.statements.length) {
      throw new Error('No statement remains to execute.');
    }
    const dispatch = new ExecutionDispatch();
    dispatch.runId = this.runIdentifier;
    dispatch.statementId = this.nextUniqueId();
    dispatch.statementIndex = this.nextStatementIndex;
    dispatch.statementCount = this.statements.length;
    dispatch.startedAtMs = this.clock();
    if (!Number.isSafeInteger(dispatch.startedAtMs) || dispatch.startedAtMs < 0) {
      throw new Error('Execution clock returned an invalid timestamp.');
    }
    dispatch.statement = copyStatement(this.statements[this.nextStatementIndex]);
    this.nextStatementIndex++;
    this.currentDispatch = dispatch;
    this.coordinatorState = ExecutionCoordinatorState.Running;
    return copyDispatch(dispatch);
  }

  private requireActive(statementId: string): void {
    if (!this.isActive || this.currentDispatch === null ||
      this.currentDispatch.statementId !== statementId) {
      throw new Error('Statement completion does not match the active execution.');
    }
  }

  private nextUniqueId(): string {
    const id = this.idFactory();
    if (typeof id !== 'string' || id.length === 0 || this.usedIds.has(id)) {
      throw new Error('Execution ids must be non-empty and unique.');
    }
    this.usedIds.add(id);
    return id;
  }

  private reset(): void {
    this.coordinatorState = ExecutionCoordinatorState.Idle;
    this.errorPolicy = ScriptErrorPolicy.StopOnError;
    this.runIdentifier = '';
    this.statements = [];
    this.nextStatementIndex = 0;
    this.currentDispatch = null;
    this.failures = 0;
    this.usedIds.clear();
  }
}

function advance(kind: ExecutionAdvanceKind): ExecutionAdvance {
  const value = new ExecutionAdvance();
  value.kind = kind;
  return value;
}

function statementAdvance(dispatch: ExecutionDispatch): ExecutionAdvance {
  const value = advance(ExecutionAdvanceKind.Statement);
  value.dispatch = dispatch;
  return value;
}

function copyDispatch(source: ExecutionDispatch): ExecutionDispatch {
  const value = new ExecutionDispatch();
  value.runId = source.runId;
  value.statementId = source.statementId;
  value.statementIndex = source.statementIndex;
  value.statementCount = source.statementCount;
  value.startedAtMs = source.startedAtMs;
  value.statement = copyStatement(source.statement);
  return value;
}

function validatedStatement(source: EditorExecutionStatement, expectedOrdinal: number): EditorExecutionStatement {
  if (source === null || source.ordinal !== expectedOrdinal || !Number.isSafeInteger(source.from) ||
    !Number.isSafeInteger(source.to) || source.from < 0 || source.to <= source.from ||
    !Number.isSafeInteger(source.startLine) || !Number.isSafeInteger(source.endLine) ||
    source.startLine < 1 || source.endLine < source.startLine || typeof source.delimiter !== 'string' ||
    source.delimiter.length === 0 || typeof source.sql !== 'string' || source.sql.trim().length === 0) {
    throw new Error('Invalid planned execution statement.');
  }
  return copyStatement(source);
}

function copyStatement(source: EditorExecutionStatement): EditorExecutionStatement {
  const value = new EditorExecutionStatement();
  value.ordinal = source.ordinal;
  value.from = source.from;
  value.to = source.to;
  value.startLine = source.startLine;
  value.endLine = source.endLine;
  value.delimiter = source.delimiter;
  value.sql = source.sql;
  return value;
}