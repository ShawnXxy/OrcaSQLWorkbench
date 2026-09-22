import { OrcaSqlError, OrcaSqlErrorKind } from '@arkdb/mysql';
import { ActiveStatementRecord, StatementInterruptKind } from './ActiveStatementRegistry';
import { StreamAckRegistry } from './StreamAckRegistry';

export function isDefinitiveCancellationError(error: Object): boolean {
  return error instanceof OrcaSqlError &&
    (error.kind === OrcaSqlErrorKind.Server || error.kind === OrcaSqlErrorKind.Validation);
}

export function settleCancellationAcknowledgements(active: ActiveStatementRecord,
  acknowledgements: StreamAckRegistry, succeeded: boolean): void {
  if (active.cancellationFailure !== null && !isDefinitiveCancellationError(active.cancellationFailure)) {
    acknowledgements.rejectRequest(active.requestId, 'Editor session invalidated after uncertain cancellation.');
  } else if (succeeded) {
    acknowledgements.releaseRequest(active.requestId);
  }
}

export function terminalErrorKindAfterTruncation(truncationInterrupted: boolean,
  interruptKind: StatementInterruptKind): string {
  if (!truncationInterrupted) return '';
  if (interruptKind === StatementInterruptKind.User) return 'cancelled';
  if (interruptKind === StatementInterruptKind.Timeout) return 'timeout';
  return '';
}
