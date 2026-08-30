import { ConnectionConfigField, ConnectionValidationIssue } from '@arkdb/mysql';

export class ConnectionFormFeedbackState {
  nameError: string = '';
  hostError: string = '';
  portError: string = '';
  userError: string = '';
  timeoutError: string = '';
  clientCredentialsError: string = '';
  tlsVersionsError: string = '';
  testMessage: string = '';
}

export function dispatchConnectionActionIfValid(
  issues: ConnectionValidationIssue[],
  action: () => void
): boolean {
  if (issues.length > 0) return false;
  action();
  return true;
}

export function clearEditedConnectionFieldFeedback(
  current: ConnectionFormFeedbackState,
  field: ConnectionConfigField
): ConnectionFormFeedbackState {
  const next = new ConnectionFormFeedbackState();
  next.nameError = current.nameError;
  next.hostError = current.hostError;
  next.portError = current.portError;
  next.userError = current.userError;
  next.timeoutError = current.timeoutError;
  next.clientCredentialsError = current.clientCredentialsError;
  next.tlsVersionsError = current.tlsVersionsError;
  next.testMessage = current.testMessage;

  if (field === ConnectionConfigField.Name) {
    next.nameError = '';
  } else if (field === ConnectionConfigField.Host) {
    next.hostError = '';
  } else if (field === ConnectionConfigField.Port) {
    next.portError = '';
  } else if (field === ConnectionConfigField.User) {
    next.userError = '';
  } else if (field === ConnectionConfigField.ConnectTimeoutMs) {
    next.timeoutError = '';
  } else if (field === ConnectionConfigField.ClientCredentials) {
    next.clientCredentialsError = '';
  } else if (field === ConnectionConfigField.TlsVersions) {
    next.tlsVersionsError = '';
  }
  return next;
}

export function firstInvalidConnectionTab(issues: ConnectionValidationIssue[]): string {
  if (issues.length === 0) return '';
  const field = issues[0].field;
  if (field === ConnectionConfigField.ConnectTimeoutMs) return 'advanced';
  if (field === ConnectionConfigField.ClientCredentials ||
    field === ConnectionConfigField.TlsVersions) {
    return 'ssl';
  }
  return 'general';
}

export function parseConnectionInteger(value: string, minimum: number, maximum: number): number | null {
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || minimum > maximum) {
    return null;
  }

  const trimmed = value.trim();
  const pattern = minimum < 0 ? /^-?(?:0|[1-9][0-9]*)$/ : /^(?:0|[1-9][0-9]*)$/;
  if (!pattern.test(trimmed) || trimmed === '-0') {
    return null;
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return null;
  }
  return parsed;
}
