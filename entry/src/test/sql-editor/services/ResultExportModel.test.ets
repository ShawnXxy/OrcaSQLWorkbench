import { describe, it, expect } from '@ohos/hypium';
import { ColumnDef } from '@arkdb/mysql';
import { ResultSetState } from '../../../main/ets/features/sql-editor/model/QueryExecution';
import { ResultCsvOptions, resultRowsToCsv, resultRowsToJson } from
  '../../../main/ets/features/sql-editor/services/ResultExportModel';

export default function resultExportModelTest() {
  describe('ResultExportModel', () => {
    it('writesConfigurableQuotedCsvAndNeutralizesFormulas', 0, () => {
      const result = resultWithColumns(['name', 'note', 'amount', 'blob']);
      result.rows = [['=SUM(A1)', 'a,"b"\nline', null, new Uint8Array([0, 255])]];
      const options = new ResultCsvOptions();
      options.lineEnding = '\n';

      const csv = resultRowsToCsv(result, options);

      expect(csv).assertEqual('name,note,amount,blob\n\'=SUM(A1),"a,""b""\nline",NULL,0x00ff');
    });

    it('writesJsonObjectsWithExactValuesAndUniqueColumnNames', 0, () => {
      const result = resultWithColumns(['name', 'name', 'name_2', '']);
      result.rows = [['alpha', 'beta', 3n, new Uint8Array([0, 255])]];

      const json = resultRowsToJson(result);

      expect(json).assertEqual('[{"name":"alpha","name_2":"beta",' +
        '"name_2_2":"3","column":"0x00ff"}]');
    });

    it('appliesAlternateCsvOptions', 0, () => {
      const result = resultWithColumns(['first', 'second', 'third']);
      result.rows = [['a;b', "it's", null]];
      const options = new ResultCsvOptions();
      options.includeHeaders = false;
      options.delimiter = ';';
      options.quote = "'";
      options.lineEnding = '\r\n';
      options.nullText = '';

      expect(resultRowsToCsv(result, options)).assertEqual("'a;b';'it''s';");
    });

    it('rejectsCsvAndJsonBeforeTheirUtf8LimitIsExceeded', 0, () => {
      const result = resultWithColumns(['value']);
      result.rows = [['abcdefghij']];
      const options = new ResultCsvOptions();

      expectRejected((): void => { resultRowsToCsv(result, options, 12); });
      expectRejected((): void => { resultRowsToJson(result, 20); });
    });

    it('countsMultibyteAndEscapedJsonBytesExactly', 0, () => {
      const result = resultWithColumns(['\u503c']);
      result.rows = [['\uD83D\uDC2C\n']];
      const expected = '[{"\u503c":"\uD83D\uDC2C\\n"}]';

      expect(resultRowsToJson(result, 18)).assertEqual(expected);
      expectRejected((): void => { resultRowsToJson(result, 17); });
    });

    it('exportsBooleanValuesToCsvAndJsonWithExactByteCounting', 0, () => {
      const result = resultWithColumns(['ok', 'archived']);
      result.rows = [[true, false]];
      const csvOptions = new ResultCsvOptions();
      csvOptions.lineEnding = '\n';

      expect(resultRowsToCsv(result, csvOptions)).assertEqual('ok,archived\ntrue,false');
      const json = resultRowsToJson(result);
      expect(json).assertEqual('[{"ok":true,"archived":false}]');
      expect(resultRowsToJson(result, json.length)).assertEqual(json);
      expectRejected((): void => { resultRowsToJson(result, json.length - 1); });
    });
  });
}

function resultWithColumns(names: string[]): ResultSetState {
  const result = new ResultSetState();
  for (const name of names) {
    const column = new ColumnDef();
    column.name = name;
    result.columns.push(column);
  }
  return result;
}

function expectRejected(operation: () => void): void {
  let rejected = false;
  try {
    operation();
  } catch (error) {
    rejected = true;
  }
  expect(rejected).assertTrue();
}