import { describe, it, expect } from '@ohos/hypium';
import { OrcaSqlError, OrcaSqlErrorKind } from '../main/ets/core/model/OrcaSqlError';
import { mysqlKillQueryForHandle } from '../main/ets/mysql/execution/MySqlExecutionController';

export default function mySqlExecutionControllerTest() {
  describe('MySqlExecutionController', () => {
    it('buildsOnlyCanonicalKillQueryCommands', 0, () => {
      expect(mysqlKillQueryForHandle('42')).assertEqual('KILL QUERY 42');
      expect(mysqlKillQueryForHandle('00042')).assertEqual('KILL QUERY 42');
      expect(mysqlKillQueryForHandle('4294967295')).assertEqual('KILL QUERY 4294967295');
    });

    it('rejectsInvalidOrInjectableHandles', 0, () => {
      const invalid: string[] = ['', '0', '-1', '+1', '1.5', '1; DROP TABLE t', '4294967296'];
      for (const handle of invalid) {
        let caught: OrcaSqlError | null = null;
        try {
          mysqlKillQueryForHandle(handle);
        } catch (error) {
          caught = error as OrcaSqlError;
        }
        expect(caught !== null).assertTrue();
        expect(caught!.kind).assertEqual(OrcaSqlErrorKind.Validation);
      }
    });
  });
}