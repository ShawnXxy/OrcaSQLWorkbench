import engineRpcMappingTest from './rpc/EngineRpcMapping.test';
import engineRpcLifecycleTest from './rpc/EngineRpcLifecycle.test';
import engineWorkerPortTest from './rpc/EngineWorkerPort.test';
import metadataCatalogTest from './metadata/MetadataCatalog.test';
import metadataRpcCodecTest from './metadata/MetadataRpcCodec.test';
import serverMetricsRpcCodecTest from './metrics/ServerMetricsRpcCodec.test';
import pendingRpcRegistryTest from './rpc/PendingRpcRegistry.test';
import resultCodecTest from './rpc/ResultCodec.test';
import driverRegistryTest from './driver/DriverRegistry.test';

export default function testsuite(): void {
  engineRpcMappingTest();
  engineRpcLifecycleTest();
  engineWorkerPortTest();
  metadataCatalogTest();
  metadataRpcCodecTest();
  serverMetricsRpcCodecTest();
  pendingRpcRegistryTest();
  resultCodecTest();
  driverRegistryTest();
}
