import connectionStateTest from './ConnectionState.test';
import loggerPrivacyTest from './LoggerPrivacy.test';
import queryStreamTest from './QueryStream.test';
import mySqlExecutionControllerTest from './MySqlExecutionController.test';
import tcpTransportTest from './TcpTransport.test';
import typeMapperTest from './TypeMapper.test';

export default function testsuite() {
  connectionStateTest();
  loggerPrivacyTest();
  queryStreamTest();
  mySqlExecutionControllerTest();
  tcpTransportTest();
  typeMapperTest();
}