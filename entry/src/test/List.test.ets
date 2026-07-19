import activeStatementRegistryTest from './ActiveStatementRegistry.test';
import editorTabTest from './EditorTab.test';
import localUnitTest from './LocalUnit.test';
import metadataCatalogTest from './MetadataCatalog.test';
import metadataRpcCodecTest from './MetadataRpcCodec.test';
import pendingRpcRegistryTest from './PendingRpcRegistry.test';
import queryHistoryTest from './QueryHistory.test';
import resultEventCodecTest from './ResultEventCodec.test';
import resultGridModelTest from './ResultGridModel.test';
import resultCodecTest from './ResultCodec.test';
import sessionRegistryTest from './SessionRegistry.test';
import sessionControlPolicyTest from './SessionControlPolicy.test';
import sqlExecutionCoordinatorTest from './SqlExecutionCoordinator.test';
import sqlDialectRegistryTest from './SqlDialectRegistry.test';
import streamAckRegistryTest from './StreamAckRegistry.test';
import workspaceResultStoreTest from './WorkspaceResultStore.test';
import workspaceExecutionRegistryTest from './WorkspaceExecutionRegistry.test';
import workspaceViewModelTest from './WorkspaceViewModel.test';

export default function testsuite() {
  activeStatementRegistryTest();
  editorTabTest();
  localUnitTest();
  metadataCatalogTest();
  metadataRpcCodecTest();
  pendingRpcRegistryTest();
  queryHistoryTest();
  resultEventCodecTest();
  resultGridModelTest();
  resultCodecTest();
  sessionRegistryTest();
  sessionControlPolicyTest();
  sqlExecutionCoordinatorTest();
  sqlDialectRegistryTest();
  streamAckRegistryTest();
  workspaceExecutionRegistryTest();
  workspaceResultStoreTest();
  workspaceViewModelTest();
}