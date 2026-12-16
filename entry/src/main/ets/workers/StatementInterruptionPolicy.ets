import { ArkDbError, ArkDbErrorKind } from '@arkdb/mysql';
import { RpcResponse } from '../infrastructure/rpc/RpcMessages';
import { ActiveStatementRecord, StatementInterruptKind,
  StatementInterruptSettlement } from './ActiveStatementRegistry';
import { StreamAckRegistry } from './StreamAckRegistry';

export function isDefinitiveCancellationError(error: Object): boolean {
  return error instanceof ArkDbError &&
    (error.kind === ArkDbErrorKind.Server || error.kind === ArkDbErrorKind.Validation ||
      error.kind === ArkDbErrorKind.Unsupported);
}

export function settleCancellationAcknowledgements(active: ActiveStatementRecord,
  acknowledgements: StreamAckRegistry, succeeded: boolean): void {
  if (active.cancellationFailure !== null && !isDefinitiveCancellationError(active.cancellationFailure)) {
    acknowledgements.rejectRequest(active.requestId, 'Editor session invalidated after uncertain cancellation.');
  } else if (succeeded && !active.executionFinished) {
    acknowledgements.releaseRequest(active.requestId, active.sessionId);
  }
}

export function terminalErrorKindForCompletedExecution(interruptKind: StatementInterruptKind): string {
  if (interruptKind === StatementInterruptKind.User) return 'cancelled';
  if (interruptKind === StatementInterruptKind.Timeout) return 'timeout';
  return '';
}

export function applyCompletedExecutionResponse(response: RpcResponse, dataJson: string,
  active: ActiveStatementRecord): void {
  response.driverSucceeded = true;
  response.dataJson = dataJson;
  const terminalErrorKind = active.interruptSettlement === StatementInterruptSettlement.Accepted ?
    terminalErrorKindForCompletedExecution(active.interruptKind) : '';
  if (terminalErrorKind === 'cancelled') {
    response.ok = false;
    response.errorKind = 'cancelled';
    response.errorMessage = 'Statement cancelled.';
  } else if (terminalErrorKind === 'timeout') {
    response.ok = false;
    response.errorKind = 'timeout';
    response.errorMessage = 'Statement timed out.';
  } else {
    response.ok = true;
  }
}

export function executionErrorAfterInterruption(error: Object,
  active: ActiveStatementRecord, interruptionError: boolean): Object {
  if (active.interruptKind === StatementInterruptKind.Force) {
    return ArkDbError.network('Editor session force-disconnected; statement outcome is unknown.');
  }
  if (error instanceof ArkDbError && interruptionError &&
    active.interruptKind === StatementInterruptKind.User) {
    return ArkDbError.cancelled('Statement cancelled.');
  }
  if (error instanceof ArkDbError && interruptionError &&
    active.interruptKind === StatementInterruptKind.Timeout) {
    return ArkDbError.timeout('Statement timed out.');
  }
  return error;
}
