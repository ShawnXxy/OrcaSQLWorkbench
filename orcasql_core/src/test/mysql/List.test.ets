import connectionStateTest from './connection/ConnectionState.test';
import mySqlExecutionControllerTest from './execution/MySqlExecutionController.test';
import queryStreamTest from './command/QueryStream.test';
import typeMapperTest from './value/TypeMapper.test';

export default function testsuite(): void {
  connectionStateTest();
  mySqlExecutionControllerTest();
  queryStreamTest();
  typeMapperTest();
}
