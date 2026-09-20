import { QueryOptions } from '@arkdb/mysql';
import { describe, expect, it } from '@ohos/hypium';
import { EngineRpcClient } from '../../../../main/ets/infrastructure/rpc/EngineRpcClient';
import { RpcEvent, RpcRequest, RpcResponse } from '../../../../main/ets/infrastructure/rpc/RpcMessages';
import { activateTabCommand, snapshotCommand } from
  '../../../../main/ets/features/sql-editor/model/EditorBridgeMessages';
import { decodeEditorWorkspace, EditorTab, encodeEditorWorkspace } from
  '../../../../main/ets/features/sql-editor/model/EditorTab';
import { WorkspaceExecutionState, WorkspaceSessionState, WorkspaceViewModel } from
  '../../../../main/ets/features/sql-editor/services/WorkspaceViewModel';
import { CampaignRpcTimers, CampaignWorkerFailure, CampaignWorkerPort } from './CampaignWorkerPort';

export default function campaignRecoveryDeviceTest(): void {
  describe('MysqlV1CampaignRecoveryDevice', () => {
    it('settlesPendingWorkAcrossTerminalFaults', 0, async () => {
      const failures: CampaignWorkerFailure[] = [
        CampaignWorkerFailure.Exit, CampaignWorkerFailure.Error, CampaignWorkerFailure.MessageError
      ];
      for (const failure of failures) {
        const workspace = readyWorkspace();
        const port = new CampaignWorkerPort();
        const timers = new CampaignRpcTimers();
        let notifications = 0;
        const client = new EngineRpcClient('', 5, (message: string): void => {
          notifications++;
          workspace.markAllDisconnected();
        }, port, timers);
        const first = rejected(client.listDatabases('profile-a'));
        const second = rejected(client.listDatabases('profile-b'));
        const execution = client.executeStatement('profile-a', 'session-a', 'run', 'statement',
          'SELECT 1', new QueryOptions(), (event: RpcEvent): void => {});
        const final = rejected(execution.finalResponse);
        expect(client.pendingRequestCount).assertEqual(3);
        expect(timers.pendingCount()).assertEqual(2);

        port.fail(failure);
        port.fail(CampaignWorkerFailure.Exit);

        expect(await first).assertTrue();
        expect(await second).assertTrue();
        expect(await final).assertTrue();
        expect(client.pendingRequestCount).assertEqual(0);
        expect(timers.pendingCount()).assertEqual(0);
        expect(timers.fireAll()).assertEqual(0);
        expect(notifications).assertEqual(1);
        expect(port.terminations).assertEqual(1);
        for (const tabId of ['draft-a', 'draft-b']) {
          expect(workspace.runtime(tabId).sessionState).assertEqual(WorkspaceSessionState.Disconnected);
          expect(workspace.runtime(tabId).sessionId).assertEqual('');
          expect(workspace.runtime(tabId).executionState).assertEqual(WorkspaceExecutionState.Idle);
          expect(workspace.runtime(tabId).inTransaction).assertFalse();
          expect(workspace.runtime(tabId).commandPending).assertFalse();
        }
        expect(workspace.tabById('draft-a')!.text).assertEqual('first local draft');
        expect(workspace.tabById('draft-b')!.profileId).assertEqual('profile-b');
      }
    });

    it('rejectsLateChunksAndRequiresFreshClient', 0, async () => {
      const port = new CampaignWorkerPort();
      const client = new EngineRpcClient('', 5, (message: string): void => {}, port);
      let delivered = 0;
      const execution = client.executeStatement('profile-a', 'session-a', 'run', 'statement',
        'SELECT 1', new QueryOptions(), (event: RpcEvent): void => { delivered++; });
      const final = rejected(execution.finalResponse);
      const start = eventFor(port.request(1), 'resultStart');
      start.resultSetId = 'result';
      port.emit(start);
      expect(delivered).assertEqual(1);

      port.fail(CampaignWorkerFailure.Exit);
      const chunk = eventFor(port.request(1), 'rowChunk');
      chunk.resultSetId = 'result';
      chunk.sequence = 1;
      chunk.dataJson = '[]';
      port.emit(chunk);
      execution.acknowledge(1);
      expect(await final).assertTrue();
      expect(delivered).assertEqual(1);
      expect(await rejected(client.listDatabases('profile-a'))).assertTrue();
      expect(port.postedCount()).assertEqual(2);
      expect(execution.workerAvailable).assertFalse();

      const replacementPort = new CampaignWorkerPort();
      const replacement = new EngineRpcClient('', 5, (message: string): void => {}, replacementPort);
      expect(replacementPort.postedCount()).assertEqual(1);
      const reconnectProbe = replacement.listDatabases('profile-a');
      const response = responseFor(replacementPort.request(1));
      response.ok = true;
      response.dataJson = '[]';
      replacementPort.emit(response);
      expect((await reconnectProbe).length).assertEqual(0);
      expect(replacement.pendingRequestCount).assertEqual(0);
      replacement.terminate();
    });

    it('restoresLatestDraftWithoutRestoringRuntime', 0, () => {
      const workspace = readyWorkspace();
      workspace.updateDocument('draft-a', 'newest local draft', 11, true, 2, 7, 16, 320);
      workspace.markAllDisconnected();
      const encoded = encodeEditorWorkspace(workspace.snapshot());
      const restored = new WorkspaceViewModel(decodeEditorWorkspace(encoded));

      expect(encoded.includes('session-a')).assertFalse();
      expect(encoded.includes('inTransaction')).assertFalse();
      expect(restored.tabById('draft-a')!.text).assertEqual('newest local draft');
      expect(restored.tabById('draft-a')!.selectionHead).assertEqual(7);
      expect(restored.tabById('draft-a')!.scrollTop).assertEqual(320);
      expect(restored.tabById('draft-b')!.text).assertEqual('second local draft');
      expect(restored.runtime('draft-a').sessionState).assertEqual(WorkspaceSessionState.Offline);
      expect(restored.runtime('draft-a').executionState).assertEqual(WorkspaceExecutionState.Idle);
      expect(restored.runtime('draft-a').inTransaction).assertFalse();
      expect(restored.tabById('draft-a')!.dirty).assertTrue();
    });

    it('repeatsSnapshotReactivationWithoutAutomaticExecution', 0, () => {
      let workspace = readyWorkspace();
      let previousRequest = '';
      for (let repetition = 1; repetition <= 3; repetition++) {
        workspace.updateDocument('draft-a', 'latest retained draft', 10 + repetition, true,
          2, 7, 16, 320);
        workspace.markAllDisconnected();
        workspace = new WorkspaceViewModel(workspace.snapshot());
        const tab = workspace.activateTab('draft-a');
        const activate = activateTabCommand(tab.id, tab.text, tab.documentVersion,
          tab.selectionAnchor, tab.selectionHead, tab.scrollLeft, tab.scrollTop);
        const snapshot = snapshotCommand(tab.id, tab.documentVersion, 'campaign-snapshot-' + repetition);
        expect(activate.command).assertEqual('activateTab');
        expect(activate.payload.text).assertEqual('latest retained draft');
        expect(activate.payload.selectionHead).assertEqual(7);
        expect(activate.payload.scrollTop).assertEqual(320);
        expect(activate.requestId === previousRequest).assertFalse();
        expect(snapshot.command).assertEqual('getSnapshot');
        expect(snapshot.documentVersion).assertEqual(tab.documentVersion);
        previousRequest = activate.requestId;
        let staleRejected = false;
        try {
          workspace.updateDocument(tab.id, 'old snapshot', tab.documentVersion - 1, true, 0, 0, 0, 0);
        } catch (error) {
          staleRejected = true;
        }
        expect(staleRejected).assertTrue();
        expect(workspace.tabById(tab.id)!.text).assertEqual('latest retained draft');
        expect(workspace.runtime(tab.id).sessionId).assertEqual('');
        expect(workspace.runtime(tab.id).executionState).assertEqual(WorkspaceExecutionState.Idle);
      }
    });
  });
}

