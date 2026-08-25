import authenticationTest from './auth/Authentication.test';
import connectionStateTest from './connection/ConnectionState.test';
import mySqlExecutionControllerTest from './execution/MySqlExecutionController.test';
import mySqlMetadataProviderTest from './metadata/MySqlMetadataProvider.test';
import queryStreamTest from './command/QueryStream.test';
import packetChannelTest from './protocol/PacketChannel.test';
import packetCodecTest from './protocol/PacketCodec.test';
import typeMapperTest from './value/TypeMapper.test';

export default function testsuite(): void {
  authenticationTest();
  connectionStateTest();
  mySqlExecutionControllerTest();
  mySqlMetadataProviderTest();
  queryStreamTest();
  packetChannelTest();
  packetCodecTest();
  typeMapperTest();
}
