import { describe, it, expect } from '@ohos/hypium';
import { EditorExecutionStatement } from
  '../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { StatementExecutionHandle, TestResult } from
  '../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { RpcEvent, RpcResponse } from '../../../main/ets/infrastructure/rpc/RpcMessages';
import { QueryExecutionState } from '../../../main/ets/features/sql-editor/model/QueryExecution';
import { WorkspaceExecutionRegistry } from
  '../../../main/ets/features/sql-editor/services/WorkspaceExecutionRegistry';
import { ScriptErrorPolicy } from
  '../../../main/ets/features/sql-editor/services/SqlExecutionCoordinator';

export default function workspaceExecutionRegistryTest() {
  describe('WorkspaceExecutionRegistry', () => {
    it('retainsIndependentCoordinatorAndResultStatePerTab', 0, () => {
      const ids = new TestIds(['run-a', 'statement-a', 'run-b', 'statement-b']);
      const registry = new WorkspaceExecutionRegistry((): string => ids.next(), (): number => 10);
      const first = registry.getOrCreate('tab-a', 'profile');
      const second = registry.getOrCreate('tab-b', 'profile');
      const firstDispatch = first.coordinator.start([statement('SELECT 1')]);
      const secondDispatch = second.coordinator.start([statement('SELECT 2')]);
      first.results.beginRun(firstDispatch.runId);
      second.results.beginRun(secondDispatch.runId);

      expect(registry.getOrCreate('tab-a', 'profile') === first).assertTrue();
      expect(first.coordinator.runId).assertEqual('run-a');
      expect(second.coordinator.runId).assertEqual('run-b');
      expect(first.results.activeRun()!.runId).assertEqual('run-a');
      expect(second.results.activeRun()!.runId).assertEqual('run-b');
    });

    it('filtersProfilesAndRejectsTabRebinding', 0, () => {
      const ids = new TestIds([]);
      const registry = new WorkspaceExecutionRegistry((): string => ids.next(), (): number => 10);
      registry.getOrCreate('tab-a', 'profile-a');
      registry.getOrCreate('tab-b', 'profile-b');
      registry.getOrCreate('tab-c', 'profile-a');
      expect(registry.forProfile('profile-a').length).assertEqual(2);
      expect(registry.forProfile('profile-a')[0].tabId).assertEqual('tab-a');
      expectRejected((): void => { registry.getOrCreate('tab-a', 'profile-b'); });
    });

    it('isolatesTransportAckCountersAndStatusPerTab', 0, () => {
      const ids = new TestIds([]);
      const registry = new WorkspaceExecutionRegistry((): string => ids.next(), (): number => 10);
      const first = registry.getOrCreate('tab-a', 'profile');
      const second = registry.getOrCreate('tab-b', 'profile');
      first.sessionOpening = Promise.resolve(new TestResult());
      first.activeExecution = new StatementExecutionHandle(7, Promise.resolve(new RpcResponse()),
        (sequence: number): void => {});
      first.pendingChunkEvent = new RpcEvent();
      first.pendingChunkExecution = first.activeExecution;
      first.loadedRows = 12;
      first.retentionBlocked = true;
      first.retentionStopRequested = true;
      first.retentionStopState = QueryExecutionState.Cancelled;
      first.cancelling = true;
      first.timeoutStopRequested = true;
      first.forceDisconnectAvailable = true;
      first.statementTimeoutMs = 15000;
      first.maxRows = 5000;
      first.scriptErrorPolicy = ScriptErrorPolicy.ContinueAfterError;
      first.runDocumentVersion = 8;
      first.status = 'Streaming rows';
      first.resultRevision = 4;

      expect(second.sessionOpening === null).assertTrue();
      expect(second.activeExecution === null).assertTrue();
      expect(second.pendingChunkEvent === null).assertTrue();
      expect(second.loadedRows).assertEqual(0);
      expect(second.retentionBlocked).assertFalse();
      expect(second.retentionStopRequested).assertFalse();
      expect(second.retentionStopState).assertEqual(QueryExecutionState.Pending);
      expect(second.cancelling).assertFalse();
      expect(second.timeoutStopRequested).assertFalse();
      expect(second.forceDisconnectAvailable).assertFalse();
      expect(second.statementTimeoutMs).assertEqual(0);
      expect(second.maxRows).assertEqual(0);
      expect(second.scriptErrorPolicy).assertEqual(ScriptErrorPolicy.StopOnError);
      expect(second.runDocumentVersion).assertEqual(0);
      expect(second.status).assertEqual('Ready');
      expect(second.resultRevision).assertEqual(0);
    });

    it('keepsExecutionBlockedWhileForceDisconnectOutlivesTheRun', 0, () => {
      const ids = new TestIds(['run', 'statement']);
      const registry = new WorkspaceExecutionRegistry((): string => ids.next(), (): number => 10);
      const context = registry.getOrCreate('tab', 'profile');
      context.coordinator.start([statement('SELECT 1')]);
      context.activeExecution = new StatementExecutionHandle(7, Promise.resolve(new RpcResponse()),
        (sequence: number): void => {});
      context.cancelling = true;
      context.forceDisconnectPending = true;
      context.status = 'Stopped after current statement';

      context.clearRunState();

      expect(context.coordinator.isActive).assertFalse();
      expect(context.activeExecution === null).assertTrue();
      expect(context.forceDisconnectPending).assertTrue();
      expect(context.cancelling).assertTrue();
      expect(context.executionStartBlocked).assertTrue();
      expect(registry.hasPendingForceDisconnect()).assertTrue();
      expect(context.status).assertEqual('Stopped after current statement');
      context.forceDisconnectPending = false;
      context.cancelling = false;
      expect(context.executionStartBlocked).assertFalse();
      expect(registry.hasPendingForceDisconnect()).assertFalse();
    });

    it('tracksPendingForceDisconnectAcrossTabs', 0, () => {
      const registry = new WorkspaceExecutionRegistry((): string => 'unused', (): number => 10);
      const first = registry.getOrCreate('tab-a', 'profile');
      const second = registry.getOrCreate('tab-b', 'other-profile');
      first.forceDisconnectPending = true;
      second.forceDisconnectPending = true;
      expect(registry.hasPendingForceDisconnectForProfile('profile')).assertTrue();
      expect(registry.hasPendingForceDisconnectForProfile('unrelated')).assertFalse();
      first.forceDisconnectPending = false;
      expect(registry.hasPendingForceDisconnect()).assertTrue();
      expect(registry.hasPendingForceDisconnectForProfile('profile')).assertFalse();
      expect(registry.hasPendingForceDisconnectForProfile('other-profile')).assertTrue();
      second.forceDisconnectPending = false;
      expect(registry.hasPendingForceDisconnect()).assertFalse();
    });

    it('removesOnlyIdleContexts', 0, () => {
      const ids = new TestIds(['run', 'statement']);
      const registry = new WorkspaceExecutionRegistry((): string => ids.next(), (): number => 10);
      registry.getOrCreate('idle', 'profile');
      const active = registry.getOrCreate('active', 'profile');
      active.coordinator.start([statement('SELECT 1')]);
      registry.remove('idle');
      expect(registry.existing('idle') === null).assertTrue();
      expectRejected((): void => { registry.remove('active'); });
    });
  });
}

class TestIds {
  private values: string[];
  private index: number = 0;

  constructor(values: string[]) {
    this.values = values;
  }

  next(): string {
    const value = this.values[this.index];
    this.index++;
    return value;
  }
}

function statement(sql: string): EditorExecutionStatement {
  const value = new EditorExecutionStatement();
  value.ordinal = 0;
  value.from = 0;
  value.to = sql.length;
  value.startLine = 1;
  value.endLine = 1;
  value.sql = sql;
  return value;
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}