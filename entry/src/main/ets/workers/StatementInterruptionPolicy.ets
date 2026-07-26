import { StatementInterruptKind } from './ActiveStatementRegistry';

export function terminalErrorKindAfterTruncation(truncationInterrupted: boolean,
  interruptKind: StatementInterruptKind): string {
  if (!truncationInterrupted) return '';
  if (interruptKind === StatementInterruptKind.User) return 'cancelled';
  if (interruptKind === StatementInterruptKind.Timeout) return 'timeout';
  return '';
}
