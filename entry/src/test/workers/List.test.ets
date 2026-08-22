import activeStatementRegistryTest from './ActiveStatementRegistry.test';
import sessionRegistryTest from './SessionRegistry.test';
import statementCancellationFlightTest from './StatementCancellationFlight.test';
import statementInterruptionPolicyTest from './StatementInterruptionPolicy.test';
import statementTimingTrackerTest from './StatementTimingTracker.test';
import streamAckRegistryTest from './StreamAckRegistry.test';

export default function testsuite(): void {
  activeStatementRegistryTest();
  sessionRegistryTest();
  statementCancellationFlightTest();
  statementInterruptionPolicyTest();
  statementTimingTrackerTest();
  streamAckRegistryTest();
}
