import localUnitTest from './LocalUnit.test';
import metadataCatalogTest from './MetadataCatalog.test';
import metadataRpcCodecTest from './MetadataRpcCodec.test';
import resultEventCodecTest from './ResultEventCodec.test';
import resultCodecTest from './ResultCodec.test';
import sessionRegistryTest from './SessionRegistry.test';
import sqlDialectRegistryTest from './SqlDialectRegistry.test';
import streamAckRegistryTest from './StreamAckRegistry.test';
import workspaceResultStoreTest from './WorkspaceResultStore.test';

export default function testsuite() {
  localUnitTest();
  metadataCatalogTest();
  metadataRpcCodecTest();
  resultEventCodecTest();
  resultCodecTest();
  sessionRegistryTest();
  sqlDialectRegistryTest();
  streamAckRegistryTest();
  workspaceResultStoreTest();
}