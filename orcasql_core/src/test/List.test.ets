import queryStreamTest from './QueryStream.test';
import mySqlExecutionControllerTest from './MySqlExecutionController.test';

export default function testsuite() {
  queryStreamTest();
  mySqlExecutionControllerTest();
}