function readyWorkspace(): WorkspaceViewModel {
  const model = new WorkspaceViewModel();
  model.openTab(draft('draft-a', 'profile-a', 'first local draft'));
  model.openTab(draft('draft-b', 'profile-b', 'second local draft'));
  model.setSessionState('draft-a', WorkspaceSessionState.Ready, 'session-a', true, false, true);
  model.setSessionState('draft-b', WorkspaceSessionState.Ready, 'session-b', true, true, false);
  model.setExecutionState('draft-a', WorkspaceExecutionState.Running);
  model.setCommandPending('draft-b', true);
  return model;
}

function draft(id: string, profileId: string, text: string): EditorTab {
  const tab = new EditorTab();
  tab.id = id;
  tab.title = 'Campaign ' + id;
  tab.profileId = profileId;
  tab.text = text;
  tab.documentVersion = 10;
  tab.dirty = true;
  return tab;
}

function rejected<T>(operation: Promise<T>): Promise<boolean> {
  return operation.then((value: T): boolean => false, (error: Object): boolean => true);
}

function responseFor(request: RpcRequest): RpcResponse {
  const response = new RpcResponse();
  response.id = request.id;
  response.op = request.op;
  response.profileId = request.profileId;
  response.sessionId = request.sessionId;
  response.sessionKind = request.sessionKind;
  response.runId = request.runId;
  response.statementId = request.statementId;
  return response;
}

function eventFor(request: RpcRequest, name: string): RpcEvent {
  const event = new RpcEvent();
  event.requestId = request.id;
  event.op = request.op;
  event.event = name;
  event.profileId = request.profileId;
  event.sessionId = request.sessionId;
  event.sessionKind = request.sessionKind;
  event.runId = request.runId;
  event.statementId = request.statementId;
  return event;
}
