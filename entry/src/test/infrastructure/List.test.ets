import engineRpcMappingTest from './rpc/EngineRpcMapping.test';
import metadataCatalogTest from './metadata/MetadataCatalog.test';
import metadataRpcCodecTest from './metadata/MetadataRpcCodec.test';
import pendingRpcRegistryTest from './rpc/PendingRpcRegistry.test';
import resultCodecTest from './rpc/ResultCodec.test';

export default function testsuite(): void {
  engineRpcMappingTest();
  metadataCatalogTest();
  metadataRpcCodecTest();
  pendingRpcRegistryTest();
  resultCodecTest();
}
