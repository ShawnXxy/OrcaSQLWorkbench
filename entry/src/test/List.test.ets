import localUnitTest from './LocalUnit.test';
import metadataCatalogTest from './MetadataCatalog.test';
import metadataRpcCodecTest from './MetadataRpcCodec.test';
import resultCodecTest from './ResultCodec.test';
import sessionRegistryTest from './SessionRegistry.test';
import sqlDialectRegistryTest from './SqlDialectRegistry.test';
import streamAckRegistryTest from './StreamAckRegistry.test';

export default function testsuite() {
  localUnitTest();
  metadataCatalogTest();
  metadataRpcCodecTest();
  resultCodecTest();
  sessionRegistryTest();
  sqlDialectRegistryTest();
  streamAckRegistryTest();
}