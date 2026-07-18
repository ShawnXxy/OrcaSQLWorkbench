import localUnitTest from './LocalUnit.test';
import resultCodecTest from './ResultCodec.test';
import sessionRegistryTest from './SessionRegistry.test';
import streamAckRegistryTest from './StreamAckRegistry.test';

export default function testsuite() {
  localUnitTest();
  resultCodecTest();
  sessionRegistryTest();
  streamAckRegistryTest();
}