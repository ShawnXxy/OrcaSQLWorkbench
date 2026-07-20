import queryStreamTest from './QueryStream.test';
import mySqlExecutionControllerTest from './MySqlExecutionController.test';
import typeMapperTest from './TypeMapper.test';

export default function testsuite() {
  queryStreamTest();
  mySqlExecutionControllerTest();
  typeMapperTest();
}