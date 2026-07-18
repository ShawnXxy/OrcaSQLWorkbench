export enum AutocommitChangeAction {
  Ignore = 'ignore',
  Apply = 'apply',
  ResolveTransaction = 'resolveTransaction'
}

export enum StopAction {
  Ignore = 'ignore',
  GracefulCancel = 'gracefulCancel',
  ConfirmForceDisconnect = 'confirmForceDisconnect'
}

export function autocommitChangeAction(connected: boolean, supportsTransactions: boolean,
  running: boolean, commandPending: boolean, currentAutocommit: boolean,
  inTransaction: boolean, requestedAutocommit: boolean): AutocommitChangeAction {
  if (!connected || !supportsTransactions || running || commandPending ||
    requestedAutocommit === currentAutocommit) {
    return AutocommitChangeAction.Ignore;
  }
  if (requestedAutocommit && inTransaction) return AutocommitChangeAction.ResolveTransaction;
  return AutocommitChangeAction.Apply;
}

export function transactionCommandEnabled(connected: boolean, supportsTransactions: boolean,
  running: boolean, commandPending: boolean, inTransaction: boolean): boolean {
  return connected && supportsTransactions && !running && !commandPending && inTransaction;
}

export function stopAction(running: boolean, cancelling: boolean, statementId: string,
  supportsGracefulCancel: boolean): StopAction {
  if (!running || cancelling || statementId.length === 0) return StopAction.Ignore;
  return supportsGracefulCancel ? StopAction.GracefulCancel : StopAction.ConfirmForceDisconnect;
}