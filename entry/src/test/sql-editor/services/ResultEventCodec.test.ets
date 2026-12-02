import { describe, it, expect } from '@ohos/hypium';
import { DbValueKind } from '@arkdb/mysql';
import { decodeExecutionSummary, decodeResultEnd, decodeResultStart, decodeStatementProgress } from
  '../../../main/ets/features/sql-editor/services/ResultEventCodec';

export default function resultEventCodecTest() {
  describe('ResultEventCodec', () => {
    it('decodesVersionedResultEvents', 0, () => {
      const start = decodeResultStart('{"version":1,"hasRows":true,"columns":[' +
        '{"name":"id","sourceSchema":"app","sourceTable":"users","nativeTypeId":"8",' +
        '"nativeTypeName":"BIGINT","valueKind":"big_integer","nullable":false,"table":"users",' +
        '"type":8,"charset":63,"columnLength":20,"flags":0,"decimals":0}]}');
      const end = decodeResultEnd('{"version":1,"rowCount":1,"loadedRowCount":1,"loadedBytes":2,' +
        '"affectedRows":0,"lastInsertId":"0","warningCount":0,"truncated":false,' +
        '"truncationReason":"","rowCountKnown":false,"statusKnown":false,' +
        '"autocommit":true,"inTransaction":false}');
      const summary = decodeExecutionSummary('{"version":1,"resultSetCount":1,"rowCount":1,' +
        '"rowCountKnown":false,"loadedRowCount":1,"loadedBytes":2,"executionTimeMs":9}');
      expect(start.columns[0].valueKind).assertEqual(DbValueKind.BigInteger);
      expect(end.lastInsertId.toString()).assertEqual('0');
      expect(end.rowCountKnown).assertFalse();
      expect(end.statusKnown).assertFalse();
      expect(summary.executionTimeMs).assertEqual(9);
      expect(summary.rowCountKnown).assertFalse();
      expect(decodeStatementProgress('{"version":1,"kind":"timeoutRequested"}').kind)
        .assertEqual('timeoutRequested');
      const timing = decodeStatementProgress('{"version":1,"kind":"timing","phase":"complete",' +
        '"queueTimeMs":7,"firstResponseTimeMs":11,"fetchTimeMs":13,"totalTimeMs":31}');
      expect(timing.phase).assertEqual('complete');
      expect(timing.queueTimeMs).assertEqual(7);
      expect(timing.firstResponseTimeMs).assertEqual(11);
      expect(timing.fetchTimeMs).assertEqual(13);
      expect(timing.totalTimeMs).assertEqual(31);
    });

    it('decodesPortableNonMySqlColumnsWithoutVendorWireFields', 0, () => {
      const start = decodeResultStart('{"version":1,"hasRows":true,"columns":[' +
        '{"name":"active","sourceSchema":"","sourceTable":"","nativeTypeId":"16",' +
        '"nativeTypeName":"bool","valueKind":"boolean","nullable":true}]}');
      expect(start.columns.length).assertEqual(1);
      expect(start.columns[0].name).assertEqual('active');
      expect(start.columns[0].nativeTypeName).assertEqual('bool');
      expect(start.columns[0].valueKind).assertEqual(DbValueKind.Boolean);
      expect(start.columns[0].type).assertEqual(0);
    });

    it('rejectsUnknownKindsAndMismatchedCounts', 0, () => {
      expectRejected((): void => {
        decodeResultStart('{"version":1,"hasRows":true,"columns":[]}');
      });
      expectRejected((): void => {
        decodeStatementProgress('{"version":1,"kind":"future"}');
      });
      expectRejected((): void => {
        decodeStatementProgress('{"version":1,"kind":"timing","phase":"complete",' +
          '"queueTimeMs":7,"firstResponseTimeMs":11,"fetchTimeMs":13,"totalTimeMs":30}');
      });
      expectRejected((): void => {
        decodeResultEnd('{"version":1,"rowCount":1,"loadedRowCount":2,"loadedBytes":0,' +
          '"affectedRows":0,"lastInsertId":"0","warningCount":0,"truncated":false,' +
          '"truncationReason":"","autocommit":true,"inTransaction":false}');
      });
    });
  });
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